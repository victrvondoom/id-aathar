/**
 * Pratinidhi server: simulated issuers (UIDAI, NHA), trust registry, OVSE verifiers, mandate status
 * registry + Merkle transparency log, E2E-encrypted relay, DID-auth inbox and the Sahayak agent.
 * One process, logically separate services, each with its own keys.
 */
import { Hono, type Context, type Next } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import * as C from '@pratinidhi/core';
import { RESIDENTS } from './residents';
import { loadKeys, loadUidaiRsaKeys, loadUidaiVcJwks, type ServerKeys } from './keys';
import { claimsFromSecureQr, loadSecureQrTrust } from './secureqr';
import { createSimulator } from './simulator';
import { BoundedMap, clientAddress, hostPolicy, maskMobile, RateLimiter, sameBytes, sixDigitCode } from './security';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

type Session = {
  id: string; ovse: string; jwt: string; request: C.RequestObject; status: 'pending' | 'processing' | 'verified' | 'rejected';
  result?: C.VerificationResult; receipt?: string; offer?: string; createdAt: number; meta?: Record<string, string>;
  /** Demo only: which simulated service outcome to play after verification. Never part of the signed request or receipt. */
  scenario?: C.SimulatedScenario;
  /** Service-adapter confirmation reference, set only after verification succeeded and the adapter answered. */
  action?: string;
  actionError?: string;
  /** Aadhaar App profile (UIDAI cross-device flow): the QR it was opened with and the request object it is served. */
  uidai?: { qrJwt: string; qr: C.UidaiQrClaims; requestJwt: string };
};
type Offer = { code: string; issuer: 'uidai' | 'nha'; claims: Record<string, unknown>; residentId?: string; token?: string; nonce?: string; used?: boolean; bindTp?: string; evidence?: Record<string, unknown>; assurance?: C.Assurance };
type Recovery = { id: string; residentId: string; holder: string; newDid: string; newTp: string; approvals: string[]; status: 'pending' | 'approved'; offer?: string; createdAt: number; deactivated?: number };
type MandateRec = { jwt: string; payload: C.MandatePayload; revoked: boolean; revokedBy?: string; uses: number; consumed: Set<string>; registeredAt: number; activation?: { by: string; basis: string; at: string } };
type Ask = { id: string; kind: 'cosign' | 'presence'; rid: string; mandate?: string; to: string[]; from: string; answers: Record<string, string>; createdAt: number };
type QrChallenge = { id: string; ref: string; mac: Uint8Array; attempts: number; mobile: string; claims: Record<string, unknown>; residentId: string; evidence: Record<string, unknown> };
type InboxItem = { ts: string; kind: string; data: Record<string, unknown> };

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** Limits on what unauthenticated callers can make the server hold (memory and the state file). */
export const LIMITS = {
  sessions: { max: 5000, ttlMs: 6 * HOUR },
  offers: { max: 10_000, ttlMs: 15 * MIN, recoveryTtlMs: 7 * DAY },
  tokens: { max: 10_000, ttlMs: 5 * MIN },
  drops: { max: 5000, ttlMs: DAY, maxBytes: 64 * 1024 * 1024 },
  inbox: { dids: 20_000, perDid: 50, total: 50_000, ttlMs: 30 * DAY },
  recoveries: { max: 5000, ttlMs: 14 * DAY },
  asks: { max: 5000, ttlMs: HOUR },
  didAuthReplay: { max: 100_000 },
  qrLockouts: { max: 50_000, ttlMs: DAY, failures: 5 },
  qrOtp: { ttlMs: 5 * MIN, attempts: 3, sendsPerWindow: 3, windowMs: 15 * MIN },
  mandates: { max: 100_000, pruneAfterExpiryMs: 7 * DAY },
  logEventsShown: 1000,
  agentBundles: 200,
  agentTasks: 50,
  /** Fraction of the status list's slots that may be used before issuance fails closed. */
  statusListFill: 0.9,
} as const;

const PURPOSE_TEXT: Record<string, [string, string]> = {
  'healthcare.appointment': ['Book a cataract consultation (Ayushman Vay Vandana)', 'मोतियाबिंद जाँच अपॉइंटमेंट (आयुष्मान वय वंदना)'],
  'banking.document_collection': ['Hand over pension passbook to an authorised person', 'पेंशन पासबुक अधिकृत व्यक्ति को सौंपना'],
  'issuance.pmjay_enrolment': ['Check eligibility for Ayushman Vay Vandana card (70+)', 'आयुष्मान वय वंदना कार्ड (70+) की पात्रता जाँच'],
  'banking.high_value_withdrawal': ['Withdraw ₹80,000 from savings (needs family co-sign)', 'बचत खाते से ₹80,000 निकालना (परिवार की सह-स्वीकृति ज़रूरी)'],
  'pension.life_certificate': ['Annual life certificate (Jeevan Pramaan) for pension', 'पेंशन के लिए वार्षिक जीवन प्रमाण पत्र'],
  'pds.ration_collection': ['December ration: 35 kg rice/wheat (AAY)', 'दिसंबर का राशन: 35 किलो चावल/गेहूँ (AAY)'],
};

/** HTTP status for a protocol error code. Everything not listed is a 400 (the request was understood and refused). */
export function statusFor(code: string): 400 | 401 | 403 | 404 | 405 | 413 | 415 | 421 | 429 | 500 | 503 {
  if (code === 'request.content_type') return 415;
  if (code === 'request.method_not_allowed') return 405;
  if (code === 'request.host_not_allowed') return 421;
  if (code === 'demo.disabled' || code === 'request.cross_site') return 403;
  if (code === 'rate.limited' || code === 'secureqr.locked' || code === 'secureqr.otp_throttled' || code === 'secureqr.otp_locked') return 429;
  if (code === 'secureqr.otp_unavailable' || code === 'issuer.capacity' || code === 'status.registry_full') return 503;
  if (code === 'body.too_large') return 413;
  if (code.startsWith('didauth.') || code === 'issuer.token_invalid') return 401;
  if (code === 'uidai.unauthorized' || code === 'uidai.client_unknown' || code === 'uidai.qr_invalid' || code.startsWith('uidai.qr.')) return 401;
  if (code.endsWith('.unknown')) return 404; // the resource named in the URL (session, ask, drop, ...) does not exist
  if (code.startsWith('server.')) return 500;
  return 400;
}

