import * as C from '@pratinidhi/core';
import { api, ApiError } from './api';
import type { JourneyResponse, LastSevaRequest } from './seva';
import { getStoredWallet } from './store';
import { cachedRegistry, registry } from './trust';

export const ACTIVITY_EVENT = 'pratinidhi:activity-changed';
export const ACTIVITY_LIMIT = 100;
const DB = 'pratinidhi-service-activity';
const STORE = 'requests';
const REMOVED = 'removed';
const PROFILES = new Set(['kamla', 'ravi', 'meena']);
const REF = /^[A-Za-z0-9_-]{8,128}$/;
const DIGEST = /^[A-Za-z0-9_-]{43}$/;
type Json = Record<string, unknown>;

export interface ReceiptCheck {
  state: 'checked' | 'invalid' | 'unavailable' | 'missing';
  at: string;
  receiptHash?: string;
  receiptJti?: string;
  code?: string;
}
export interface ServiceActivity {
  v: 1;
  profile: string;
  ref: string;
  serviceId: string;
  requestUri?: string;
  requestExpiresAt?: string;
  /** Local operation ordering, captured before a status GET rather than when it finishes. */
  checkStartedAt?: number;
  createdAt: string;
  previousRef?: string;
  policyVersion?: string;
  policyDigest?: string;
  verifierId?: string;
  presentationDigest?: string;
  observation?: { at: string; data: JourneyResponse };
  availability?: { state: 'offline' | 'expired'; at: string };
  receiptCheck?: ReceiptCheck;
}

const obj = (x: unknown): Json => { if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error('Invalid saved service record'); return x as Json; };
const str = (x: unknown, max = 300): string => { if (typeof x !== 'string' || !x.length || x.length > max) throw new Error('Invalid saved service text'); return x; };
const iso = (x: unknown): string => { const s = str(x, 40); if (!Number.isFinite(Date.parse(s))) throw new Error('Invalid service date'); return new Date(s).toISOString(); };
const digest = (x: unknown): string => { const s = str(x, 43); if (!DIGEST.test(s)) throw new Error('Invalid service fingerprint'); return s; };
const ref = (x: unknown): string => { const s = str(x, 128); if (!REF.test(s)) throw new Error('Invalid service reference'); return s; };
const choice = <T extends string>(x: unknown, values: readonly T[]): T => { if (!values.includes(x as T)) throw new Error('Invalid service state'); return x as T; };
const arr = (x: unknown, max: number): unknown[] => { if (!Array.isArray(x) || x.length > max) throw new Error('Invalid service list'); return x; };
const text = (x: unknown): C.ServiceText => { const v = obj(x); return { en: str(v.en, 2000), hi: str(v.hi, 2000) }; };
function profileId(profile: string) { if (!PROFILES.has(profile)) throw new Error('Unknown resident profile'); return profile; }
function requestPath(uri: string | undefined, rid: string): string | undefined {
  if (!uri) return undefined;
  const u = new URL(uri, location.origin);
  const expected = `/api/ovse/requests/${rid}/object`;
  if (u.origin !== location.origin || u.pathname !== expected || u.search || u.hash) throw new Error('Unexpected request location');
  return expected;
}

/** Pick known metadata only. A cached view is recomputed from facts, never trusted from JSON. */
export function sanitizeJourney(input: unknown, expectedRef: string, displayNames = false): JourneyResponse {
  const j = obj(input), s = obj(j.service), v = obj(j.verification), verifier = obj(j.verifier);
  if (ref(j.request_ref) !== expectedRef) throw new Error('Service response belongs to a different request');
  const service = { id: str(s.id, 100), policy_version: str(s.policy_version, 100), policy_digest: digest(s.policy_digest) };
  C.getServicePolicy(service.id);
  const current = j.current_policy === null ? null : obj(j.current_policy);
  const current_policy = current ? { version: str(current.version, 100), digest: digest(current.digest) } : null;
  const verification: JourneyResponse['verification'] = {
    status: choice(v.status, ['pending', 'verified', 'rejected']),
    ...(v.errorCode ? { errorCode: str(v.errorCode, 100) } : {}),
    checks: arr(v.checks, 100).map((c) => { const x = obj(c); if (typeof x.ok !== 'boolean') throw new Error('Invalid check'); return { id: str(x.id, 100), ok: x.ok }; }),
  };
  let consent: JourneyResponse['consent'] = null;
  if (j.consent) {
    const c = obj(j.consent), actor = obj(c.actor);
    if (!Number.isInteger(c.retention_days) || (c.retention_days as number) < 0 || (c.retention_days as number) > 10000) throw new Error('Invalid retention');
    consent = {
      receipt_jti: str(c.receipt_jti, 180), receipt_sha256: digest(c.receipt_sha256), retention_days: c.retention_days as number,
      actor: { kind: choice(actor.kind, ['self', 'delegate']), delegates: arr(actor.delegates, 10).map((d) => {
        const item = obj(d), kind = str(item.kind, 40);
        // The journal needs the actor's role, not the helper's personal name.
        return { kind, name: displayNames ? str(item.name, 150) : kind === 'ai_agent' ? 'AI agent' : 'Helper' };
      }) },
      disclosed: arr(c.disclosed, 10).map((d) => { const item = obj(d); return { vct: str(item.vct, 200), claims: arr(item.claims, 100).map((x) => str(x, 100)) }; }),
    };
  }
  let action: C.ServiceActionRecord | null = null;
  if (j.action) {
    const a = obj(j.action);
    if (a.request_ref !== expectedRef || a.service_id !== service.id || a.policy_version !== service.policy_version || a.policy_digest !== service.policy_digest || typeof a.simulated !== 'boolean') throw new Error('Service action does not match the reviewed policy');
    action = {
      reference: str(a.reference, 200), request_ref: expectedRef, service_id: service.id,
      policy_version: service.policy_version, policy_digest: service.policy_digest, adapter: str(a.adapter, 100), simulated: a.simulated,
      status: choice(a.status, ['submitted', 'acknowledged', 'completed', 'failed']),
      events: arr(a.events, 10).map((e) => { const event = obj(e); return { status: choice(event.status, ['submitted', 'acknowledged', 'completed', 'failed']), at: iso(event.at), note: text(event.note) }; }),
      ...(a.failure ? { failure: (() => { const f = obj(a.failure); return { code: str(f.code, 100), message: text(f.message), recovery: text(f.recovery) }; })() } : {}),
    };
  }
  return {
    request_ref: expectedRef, service, current_policy, verifier: { id: str(verifier.id, 150),
      ...(displayNames && verifier.name ? { name: str(verifier.name, 300) } : {}), ...(displayNames && verifier.name_hi ? { name_hi: str(verifier.name_hi, 300) } : {}) }, verification, consent, action,
    action_error: j.action_error ? str(j.action_error, 100) : null,
    journey: C.deriveJourney({
      request: { ref: expectedRef, serviceId: service.id, policyVersion: service.policy_version, policyDigest: service.policy_digest, currentPolicyDigest: current_policy?.digest ?? 'withdrawn' },
      verification, ...(consent ? { consent: { receiptJti: consent.receipt_jti, actor: consent.actor } } : {}), action,
    }),
  };
}

function cleanRecord(input: unknown): ServiceActivity {
  const x = obj(input);
  if (x.v !== 1) throw new Error('Unknown activity version');
  const r: ServiceActivity = { v: 1, profile: profileId(str(x.profile, 30)), ref: ref(x.ref), serviceId: str(x.serviceId, 100), createdAt: iso(x.createdAt) };
  C.getServicePolicy(r.serviceId);
  if (x.requestUri) r.requestUri = requestPath(str(x.requestUri, 500), r.ref);
  if (x.requestExpiresAt) r.requestExpiresAt = iso(x.requestExpiresAt);
  if (x.checkStartedAt !== undefined) {
    if (typeof x.checkStartedAt !== 'number' || !Number.isFinite(x.checkStartedAt) || x.checkStartedAt < 0) throw new Error('Invalid check order');
    r.checkStartedAt = x.checkStartedAt;
  }
  if (x.previousRef) r.previousRef = ref(x.previousRef);
  if (x.policyVersion) r.policyVersion = str(x.policyVersion, 100);
  if (x.policyDigest) r.policyDigest = digest(x.policyDigest);
  if (x.verifierId) r.verifierId = str(x.verifierId, 150);
  if (x.presentationDigest) r.presentationDigest = digest(x.presentationDigest);
  if (x.observation) {
    const o = obj(x.observation), data = sanitizeJourney(o.data, r.ref);
    if (data.service.id !== r.serviceId || r.policyDigest && data.service.policy_digest !== r.policyDigest || r.policyVersion && data.service.policy_version !== r.policyVersion || r.verifierId && data.verifier.id !== r.verifierId) throw new Error('Saved activity context mismatch');
    r.observation = { at: iso(o.at), data };
  }
  if (x.availability) { const a = obj(x.availability); r.availability = { state: choice(a.state, ['offline', 'expired']), at: iso(a.at) }; }
  if (x.receiptCheck) {
    const c = obj(x.receiptCheck);
    r.receiptCheck = { state: choice(c.state, ['checked', 'invalid', 'unavailable', 'missing']), at: iso(c.at),
      ...(c.receiptHash ? { receiptHash: digest(c.receiptHash) } : {}), ...(c.receiptJti ? { receiptJti: str(c.receiptJti, 180) } : {}), ...(c.code ? { code: str(c.code, 100) } : {}) };
  }
  return r;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error: unknown) => { if (!settled) { settled = true; reject(error); } };
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = () => {
      for (const name of [STORE, REMOVED]) if (!r.result.objectStoreNames.contains(name)) r.result.createObjectStore(name, { keyPath: ['profile', 'ref'] }).createIndex('profile', 'profile');
    };
    r.onsuccess = () => {
      // An upgrade can finish after onblocked already rejected the caller's operation.
      if (settled) { r.result.close(); return; }
      settled = true; resolve(r.result);
    };
    r.onerror = () => fail(r.error ?? new Error('Activity storage unavailable'));
    r.onblocked = () => fail(new Error('Close another activity tab and try again'));
  });
}
const announce = (profile: string) => window.dispatchEvent(new CustomEvent(ACTIVITY_EVENT, { detail: { profile } }));