/** OID4VP direct_post response endpoint: the only API route that also accepts application/x-www-form-urlencoded. */
export const DIRECT_POST_PATH = /^\/api\/ovse\/requests\/[^/]+\/response$/;
const contentType = (c: Context) => (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();

export interface AppOptions {
  dataDir: string;
  now?: () => Date;
  demo?: boolean;
  rateLimit?: boolean;
  persist?: boolean;
  /** Canonical origin (PUBLIC_ORIGIN). Signed URLs use it; without it only loopback and `allowedHosts` are answered. */
  publicOrigin?: string;
  /** Extra Host names to answer to (ALLOWED_HOSTS), e.g. a LAN address for testing on a phone. */
  allowedHosts?: string[];
  /** Number of reverse proxies in front (TRUST_PROXY): the client is that many X-Forwarded-For hops from the right. */
  trustProxy?: number;
  /** SMS gateway for Secure QR one-time codes. Without one, demo mode shows the code on screen; production refuses. */
  sms?: (to: string, text: string) => Promise<void>;
  /** Aadhaar App profile: accept presentations without key binding (UIDAI_ALLOW_BEARER=1). Off by default. */
  uidaiAllowBearer?: boolean;
  /** Aadhaar App profile: JWKS file with UIDAI's Aadhaar VC signing keys (UIDAI_VC_JWKS). */
  uidaiVcJwks?: string;
}

const envList = (v?: string) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
export const trustProxyHops = (v?: string) => (v === 'true' ? 1 : Math.max(0, Math.min(10, Number.parseInt(v ?? '0', 10) || 0)));

export async function createApp(opts: AppOptions) {
  const demo = opts.demo ?? process.env.PRATINIDHI_DEMO !== '0';
  const now = opts.now ?? (() => new Date());
  const nowMs = () => now().getTime();
  const policy = hostPolicy({ publicOrigin: opts.publicOrigin ?? (process.env.PUBLIC_ORIGIN || undefined), allowedHosts: opts.allowedHosts ?? envList(process.env.ALLOWED_HOSTS) });
  const trustProxy = opts.trustProxy ?? trustProxyHops(process.env.TRUST_PROXY);
  const keys: ServerKeys = await loadKeys(opts.dataDir);
  // Aadhaar App profile (docs/aadhaar-app-interop.md): per-OVSE RS256 keys, UIDAI's VC keys when configured.
  const uidaiKeys = await loadUidaiRsaKeys(opts.dataDir);
  const uidaiVcJwks = await loadUidaiVcJwks(opts.uidaiVcJwks ?? process.env.UIDAI_VC_JWKS);
  const uidaiAllowBearer = opts.uidaiAllowBearer ?? process.env.UIDAI_ALLOW_BEARER === '1';
  const uidaiAc = (process.env.UIDAI_AC || '000').slice(0, 10);
  const secureQr = await loadSecureQrTrust(opts.dataDir, demo);
  const qrFails = new BoundedMap<string, number>({ ...LIMITS.qrLockouts, now: nowMs });
  const qrChallenges = new BoundedMap<string, QrChallenge>({ max: 5000, ttlMs: LIMITS.qrOtp.ttlMs, now: nowMs });
  const qrSends = new BoundedMap<string, number>({ max: 50_000, ttlMs: LIMITS.qrOtp.windowMs, now: nowMs });
  const otpKey = await crypto.subtle.importKey('raw', crypto.getRandomValues(new Uint8Array(32)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const otpMac = async (challenge: string, code: string) => new Uint8Array(await crypto.subtle.sign('HMAC', otpKey, C.utf8(`${challenge}|${code}`)));
  const sessions = new BoundedMap<string, Session>({ ...LIMITS.sessions, now: nowMs });
  const uidaiTxns = new BoundedMap<string, string>({ ...LIMITS.sessions, now: nowMs }); // QR state (= txn) → session id
  // Service-adapter boundary. Only a simulated desk exists in this build: there is no real hospital,
  // NHA, bank or pension endpoint, and none is invented. Two index entries per action (key and reference).
  const serviceActions = new BoundedMap<string, C.StoredSimulation>({ max: LIMITS.sessions.max * 2, ttlMs: LIMITS.sessions.ttlMs, now: nowMs });
  const serviceAdapter: C.ServiceAdapter = C.createSimulatedServiceAdapter({
    now: nowMs, store: serviceActions, scenarioFor: (input) => sessions.get(input.requestRef)?.scenario ?? 'confirm',
  });
  const offers = new BoundedMap<string, Offer>({ ...LIMITS.offers, now: nowMs });
  const tokens = new BoundedMap<string, Offer>({ ...LIMITS.tokens, now: nowMs });
  const mandates = new Map<string, MandateRec>();
  const drops = new BoundedMap<string, { ciphertext: string }>({ max: LIMITS.drops.max, ttlMs: LIMITS.drops.ttlMs, maxWeight: LIMITS.drops.maxBytes, weigh: (d) => d.ciphertext.length, now: nowMs });
  const inbox = new BoundedMap<string, InboxItem[]>({ max: LIMITS.inbox.dids, ttlMs: LIMITS.inbox.ttlMs, weigh: (l) => l.length, maxWeight: LIMITS.inbox.total, now: nowMs });
  const tlog = new C.MerkleLog();
  const logEvents: Array<{ index: number; type: string; jti: string; ts: string }> = [];
  // Trust pulse: durable, whole-system aggregate counters (no per-person data). Each is incremented on the one code path
  // that performs the event, so the numbers on the home screen are the server's own record, not a demo animation.
  const pulse: Record<C.PulseCounter, number> = Object.fromEntries(C.PULSE_COUNTERS.map((k) => [k, 0])) as Record<C.PulseCounter, number>;
  let pulseSince = now().toISOString();
  // The home page polls the pulse: its active-letter count (a chain walk per letter) is reused for up to 2 s, and
  // dropped at once whenever a letter is registered, used or revoked (every such change is logged).
  let activeCache: { at: number; n: number } | null = null;
  const LOG_PULSE: Partial<Record<string, C.PulseCounter>> = {
    'mandate.registered': 'mandates_granted', 'mandate.revoked': 'mandates_revoked', 'recovery.completed': 'recoveries_completed',
  };
  const agentState: { bundles: C.MandateBundle[]; tasks: unknown[] } = { bundles: [], tasks: [] };
  const issued = new Map<number, { active: boolean; residentId?: string; holderTp: string }>(); // credential status by random index
  const statusBits = C.newStatusBits(); // IETF Token Status List: 1 = revoked/suspended
  const STATUS_TTL_S = Number(process.env.STATUS_LIST_TTL_S ?? 86400);
  type GSet = { jwt: string; set: C.GuardianSet };
  // residentId → active guardian set, plus a replacement that waits GUARDIAN_DELAY before it counts (a thief holding
  // the old phone could otherwise swap in accomplices before the owner recovers; the current guardians are told).
  const guardianSets = new Map<string, GSet & { pending?: GSet & { effectiveAt: number } }>();
  const GUARDIAN_DELAY_MS = 7 * 86400_000;
  const activeGuardians = (rid: string) => {
    const g = guardianSets.get(rid);
    if (g?.pending && g.pending.effectiveAt <= now().getTime()) guardianSets.set(rid, { jwt: g.pending.jwt, set: g.pending.set });
    return guardianSets.get(rid);
  };
  const recoveries = new BoundedMap<string, Recovery>({ ...LIMITS.recoveries, now: nowMs });
  const deactivate = (idx: number) => { const v = issued.get(idx); if (v?.active) { v.active = false; C.setStatus(statusBits, idx, 1); return 1; } return 0; };
  // principal DID → last check-in (incapacity switch). Kept only for principals who have an incapacity mandate, so a
  // flood of throwaway DIDs cannot grow it (or push out a real principal's check-in and wake a dormant mandate).
  const lastSeen = new Map<string, number>();
  const activationPrincipals = new Set<string>();
  const asks = new BoundedMap<string, Ask>({ ...LIMITS.asks, now: nowMs });

  // ---------------------------------------------------------------- trust registry
  const A = C.VCT.AADHAAR, P = C.VCT.PMJAY;
  const ovses: C.OvseRegistration[] = [
    {
      id: 'ovse:drishti-eye-hospital', name: 'Drishti Eye Hospital, Jhunjhunu (demo)', name_hi: 'दृष्टि नेत्र अस्पताल, झुंझुनू (डेमो)',
      categories: ['hospital', 'hospital.pmjay'], state: 'RJ', district: 'Jhunjhunu', status: 'active',
      purposes: { 'healthcare.appointment': { [A]: ['ResidentName', 'ResidentImage', 'AgeAbove60', 'AgeAbove75', 'Dob', 'District'], [P]: ['PmjayId', 'Scheme', 'BeneficiaryName'] } },
      retention_days: 180, grievance: 'grievance@drishti.example', jwk: keys.ovse.hospital.publicJwk,
    },
    {
      id: 'ovse:aravali-kisan-bank', name: 'Aravali Kisan Bank, Jhunjhunu (demo)', name_hi: 'अरावली किसान बैंक, झुंझुनू (डेमो)',
      categories: ['bank'], state: 'RJ', district: 'Jhunjhunu', status: 'active',
      purposes: { 'banking.document_collection': { [A]: ['ResidentName', 'ResidentImage', 'MaskedUID'] }, 'banking.high_value_withdrawal': { [A]: ['ResidentName', 'MaskedUID'] } },
      retention_days: 365, grievance: 'nodal@aravali.example', jwk: keys.ovse.bank.publicJwk,
    },
    {
      id: 'ovse:nha-enrolment', name: 'NHA Ayushman enrolment (simulated)', name_hi: 'एनएचए आयुष्मान नामांकन (सिम्युलेटेड)',
      categories: ['issuer'], state: 'RJ', district: 'Jaipur', status: 'active',
      purposes: { 'issuance.pmjay_enrolment': { [A]: ['ResidentName', 'AgeAbove75', 'Dob', 'State'] } },
      retention_days: 30, grievance: 'support@nha.example', jwk: keys.ovse.nha.publicJwk,
    },
    {
      id: 'ovse:rj-pension-office', name: 'District Pension Office, Jhunjhunu (demo)', name_hi: 'ज़िला पेंशन कार्यालय, झुंझुनू (डेमो)',
      categories: ['pension'], state: 'RJ', district: 'Jhunjhunu', status: 'active',
      purposes: { 'pension.life_certificate': { [A]: ['ResidentName', 'MaskedUID'] } },
      retention_days: 400, grievance: 'pension-grievance@rj.example', jwk: keys.ovse.pension.publicJwk,
    },
    {
      id: 'ovse:fps-jhunjhunu-112', name: 'Fair Price Shop #112, Jhunjhunu (demo)', name_hi: 'उचित मूल्य दुकान #112, झुंझुनू (डेमो)',
      categories: ['fps'], state: 'RJ', district: 'Jhunjhunu', status: 'active',
      purposes: { 'pds.ration_collection': { [A]: ['ResidentName', 'MaskedUID'] } },
      retention_days: 90, grievance: 'dso-jhunjhunu@rj.example', jwk: keys.ovse.fps.publicJwk,
    },
    {
      id: 'ovse:jhunjhunu-medical-board', name: 'District Medical Board, Jhunjhunu (demo)', name_hi: 'ज़िला मेडिकल बोर्ड, झुंझुनू (डेमो)',
      categories: ['medical_board'], state: 'RJ', district: 'Jhunjhunu', status: 'active',
      purposes: {}, retention_days: 3650, grievance: 'cmho-jhunjhunu@rj.example', jwk: keys.ovse.board.publicJwk,
    },
  ];
  /** Purposes where the holder must personally sign even when a nominee submits (proof of life). */
  const PRESENCE_PURPOSES = new Set(['pension.life_certificate']);
  /** Bank KYC and high-value withdrawals need a face-authenticated Aadhaar VC; a Secure-QR VC is not enough. */
  /** How long an Aadhaar App QR stays valid; also the freshness window for a token that has no status reference. */
  const UIDAI_SESSION_TTL_S = 300;
  const HIGH_ASSURANCE_PURPOSES = new Set(['banking.document_collection', 'banking.high_value_withdrawal']);
  const ovseKey = { 'ovse:drishti-eye-hospital': keys.ovse.hospital, 'ovse:aravali-kisan-bank': keys.ovse.bank, 'ovse:nha-enrolment': keys.ovse.nha, 'ovse:rj-pension-office': keys.ovse.pension, 'ovse:fps-jhunjhunu-112': keys.ovse.fps, 'ovse:jhunjhunu-medical-board': keys.ovse.board } as Record<string, C.SigningKey>;
  const agentDid = C.didFromJwk(keys.agent.publicJwk);
  const registry: C.RegistrySnapshot = {
    issuers: [
      { id: C.SIM_ISSUERS.UIDAI, name: 'UIDAI Aadhaar VC issuer (simulated)', vcts: [A], jwks: [keys.uidai.publicJwk], simulated: true },
      { id: C.SIM_ISSUERS.NHA, name: 'NHA Ayushman Bharat issuer (simulated)', vcts: [P], jwks: [keys.nha.publicJwk], simulated: true },
      // UIDAI's real Aadhaar SD-JWT carries no vct; the spec names the issuer https://uidai.gov.in, the published sample "UIDAI".
      ...(uidaiVcJwks.length ? ['https://uidai.gov.in', 'UIDAI'].map((id) => ({ id, name: 'UIDAI Aadhaar VC issuer', vcts: [A], jwks: uidaiVcJwks, simulated: false, vct_implied: true })) : []),
    ],
    ovses,
    agents: [{ id: 'agent:sahayak', did: agentDid, name: 'Sahayak AI', provider: 'Pratinidhi Labs (demo)', capabilities: ['healthcare.appointment', 'banking.document_collection'], status: 'active', human_in_loop: 'Principal notified on every use; payments always need human approval' }],
  };
  /** The registry as wallets see it: every OVSE answer must go back to this server's own origin. */
  const registryFor = (base: string): C.RegistrySnapshot => ({ ...registry, log: { id: C.REGISTRY_ID, jwk: keys.registry.publicJwk },
    ovses: ovses.map((o) => { const k = uidaiKeys.known(o.id); return { ...o, response_origins: [base], ...(k ? { uidai_jwk: k.publicJwk } : {}) }; }) });
  const issuerJwk = async (iss: string, kid?: string) => {
    const i = registry.issuers.find((x) => x.id === iss);
    let k: C.JWK | undefined;
    for (const j of i?.jwks ?? []) if (!kid || j.kid === kid || (await C.anyThumbprint(j)) === kid) { k = j; break; }
    if (!k) throw new C.ProtocolError('registry.issuer_unknown', `Issuer ${iss} is not in the trust registry`);
    return k;
  };

  // ---------------------------------------------------------------- mandate registry + log
  async function log(type: string, jti: string) {
    const leaf = await C.leafHash(C.utf8(C.canonicalJson({ type, jti: await C.sha256b64u(jti), ts: now().toISOString() })));
    const index = await tlog.append(leaf); // O(log n): only the subtrees this leaf completes are hashed
    logEvents.push({ index, type, jti, ts: now().toISOString() });
    activeCache = null;
    const counter = LOG_PULSE[type];
    if (counter) pulse[counter] += 1;
    if (logEvents.length > LIMITS.logEventsShown) logEvents.splice(0, logEvents.length - LIMITS.logEventsShown);
    return index;
  }
  // Signed tree heads are cached per tree size (re-signed at most once a minute) so reading the log costs no signing.
  let sthCache: { size: number; at: number; head: { tree_size: number; root_hash: string; sth: string } } | null = null;
  async function treeHead() {
    const size = tlog.size;
    if (sthCache && sthCache.size === size && nowMs() - sthCache.at < MIN) return sthCache.head;
    const root = await tlog.root();
    const sth = await C.signJwt({ iss: C.REGISTRY_ID, tree_size: size, root_hash: root, iat: C.epochSeconds(now()) }, { key: keys.registry.privateKey, typ: 'tree-head+jwt' });
    sthCache = { size, at: nowMs(), head: { tree_size: size, root_hash: root, sth } };
    return sthCache.head;
  }
  function notify(did: string, kind: string, data: Record<string, unknown>) {
    const list = inbox.get(did) ?? [];
    list.push({ ts: now().toISOString(), kind, data });
    inbox.set(did, list.slice(-LIMITS.inbox.perDid));
  }
  /** Expired mandates can never be used again (every link's exp is checked); drop them a week after expiry. */
  function pruneMandates() {
    const cutoff = nowMs() - LIMITS.mandates.pruneAfterExpiryMs;
    for (const [k, m] of mandates) if (m.payload.exp * 1000 < cutoff) mandates.delete(k);
  }
  function chainOf(jti: string): MandateRec[] {
    const out: MandateRec[] = [];
    let cur = mandates.get(jti);
    while (cur) { out.unshift(cur); cur = cur.payload.parent ? mandates.get(cur.payload.parent) : undefined; }
    return out;
  }

  /** Incapacity switch: dormant until a medical board attests, or the principal misses check-ins. */
  function isDormant(m: MandateRec): boolean | undefined {
    const rule = m.payload.caveats.activation;
    if (!rule) return undefined;
    if (m.activation) return false;
    if (rule.inactivity_days) {
      const principal = chainOf(m.payload.jti)[0]!.payload.iss;
      const since = Math.max(lastSeen.get(principal) ?? 0, m.registeredAt);
      if (now().getTime() - since > rule.inactivity_days * 86400_000) return false;
    }
    return true;
  }

  const env = (): C.VerifyEnv => ({
    now: now(),
    resolveIssuerJwk: issuerJwk,
    issuerAccreditedFor: async (iss, vct) => !!registry.issuers.find((i) => i.id === iss && i.vcts.includes(vct)),
    impliedVct: async (iss) => { const i = registry.issuers.find((x) => x.id === iss && x.vct_implied); return i?.vcts.length === 1 ? i.vcts[0]! : null; },
    credentialActive: async (status, iss) => {
      // The local list holds only what this server issued; another issuer's index means nothing in it.
      if (!registry.issuers.some((i) => i.id === iss && i.simulated)) throw new C.ProtocolError('status.unsupported', `This verifier cannot read ${iss}'s status list`);
      const idx = (status as Partial<C.StatusRef>)?.status_list?.idx;
      if (typeof idx !== 'number') throw new C.ProtocolError('status.ref_invalid', 'Credential has no status_list reference');
      return C.getStatus(statusBits, idx) === 0;
    },
    requireStatus: true,
    mandateState: async (jti) => {
      const m = mandates.get(jti);
      if (!m) return { registered: false, revoked: false, uses: 0, maxUses: 0 };
      return { registered: true, revoked: m.revoked, revokedBy: m.revokedBy, uses: m.uses, maxUses: m.payload.caveats.max_uses, dormant: isDormant(m) };
    },
    agentRegistration: async (did) => {
      const a = registry.agents.find((x) => x.did === did && x.status === 'active');
      return a ? { registered: true, name: a.name, provider: a.provider } : { registered: false };
    },
  });

  // ---------------------------------------------------------------- OVSE sessions
  async function createSession(ovseId: string, purposeCode: string, claimSets: string[][], withPmjay: boolean, base: string, meta?: Record<string, string>) {
    const reg = ovses.find((o) => o.id === ovseId);
    const key = ovseKey[ovseId];
    if (!reg || !key) throw new C.ProtocolError('ovse.unknown');
    const id = C.randomId(9);
    const credentials = [C.claimsQuery('aadhaar', A, claimSets)];
    if (withPmjay) credentials.push(C.claimsQuery('pmjay', P, [['PmjayId', 'Scheme']]));
    const [en, hi] = PURPOSE_TEXT[purposeCode] ?? [C.purposeLabel(purposeCode), C.purposeLabel(purposeCode, 'hi')];
    const { jwt, request } = await C.createRequestObject({
      key: key.privateKey, kid: key.kid, clientId: reg.id, clientName: reg.name, category: reg.categories, state: reg.state,
      responseUri: `${base}/api/ovse/requests/${id}/response`, dcql: { credentials },
      purpose: { code: purposeCode, text_en: en, text_hi: hi, ...(PRESENCE_PURPOSES.has(purposeCode) ? { presence_required: true } : {}), ...(HIGH_ASSURANCE_PURPOSES.has(purposeCode) ? { min_assurance: 'high' as const } : {}) }, now: now(),
    });
    sessions.set(id, { id, ovse: ovseId, jwt, request, status: 'pending', createdAt: nowMs(), meta });
    return { id, request_uri: `${base}/api/ovse/requests/${id}/object`, link: `openid4vp://?client_id=${encodeURIComponent(reg.id)}&request_uri=${encodeURIComponent(`${base}/api/ovse/requests/${id}/object`)}` };
  }

  /**
   * Aadhaar App profile: the documented UIDAI cross-device flow. The desk shows https://maadhaar.com/openid?value=…;
   * one endpoint serves the request object (GET) and the callback (POST), both authenticated by the QR JWT.
   */
  async function createUidaiSession(ovseId: string, purposeCode: string, claims: string[], base: string) {
    const reg = ovses.find((o) => o.id === ovseId && o.status === 'active');
    const key = ovseKey[ovseId];
    if (!reg || !key) throw new C.ProtocolError('ovse.unknown');
    const allowed = reg.purposes[purposeCode]?.[A];
    if (!allowed) throw new C.ProtocolError('purpose.not_registered', `${reg.name} is not registered for ${purposeCode}`);
    C.presentationDefinitionFor(claims); // only Aadhaar claim names
    const outside = claims.filter((c) => !allowed.includes(c));
    if (outside.length) throw new C.ProtocolError('scope.claims', `Not registered to ask for: ${outside.join(', ')}`);
    const [en, hi] = PURPOSE_TEXT[purposeCode] ?? [C.purposeLabel(purposeCode), C.purposeLabel(purposeCode, 'hi')];
    const nonce = crypto.randomUUID(), state = crypto.randomUUID(), endpoint = `${base}/api/uidai/openid`;
    const { jwt, request } = await C.createRequestObject({
      key: key.privateKey, kid: key.kid, clientId: reg.id, clientName: reg.name, category: reg.categories, state: reg.state, responseUri: endpoint,
      dcql: { credentials: [C.claimsQuery(C.UIDAI_DESCRIPTOR_ID, A, [claims])] }, now: now(), ttlSeconds: UIDAI_SESSION_TTL_S, requestNonce: nonce, requestState: state,
      // A UIDAI token states no assurance level, so a purpose that needs `high` is refused rather than assumed.
      purpose: { code: purposeCode, text_en: en, text_hi: hi, ...(PRESENCE_PURPOSES.has(purposeCode) ? { presence_required: true } : {}), ...(HIGH_ASSURANCE_PURPOSES.has(purposeCode) ? { min_assurance: 'high' as const } : {}) },
    });
    const rsa = await uidaiKeys.get(reg.id);
    const qr = await C.createUidaiQr({ key: rsa.privateKey, kid: rsa.kid, clientId: reg.id, endpoint, nonce, state, now: now(), ttlSeconds: UIDAI_SESSION_TTL_S });
    const ro = await C.createUidaiRequestObject({ key: rsa.privateKey, kid: rsa.kid, qr: qr.claims, ac: uidaiAc, claims, callBack: endpoint, now: now(),
      clientName: reg.name, purpose: request.purpose });
    const id = C.randomId(9);
    sessions.set(id, { id, ovse: reg.id, jwt, request, status: 'pending', createdAt: nowMs(), meta: { mode: 'aadhaar-app' }, uidai: { qrJwt: qr.jwt, qr: qr.claims, requestJwt: ro.jwt } });
    uidaiTxns.set(state, id);
    return { id, link: qr.link, value: qr.value, expires_at: qr.claims.exp };
  }

  /** The Aadhaar App authenticates both calls with the QR JWT it scanned (Authorization: Bearer). */
  async function uidaiCaller(c: Context) {
    const m = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec((c.req.header('authorization') ?? '').trim());
    if (!m) throw new C.ProtocolError('uidai.unauthorized', 'Send the QR JWT as a Bearer token');
    const qr = await C.verifyUidaiQrJwt(m[1]!, async (id) => (ovses.some((o) => o.id === id && o.status === 'active') ? uidaiKeys.known(id)?.publicJwk ?? null : null), now());
    const sid = uidaiTxns.get(qr.state);
    const s = sid ? sessions.get(sid) : undefined;
    if (!s?.uidai || s.uidai.qrJwt !== m[1] || s.ovse !== qr.client_id) throw new C.ProtocolError('session.unknown', 'No request matches this QR');
    return { qr, s };
  }

  /** Shared policy execution for the resident navigator and the existing delegated agent. */
  async function createServiceSession(policy: C.ServicePolicy, base: string, meta: Record<string, string> = {}, scenario: C.SimulatedScenario = 'confirm') {
    const digest = await C.servicePolicyDigest(policy);
    const reg = ovses.find((o) => o.id === policy.verifierId && o.status === 'active');
    const key = ovseKey[policy.verifierId];
    if (!reg || !key || reg.retention_days !== policy.retentionDays || policy.requirements.some((r) =>
      !r.claims.every((claim) => reg.purposes[policy.purposeCode]?.[r.vct]?.includes(claim)))) {
      throw new C.ProtocolError('service.unavailable', 'This service policy is not supported by the current trust registry.');
    }
    const id = C.randomId(9);
    const requestUri = `${base}/api/ovse/requests/${id}/object`;
    const service = { id: policy.id, policy_version: policy.version, policy_digest: digest };
    const { jwt, request } = await C.createRequestObject({
      key: key.privateKey, kid: key.kid, clientId: reg.id, clientName: reg.name, category: reg.categories, state: reg.state,
      responseUri: `${base}/api/ovse/requests/${id}/response`,
      dcql: { credentials: policy.requirements.map((r) => C.claimsQuery(r.queryId, r.vct, [r.claims])) },
      purpose: { code: policy.purposeCode, text_en: policy.description.en, text_hi: policy.description.hi,
        min_assurance: policy.minAssurance, ...(policy.presenceRequired ? { presence_required: true } : {}), service },
      now: now(),
    });
    sessions.set(id, { id, ovse: reg.id, jwt, request, status: 'pending', createdAt: now().getTime(), scenario, meta: {
      ...meta, service_id: policy.id, policy_version: policy.version, policy_digest: digest, mode: 'demo-service-verification',
    } });
    return { id, request_uri: requestUri, policy_digest: digest,
      link: `openid4vp://?client_id=${encodeURIComponent(reg.id)}&request_uri=${encodeURIComponent(requestUri)}` };
  }

  async function handleResponse(sid: string, vp: C.VpToken, state: string) {
    const s = sessions.get(sid);
    if (!s) throw new C.ProtocolError('session.unknown');
    if (s.status !== 'pending') throw new C.ProtocolError('session.used', 'This request was already answered');
    if (s.request.exp * 1000 < now().getTime()) throw new C.ProtocolError('session.expired');
    // Checked before the session is claimed, so a response meant for another request cannot burn this one.
    if (state !== s.request.state) throw new C.ProtocolError('session.state_mismatch', 'state does not match this request');
    const reg = ovses.find((o) => o.id === s.ovse)!;
    s.status = 'processing'; // claimed synchronously: a concurrent response for the same nonce is refused above
    let result: C.VerificationResult;
    // The Aadhaar App adds companion claims and may not bind its token to a key; see VerifyEnv.
    // The Aadhaar App mints a token per share: one issued within the session's lifetime stands in for a status check.
    const venv = s.uidai ? { ...env(), discardUnrequested: true, allowBearer: uidaiAllowBearer, freshInsteadOfStatus: { maxAgeMs: UIDAI_SESSION_TTL_S * 1000, issuedAt: C.uidaiIssuedAt } } : env();
    try { result = await C.verifyPresentation(vp, s.request, { id: reg.id, categories: reg.categories, state: reg.state }, venv); }
    catch (e) { s.status = 'pending'; throw e; } // a crash in verification must not leave the request stuck in 'processing'
    // Service planning is a local preview. Only verified issuer claims can satisfy a service policy.
    // Keep this before consumption and receipts: an unmet predicate must never spend a mandate use.
    if (result.ok && s.request.purpose.service) {
      const service = s.request.purpose.service;
      const policy = C.getServicePolicy(service.id);
      const matches = service.policy_version === policy.version && service.policy_digest === await C.servicePolicyDigest(policy);
      const ageRequired = policy.requirements.some((r) => r.vct === A && r.claims.includes('AgeAbove75'));
      const ageMet = !ageRequired || result.credentials.find((r) => r.vct === A)?.disclosed.AgeAbove75 === true;
      result.checks.push({ id: 'service_policy', ok: matches, detail: `${policy.id} · ${policy.version}` });
      if (ageRequired) result.checks.push({ id: 'service_age_predicate', ok: ageMet, detail: 'Demo route requires the issuer-signed AgeAbove75 predicate to be true' });
      if (!matches || !ageMet) {
        result.ok = false;
        result.error = !matches
          ? { code: 'service.policy_changed', message: 'The service policy changed. Review a fresh request.' }
          : { code: 'service.predicate_not_met', message: 'This demo route requires AgeAbove75=true. This is not a determination of real scheme eligibility.' };
      }
    }
    if (result.ok && result.actor.kind === 'delegate') {
      // Atomic consume on every link: rejects replays and exhausted mandates (double-spend prevention).
      const links = result.actor.chain.map((l) => mandates.get(l.jti)!);
      const bad = links.find((m) => m.consumed.has(result.presentationDigest) || m.uses >= m.payload.caveats.max_uses || m.revoked);
      if (bad) {
        result.ok = false;
        result.error = { code: 'status.consume_failed', message: 'Mandate already used up or replayed' };
        result.checks.push({ id: 'status.consume_failed', ok: false });
      } else {
        for (const m of links) { m.uses += 1; m.consumed.add(result.presentationDigest); await log('mandate.used', m.payload.jti); }
        pulse.mandate_uses += 1; // one delegated use, however many links its chain has
        result.checks.push({ id: 'use_consumed', ok: true, detail: links.map((m) => `${m.payload.label}: ${m.uses}/${m.payload.caveats.max_uses}`).join('; ') });
      }
    }
    s.result = result;
    // A failed attempt (possibly an attacker posting junk to a public request_uri) must not burn the session.
    s.status = result.ok ? 'verified' : 'pending';
    if (!result.ok) { pulse.presentations_refused += 1; return { ...s, status: 'rejected' as const }; }

    // A bearer presentation has no holder key: its reference is one-off, never a linkable pseudonym.
    const principalRef = await C.sha256b64u(result.principalKeyThumbprint ? `${result.principalKeyThumbprint}|${reg.id}` : `bearer|${result.presentationDigest}|${reg.id}`);
    const { jwt: receipt } = await C.createReceipt({
      iss: reg.id, verifier_name: reg.name, purpose: s.request.purpose,
      data: result.credentials.map((c) => ({ vct: c.vct, claims: Object.keys(c.disclosed) })),
      actor: result.actor.kind === 'self' ? { kind: 'self' } : { kind: 'delegate', chain: result.actor.chain.map((l) => l.jti), delegates: result.actor.chain.map((l) => ({ name: l.delegate.name, kind: l.delegate.kind })) },
      principal_ref: principalRef, retentionDays: reg.retention_days, grievance: reg.grievance, presentation_digest: result.presentationDigest,
      outcome: s.meta,
    }, ovseKey[reg.id]!.privateKey, now());
    s.receipt = receipt;
    pulse.presentations_verified += 1; // counted once the receipt exists, so a failed request never counts
    if (result.actor.kind === 'delegate') {
      const principal = result.actor.chain[0]!.from;
      const parties = new Set([principal, ...result.actor.chain.map((l) => l.from)]);
      for (const did of parties) notify(did, 'mandate.used', { receipt, verifier: reg.name, verifier_hi: reg.name_hi, delegate: result.actor.final.name, delegateKind: result.actor.final.kind, outcome: s.meta ?? {} });
    }
    if (reg.id === 'ovse:nha-enrolment') {
      const d = result.credentials[0]!.disclosed;
      if (d.AgeAbove75 === true || (typeof d.Dob === 'string' && C.ageOn(d.Dob, now()) >= 70)) {
        const code = C.randomId(12);
        offers.set(code, { code, issuer: 'nha', claims: {
          BeneficiaryName: d.ResidentName, PmjayId: `PMJAY-RJ-${C.randomId(4).toUpperCase().replace(/[^A-Z0-9]/g, '7')}`,
          Scheme: 'AB PM-JAY — Ayushman Vay Vandana (70+)', Coverage: '₹5,00,000 per year (senior top-up)', ValidUntil: '2027-12-31', SchemeState: 'RJ',
        } });
        s.offer = code;
      }
    }
    // Only now, after verification, policy checks, mandate consumption and the receipt, is the service
    // asked to act. Its answer is recorded separately: a verified presentation is not a completed service.
    if (s.request.purpose.service) await submitToService(s);
    return s;
  }

  async function submitToService(s: Session) {
    const service = s.request.purpose.service!;
    try {
      const record = await serviceAdapter.submit({
        idempotencyKey: s.id, requestRef: s.id, serviceId: service.id, policyVersion: service.policy_version, policyDigest: service.policy_digest,
        verifiedAt: now(), details: Object.fromEntries(Object.entries(s.meta ?? {}).filter(([k]) => k === 'booking' || k === 'booked_by')),
      });
      s.action = record.reference;
    } catch {
      s.actionError = 'service.adapter_unavailable'; // verification stands; the action is simply not confirmed
    }
  }

  /** Evidence and outcome for one service journey: references, check names and states only — no claim values, no tokens. */
  async function journeyView(rid: string) {
    const s = sessions.get(rid);
    if (!s || !s.request.purpose.service) throw new C.ProtocolError('journey.unknown', 'This service request is not held by the server (it may have expired).');
    const service = s.request.purpose.service;
    let current: { version: string; digest: string } | null = null;
    try { const p = C.getServicePolicy(service.id); current = { version: p.version, digest: await C.servicePolicyDigest(p) }; } catch { /* withdrawn policy */ }
    const reg = ovses.find((o) => o.id === s.ovse);
    const action = s.action ? await serviceAdapter.status(s.action) : null;
    const receipt = s.receipt ? C.peekReceipt(s.receipt) : null;
    const r = s.result;
    const verification = { status: s.status === 'verified' ? 'verified' as const : r && !r.ok ? 'rejected' as const : 'pending' as const,
      errorCode: r && !r.ok ? r.error?.code : undefined, checks: (r?.checks ?? []).map((c) => ({ id: c.id, ok: c.ok })) };
    const facts: C.JourneyFacts = {
      request: { ref: s.id, serviceId: service.id, policyVersion: service.policy_version, policyDigest: service.policy_digest, currentPolicyDigest: current?.digest ?? 'withdrawn' },
      verification,
      consent: receipt ? { receiptJti: receipt.jti, actor: { kind: receipt.actor.kind, delegates: receipt.actor.delegates } } : undefined,
      action,
    };
    return {
      request_ref: s.id,
      service: { id: service.id, policy_version: service.policy_version, policy_digest: service.policy_digest },
      current_policy: current,
      verifier: reg ? { id: reg.id, name: reg.name, name_hi: reg.name_hi } : { id: s.ovse },
      verification,
      consent: receipt ? {
        receipt_jti: receipt.jti, receipt_sha256: await C.sha256b64u(s.receipt!),
        actor: { kind: receipt.actor.kind, delegates: receipt.actor.delegates ?? [] },
        disclosed: receipt.data.map((d) => ({ vct: d.vct, claims: d.claims })), retention_days: receipt.retention.days,
      } : null,
      action, action_error: s.actionError ?? null,
      journey: C.deriveJourney(facts),
    };
  }

  const seenAuth = new BoundedMap<string, true>({ max: LIMITS.didAuthReplay.max, ttlMs: 10 * MIN, now: nowMs });
  /** DID-auth with replay protection: each token (jti) is accepted once within its (at most 5-minute) life. */
  async function didAuth(token: string, aud: string) {
    let did: string;
    try { did = await C.verifyDidAuth(token, aud, now()); }
    catch (e) {
      // Any failure to authenticate (bad key type, alg, encoding) is a 401 under one namespace, whatever layer raised it.
      const code = (e as C.ProtocolError).code;
      throw code?.startsWith('didauth.') ? e : new C.ProtocolError('didauth.invalid', (e as Error).message);
    }
    const { jti, exp } = C.peekJwt<{ jti: string; exp: number }>(token, 'didauth').payload; // both checked by verifyDidAuth
    const key = `${did}|${jti}`;
    if (seenAuth.has(key)) throw new C.ProtocolError('didauth.replayed', 'This sign-in token was already used');
    // Remember the token until it can no longer pass verification (exp plus the verifier's clock tolerance).
    // When the replay cache is full of live tokens, refuse rather than forget one: forgetting would allow a replay.
    seenAuth.sweep();
    if (seenAuth.size >= LIMITS.didAuthReplay.max) throw new C.ProtocolError('rate.limited', 'Too many sign-ins right now; try again in a minute');
    seenAuth.set(key, true, Math.max(1000, exp * 1000 + 61_000 - nowMs()));
    return did;
  }
  /** Public views never carry raw Aadhaar data: photos dropped, text masked, age-band booleans kept. */
  const redact = (r?: C.VerificationResult) => r && ({ ...r, credentials: r.credentials.map((cr) => ({ ...cr, disclosed: Object.fromEntries(Object.entries(cr.disclosed).map(([k, v]) =>
    [k, typeof v === 'boolean' ? v : k === 'ResidentImage' ? '[photo received]' : String(v).replace(/(\p{L})[\p{L}\p{M}]*/gu, '$1•••').replace(/\d(?=\d{2})/g, '•')])) })) });

  // ---------------------------------------------------------------- HTTP
  const app = new Hono<{ Bindings: { incoming?: { socket?: { remoteAddress?: string } } } }>();
  // Hardening: security headers, body cap, per-client rate limits (stricter on authority and recovery actions).
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    c.header('Permissions-Policy', 'geolocation=(), microphone=(self), camera=(self), payment=(), usb=(), interest-cohort=()');
    c.header('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
    c.header('Cross-Origin-Resource-Policy', 'same-origin');
    c.header('X-Permitted-Cross-Domain-Policies', 'none');
    c.header('Origin-Agent-Cluster', '?1');
    if (policy.publicOrigin?.startsWith('https:')) c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    // API answers carry personal data and one-time codes: never cache them (the status list sets its own policy).
    if (c.req.path.startsWith('/api/') && !c.res.headers.has('cache-control')) c.header('Cache-Control', 'no-store');
  });
  const limiter = new RateLimiter();
  const limit = (scope: string, max: number, methods?: string[]) => async (c: Context, next: Next) => {
    if (opts.rateLimit === false || (methods && !methods.includes(c.req.method))) return next();
    // Behind N reverse proxies set TRUST_PROXY=N: the client is N hops from the right of X-Forwarded-For.
    const socket = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
    const ip = clientAddress(c.req.header('x-forwarded-for'), socket ?? 'local', trustProxy);
    const wait = limiter.hit(`${scope}|${ip}`, max);
    if (wait) { c.header('Retry-After', String(wait)); return c.json({ error: 'rate.limited', message: 'Too many requests; try again in a minute' }, 429); }
    return next();
  };
  app.use('/api/*', bodyLimit({ maxSize: 256 * 1024, onError: (c) => {
    // The rest of the oversized body is still unread on the socket: close it, or the client's next keep-alive request fails.
    c.header('Connection', 'close');
    return c.json({ error: 'body.too_large', message: 'Request body over 256 KiB' }, 413);
  } }));
  // CSRF hardening: every API POST must declare a JSON body. Browsers cannot send application/json cross-site
  // without a CORS preflight (which this server never grants), so forms and text/plain beacons are refused here.
  // Browsers also say where a request comes from (Sec-Fetch-Site, Origin): anything but this origin is refused.
  // One exception to the JSON rule: the OID4VP direct_post endpoint, where OpenID4VP 1.0 (§8.2) has wallets POST the
  // Authorization Response form-encoded. That response authenticates itself (single-use nonce, holder key binding,
  // state). Native wallet apps send no Origin or Sec-Fetch-Site, so the cross-site check above still admits them.
  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'POST') return next();
    const site = c.req.header('sec-fetch-site');
    const origin = c.req.header('origin');
    if ((site && site !== 'same-origin' && site !== 'none') || (origin && origin !== 'null' && !policy.sameOrigin(origin, c.req.url)) || origin === 'null') {
      return c.json({ error: 'request.cross_site', message: 'Cross-site requests are not accepted' }, 403);
    }
    const ct = contentType(c);
    if (ct === 'application/x-www-form-urlencoded' && DIRECT_POST_PATH.test(c.req.path)) return next();
    if (ct !== 'application/json') return c.json({ error: 'request.content_type', message: 'Send the body as application/json' }, 415);
    return next();
  });
  app.use('/api/*', limit('all', 1200));
  for (const p of ['/api/recovery', '/api/recovery/*', '/api/issuers/uidai/*', '/api/demo/*', '/api/ovse/*/reader-cert', '/api/ovse/ovse:jhunjhunu-medical-board/attest']) app.use(p, limit('sensitive', 60));
  // Endpoints that make the server keep something (a session, a drop, a log entry, an ask): a tighter budget.
  for (const p of ['/api/ovse/*/requests', '/api/ovse/*/uidai-requests', '/api/uidai/openid', '/api/services/*/requests', '/api/scam/request', '/api/relay/drops', '/api/status/mandates', '/api/status/mandates/*', '/api/asks', '/api/asks/*', '/api/agent/*']) app.use(p, limit('create', 240, ['POST']));
  /** Simulator-only authority actions (civil registry, medical board, reader certs) are off when PRATINIDHI_DEMO=0. */
  const demoOnly = () => { if (!demo) throw new C.ProtocolError('demo.disabled', 'Simulated authority endpoint disabled (PRATINIDHI_DEMO=0)'); };
  /** Origin for every URL the server signs: PUBLIC_ORIGIN, or the request's Host after the allowlist check. */
  const base = (c: Context) => policy.base(c.req.url);
  // One error shape for every failure: { error: <dotted.code>, message, fields? }, with an HTTP status derived from the code.
  app.onError((e, c) => {
    if (e instanceof z.ZodError) {
      const fields = [...new Set(e.issues.map((i) => i.path.map(String).join('.') || '(body)'))].slice(0, 10);
      return c.json({ error: 'request.invalid', message: `Invalid request body: ${fields.join(', ')}`, fields }, 400);
    }
    const code = (e as C.ProtocolError).code;
    if (!code) {
      // Unexpected exception: log it, but never leak internals (stack, file paths, library messages) to the client.
      console.error('[pratinidhi] unhandled', c.req.method, c.req.path, e);
      return c.json({ error: 'server.error', message: 'Internal error' }, 500);
    }
    return c.json({ error: code, message: e.message }, statusFor(code));
  });
  /** Parses a JSON body (content type already enforced above): malformed JSON → 400 request.malformed_json, schema miss → 400 request.invalid. */
  const body = async <T>(c: Context, schema: z.ZodType<T>) => {
    let raw: unknown;
    try { raw = JSON.parse(await c.req.text()); } catch { throw new C.ProtocolError('request.malformed_json', 'Request body is not valid JSON'); }
    return schema.parse(raw);
  };

  app.get('/api/health', (c) => c.json({ ok: true }));
  app.get('/api/registry', (c) => c.json(registryFor(base(c))));
  app.get('/api/residents', (c) => c.json(RESIDENTS.map((r) => ({ id: r.id, name: r.ResidentName, name_local: r.LocalResidentName, uid: r.demoUid }))));

  // OID4VCI pre-authorised code flow (simulated face authentication precedes the offer).
  app.post('/api/issuers/uidai/offer', async (c) => {
    const { residentId } = await body(c, z.object({ residentId: z.string().max(40), faceAuth: z.literal(true) }));
    const r = RESIDENTS.find((x) => x.id === residentId);
    if (!r) throw new C.ProtocolError('issuer.resident_unknown', 'Unknown demo resident');
    const code = C.randomId(12);
    offers.set(code, { code, issuer: 'uidai', claims: r.claims(now()), residentId: r.id, assurance: 'high', evidence: { type: 'face_auth', simulated: true } });
    return c.json({ credential_issuer: C.SIM_ISSUERS.UIDAI, grants: { 'urn:ietf:params:oauth:grant-type:pre-authorized_code': { 'pre-authorized_code': code } } });
  });
  // Secure QR bridge: a resident scans the UIDAI-signed QR on their own e-Aadhaar / PVC card. The wallet verifies it
  // on-device first; the issuer re-verifies against pinned anchors and checks the mobile number typed in against the
  // QR's mobile hash (five wrong numbers lock that QR). That hash is no secret: anyone holding a photocopy can
  // brute-force the 10-digit number offline in seconds. So the issuer then sends a one-time code to that number,
  // and only the person holding that SIM gets the credential.
  app.get('/api/issuers/uidai/secure-qr/anchors', (c) => c.json({ anchors: secureQr.anchors }));
  app.post('/api/issuers/uidai/secure-qr/otp', async (c) => {
    const { qr, mobile } = await body(c, z.object({ qr: z.string().max(8000), mobile: z.string().max(20) }));
    const d = await C.verifySecureQr(qr, secureQr.anchors);
    const ref = d.fields.referenceid ?? '';
    if ((qrFails.get(ref) ?? 0) >= LIMITS.qrLockouts.failures) throw new C.ProtocolError('secureqr.locked', 'Too many wrong mobile numbers for this QR');
    if (!(await C.secureQrMatchesMobile(d, mobile))) {
      qrFails.set(ref, (qrFails.get(ref) ?? 0) + 1);
      throw new C.ProtocolError('secureqr.mobile_mismatch', 'Mobile number does not match the one registered with this Aadhaar');
    }
    qrFails.delete(ref);
    // At most three codes per QR per 15 minutes: limits SMS cost and the guesses an attacker gets (3 × 3 per window).
    const sent = qrSends.get(ref) ?? 0;
    if (sent >= LIMITS.qrOtp.sendsPerWindow) throw new C.ProtocolError('secureqr.otp_throttled', 'Several codes were already sent for this QR; wait 15 minutes');
    if (!opts.sms && !demo) throw new C.ProtocolError('secureqr.otp_unavailable', 'No SMS gateway is configured, so the mobile number cannot be confirmed');
    qrSends.set(ref, sent + 1, sent ? (qrSends.expiresAt(ref) ?? nowMs() + LIMITS.qrOtp.windowMs) - nowMs() : undefined);
    const id = C.randomId(16);
    const code = sixDigitCode();
    const hash = C.toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', C.utf8(ref)))).slice(0, 16);
    const digits = mobile.replace(/\D/g, '');
    qrChallenges.set(id, {
      id, ref, mac: await otpMac(id, code), attempts: 0, mobile: maskMobile(digits), claims: claimsFromSecureQr(d, now()), residentId: `sqr:${hash}`,
      evidence: { type: 'aadhaar_secure_qr', signer: d.signer.name, simulated: d.signer.simulated, qr_generated_at: d.generatedAt, holder_check: 'registered_mobile_otp' },
    });
    const text = `${code} is your code to add your Aadhaar card to Pratinidhi. It expires in 5 minutes. Never share it with anyone.`;
    if (opts.sms) await opts.sms(digits, text);
    return c.json({ challenge: id, sent_to: maskMobile(digits), expires_in: LIMITS.qrOtp.ttlMs / 1000, ...(opts.sms ? {} : { simulated_sms: { to: maskMobile(digits), text, code } }) });
  });
  app.post('/api/issuers/uidai/secure-qr/offer', async (c) => {
    const { challenge, code } = await body(c, z.object({ challenge: z.string().max(40), code: z.string().max(12) }));
    const ch = qrChallenges.get(challenge);
    if (!ch) throw new C.ProtocolError('secureqr.otp_expired', 'This code has expired; ask for a new one');
    ch.attempts += 1;
    if (ch.attempts > LIMITS.qrOtp.attempts) { qrChallenges.delete(challenge); throw new C.ProtocolError('secureqr.otp_locked', 'Too many wrong codes; ask for a new one'); }
    if (!sameBytes(await otpMac(challenge, code.trim()), ch.mac)) {
      const left = LIMITS.qrOtp.attempts - ch.attempts;
      if (!left) qrChallenges.delete(challenge);
      throw new C.ProtocolError('secureqr.otp_mismatch', left ? `Wrong code; ${left} ${left === 1 ? 'try' : 'tries'} left` : 'Wrong code; ask for a new one');
    }
    qrChallenges.delete(challenge);
    const offerCode = C.randomId(12);
    offers.set(offerCode, { code: offerCode, issuer: 'uidai', claims: ch.claims, residentId: ch.residentId, assurance: 'substantial', evidence: ch.evidence });
    return c.json({ credential_issuer: C.SIM_ISSUERS.UIDAI, grants: { 'urn:ietf:params:oauth:grant-type:pre-authorized_code': { 'pre-authorized_code': offerCode } } });
  });
  /** Simulator only: a demo resident's Secure QR, signed by the labelled demo signer. */
  app.get('/api/demo/secure-qr/:residentId', async (c) => {
    demoOnly();
    const r = RESIDENTS.find((x) => x.id === c.req.param('residentId'));
    if (!r || !secureQr.demoKey) throw new C.ProtocolError('issuer.resident_unknown', 'Unknown demo resident');
    const ts = now().toISOString().replace(/\D/g, '').slice(0, 17);
    const [y, m, d] = r.dob.split('-');
    const photo = Uint8Array.from(atob(r.photo.split(',')[1]!), (ch) => ch.charCodeAt(0));
    const qr = await C.encodeSecureQr({
      privateKey: secureQr.demoKey, mobile: r.mobile, photo,
      fields: { referenceid: r.demoUid.slice(-4) + ts, name: r.ResidentName, dob: `${d}-${m}-${y}`, gender: r.gender, careof: '', district: r.address.District,
        landmark: '', house: r.address.House, location: r.address.Street, pincode: r.address.Pincode, postoffice: r.address.Vtc, state: r.address.State,
        street: r.address.Street, subdistrict: r.address.District, vtc: r.address.Vtc },
    });
    return c.json({ qr, mobile: r.mobile, signer: 'Demo Secure QR signer (simulated UIDAI)' });
  });
  app.post('/api/issuers/token', async (c) => {
    const { code } = await body(c, z.object({ code: z.string().max(64) }));
    const o = offers.get(code);
    if (!o || o.used) throw new C.ProtocolError('issuer.code_invalid', 'Offer code invalid or already used');
    offers.delete(code); // single use: an offer code buys exactly one access token
    o.used = true; o.token = C.randomId(24); o.nonce = C.randomId(12);
    tokens.set(o.token, o);
    return c.json({ access_token: o.token, token_type: 'Bearer', expires_in: 300, c_nonce: o.nonce, credential_issuer: o.issuer === 'uidai' ? C.SIM_ISSUERS.UIDAI : C.SIM_ISSUERS.NHA });
  });
  app.post('/api/issuers/credential', async (c) => {
    const token = (c.req.header('authorization') ?? '').replace(/^Bearer /, '');
    const o = tokens.get(token);
    if (!o) throw new C.ProtocolError('issuer.token_invalid');
    tokens.delete(token);
    // Batch issuance (OID4VCI `proofs`): one copy per holder key, each with its own id, status index and salts,
    // so the wallet can show a different copy to every verifier (unlinkable, like stealth addresses).
    const { proofs } = await body(c, z.object({ proofs: z.object({ jwt: z.array(z.string().max(4000)).min(1).max(6) }) }));
    // Every copy takes a random slot in the status list. Fail closed well before it is full: a full list would make the
    // random slot search spin forever (a production issuer rolls over to a new list URI instead).
    if (issued.size + proofs.jwt.length > C.STATUS_LIST_SIZE * LIMITS.statusListFill) throw new C.ProtocolError('issuer.capacity', 'The issuer cannot take more credentials on this status list');
    const iss = o.issuer === 'uidai' ? C.SIM_ISSUERS.UIDAI : C.SIM_ISSUERS.NHA;
    const k = o.issuer === 'uidai' ? keys.uidai : keys.nha;
    const holderKeys: C.JWK[] = [];
    for (const p of proofs.jwt) {
      const jwk = await C.verifyIssuanceProof(p, iss, o.nonce!, now());
      const tp = await C.thumbprint(jwk);
      if (await Promise.all(holderKeys.map(C.thumbprint)).then((t) => t.includes(tp))) throw new C.ProtocolError('issuer.duplicate_key', 'Each copy needs its own key');
      holderKeys.push(jwk);
    }
    // A recovery offer is bound to the new device key the guardians approved: the primary copy must use it.
    if (o.bindTp && (await C.thumbprint(holderKeys[0]!)) !== o.bindTp) throw new C.ProtocolError('issuer.key_not_approved', 'This offer is bound to the key your guardians approved');
    const credentials = [];
    for (const holderJwk of holderKeys) {
      let idx: number;
      do idx = crypto.getRandomValues(new Uint32Array(1))[0]! % C.STATUS_LIST_SIZE; while (issued.has(idx));
      issued.set(idx, { active: true, residentId: o.residentId, holderTp: await C.thumbprint(holderJwk) });
      const { token: credential } = await C.issueSdJwt({
        key: k.privateKey, kid: k.kid,
        payload: { iss, vct: o.issuer === 'uidai' ? A : P, id: `urn:uuid:${crypto.randomUUID()}`, cnf: { jwk: holderJwk }, status: { status_list: { idx, uri: `${base(c)}/api/issuers/status` } }, ...(o.evidence ? { evidence: [o.evidence] } : {}), ...(o.issuer === 'uidai' ? { assurance: o.assurance ?? 'high' } : {}) },
        sdClaims: o.claims, now: now(), ttlSeconds: 365 * 86400,
      });
      credentials.push({ credential });
    }
    pulse.credentials_issued += credentials.length;
    return c.json({ credentials });
  });

  // Service navigator. The client sends only an id and the reviewed policy fingerprint, never its
  // wallet inventory or a proposed claim list. The server derives the entire signed request.
  app.get('/api/services', async (c) => c.json({
    demo: true,
    enabled: demo,
    policies: await Promise.all(C.DEMO_SERVICE_POLICIES.map(async (policy) => ({ ...policy, digest: await C.servicePolicyDigest(policy) }))),
  }));
  app.post('/api/services/:id/requests', async (c) => {
    const reviewed = await body(c, z.object({ policyVersion: z.string().min(1).max(40), policyDigest: z.string().length(43), simulate: z.enum(C.SIMULATED_SCENARIOS as [C.SimulatedScenario, ...C.SimulatedScenario[]]).optional() }).strict());
    demoOnly();
    const policy = C.getServicePolicy(c.req.param('id'));
    const digest = await C.servicePolicyDigest(policy);
    if (reviewed.policyVersion !== policy.version || reviewed.policyDigest !== digest) {
      throw new C.ProtocolError('service.policy_changed', 'This service policy changed. Reload and review it before continuing.');
    }
    return c.json(await createServiceSession(policy, base(c), {}, reviewed.simulate));
  });
  app.get('/api/services/journeys/:rid', async (c) => c.json(await journeyView(c.req.param('rid'))));

  // OVSE verifier backends
  app.post('/api/ovse/:id/requests', async (c) => {
    const b = await body(c, z.object({ purpose: z.string().max(60), claimSets: z.array(z.array(z.string().max(40)).max(12)).min(1).max(4), withPmjay: z.boolean().optional() }));
    return c.json(await createSession(c.req.param('id'), b.purpose, b.claimSets, !!b.withPmjay, base(c)));
  });
  // Aadhaar App profile (UIDAI OpenID4VP cross-device flow)
  app.post('/api/ovse/:id/uidai-requests', async (c) => {
    const b = await body(c, z.object({ purpose: z.string().max(60), claims: z.array(z.string().max(40)).min(1).max(12) }));
    return c.json(await createUidaiSession(c.req.param('id'), b.purpose, b.claims, base(c)));
  });
  app.get('/api/uidai/openid', async (c) => {
    const { s } = await uidaiCaller(c);
    // UIDAI documents "a JSON object containing a signed JWT"; RFC 9101 clients may ask for the bare JWT.
    if ((c.req.header('accept') ?? '').includes('application/oauth-authz-req+jwt')) return c.body(s.uidai!.requestJwt, 200, { 'content-type': 'application/oauth-authz-req+jwt' });
    return c.json({ request: s.uidai!.requestJwt });
  });
  app.post('/api/uidai/openid', async (c) => {
    let txn = '';
    try {
      const { qr, s } = await uidaiCaller(c);
      const b = await body(c, z.object({ txn: z.string().max(200), token: z.string().max(200_000) }));
      txn = b.txn;
      if (b.txn !== qr.state) throw new C.ProtocolError('uidai.txn_mismatch', 'txn does not match the scanned QR');
      const done = await handleResponse(s.id, { [C.UIDAI_DESCRIPTOR_ID]: [C.normalizeUidaiToken(b.token)] }, b.txn);
      const ok = done.status === 'verified';
      // UIDAI's documented answer is {txn, responseCode, responseMsg}; the rest is for Pratinidhi's own wallet. A processed
      // but rejected credential is HTTP 200 with a failure responseCode, as the OpenID4VP endpoint answers status 'rejected'.
      return c.json({ txn, responseCode: ok ? '200' : C.uidaiResponseCode(done.result?.error?.code), responseMsg: ok ? 'Success' : done.result?.error?.message ?? 'Rejected',
        status: done.status, result: done.result, receipt: done.receipt });
    } catch (e) {
      const code = e instanceof z.ZodError ? 'request.invalid' : (e as C.ProtocolError).code;
      if (!code) throw e;
      const message = e instanceof z.ZodError ? 'Body must be {txn, token}' : (e as Error).message;
      return c.json({ txn, responseCode: C.uidaiResponseCode(code), responseMsg: message, error: code, message }, statusFor(code));
    }
  });
  app.get('/api/ovse/requests/:rid/object', (c) => {
    const s = sessions.get(c.req.param('rid'));
    if (!s) return c.json({ error: 'session.unknown', message: 'Not found' }, 404);
    return c.body(s.jwt, 200, { 'content-type': 'application/oauth-authz-req+jwt' });
  });
  app.post('/api/ovse/requests/:rid/response', async (c) => {
    // OID4VP 1.0 Authorization Response: form-encoded (the standard: vp_token is a JSON string) or, for older
    // clients, a JSON body. state is required because every request object carries one (RFC 6749 §4.1.2).
    const schema = z.object({ vp_token: z.record(z.string().max(64), z.array(z.string().max(200_000)).max(1)).refine((v) => Object.keys(v).length <= 8, 'Too many credentials'), state: z.string().max(200) });
    let b: z.infer<typeof schema>;
    if (contentType(c) === 'application/x-www-form-urlencoded') {
      const f = new URLSearchParams(await c.req.text());
      const dup = ['vp_token', 'state'].filter((k) => f.getAll(k).length > 1);
      if (dup.length) throw new C.ProtocolError('request.invalid', `Repeated parameter: ${dup.join(', ')}`);
      const raw = f.get('vp_token');
      let vp: unknown;
      try { vp = raw === null ? undefined : JSON.parse(raw); } catch { throw new C.ProtocolError('request.malformed_json', 'vp_token is not valid JSON'); }
      b = schema.parse({ vp_token: vp, state: f.get('state') ?? undefined });
    } else b = await body(c, schema);
    const s = await handleResponse(c.req.param('rid'), b.vp_token, b.state);
    return c.json({ status: s.status, result: s.result, receipt: s.receipt, offer: s.offer, ...(s.request.purpose.service ? { journey_ref: s.id } : {}) });
  });
  app.get('/api/ovse/requests/:rid', (c) => {
    const s = sessions.get(c.req.param('rid'));
    return s ? c.json({ id: s.id, ovse: s.ovse, status: s.status, result: redact(s.result), receipt: s.receipt, request: s.request, meta: s.meta }) : c.json({ error: 'session.unknown', message: 'Not found' }, 404);
  });
  app.get('/api/ovse/:id/sessions', (c) => c.json([...sessions.values()].filter((s) => s.ovse === c.req.param('id')).sort((a, b) => b.createdAt - a.createdAt).slice(0, 30)
    .map((s) => ({ id: s.id, status: s.status, result: redact(s.result), receipt: s.receipt, purpose: s.request.purpose, meta: s.meta, createdAt: s.createdAt }))));

  // A fraudulent "KYC update" request — self-signed, unregistered, threatening, over-asking.
  app.post('/api/scam/request', async (c) => {
    const id = C.randomId(9);
    const { jwt, request } = await C.createRequestObject({
      key: keys.scam.privateKey, embedJwk: keys.scam.publicJwk, clientId: 'aadhaar-kyc-update-kendra.in', clientName: 'Aadhaar KYC Update Kendra',
      responseUri: `${base(c)}/api/ovse/requests/${id}/response`,
      dcql: { credentials: [C.claimsQuery('aadhaar', A, [['ResidentName', 'Dob', 'Address', 'MaskedUID', 'ResidentImage']])] },
      purpose: { code: 'kyc.update', text_en: 'URGENT: Your Aadhaar will be suspended within 24 hours. Verify immediately to avoid police action.', text_hi: 'तुरंत: 24 घंटे में आपका आधार निलंबित हो जाएगा। पुलिस कार्रवाई से बचने के लिए अभी सत्यापित करें।' },
      now: now(),
    });
    sessions.set(id, { id, ovse: 'scam', jwt, request, status: 'pending', createdAt: nowMs() });
    return c.json({ id, request_uri: `${base(c)}/api/ovse/requests/${id}/object` });
  });

  // Mandate status registry + transparency log
  app.post('/api/status/mandates', async (c) => {
    const { jwt } = await body(c, z.object({ jwt: z.string().max(20000) }));
    const payload = await C.verifyMandateJwt(jwt, now());
    if (mandates.has(payload.jti)) throw new C.ProtocolError('status.duplicate');
    if (mandates.size >= LIMITS.mandates.max) pruneMandates();
    if (mandates.size >= LIMITS.mandates.max) throw new C.ProtocolError('status.registry_full', 'The mandate registry is full; try again later');
    if (payload.parent) {
      const chain = [...chainOf(payload.parent).map((m) => m.jwt), jwt];
      const root = chain[0] ? C.decodeMandate(chain[0]) : null;
      if (!root || !mandates.has(payload.parent)) throw new C.ProtocolError('status.parent_unknown', 'Register the parent mandate first');
      await C.verifyMandateChain(chain, C.jwkFromDid(root.iss), now());
      if (chainOf(payload.parent).some((m) => m.revoked)) throw new C.ProtocolError('status.parent_revoked');
    } else {
      await C.verifyMandateChain([jwt], C.jwkFromDid(payload.iss), now());
    }
    // The delegator labels the delegate's kind; a registered agent key can't be passed off as a human.
    if (registry.agents.some((a) => a.did === payload.sub) && payload.delegate.kind !== 'ai_agent') {
      throw new C.ProtocolError('status.agent_mislabelled', 'This delegate is a registered AI agent');
    }
    mandates.set(payload.jti, { jwt, payload, revoked: false, uses: 0, consumed: new Set(), registeredAt: now().getTime() });
    if (payload.caveats.activation) activationPrincipals.add(payload.principal);
    const index = await log('mandate.registered', payload.jti);
    const head = await treeHead();
    return c.json({ jti: payload.jti, log_index: index, inclusion_proof: await tlog.inclusionProof(index, head.tree_size), leaf: C.b64u.encode(tlog.leaf(index)), ...head });
  });
  app.post('/api/status/mandates/revoke', async (c) => {
    const { jwt } = await body(c, z.object({ jwt: z.string().max(4000) }));
    const peek = C.peekJwt<{ iss: string; jti: string }>(jwt, 'revocation').payload;
    const { payload } = await C.verifyJwt<{ iss: string; mandate: string }>(jwt, C.jwkFromDid(peek.iss), { typ: 'mandate-revocation+jwt', now: now(), errorPrefix: 'revocation' });
    const target = mandates.get(payload.mandate);
    if (!target) throw new C.ProtocolError('status.unknown');
    // The delegator of this link, or anyone above it in the chain, may revoke.
    if (!chainOf(payload.mandate).some((m) => m.payload.iss === payload.iss)) throw new C.ProtocolError('status.not_authorised', 'Only the grantor or an ancestor can revoke');
    const descendants = [...mandates.values()].filter((m) => chainOf(m.payload.jti).includes(target));
    // Revoking twice is a no-op: one letter is one log entry, one count and one round of notices.
    if (target.revoked) return c.json({ revoked: target.payload.jti, cascaded_to: descendants.length - 1, ...(await treeHead()) });
    target.revoked = true; target.revokedBy = payload.iss;
    await log('mandate.revoked', target.payload.jti);
    for (const m of descendants) notify(m.payload.sub, 'mandate.revoked', { label: m.payload.label, by: target.payload.iss === payload.iss ? 'grantor' : 'principal' });
    return c.json({ revoked: target.payload.jti, cascaded_to: descendants.length - 1, ...(await treeHead()) });
  });
  app.get('/api/status/mandates/:jti', (c) => {
    const m = mandates.get(c.req.param('jti'));
    if (!m) return c.json({ error: 'status.unknown', message: 'Not found' }, 404);
    const chain = chainOf(m.payload.jti);
    return c.json({ jti: m.payload.jti, revoked: chain.some((x) => x.revoked), uses: m.uses, max_uses: m.payload.caveats.max_uses, exp: m.payload.exp, dormant: chain.map(isDormant).some((d) => d === true) ? true : chain.some((x) => x.payload.caveats.activation) ? false : undefined });
  });
  // Trust pulse: aggregate counters for the home screen. Event types and times only: no jti, DID, name or claim.
  app.get('/api/pulse', async (c) => {
    const t = now().getTime() / 1000;
    // Usable right now: every link of its chain unrevoked, in its validity window, awake, and with uses left.
    const usable = (m: MandateRec) => !m.revoked && m.payload.nbf <= t && m.payload.exp > t && isDormant(m) !== true && m.uses < m.payload.caveats.max_uses;
    if (!activeCache || nowMs() - activeCache.at >= 2000 || nowMs() < activeCache.at) {
      let n = 0;
      for (const m of mandates.values()) { const chain = chainOf(m.payload.jti); if (chain.length && !chain[0]!.payload.parent && chain.every(usable)) n += 1; }
      activeCache = { at: nowMs(), n };
    }
    const active = activeCache.n;
    c.header('cache-control', 'no-store');
    return c.json({
      since: pulseSince, counters: { ...pulse }, active_mandates: active, tree_size: tlog.size,
      recent: logEvents.slice(-8).reverse().map(({ type, ts }) => ({ type, ts })),
    } satisfies C.PulseSnapshot);
  });
  app.get('/api/status/log', async (c) => c.json({ ...(await treeHead()), events: logEvents.slice(-50).reverse() }));

  // ---------------------------------------------------------------- Control room
  // One read of the whole network for the live canvas: verifier sessions, open asks, the letter registry and the log.
  // States, labels, codes and times only. Built fresh from the server's own records on every call.
  app.get('/api/flow', async (c) => {
    const t = nowMs();
    const iso = (ms: number) => new Date(ms).toISOString();
    const live = sessions.live().map(([, s]) => s);
    const statusOf = (s: Session): C.FlowRequestStatus => s.status === 'verified' ? 'verified' : s.status === 'processing' ? 'checking' : s.result && !s.result.ok ? 'refused' : 'waiting';
    const sources: C.FlowSource[] = [...ovses.filter((o) => o.categories[0] !== 'issuer' && o.categories[0] !== 'medical_board'), { id: 'scam', name: 'Unregistered requesters', name_hi: 'अपंजीकृत अनुरोधकर्ता', categories: ['unregistered'] } as Pick<C.OvseRegistration, 'id' | 'name' | 'name_hi' | 'categories'>]
      .map((o) => ({ id: o.id, name: o.name, name_hi: o.name_hi, categories: o.categories, waiting: 0, verified: 0, refused: 0, last_at: null as string | null }));
    const byId = new Map(sources.map((s) => [s.id, s]));
    const minutes = new Map<number, C.FlowMinute>();
    for (const s of live) {
      const st = statusOf(s);
      const src = byId.get(s.ovse);
      if (src) {
        if (st === 'verified') src.verified += 1; else if (st === 'refused') src.refused += 1; else src.waiting += 1;
        if (!src.last_at || s.createdAt > Date.parse(src.last_at)) src.last_at = iso(s.createdAt);
      }
      const m = Math.floor(s.createdAt / MIN) * MIN;
      if (t - m > 10 * MIN) continue;
      const row = minutes.get(m) ?? { minute: iso(m), opened: 0, verified: 0, refused: 0, waiting: 0 };
      row.opened += 1;
      if (st === 'verified') row.verified += 1; else if (st === 'refused') row.refused += 1; else row.waiting += 1;
      minutes.set(m, row);
    }
    const requests: C.FlowRequest[] = live.sort((a, b) => b.createdAt - a.createdAt).slice(0, 40).map((s) => {
      const actor = s.result?.actor;
      return {
        ref: s.id.slice(0, 6), source: s.ovse, purpose: s.request.purpose.code, status: statusOf(s),
        actor: !actor ? null : actor.kind === 'self' ? 'self' : actor.final.kind === 'ai_agent' ? 'agent' : 'delegate',
        error: s.result && !s.result.ok ? s.result.error?.code ?? 'verify.failed' : null, at: iso(s.createdAt), sim: !!sim?.rids.has(s.id),
      };
    });
    const asksOpen: C.FlowAsk[] = asks.live().map(([, a]) => a).filter((a) => Object.keys(a.answers).length < a.to.length && sessions.get(a.rid)?.status === 'pending')
      .sort((a, b) => b.createdAt - a.createdAt).slice(0, 20).map((a) => {
        const s = sessions.get(a.rid)!, reg = ovses.find((o) => o.id === s.ovse), m = a.mandate ? mandates.get(a.mandate) : undefined;
        const simAsk = !!sim?.isSimAsk(a.id);
        return { id: simAsk ? a.id : null, kind: a.kind, label: m?.payload.label ?? '', verifier: reg?.name ?? s.ovse, verifier_hi: reg?.name_hi ?? s.ovse,
          from: m?.payload.delegate.name ?? 'A family member', purpose: s.request.purpose.code, answered: Object.keys(a.answers).length, of: a.to.length, at: iso(a.createdAt), sim: simAsk };
      });
    const ledger: C.FlowLedgerRow[] = logEvents.slice(-60).reverse().map((e) => {
      const m = mandates.get(e.jti);
      return { index: e.index, type: e.type, at: e.ts, status: C.ledgerStatus(e.type), label: m?.payload.label ?? null,
        delegate: m?.payload.delegate.name ?? null, delegate_kind: m?.payload.delegate.kind ?? null, uses: m ? `${m.uses}/${m.payload.caveats.max_uses}` : null };
    });
    const ts = t / 1000;
    let active = 0, revoked = 0, dormant = 0;
    for (const m of mandates.values()) {
      if (m.revoked) revoked += 1;
      if (isDormant(m) === true) dormant += 1;
      else if (!m.revoked && m.payload.nbf <= ts && m.payload.exp > ts && m.uses < m.payload.caveats.max_uses) active += 1;
    }
    const tasks = (agentState.tasks as Array<{ instruction: string; ok: boolean; trace: Array<{ ok: boolean }>; ts?: string }>).slice(-8).reverse()
      .map((k) => ({ instruction: k.instruction, ok: k.ok, steps: k.trace.length, passed: k.trace.filter((x) => x.ok).length, at: k.ts ?? null }));
    const head = await treeHead();
    c.header('cache-control', 'no-store');
    return c.json({
      at: iso(t), sources, requests, minutes: [...minutes.values()].sort((a, b) => b.minute.localeCompare(a.minute)), asks: asksOpen, ledger,
      letters: { active, registered: mandates.size, revoked, dormant },
      agent: { letters: agentState.bundles.length, tasks },
      tree: { size: head.tree_size, root: head.root_hash }, counters: { ...pulse },
      sim: { enabled: demo, ...(sim?.state() ?? { rounds: 0, waiting: 0, open_asks: 0, blocked_on_phone: 0, events: [] }) },
    } satisfies C.FlowSnapshot);
  });
  // Simulated residents (demo only). Each tick drives real wallet traffic through this server's own public API.
  let sim: ReturnType<typeof createSimulator> | null = null;
  const simulator = (c: Context) => sim ??= createSimulator({
    origin: base(c), now,
    call: async (method, path, json, headers) => {
      const r = await app.request(new URL(path, base(c)).toString(), { method, headers: { 'content-type': 'application/json', ...headers }, ...(json === undefined ? {} : { body: JSON.stringify(json) }) });
      const text = await r.text();
      let parsed: unknown = null;
      try { parsed = JSON.parse(text); } catch { /* request objects are compact JWTs, not JSON */ }
      return { status: r.status, json: parsed, text };
    },
  });
  app.post('/api/demo/traffic', async (c) => {
    demoOnly(); // takes no input: like /api/scam/request, any JSON body is ignored
    return c.json(await simulator(c).tick());
  });
  app.post('/api/demo/traffic/asks/:id', async (c) => {
    demoOnly();
    const { decision } = await body(c, z.object({ decision: z.enum(['approve', 'decline']) }).strict());
    return c.json(await simulator(c).answer(c.req.param('id'), decision));
  });
  // Proofs anyone can check against a signed tree head: that an entry is in the log (inclusion), and that today's
  // log extends the one seen earlier (consistency), so the registry cannot quietly rewrite or drop history.
  const intParam = (v: string | undefined, name: string) => {
    if (v === undefined || !/^\d{1,12}$/.test(v)) throw new C.ProtocolError('log.range_invalid', `Query parameter ${name} must be a non-negative integer`);
    return Number(v);
  };
  app.get('/api/status/log/proof', async (c) => {
    const index = intParam(c.req.query('index'), 'index');
    const size = c.req.query('size') === undefined ? tlog.size : intParam(c.req.query('size'), 'size');
    if (size > tlog.size || index >= size) throw new C.ProtocolError('log.range_invalid', `Need index < size ≤ ${tlog.size}`);
    return c.json({ index, tree_size: size, leaf: C.b64u.encode(tlog.leaf(index)), inclusion_proof: await tlog.inclusionProof(index, size), root_hash: await tlog.root(size) });
  });
  app.get('/api/status/log/consistency', async (c) => {
    const from = intParam(c.req.query('from'), 'from');
    const to = c.req.query('to') === undefined ? tlog.size : intParam(c.req.query('to'), 'to');
    if (from < 1 || from > to || to > tlog.size) throw new C.ProtocolError('log.range_invalid', `Need 1 ≤ from ≤ to ≤ ${tlog.size}`);
    return c.json({ from, to, consistency_proof: await tlog.consistencyProof(from, to), from_root: await tlog.root(from), to_root: await tlog.root(to), ...(to === tlog.size ? { sth: (await treeHead()).sth } : {}) });
  });

  // Relay (ciphertext only) + inbox (DID-authenticated)
  app.post('/api/relay/drops', async (c) => {
    const { ciphertext } = await body(c, z.object({ ciphertext: z.string().max(600_000) }));
    const id = C.randomId(12);
    drops.set(id, { ciphertext }); // expires after a day; the relay keeps at most 64 MiB, oldest drops go first
    return c.json({ id });
  });
  app.get('/api/relay/drops/:id', (c) => {
    const d = drops.get(c.req.param('id'));
    return d ? c.json({ ciphertext: d.ciphertext }) : c.json({ error: 'drop.unknown', message: 'Not found' }, 404);
  });
  app.get('/api/inbox', async (c) => {
    const did = await didAuth(c.req.query('auth') ?? '', 'pratinidhi:inbox');
    return c.json(inbox.get(did) ?? []);
  });

  // ---------------------------------------------------------------- Raksha
  // Principal check-in (resets the inactivity clock of incapacity mandates)
  app.post('/api/status/heartbeat', async (c) => {
    const { auth } = await body(c, z.object({ auth: z.string().max(4000) }));
    const did = await didAuth(auth, 'pratinidhi:heartbeat');
    if (activationPrincipals.has(did)) lastSeen.set(did, now().getTime());
    return c.json({ ok: true, at: now().toISOString() });
  });
  async function activate(jti: string, attestation: string) {
    const m = mandates.get(jti);
    if (!m) throw new C.ProtocolError('status.unknown');
    const rule = m.payload.caveats.activation;
    if (!rule) throw new C.ProtocolError('status.not_dormant', 'This mandate has no incapacity switch');
    const att = await C.verifyIncapacityAttestation(attestation, async (iss) => ovses.find((o) => o.id === iss && o.status === 'active' && o.categories.some((cat) => rule.attester_categories.includes(cat)))?.jwk ?? null, now());
    const principal = chainOf(jti)[0]!.payload.iss;
    if (att.sub !== principal || att.mandate !== jti) throw new C.ProtocolError('incapacity.mismatch', 'Attestation is for another person or mandate');
    m.activation = { by: att.iss, basis: att.basis, at: now().toISOString() };
    await log('mandate.activated', jti);
    notify(principal, 'mandate.activated', { label: m.payload.label, by: ovses.find((o) => o.id === att.iss)?.name, basis: att.basis });
    notify(m.payload.sub, 'mandate.activated', { label: m.payload.label, by: ovses.find((o) => o.id === att.iss)?.name, basis: att.basis });
    return m;
  }
  app.post('/api/status/mandates/:jti/activate', async (c) => {
    const { attestation } = await body(c, z.object({ attestation: z.string().max(4000) }));
    const m = await activate(c.req.param('jti'), attestation);
    return c.json({ activated: m.payload.jti, ...m.activation });
  });
  // The demo medical board console: the board (an OVSE run by this server) signs and submits.
  app.post('/api/ovse/ovse:jhunjhunu-medical-board/attest', async (c) => {
    demoOnly();
    const { mandate, basis } = await body(c, z.object({ mandate: z.string().max(200), basis: z.string().min(5).max(300) }));
    const m = mandates.get(mandate);
    if (!m) throw new C.ProtocolError('status.unknown');
    const attestation = await C.createIncapacityAttestation({ key: keys.ovse.board.privateKey, attester: 'ovse:jhunjhunu-medical-board', principalDid: chainOf(mandate)[0]!.payload.iss, mandate, basis, now: now() });
    await activate(mandate, attestation);
    return c.json({ attestation });
  });
  app.get('/api/status/dormant', (c) => c.json([...mandates.values()].filter((m) => m.payload.caveats.activation).map((m) => ({ jti: m.payload.jti, label: m.payload.label, to: m.payload.delegate.name, dormant: isDormant(m), activation: m.activation }))));

  // Asks: a delegate needs family co-signatures or the principal's proof of life for one specific request.
  app.post('/api/asks', async (c) => {
    const b = await body(c, z.object({ kind: z.enum(['cosign', 'presence']), rid: z.string().max(40), mandate: z.string().max(200).optional(), auth: z.string().max(4000) }));
    const from = await didAuth(b.auth, 'pratinidhi:ask');
    const s = sessions.get(b.rid);
    if (!s || s.status !== 'pending') throw new C.ProtocolError('session.unknown', 'No open request to ask about');
    let to: string[];
    let label = '';
    if (b.kind === 'cosign') {
      const m = b.mandate ? mandates.get(b.mandate) : undefined;
      const rule = m?.payload.caveats.cosign;
      if (!m || !rule) throw new C.ProtocolError('ask.no_cosign_rule');
      if (!chainOf(m.payload.jti).some((x) => x.payload.sub === from)) throw new C.ProtocolError('ask.not_delegate');
      to = rule.signers.filter((d) => d !== from);
      label = m.payload.label;
    } else {
      // Presence goes to the principal of a mandate the asker holds.
      const m = b.mandate ? mandates.get(b.mandate) : undefined;
      if (!m || !chainOf(m.payload.jti).some((x) => x.payload.sub === from)) throw new C.ProtocolError('ask.not_delegate');
      to = [chainOf(m.payload.jti)[0]!.payload.iss];
      label = m.payload.label;
    }
    const id = C.randomId(9);
    asks.set(id, { id, kind: b.kind, rid: b.rid, mandate: b.mandate, to, from, answers: {}, createdAt: nowMs() });
    const reg = ovses.find((o) => o.id === s.ovse);
    const fromName = [...mandates.values()].find((m) => m.payload.sub === from)?.payload.delegate.name ?? 'A family member';
    for (const d of to) notify(d, `${b.kind}.requested`, { ask: id, from: fromName, verifier: reg?.name, verifier_hi: reg?.name_hi, purpose: s.request.purpose, client_id: s.request.client_id, nonce: s.request.nonce, mandate: b.mandate, label });
    return c.json({ id, to: to.length });
  });
  app.post('/api/asks/:id/answer', async (c) => {
    const a = asks.get(c.req.param('id'));
    if (!a) throw new C.ProtocolError('ask.unknown');
    const { token } = await body(c, z.object({ token: z.string().max(4000) }));
    const s = sessions.get(a.rid);
    if (!s) throw new C.ProtocolError('session.unknown', 'The request this ask was about has expired');
    // Check the answer now so the asker gets a clear error; the verifier checks again independently.
    const iss = a.kind === 'cosign' ? C.peekJwt<{ iss: string }>(token, 'approval').payload.iss : a.to[0]!;
    if (typeof iss !== 'string' || !a.to.includes(iss)) throw new C.ProtocolError('ask.not_addressed');
    if (a.kind === 'cosign') {
      const { payload } = await C.verifyJwt<{ aud?: string; nonce?: string; mandate?: string; purpose?: string }>(token, C.jwkFromDid(iss), { typ: C.APPROVAL_TYP, now: now(), errorPrefix: 'approval' });
      // An approval is for one use: this verifier, this request, this letter, this purpose. One signed for anything
      // else is not stored (it would otherwise sit in the asker's inbox looking like consent).
      if (payload.aud !== s.request.client_id || payload.nonce !== s.request.nonce || payload.mandate !== a.mandate || payload.purpose !== s.request.purpose.code) {
        throw new C.ProtocolError('ask.answer_mismatch', 'This approval was signed for a different request');
      }
    } else {
      // Presence must be signed by the key the Aadhaar VC is bound to: verified against the root's issuer key.
      await C.verifyPresence(token, C.jwkFromDid(iss), s.request.client_id, s.request.nonce, now());
    }
    a.answers[iss] = token;
    notify(a.from, `${a.kind}.answered`, { ask: a.id, by: iss });
    return c.json({ ok: true, answered: Object.keys(a.answers).length, of: a.to.length });
  });
  app.get('/api/asks/:id', (c) => {
    const a = asks.get(c.req.param('id'));
    return a ? c.json({ id: a.id, kind: a.kind, answers: Object.values(a.answers), answered: Object.keys(a.answers).length, of: a.to.length }) : c.json({ error: 'ask.unknown', message: 'Not found' }, 404);
  });
  app.post('/api/asks/:id/decline', async (c) => {
    const a = asks.get(c.req.param('id'));
    if (!a) throw new C.ProtocolError('ask.unknown');
    const { auth } = await body(c, z.object({ auth: z.string().max(4000) }));
    const who = await didAuth(auth, 'pratinidhi:ask');
    if (!a.to.includes(who)) throw new C.ProtocolError('ask.not_addressed');
    notify(a.from, `${a.kind}.declined`, { ask: a.id, by: who });
    // A declined co-sign is also flagged to the principal: an early-warning signal of possible coercion.
    if (a.kind === 'cosign' && a.mandate) notify(chainOf(a.mandate)[0]!.payload.iss, 'cosign.declined', { by: who, label: mandates.get(a.mandate)?.payload.label });
    return c.json({ ok: true });
  });

  // Simulated death registration (Civil Registration System → UIDAI): deactivates every copy of the
  // deceased's Aadhaar VC, which stops every mandate rooted in it, pensions and rations included.
  app.post('/api/issuers/uidai/death-registration', async (c) => {
    demoOnly();
    const { residentId } = await body(c, z.object({ residentId: z.string().max(40) }));
    let n = 0;
    for (const [idx, v] of issued) if (v.residentId === residentId) n += deactivate(idx);
    return c.json({ deactivated: n });
  });

  // ---------------------------------------------------------------- Token Status List
  app.get('/api/issuers/status', async (c) => {
    const jwt = await C.signStatusList({ key: keys.uidai.privateKey, kid: keys.uidai.kid, uri: `${base(c)}/api/issuers/status`, bits: statusBits, now: now(), ttlSeconds: STATUS_TTL_S });
    return c.body(jwt, 200, { 'content-type': 'application/statuslist+jwt', 'cache-control': 'no-cache' });
  });

  // ---------------------------------------------------------------- Social recovery (guardians → new device)
  const recoveryView = (r: Recovery) => ({ id: r.id, status: r.status, approvals: r.approvals.length, threshold: guardianSets.get(r.residentId)?.set.threshold ?? 0, guardians: guardianSets.get(r.residentId)?.set.guardians.length ?? 0, deactivated: r.deactivated });
  app.post('/api/recovery/guardians', async (c) => {
    const { guardians } = await body(c, z.object({ guardians: z.string().max(4000) }));
    const set = await C.verifyGuardianSet(guardians, now());
    const tp = await C.thumbprint(C.jwkFromDid(set.iss));
    const holder = [...issued.values()].find((v) => v.active && v.holderTp === tp && v.residentId);
    if (!holder) throw new C.ProtocolError('recovery.not_holder', 'Only the holder of an active Aadhaar VC can name guardians');
    const prev = activeGuardians(holder.residentId!);
    if (prev && prev.set.iat >= set.iat) throw new C.ProtocolError('recovery.guardians_stale', 'A newer guardian set is already registered');
    if (prev) {
      const effectiveAt = now().getTime() + GUARDIAN_DELAY_MS;
      prev.pending = { jwt: guardians, set, effectiveAt };
      for (const g of prev.set.guardians) notify(g, 'guardian.change_pending', { holder: set.iss, effective_at: new Date(effectiveAt).toISOString() });
      await log('guardians.pending', await C.sha256b64u(guardians));
      return c.json({ ok: true, pending: true, effective_at: new Date(effectiveAt).toISOString(), threshold: set.threshold, guardians: set.guardians.length });
    }
    guardianSets.set(holder.residentId!, { jwt: guardians, set });
    for (const g of set.guardians) notify(g, 'guardian.added', { holder: set.iss, threshold: set.threshold, of: set.guardians.length });
    await log('guardians.set', await C.sha256b64u(guardians));
    return c.json({ ok: true, threshold: set.threshold, guardians: set.guardians.length });
  });
  // The new phone proves possession of its new key (DID-auth) and names the resident (demo: via face auth at a CSC).
  app.post('/api/recovery', async (c) => {
    const { residentId, auth } = await body(c, z.object({ residentId: z.string().max(40), auth: z.string().max(4000) }));
    const newDid = await didAuth(auth, 'pratinidhi:recovery');
    const g = activeGuardians(residentId);
    if (!g) throw new C.ProtocolError('recovery.no_guardians', 'No guardians were set up for this Aadhaar; visit an enrolment centre');
    const r: Recovery = { id: C.randomId(16), residentId, holder: g.set.iss, newDid, newTp: await C.thumbprint(C.jwkFromDid(newDid)), approvals: [], status: 'pending', createdAt: nowMs() };
    recoveries.set(r.id, r);
    const name = RESIDENTS.find((x) => x.id === residentId)?.ResidentName ?? residentId;
    for (const gd of g.set.guardians) notify(gd, 'recovery.requested', { rid: r.id, holder: r.holder, name, new_key: r.newTp, new_key_short: r.newTp.slice(0, 8) });
    return c.json(recoveryView(r));
  });
  app.post('/api/recovery/:id/approve', async (c) => {
    const r = recoveries.get(c.req.param('id'));
    if (!r) throw new C.ProtocolError('recovery.unknown');
    const { approval } = await body(c, z.object({ approval: z.string().max(4000) }));
    const g = activeGuardians(r.residentId);
    if (!g || g.set.iss !== r.holder) throw new C.ProtocolError('recovery.guardians_changed', 'The guardian set changed; start again');
    // Each approval must verify on its own before it is kept.
    await C.verifyRecoveryApprovals({ set: { ...g.set, threshold: 1 }, approvals: [approval], recoveryId: r.id, newKeyThumbprint: r.newTp, now: now() });
    if (r.status === 'approved' || r.approvals.includes(approval)) return c.json(recoveryView(r)); // idempotent re-send
    r.approvals.push(approval);
    try {
      await C.verifyRecoveryApprovals({ set: g.set, approvals: r.approvals, recoveryId: r.id, newKeyThumbprint: r.newTp, now: now() });
    } catch { return c.json(recoveryView(r)); }
    if ((r as Recovery).status === 'approved') return c.json(recoveryView(r)); // a concurrent approval already completed it: issue one offer only
    // Threshold met: revoke every old copy (the stolen phone and all letters rooted in it), offer a fresh VC to the new key.
    let n = 0;
    for (const [idx, v] of issued) if (v.residentId === r.residentId) n += deactivate(idx);
    const res = RESIDENTS.find((x) => x.id === r.residentId)!;
    const code = C.randomId(12);
    offers.set(code, { code, issuer: 'uidai', claims: res.claims(now()), residentId: res.id, bindTp: r.newTp }, LIMITS.offers.recoveryTtlMs);
    Object.assign(r, { status: 'approved', offer: code, deactivated: n });
    guardianSets.delete(r.residentId); // the old holder key is gone: the new phone sets guardians again
    notify(r.holder, 'recovery.completed', { rid: r.id });
    await log('recovery.completed', r.id);
    return c.json(recoveryView(r));
  });
  app.get('/api/recovery/:id', async (c) => {
    const r = recoveries.get(c.req.param('id'));
    if (!r) throw new C.ProtocolError('recovery.unknown');
    const auth = c.req.query('auth');
    // Only the new device itself may collect the offer code.
    const who = auth ? await didAuth(auth, 'pratinidhi:recovery') : null;
    return c.json({ ...recoveryView(r), ...(who === r.newDid && r.offer ? { offer: r.offer } : {}) });
  });

  // ---------------------------------------------------------------- Offline reader certificates
  // The OVSE certifies a key on its shop device so wallets can authenticate it with no network.
  app.post('/api/ovse/:id/reader-cert', async (c) => {
    demoOnly();
    const id = c.req.param('id');
    const reg = registry.ovses.find((o) => o.id === id && o.status === 'active');
    const k = ovseKey[id];
    if (!reg || !k) throw new C.ProtocolError('ovse.unknown');
    const { auth } = await body(c, z.object({ auth: z.string().max(4000) }));
    const device = await didAuth(auth, `pratinidhi:reader:${id}`);
    const cert = await C.issueReaderCert({ ovseKey: k.privateKey, ovseKid: k.kid, ovseId: id, deviceJwk: C.jwkFromDid(device), now: now(), ttlSeconds: 7 * 86400 });
    return c.json({ cert, ovse: { id: reg.id, name: reg.name, name_hi: reg.name_hi, categories: reg.categories, state: reg.state } });
  });

  // Sahayak agent
  app.get('/api/agent', (c) => c.json({
    did: agentDid, name: 'Sahayak AI', llm: 'rule-based planner', // no language model sees personal data
    mandates: agentState.bundles.map((b) => { const m = C.decodeMandate(b.chain[b.chain.length - 1]!); return { jti: m.jti, label: m.label, from: b.from.name, principal: b.principalName, scope: m.scope, caveats: m.caveats, exp: m.exp, status: mandates.get(m.jti) ? chainOf(m.jti).some((x) => x.revoked) ? 'revoked' : `${mandates.get(m.jti)!.uses}/${m.caveats.max_uses} used` : 'unregistered' }; }),
    tasks: agentState.tasks.slice(-10).reverse(),
  }));
  app.post('/api/agent/accept', async (c) => {
    const { dropId, key } = await body(c, z.object({ dropId: z.string().max(40), key: z.string().max(80) }));
    const d = drops.get(dropId);
    if (!d) throw new C.ProtocolError('drop.unknown');
    const bundle = JSON.parse(await C.openDrop(d.ciphertext, key)) as C.MandateBundle;
    const last = C.decodeMandate(bundle.chain[bundle.chain.length - 1]!);
    if (last.sub !== agentDid) throw new C.ProtocolError('agent.not_for_me', 'This permission letter names a different agent');
    const root = C.decodeMandate(bundle.chain[0]!);
    await C.verifyMandateChain(bundle.chain, C.jwkFromDid(root.iss), now());
    // `from` is unsigned JSON: bind it to the signed chain so only the real grantor can instruct the agent.
    bundle.from = { ...bundle.from, did: last.iss };
    agentState.bundles.push(bundle);
    if (agentState.bundles.length > LIMITS.agentBundles) agentState.bundles.splice(0, agentState.bundles.length - LIMITS.agentBundles);
    drops.delete(dropId);
    return c.json({ accepted: last.jti, label: last.label });
  });
  app.post('/api/agent/tasks', async (c) => {
    const { instruction, auth } = await body(c, z.object({ instruction: z.string().min(3).max(500), auth: z.string().max(4000) }));
    // Only a person who handed the agent a permission letter may instruct it, and only to use their letters.
    const principal = await didAuth(auth, 'pratinidhi:agent');
    if (!agentState.bundles.some((b) => b.from.did === principal)) throw new C.ProtocolError('agent.not_authorised', 'You have not given Sahayak any permission letter');
    const task = await runAgentTask(instruction, base(c), principal);
    agentState.tasks.push(task);
    if (agentState.tasks.length > LIMITS.agentTasks) agentState.tasks.splice(0, agentState.tasks.length - LIMITS.agentTasks);
    return c.json(task);
  });

  /**
   * Rule-based planner (Claude can replace the *planning*; tools below enforce the mandate either way):
   * understand → pick mandate → find registered OVSE → book slot → Kavach check → present → report.
   */
  async function runAgentTask(instruction: string, base: string, principal: string) {
    const trace: Array<{ step: string; detail: string; ok: boolean }> = [];
    const t = instruction.toLowerCase();
    const purpose = /eye|cataract|hospital|doctor|appointment|आँख|आंख|मोतियाबिंद|अस्पताल|डॉक्टर/.test(t) ? 'healthcare.appointment'
      : /bank|passbook|pension|बैंक|पासबुक|पेंशन/.test(t) ? 'banking.document_collection' : null;
    trace.push({ step: 'Understand request', detail: purpose ? `Intent: ${C.purposeLabel(purpose)}` : 'Could not map the request to a supported task', ok: !!purpose });
    if (!purpose) return { instruction, ok: false, trace };
    const usable = agentState.bundles.filter((b) => {
      if (b.from.did !== principal) return false;
      const m = C.decodeMandate(b.chain[b.chain.length - 1]!);
      const rec = mandates.get(m.jti);
      return m.scope.purposes.includes(purpose) && rec && !chainOf(m.jti).some((x) => x.revoked) && m.exp * 1000 > now().getTime();
    });
    const bundle = usable[usable.length - 1];
    trace.push({ step: 'Check my permission letters', detail: bundle ? `Using "${C.decodeMandate(bundle.chain[bundle.chain.length - 1]!).label}" from ${bundle.from.name} for ${bundle.principalName}` : 'No active permission covers this task — asking the family to grant one', ok: !!bundle });
    if (!bundle) return { instruction, ok: false, trace };
    const mandate = C.decodeMandate(bundle.chain[bundle.chain.length - 1]!);
    const policy = C.getServicePolicy(purpose === 'healthcare.appointment' ? 'eye-appointment' : 'bank-passbook');
    const ovse = ovses.find((o) => o.id === policy.verifierId && o.status === 'active' && o.purposes[purpose] && o.categories.some((cat) => mandate.scope.verifier_categories.includes(cat)) && (!mandate.scope.states || mandate.scope.states.includes(o.state)));
    trace.push({ step: 'Search trust registry', detail: ovse ? `Found ${ovse.name} (registered OVSE, ${ovse.district})` : 'No registered verifier matches the permission letter', ok: !!ovse });
    if (!ovse) return { instruction, ok: false, trace };
    const slot = purpose === 'healthcare.appointment' ? 'Fri 12 Dec, 10:30 — Dr. S. Meena, cataract OPD' : 'Mon 15 Dec, 11:00 — Branch counter 2';
    trace.push({ step: 'Pick earliest slot', detail: slot, ok: true });
    const held = bundle.credentials.map((cr, i) => ({ id: String(i), vct: cr.vct, sdJwt: cr.sdJwt }));
    const plan = await C.buildServicePlan(policy, held);
    trace.push({ step: 'Plan minimum evidence', detail: `${policy.title.en}: ${plan.sharedClaimCount}/${plan.availableClaimCount} available fields; policy ${policy.version}; ${plan.status}. This preview is checked by the verifier before success.`, ok: plan.status === 'ready' });
    if (plan.status !== 'ready') return { instruction, ok: false, trace };
    const sess = await createServiceSession(policy, base, { booking: slot, booked_by: 'Sahayak AI' });
    const s = sessions.get(sess.id)!;
    trace.push({ step: 'Receive verification request', detail: `Signed OID4VP request from ${ovse.name}`, ok: true });
    const { trust } = await C.inspectRequestObject(s.jwt, async (id) => ovses.find((o) => o.id === id)?.jwk ?? null, now());
    const reg = registryFor(base);
    const a = await C.assessRequest({ request: s.request, trust, registration: reg.ovses.find((o) => o.id === ovse.id) ?? null, held, mandateScope: mandate.scope, registry: reg, now: now() });
    trace.push({ step: 'Kavach check against my mandate', detail: `${a.verdict.toUpperCase()}: ${a.findings.map((f) => C.explainFinding(f, 'en')).join(' ') || 'Request is within the permission letter.'}`, ok: a.canShare });
    if (!a.canShare) { s.status = 'rejected'; return { instruction, ok: false, trace }; }
    const vp = await C.buildVpToken({
      request: s.request, key: keys.agent.privateKey, now: now(), chain: bundle.chain,
      selections: a.plan.map((p) => ({ queryId: p.queryId, sdJwt: held.find((h) => h.vct === p.vct)!.sdJwt, claims: p.claims })),
    });
    trace.push({ step: 'Present on behalf of principal', detail: `Shared only: ${a.plan.map((p) => p.claims.map((cl) => C.claimLabel(p.vct, cl)).join(', ')).join(' + ')}`, ok: true });
    const done = await handleResponse(sess.id, vp, s.request.state);
    trace.push({ step: 'OVSE verdict', detail: done.status === 'verified' ? `Verified. Consent receipt issued; ${bundle.principalName} notified. Requested slot: ${slot}.` : `Rejected: ${done.result?.error?.message}`, ok: done.status === 'verified' });
    if (done.status !== 'verified') return { instruction, ok: false, trace, session: sess.id, ts: now().toISOString() };
    // The agent reports what the service adapter said, nothing more: verification is not a booking.
    const action = s.action ? await serviceAdapter.status(s.action) : null;
    trace.push({ step: 'Hand to service', detail: action
      ? `${action.simulated ? 'Simulated service desk' : 'Service'} reference ${action.reference}: ${action.status}. Not complete until the service confirms.`
      : 'No service response yet. Not complete.', ok: !!action && action.status !== 'failed' });
    return { instruction, ok: true, trace, session: sess.id, journey: sess.id, ts: now().toISOString() };
  }

  // ---------------------------------------------------------------- Persistence
  // Durable state (status bits, credential index, mandates, transparency log, check-ins, guardians, recoveries,
  // inboxes, unused offers) is snapshotted to DATA_DIR/state.json after every write request, atomically.
  // Short-lived state (verifier sessions, tokens, relay drops, asks, the agent's custody) is not.
  const stateFile = join(opts.dataDir, 'state.json');
  const snapshot = () => JSON.stringify({
    v: 2,
    statusBits: C.b64u.encode(statusBits),
    issued: [...issued],
    mandates: [...mandates].map(([k, m]) => [k, { ...m, consumed: [...m.consumed] }]),
    log: { leaves: tlog.leaves().map((l) => C.b64u.encode(l)), events: logEvents },
    lastSeen: [...lastSeen], guardianSets: [...guardianSets],
    recoveries: recoveries.live().map(([k, v]) => [k, v, recoveries.expiresAt(k)]),
    inbox: inbox.live().map(([k, v]) => [k, v, inbox.expiresAt(k)]),
    offers: offers.live().filter(([, o]) => !o.used).map(([k, v]) => [k, v, offers.expiresAt(k)]),
    qrFails: qrFails.live().map(([k, v]) => [k, v, qrFails.expiresAt(k)]),
    pulse: { since: pulseSince, counters: pulse },
  });
  let saving: Promise<void> | null = null, dirty = false;
  async function flush() {
    if (opts.persist === false) return;
    if (saving) { dirty = true; return saving; }
    saving = (async () => {
      do {
        dirty = false;
        await mkdir(opts.dataDir, { recursive: true });
        await writeFile(stateFile + '.tmp', snapshot(), { mode: 0o600 });
        await rename(stateFile + '.tmp', stateFile);
      } while (dirty);
    })().finally(() => { saving = null; });
    return saving;
  }
  if (opts.persist !== false) {
    try {
      const j = JSON.parse(await readFile(stateFile, 'utf8'));
      statusBits.set(C.b64u.decode(j.statusBits));
      for (const [k, v] of j.issued) issued.set(k, v);
      for (const [k, m] of j.mandates) {
        mandates.set(k, { ...m, consumed: new Set(m.consumed) });
        if (m.payload.caveats?.activation) activationPrincipals.add(m.payload.principal);
      }
      for (const l of j.log.leaves as string[]) await tlog.append(C.b64u.decode(l));
      logEvents.push(...(j.log.events as typeof logEvents).slice(-LIMITS.logEventsShown));
      for (const [k, v] of j.lastSeen) lastSeen.set(k, v);
      for (const [k, v] of j.guardianSets) guardianSets.set(k, v);
      // v1 files have no expiry: those entries get a fresh default lifetime.
      const ttl = (exp: unknown) => (typeof exp === 'number' ? exp - nowMs() : undefined);
      const restore = <V>(m: BoundedMap<string, V>, rows: Array<[string, V, number?]> | undefined) => {
        for (const [k, v, exp] of rows ?? []) { const t = ttl(exp); if (t === undefined || t > 0) m.set(k, v, t); }
      };
      restore(recoveries, j.recoveries);
      restore(inbox, j.inbox);
      restore(offers, j.offers);
      restore(qrFails, j.qrFails);
      // Older state files have no pulse: counting starts now. Only known, non-negative integer counters are taken.
      if (j.pulse && typeof j.pulse === 'object') {
        for (const k of C.PULSE_COUNTERS) { const v = j.pulse.counters?.[k]; if (Number.isSafeInteger(v) && v >= 0) pulse[k] = v; }
        if (typeof j.pulse.since === 'string' && !Number.isNaN(Date.parse(j.pulse.since))) pulseSince = j.pulse.since;
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`Could not read ${stateFile}: ${(e as Error).message}`);
    }
  }
  const root = new Hono();
  // Host allowlist first (Host-header injection, DNS rebinding). /api/health stays open for container health checks.
  root.use('*', async (c, next) => {
    if (c.req.path !== '/api/health' && !policy.allowed(new URL(c.req.url).host)) {
      return c.json({ error: 'request.host_not_allowed', message: 'Unknown host name. Set PUBLIC_ORIGIN (or ALLOWED_HOSTS) to the name this server is reached by.' }, 421);
    }
    return next();
  });
  root.use('*', async (c, next) => { await next(); if (c.req.method !== 'GET' && c.req.method !== 'HEAD') await flush(); });
  root.get('/.well-known/security.txt', (c) => c.text([
    'Contact: https://github.com/victrvondoom/id-aathar/security/advisories/new',
    `Expires: ${new Date(Date.UTC(new Date().getUTCFullYear() + 1, 0, 1)).toISOString()}`,
    'Policy: https://github.com/victrvondoom/id-aathar/blob/main/SECURITY.md',
    'Preferred-Languages: en, hi',
    '',
  ].join('\n'), 200, { 'cache-control': 'max-age=86400', 'x-content-type-options': 'nosniff' }));
  root.route('/', app);
  // Unknown API paths answer in the API's own JSON shape (never the SPA's index.html): 405 + Allow when the path
  // exists under another method, else 404.
  const table = app.routes.filter((r) => r.method !== 'ALL' && r.path.startsWith('/api/'))
    .map((r) => ({ method: r.method, re: new RegExp('^' + r.path.split('/').map((seg) => seg.startsWith(':') ? '[^/]+' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('/') + '$') }));
  root.all('/api/*', (c) => {
    const allow = [...new Set(table.filter((r) => r.re.test(c.req.path)).map((r) => r.method))];
    if (allow.length) { if (allow.includes('GET')) allow.push('HEAD'); c.header('Allow', allow.join(', ')); return c.json({ error: 'request.method_not_allowed', message: `Use ${allow.join(' or ')}` }, 405); }
    return c.json({ error: 'route.unknown', message: 'No such API endpoint' }, 404);
  });

  return { app: root, keys, flush };
}