async function mutate(profile: string, rid: string, change: (old: ServiceActivity | undefined) => ServiceActivity | undefined): Promise<ServiceActivity | undefined> {
  profileId(profile); ref(rid);
  const d = await open();
  return new Promise((resolve, reject) => {
    const tx = d.transaction([STORE, REMOVED], 'readwrite'), s = tx.objectStore(STORE), markers = tx.objectStore(REMOVED);
    const pruned: string[] = [];
    let result: ServiceActivity | undefined, failure: unknown;
    const removed = markers.get([profile, rid]);
    removed.onsuccess = () => {
      if (removed.result) return; // a delayed observation or migration cannot resurrect a removed request
      const get = s.get([profile, rid]);
      get.onsuccess = () => {
        try {
          const inserting = get.result === undefined;
          let old: ServiceActivity | undefined;
          try { old = get.result ? cleanRecord(get.result) : undefined; } catch { /* isolate a corrupt local row */ }
          const next = change(old);
          if (!next) return;
          result = cleanRecord(next);
          s.put(result);
          // Updating a check changes no record count. Keep its timestamp/event without sorting
          // the whole profile on every poll; enforce capacity only when a key is newly inserted.
          if (!inserting) return;
          const all = s.index('profile').getAll(profile);
          all.onsuccess = () => {
            const rows = all.result as ServiceActivity[];
            rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.ref).localeCompare(String(a.ref)));
            const at = new Date().toISOString();
            for (const row of rows.slice(ACTIVITY_LIMIT)) if (typeof row.ref === 'string') {
              s.delete([profile, row.ref]);
              markers.put({ profile, ref: row.ref, at });
              pruned.push(row.ref);
              if (row.ref === rid) result = undefined;
            }
            // The deletion and its marker commit together, including when a stale migration
            // inserts an old record that is immediately beyond the retention limit.
            if (pruned.length) pruneRemoved(markers, profile);
          };
        } catch (e) { failure = e; tx.abort(); }
      };
    };
    tx.oncomplete = () => {
      d.close();
      for (const removedRef of pruned) clearLegacy(profile, removedRef);
      announce(profile); resolve(result);
    };
    tx.onabort = tx.onerror = () => { d.close(); reject(failure ?? tx.error ?? new Error('Activity could not be saved')); };
  });
}

export async function listActivities(profile: string): Promise<ServiceActivity[]> {
  profileId(profile);
  const d = await open();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, 'readonly'), r = tx.objectStore(STORE).index('profile').getAll(profile);
    let rows: ServiceActivity[] = [];
    r.onsuccess = () => { rows = r.result.flatMap((x: unknown) => { try { const item = cleanRecord(x); return item.profile === profile ? [item] : []; } catch { return []; } }); };
    tx.oncomplete = () => { d.close(); resolve(rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.ref.localeCompare(a.ref))); };
    tx.onabort = tx.onerror = () => { d.close(); reject(tx.error ?? new Error('Activity could not be read')); };
  });
}
export async function getActivity(profile: string, rid: string) { return (await listActivities(profile)).find((x) => x.ref === rid); }

export async function recordActivity(input: Omit<ServiceActivity, 'v' | 'createdAt'> & { createdAt?: string }) {
  return mutate(input.profile, input.ref, (old) => ({ ...old, ...input, createdAt: old?.createdAt ?? input.createdAt ?? new Date().toISOString(), v: 1 }));
}

/** No network and no fabricated policy version for legacy last-request pointers. */
export async function migrateLegacyActivity(profile: string) {
  profileId(profile);
  let all: Record<string, LastSevaRequest>;
  try { all = JSON.parse(localStorage.getItem('pratinidhi.seva.last') ?? '{}'); } catch { return; }
  if (!all || typeof all !== 'object' || Array.isArray(all)) return;
  const existing = new Set((await listActivities(profile)).map((r) => r.ref));
  for (const raw of Object.values(all).slice(0, ACTIVITY_LIMIT)) {
    try {
      if (raw.profile !== profile || existing.has(raw.ref)) continue;
      await recordActivity({ profile, ref: raw.ref, serviceId: raw.serviceId, requestUri: raw.requestUri, createdAt: raw.at });
      existing.add(raw.ref);
    } catch { /* one malformed legacy pointer must not hide the rest */ }
  }
}

export async function removeActivity(profile: string, rid: string): Promise<void> {
  profileId(profile); ref(rid);
  const d = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = d.transaction([STORE, REMOVED], 'readwrite'); tx.objectStore(STORE).delete([profile, rid]);
    tx.objectStore(REMOVED).put({ profile, ref: rid, at: new Date().toISOString() });
    pruneRemoved(tx.objectStore(REMOVED), profile);
    tx.oncomplete = () => { d.close(); resolve(); }; tx.onabort = tx.onerror = () => { d.close(); reject(tx.error); };
  });
  // Remove only a matching legacy pointer, otherwise migration would resurrect the removed row.
  clearLegacy(profile, rid);
  announce(profile);
}

function clearLegacy(profile: string, rid?: string): string[] {
  const refs: string[] = [];
  try {
    const all = JSON.parse(localStorage.getItem('pratinidhi.seva.last') ?? '{}');
    for (const [key, value] of Object.entries(all as Record<string, LastSevaRequest>)) if (value?.profile === profile && (!rid || value.ref === rid)) {
      if (typeof value.ref === 'string' && REF.test(value.ref)) refs.push(value.ref);
      delete all[key];
    }
    localStorage.setItem('pratinidhi.seva.last', JSON.stringify(all));
  } catch { /* best effort cleanup of legacy navigation state */ }
  return refs;
}

/** Read before an IDB transaction; navigation hints are removed only after a successful commit. */
function legacyReferences(profile: string): string[] {
  try {
    const all = JSON.parse(localStorage.getItem('pratinidhi.seva.last') ?? '{}') as Record<string, LastSevaRequest>;
    return Object.values(all).filter((value) => value?.profile === profile && typeof value.ref === 'string' && REF.test(value.ref)).map((value) => value.ref);
  } catch { return []; }
}

function pruneRemoved(store: IDBObjectStore, profile: string) {
  const all = store.index('profile').getAll(profile);
  all.onsuccess = () => {
    const rows = all.result as Array<{ profile: string; ref: string; at: string }>;
    rows.sort((a, b) => b.at.localeCompare(a.at));
    for (const row of rows.slice(ACTIVITY_LIMIT * 2)) store.delete([profile, row.ref]);
  };
}

export async function clearActivities(profile: string) {
  profileId(profile);
  const cleared = new Set(legacyReferences(profile));
  const d = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = d.transaction([STORE, REMOVED], 'readwrite'), s = tx.objectStore(STORE), removed = tx.objectStore(REMOVED);
    const at = new Date().toISOString();
    for (const rid of cleared) removed.put({ profile, ref: rid, at });
    const cursor = s.index('profile').openCursor(profile);
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (!row) { pruneRemoved(removed, profile); return; }
      const key = row.primaryKey as [string, string];
      if (typeof key[1] === 'string') { removed.put({ profile, ref: key[1], at }); cleared.add(key[1]); }
      row.delete(); row.continue();
    };
    tx.oncomplete = () => { d.close(); resolve(); }; tx.onabort = tx.onerror = () => { d.close(); reject(tx.error); };
  });
  for (const rid of cleared) clearLegacy(profile, rid);
  announce(profile);
}

export async function checkActivityReceipt(activity: ServiceActivity): Promise<ReceiptCheck> {
  const at = new Date().toISOString();
  const hash = activity.observation?.data.consent?.receipt_sha256 ?? activity.receiptCheck?.receiptHash;
  const jti = activity.observation?.data.consent?.receipt_jti ?? activity.receiptCheck?.receiptJti;
  const base = { at, ...(hash ? { receiptHash: hash } : {}), ...(jti ? { receiptJti: jti } : {}) };
  if (!hash) return { ...base, state: 'missing' };
  const wallet = await getStoredWallet(activity.profile);
  let token: string | undefined;
  for (const item of wallet?.receipts ?? []) {
    if (typeof item === 'string' && item.length <= 65536 && await C.sha256b64u(item) === hash) { token = item; break; }
  }
  if (!token) return { ...base, state: activity.receiptCheck?.state === 'invalid' && activity.receiptCheck.receiptHash === hash ? 'invalid' : 'missing',
    ...(activity.receiptCheck?.state === 'invalid' ? { code: activity.receiptCheck.code } : {}) };
  let reg: C.RegistrySnapshot | null;
  try { reg = await registry(); } catch { reg = cachedRegistry(); }
  if (!reg) return { ...base, state: 'unavailable', code: 'receipt.trust_unavailable' };
  try {
    await C.verifyRegisteredReceipt(token, reg, new Date(), {
      verifierId: activity.verifierId ?? activity.observation?.data.verifier.id,
      ...(activity.policyVersion && activity.policyDigest ? { service: { id: activity.serviceId, policy_version: activity.policyVersion, policy_digest: activity.policyDigest } } : {}),
      ...(activity.presentationDigest ? { presentationDigest: activity.presentationDigest } : {}), receiptJti: jti, receiptSha256: hash,
    });
    return { ...base, state: 'checked' };
  } catch (e) {
    const code = e instanceof C.ProtocolError ? e.code : 'receipt.invalid';
    return { ...base, state: ['receipt.issuer_unknown', 'receipt.registry_invalid', 'receipt.key_invalid'].includes(code) ? 'unavailable' : 'invalid', code };
  }
}

/** Cache an already tracked request. A URL/profile label alone never creates a resident's history. */
export const activityCheckTime = () => performance.timeOrigin + performance.now();

export async function observeActivity(profile: string, rid: string, response: unknown, startedAt = activityCheckTime()): Promise<ServiceActivity | undefined> {
  const old = await getActivity(profile, rid);
  if (!old) return undefined;
  const data = sanitizeJourney(response, rid);
  const next = cleanRecord({ ...old, policyVersion: old.policyVersion ?? data.service.policy_version,
    policyDigest: old.policyDigest ?? data.service.policy_digest, verifierId: old.verifierId ?? data.verifier.id,
    observation: { at: new Date().toISOString(), data }, availability: undefined, checkStartedAt: startedAt });
  const check = await checkActivityReceipt(next);
  return mutate(profile, rid, (current) => {
    if (!current || (current.checkStartedAt ?? 0) > startedAt) return current;
    return { ...current, policyVersion: current.policyVersion ?? next.policyVersion, policyDigest: current.policyDigest ?? next.policyDigest,
      verifierId: current.verifierId ?? next.verifierId, observation: next.observation, availability: undefined, checkStartedAt: startedAt,
      receiptCheck: sameReceiptContext(current, old) ? check : current.receiptCheck };
  });
}

export async function markActivityUnavailable(profile: string, rid: string, state: 'offline' | 'expired', startedAt = activityCheckTime()) {
  const old = await getActivity(profile, rid);
  if (!old) return undefined;
  const receiptCheck = await checkActivityReceipt(old);
  return mutate(profile, rid, (current) => !current || (current.checkStartedAt ?? 0) > startedAt ? current : { ...current, availability: { state, at: new Date().toISOString() }, checkStartedAt: startedAt,
    receiptCheck: sameReceiptContext(current, old) ? receiptCheck : current.receiptCheck });
}

function sameReceiptContext(a: ServiceActivity, b: ServiceActivity) {
  return a.presentationDigest === b.presentationDigest && a.policyVersion === b.policyVersion && a.policyDigest === b.policyDigest &&
    a.verifierId === b.verifierId && a.receiptCheck?.receiptHash === b.receiptCheck?.receiptHash;
}

/** Reads status only. Never repeats consent, sends a presentation, or retries a service action. */
export async function refreshActivity(profile: string, rid: string): Promise<ServiceActivity> {
  const old = await getActivity(profile, rid);
  if (!old) throw new Error('This request is not in this resident’s device history');
  const startedAt = activityCheckTime();
  try {
    const response = await api<JourneyResponse>(`/api/services/journeys/${encodeURIComponent(rid)}`);
    return await observeActivity(profile, rid, response, startedAt) ?? old;
  } catch (e) {
    const state = e instanceof ApiError && e.code === 'journey.unknown' ? 'expired' : 'offline';
    return await markActivityUnavailable(profile, rid, state, startedAt) ?? old;
  }
}
