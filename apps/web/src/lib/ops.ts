import * as C from '@pratinidhi/core';
import { api, directPost, uidaiPost } from './api';
import { log, saveWallet, type StoredCredential, type Wallet } from './store';
import { getActivity, recordActivity, type ReceiptCheck } from './activity';
import { registry, cachedRegistry } from './trust';
export { registry, cachedRegistry } from './trust';

const PREAUTH = 'urn:ietf:params:oauth:grant-type:pre-authorized_code';
const statusBase = () => `${location.origin}/api/status/mandates`;

/** OID4VCI pre-authorised code flow. `copies` extra pairwise copies are batch-issued, each to a fresh key. */
export async function receiveCredential(w: Wallet, code: string, issuer: string, copies = 0) {
  const tok = await api('/api/issuers/token', { code });
  const extra = await Promise.all(Array.from({ length: copies }, () => C.generateSigningKey(false)));
  const signers: C.SigningKey[] = [w.key, ...extra.map((k) => ({ privateKey: k.privateKey, publicJwk: k.publicJwk, kid: k.kid }))];
  const proofs = await Promise.all(signers.map((k) => C.createIssuanceProof({ key: k.privateKey, jwk: k.publicJwk, issuer, nonce: tok.c_nonce, now: new Date() })));
  const { credentials } = await api('/api/issuers/credential', { proofs: { jwt: proofs } }, { authorization: `Bearer ${tok.access_token}` });
  const reg = await registry();
  const received: StoredCredential[] = [];
  for (const [i, c] of (credentials as Array<{ credential: string }>).entries()) {
    const v = await C.verifySdJwt(c.credential, { resolveIssuerJwk: async (iss) => reg.issuers.find((x) => x.id === iss)!.jwks[0]!, now: new Date() });
    received.push({ id: crypto.randomUUID(), vct: v.payload.vct as string, sdJwt: c.credential, receivedAt: new Date().toISOString(), ...(i > 0 ? { pairwise: true, key: signers[i] } : {}) });
  }
  const vct = received[0]!.vct;
  w.credentials = [...w.credentials.filter((c) => c.vct !== vct), ...received];
  w.pairwiseMap = Object.fromEntries(Object.entries(w.pairwiseMap ?? {}).filter(([k]) => !k.startsWith(vct + '|')));
  await log(w, 'credential.received', { vct, issuer, copies: received.length });
  await saveWallet(w);
}

export async function getAadhaar(w: Wallet, residentId: string) {
  const offer = await api('/api/issuers/uidai/offer', { residentId, faceAuth: true });
  await receiveCredential(w, offer.grants[PREAUTH]['pre-authorized_code'], C.SIM_ISSUERS.UIDAI, 3);
}

/** Secure QR anchors (UIDAI's certificate when configured, the labelled demo signer otherwise), cached for offline use. */
export async function secureQrAnchors(): Promise<C.SecureQrAnchor[]> {
  try {
    const { anchors } = await api<{ anchors: C.SecureQrAnchor[] }>('/api/issuers/uidai/secure-qr/anchors');
    localStorage.setItem('secure-qr-anchors', JSON.stringify(anchors));
    return anchors;
  } catch (e) {
    const cached = JSON.parse(localStorage.getItem('secure-qr-anchors') ?? 'null');
    if (cached) return cached;
    throw e;
  }
}
/** Decode and verify the Secure QR on this device. Nothing is sent anywhere. */
export async function previewSecureQr(qr: string) {
  return C.verifySecureQr(qr, await secureQrAnchors());
}
export type SecureQrChallenge = { challenge: string; sent_to: string; expires_in: number; simulated_sms?: { to: string; text: string; code: string } };
/** Step 1: the issuer checks the mobile against the hash inside the QR, then sends a one-time code to it. */
export async function requestSecureQrOtp(qr: string, mobile: string) {
  return api<SecureQrChallenge>('/api/issuers/uidai/secure-qr/otp', { qr, mobile });
}
/** Step 2: the code proves the person holds that phone now; exchange it for an Aadhaar VC (3 pairwise copies). */
export async function completeSecureQr(w: Wallet, challenge: string, code: string) {
  const offer = await api('/api/issuers/uidai/secure-qr/offer', { challenge, code });
  await receiveCredential(w, offer.grants[PREAUTH]['pre-authorized_code'], C.SIM_ISSUERS.UIDAI, 3);
}
export async function demoSecureQr(residentId: string) {
  return api<{ qr: string; mobile: string; signer: string }>(`/api/demo/secure-qr/${residentId}`);
}

type Held = { id: string; vct: string; sdJwt: string; key: C.SigningKey; pairwise?: boolean };
export interface LoadedRequest {
  jwt: string; request: C.RequestObject; trust: C.RequestTrust; registration: C.OvseRegistration | null; assessment: C.KavachAssessment;
  rid: string; held: Held[];
  /** Acting for someone else under a held mandate. */
  onBehalf?: { bundle: C.MandateBundle; jti: string; mandate: C.MandatePayload };
  /** Opened from an Aadhaar App (UIDAI format) link: answered at its callback as {txn, token}. */
  uidai?: { link: string; qrJwt: string };
}
const ridOf = (r: C.RequestObject) => r.response_uri.match(/\/requests\/([^/]+)\/response/)?.[1] ?? '';

/** An Aadhaar App QR: its RS256 JWT and request object must both verify against the desk's registered UIDAI-format key. */
async function openUidaiLink(link: string, reg: C.RegistrySnapshot) {
  const qrJwt = await C.decodeUidaiQrValue(C.parseUidaiDeepLink(link));
  const keyOf = async (id: string) => reg.ovses.find((o) => o.id === id && o.status === 'active')?.uidai_jwk ?? null;
  const qr = await C.verifyUidaiQrJwt(qrJwt, keyOf, new Date());
  const u = new URL(qr.request_uri, location.origin);
  if (u.origin !== location.origin) throw new Error('This demo wallet only fetches requests from its own server.');
  const { request: jwt } = await api<{ request: string }>(u.pathname, undefined, { authorization: `Bearer ${qrJwt}` });
  const { request: ro, claims } = await C.verifyUidaiRequestObject(jwt, (await keyOf(qr.client_id))!, qr, new Date());
  return { jwt, request: C.requestObjectFromUidai(ro, claims), trust: 'registered' as const, uidai: { link, qrJwt } };
}

export async function loadRequest(w: Wallet, requestUri: string): Promise<LoadedRequest> {
  // A desk's UIDAI-format key is published when the desk first needs it, so an Aadhaar App link is checked against a
  // fresh registry, never a copy this tab read earlier. (Answering it needs the network anyway.)
  const reg = await registry(C.isUidaiLink(requestUri));
  let jwt: string, request: C.RequestObject, trust: C.RequestTrust, uidai: LoadedRequest['uidai'];
  if (C.isUidaiLink(requestUri)) ({ jwt, request, trust, uidai } = await openUidaiLink(requestUri, reg));
  else {
    const u = new URL(requestUri, location.origin);
    if (u.origin !== location.origin) throw new Error('This demo wallet only fetches requests from its own server.');
    jwt = await (await fetch(u.pathname)).text();
    ({ request, trust } = await C.inspectRequestObject(jwt, async (id) => reg.ovses.find((o) => o.id === id && o.status === 'active')?.jwk ?? null, new Date()));
  }
  const registration = trust === 'registered' ? reg.ovses.find((o) => o.id === request.client_id) ?? null : null;
  if (trust === 'registered' && request.purpose.service && await getActivity(w.profile, ridOf(request)).catch(() => undefined)) {
    await recordActivity({ profile: w.profile, ref: ridOf(request), serviceId: request.purpose.service.id,
      requestExpiresAt: new Date(request.exp * 1000).toISOString(),
    }).catch(() => {});
  }

  // Seva previews the selected resident's own cards. Do not silently switch to a different
  // principal's held mandate at handoff. Delegation remains available in the existing wallet flow.
  // The Aadhaar App flow has no delegation: a UIDAI-format request is always answered by the holder.
  const cover = !uidai && !request.purpose.service && registration && w.held.find((h) => {
    const m = C.decodeMandate(h.bundle.chain[h.bundle.chain.length - 1]!);
    return m.scope.purposes.includes(request.purpose.code) && m.scope.verifier_categories.some((c) => registration.categories.includes(c)) && m.exp * 1000 > Date.now();
  });
  if (cover) {
    const mandate = C.decodeMandate(cover.bundle.chain[cover.bundle.chain.length - 1]!);
    const held = cover.bundle.credentials.map((c, i) => ({ id: `m${i}`, vct: c.vct, sdJwt: c.sdJwt, key: w.key }));
    const assessment = await C.assessRequest({ request, trust, registration, held, mandateScope: mandate.scope, registry: reg, now: new Date() });
    return { jwt, request, trust, registration, assessment, rid: ridOf(request), held, onBehalf: { bundle: cover.bundle, jti: cover.jti, mandate } };
  }

  // Self: a single-credential request gets this verifier's own pairwise copy (unlinkable to other verifiers).
  // Composite requests need one holder key across credentials, so they use the primary copies.
  const single = request.dcql_query.credentials.length === 1;
  const held: Held[] = [];
  for (const vct of new Set(w.credentials.map((c) => c.vct))) {
    const primary = w.credentials.find((c) => c.vct === vct && !c.pairwise)!;
    let chosen = primary;
    if (single && trust === 'registered') {
      const pick = C.pickPairwiseCopy(w.credentials, w.pairwiseMap ?? {}, request.client_id, vct);
      if (pick.cred) {
        chosen = pick.cred;
        if (pick.assignments !== w.pairwiseMap) {
          // Persist immediately: the wallet object is reloaded from IndexedDB before sharing, and an unsaved
          // assignment would hand the same "fresh" copy to the next verifier, making Kamla linkable.
          w.pairwiseMap = pick.assignments;
          await saveWallet(w);
        }
      }
    }
    held.push({ id: chosen.id, vct, sdJwt: chosen.sdJwt, key: chosen.key ?? w.key, pairwise: chosen.pairwise });
  }
  const assessment = await C.assessRequest({ request, trust, registration, held, registry: reg, now: new Date() });
  return { jwt, request, trust, registration, assessment, rid: ridOf(request), held, ...(uidai ? { uidai } : {}) };
}

/** A bounded compact receipt can be retained as untrusted evidence, never rendered from this peek. */
function plausibleReceipt(token: unknown): token is string {
  if (typeof token !== 'string' || token.length > 65536 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return false;
  try {
    const { header, payload } = C.peekJwt(token, 'receipt');
    return header.typ === C.RECEIPT_TYP && typeof payload.iss === 'string' && payload.iss.length > 0 && payload.iss.length <= 512
      && typeof payload.jti === 'string' && payload.jti.length > 0 && payload.jti.length <= 256;
  } catch { return false; }
}

export async function share(w: Wallet, r: LoadedRequest, extras: { approvals?: string[]; presence?: string } = {}) {
  if (!r.assessment.canShare) throw new Error('Kavach blocked this request');
  const picked = r.assessment.plan.map((p) => r.held.find((h) => h.id === p.credentialId)!);
  const vp = await C.buildVpToken({
    request: r.request, key: r.onBehalf ? w.key.privateKey : picked[0]!.key.privateKey, now: new Date(),
    chain: r.onBehalf?.bundle.chain, ...extras,
    selections: r.assessment.plan.map((p, i) => ({ queryId: p.queryId, sdJwt: picked[i]!.sdJwt, claims: p.claims })),
  });
  const res = r.uidai
    ? await uidaiPost(r.request.response_uri, r.uidai.qrJwt, r.request.state, vp[C.UIDAI_DESCRIPTOR_ID]![0]!)
    : await directPost(r.request.response_uri, vp, r.request.state);
  const presentationDigest = await C.sha256b64u(C.canonicalJson(vp));
  const expected: C.ReceiptExpectation = { verifierId: r.request.client_id, service: r.request.purpose.service, presentationDigest };
  let receiptCheck: ReceiptCheck | undefined;
  let receiptWarning: string | undefined;
  let storageWarning: string | undefined;
  if (res.receipt !== undefined && res.receipt !== null) {
    const receiptHash = typeof res.receipt === 'string' && res.receipt.length <= 65536 ? await C.sha256b64u(res.receipt) : undefined;
    const base = { at: new Date().toISOString(), ...(receiptHash ? { receiptHash } : {}) };
    if (!plausibleReceipt(res.receipt)) {
      receiptWarning = 'receipt.malformed';
      receiptCheck = { ...base, state: 'invalid', code: receiptWarning };
    } else {
      // Persist the server's evidence before any network/signature check. Retention does not
      // make it trusted: every History card and activity check still verifies it independently.
      if (!w.receipts.includes(res.receipt)) w.receipts = [res.receipt, ...w.receipts];
      // Keep the request binding with the receipt even when its activity row is removed.
      // These expectations come from the inspected request and actual presentation, never
      // from unverified receipt fields. Preserve a previously recorded association on repeats.
      w.receiptExpectations = { ...w.receiptExpectations, [receiptHash!]: w.receiptExpectations?.[receiptHash!] ?? expected };
      try { await saveWallet(w); } catch { storageWarning = 'wallet.evidence_not_saved'; }
      let reg: C.RegistrySnapshot | null;
      try { reg = await registry(); } catch { reg = cachedRegistry(); }
      if (!reg) {
        receiptWarning = 'receipt.trust_unavailable';
        receiptCheck = { ...base, state: 'unavailable', code: receiptWarning };
      } else {
        try {
          const receipt = await C.verifyRegisteredReceipt(res.receipt, reg, new Date(), expected);
          receiptCheck = { ...base, state: 'checked', receiptJti: receipt.jti };
        } catch (e) {
          receiptWarning = e instanceof C.ProtocolError ? e.code : 'receipt.invalid';
          const unavailable = ['receipt.issuer_unknown', 'receipt.registry_invalid', 'receipt.key_invalid'].includes(receiptWarning);
          receiptCheck = { ...base, state: unavailable ? 'unavailable' : 'invalid', code: receiptWarning };
        }
      }
    }
  } else if (res.status === 'verified') receiptWarning = 'receipt.missing';
  try {
    await log(w, 'shared', { verifier: r.request.client_id, purpose: r.request.purpose?.code, claims: r.assessment.plan.flatMap((p) => p.claims), status: res.status, ...(r.onBehalf ? { on_behalf_of: r.onBehalf.bundle.principalName } : {}), ...(picked[0]?.pairwise ? { copy: 'pairwise' } : {}) });
    // A credential offer is never accepted silently: the resident chooses (acceptOffer).
    await saveWallet(w);
    storageWarning = undefined; // The final save also recovers an earlier transient receipt write failure.
  } catch { storageWarning = 'wallet.evidence_not_saved'; }
  if (r.request.purpose.service) {
    const service = r.request.purpose.service;
    // The resident explicitly presented for this request. A bare URL never creates this association.
    await recordActivity({ profile: w.profile, ref: r.rid, serviceId: service.id,
      requestUri: `/api/ovse/requests/${r.rid}/object`, policyVersion: service.policy_version, policyDigest: service.policy_digest,
      verifierId: r.request.client_id, presentationDigest, ...(receiptCheck ? { receiptCheck } : {}),
    }).catch(() => { storageWarning ??= 'activity.not_saved'; });
  }
  return { ...res, ...(receiptWarning ? { receipt_warning: receiptWarning } : {}), ...(storageWarning ? { storage_warning: storageWarning } : {}) } as { status: string; result: C.VerificationResult; offer?: string; journey_ref?: string; receipt_warning?: string; storage_warning?: string };
}

/** The resident explicitly adds a card offered by a verifier (e.g. the NHA desk's Ayushman card). */
export async function acceptOffer(w: Wallet, code: string, issuer: string = C.SIM_ISSUERS.NHA) {
  await receiveCredential(w, code, issuer);
  await saveWallet(w);
}

// ---------------------------------------------------------------- Raksha asks
const didAuth = (w: Wallet, aud: string) => C.createDidAuth({ key: w.key.privateKey, jwk: w.key.publicJwk, aud, now: new Date() });
export async function ask(w: Wallet, kind: 'cosign' | 'presence', r: LoadedRequest) {
  return api<{ id: string; to: number }>('/api/asks', { kind, rid: r.rid, mandate: r.onBehalf?.jti, auth: await didAuth(w, 'pratinidhi:ask') });
}
export const askStatus = (id: string) => api<{ answers: string[]; answered: number; of: number }>(`/api/asks/${id}`);
export async function approveCosign(w: Wallet, d: Record<string, any>) {
  const token = await C.createApproval({ key: w.key.privateKey, jwk: w.key.publicJwk, mandate: d.mandate, clientId: d.client_id, nonce: d.nonce, purpose: d.purpose.code, now: new Date() });
  await api(`/api/asks/${d.ask}/answer`, { token });
  await log(w, 'shared', { cosigned: d.label, verifier: d.client_id });
  await saveWallet(w);
}
/** Proof of life: signed by the key the Aadhaar VC is bound to, after (simulated) face liveness. */
export async function confirmPresence(w: Wallet, d: Record<string, any>) {
  const token = await C.createPresence({ key: w.key.privateKey, clientId: d.client_id, nonce: d.nonce, now: new Date() });
  await api(`/api/asks/${d.ask}/answer`, { token });
  await log(w, 'shared', { proof_of_life: d.verifier, via: d.from });
  await saveWallet(w);
}
export async function declineAsk(w: Wallet, askId: string) {
  await api(`/api/asks/${askId}/decline`, { auth: await didAuth(w, 'pratinidhi:ask') });
}
export async function heartbeat(w: Wallet) {
  await api('/api/status/heartbeat', { auth: await didAuth(w, 'pratinidhi:heartbeat') }).catch(() => {});
}

export async function enrolPmjay(w: Wallet) {
  const s = await api('/api/ovse/ovse:nha-enrolment/requests', { purpose: 'issuance.pmjay_enrolment', claimSets: [['ResidentName', 'AgeAbove75', 'State']] });
  return loadRequest(w, s.request_uri);
}

export const TEMPLATES = {
  eye: {
    en: 'Eye care at Ayushman (PM-JAY) hospitals in Rajasthan', hi: 'राजस्थान के आयुष्मान (PM-JAY) अस्पतालों में आँखों का इलाज',
    scope: { claims: { [C.VCT.AADHAAR]: ['ResidentName', 'AgeAbove75', 'ResidentImage'], [C.VCT.PMJAY]: ['PmjayId', 'Scheme'] }, purposes: ['healthcare.appointment'], verifier_categories: ['hospital.pmjay'], states: ['RJ'] } as C.MandateScope,
  },
  bank: {
    en: 'Collect pension passbook from my bank', hi: 'मेरे बैंक से पेंशन पासबुक लेना',
    scope: { claims: { [C.VCT.AADHAAR]: ['ResidentName', 'ResidentImage', 'MaskedUID'] }, purposes: ['banking.document_collection'], verifier_categories: ['bank'], states: ['RJ'] } as C.MandateScope,
  },
  withdrawal: {
    en: 'Large withdrawals — only if Meena also approves (2 of 2)', hi: 'बड़ी रकम निकालना — तभी जब मीना भी स्वीकृति दें (2 में से 2)',
    scope: { claims: { [C.VCT.AADHAAR]: ['ResidentName', 'MaskedUID'] }, purposes: ['banking.high_value_withdrawal'], verifier_categories: ['bank'], states: ['RJ'] } as C.MandateScope,
    raksha: 'cosign' as const,
  },
  nominee: {
    en: 'Pension life certificate & monthly ration (nominee)', hi: 'पेंशन जीवन प्रमाण पत्र और मासिक राशन (नामांकित)',
    scope: { claims: { [C.VCT.AADHAAR]: ['ResidentName', 'MaskedUID'] }, purposes: ['pension.life_certificate', 'pds.ration_collection'], verifier_categories: ['pension', 'fps'], states: ['RJ'] } as C.MandateScope,
    raksha: 'presence' as const,
  },
  incapacity: {
    en: 'If I can no longer decide for myself (sleeps until a medical board confirms, or I stop checking in for 30 days)', hi: 'अगर मैं ख़ुद निर्णय न ले सकूँ (मेडिकल बोर्ड की पुष्टि या 30 दिन तक मेरी कोई हलचल न होने तक निष्क्रिय)',
    scope: { claims: { [C.VCT.AADHAAR]: ['ResidentName', 'ResidentImage', 'MaskedUID'] }, purposes: ['banking.document_collection'], verifier_categories: ['bank'], states: ['RJ'] } as C.MandateScope,
    raksha: 'incapacity' as const,
  },
};
export type TemplateId = keyof typeof TEMPLATES;

async function registerAndSend(w: Wallet, chain: string[], payload: C.MandatePayload, credentials: Array<{ vct: string; sdJwt: string }>, principalName: string, toName: string, toAgent: boolean) {
  await api('/api/status/mandates', { jwt: chain[chain.length - 1] });
  const bundle = await C.buildBundle({ chain, scope: payload.scope, credentials, principalName, from: { name: w.name, did: w.did } });
  const drop = await C.sealDrop(JSON.stringify(bundle));
  const { id } = await api('/api/relay/drops', { ciphertext: drop.ciphertext });
  w.given = [{ jwt: chain[chain.length - 1]!, payload, toName, parentJti: payload.parent ?? undefined }, ...w.given];
  await log(w, 'mandate.granted', { to: toName, label: payload.label, jti: payload.jti });
  await saveWallet(w);
  if (toAgent) return { accepted: await api('/api/agent/accept', { dropId: id, key: drop.key }) };
  // The decryption key travels in the URL fragment: the relay only ever sees ciphertext.
  return { link: `${location.origin}/wallet/ravi#drop=${id}&k=${drop.key}` };
}

export async function grant(w: Wallet, to: { name: string; did: string; kind: 'human' | 'ai_agent' }, tpl: TemplateId, caveats: C.MandateCaveats, days: number, cosigners: string[] = []) {
  const now = new Date();
  const kind = (TEMPLATES[tpl] as { raksha?: string }).raksha;
  if (kind === 'cosign') {
    if (!cosigners.length) throw new Error('Open Meena\'s wallet once so she can be added as a co-signer.');
    caveats = { ...caveats, cosign: { threshold: 2, signers: [to.did, ...cosigners] } };
  }
  if (kind === 'incapacity') caveats = { ...caveats, activation: { kind: 'incapacity', attester_categories: ['medical_board'], inactivity_days: 30 } };
  const label = TEMPLATES[tpl].en;
  const { jwt, payload } = await C.issueMandate({
    delegatorKey: w.key.privateKey, delegatorJwk: w.key.publicJwk, delegateJwk: C.jwkFromDid(to.did),
    delegate: { kind: to.kind, name: to.name, ...(to.kind === 'ai_agent' ? { agent_id: 'agent:sahayak' } : {}) },
    scope: TEMPLATES[tpl].scope, caveats, label, template: tpl, validFrom: now, validUntil: new Date(now.getTime() + days * 86400_000), statusBaseUri: statusBase(), now,
  });
  // Delegated credentials must be the primary copies: the chain is rooted in the primary key.
  return registerAndSend(w, [jwt], payload, w.credentials.filter((c) => !c.pairwise), w.name, to.name, to.kind === 'ai_agent');
}

export async function acceptDrop(w: Wallet, id: string, key: string) {
  const { ciphertext } = await api(`/api/relay/drops/${id}`);
  const bundle = JSON.parse(await C.openDrop(ciphertext, key)) as C.MandateBundle;
  const root = C.decodeMandate(bundle.chain[0]!);
  await C.verifyMandateChain(bundle.chain, C.jwkFromDid(root.iss), new Date());
  const last = C.decodeMandate(bundle.chain[bundle.chain.length - 1]!);
  if (last.sub !== w.did) throw new Error('This permission letter was made for someone else.');
  if (!w.held.some((h) => h.jti === last.jti)) {
    w.held = [{ bundle, jti: last.jti, receivedAt: new Date().toISOString() }, ...w.held];
    await log(w, 'mandate.received', { from: bundle.from.name, principal: bundle.principalName, label: last.label, depth: bundle.chain.length });
    await saveWallet(w);
  }
  return bundle;
}

/** Redelegate a held mandate to the agent with narrower scope (attenuation enforced by core + registry). */
export async function redelegate(w: Wallet, held: { bundle: C.MandateBundle }, agentDid: string, claims: Record<string, string[]>, maxUses: number, days: number) {
  const parent = C.decodeMandate(held.bundle.chain[held.bundle.chain.length - 1]!);
  const now = new Date();
  const { jwt, payload } = await C.issueMandate({
    delegatorKey: w.key.privateKey, delegatorJwk: w.key.publicJwk, delegateJwk: C.jwkFromDid(agentDid),
    delegate: { kind: 'ai_agent', name: 'Sahayak AI', agent_id: 'agent:sahayak' },
    scope: { ...parent.scope, claims }, caveats: { ...parent.caveats, max_uses: maxUses, can_redelegate: false },
    label: `${parent.label} — booking`, parent, validFrom: now,
    validUntil: new Date(Math.min(now.getTime() + days * 86400_000, parent.exp * 1000)), statusBaseUri: statusBase(), now,
  });
  return registerAndSend(w, [...held.bundle.chain, jwt], payload, held.bundle.credentials, held.bundle.principalName, 'Sahayak AI', true);
}

export async function revoke(w: Wallet, jti: string) {
  const jwt = await C.createRevocation({ key: w.key.privateKey, jwk: w.key.publicJwk, mandate: jti, now: new Date() });
  const r = await api('/api/status/mandates/revoke', { jwt });
  await log(w, 'mandate.revoked', { jti, cascaded_to: r.cascaded_to });
  await saveWallet(w);
  return r as { cascaded_to: number };
}

export async function inbox(w: Wallet) {
  const auth = await C.createDidAuth({ key: w.key.privateKey, jwk: w.key.publicJwk, aud: 'pratinidhi:inbox', now: new Date() });
  return api<Array<{ ts: string; kind: string; data: Record<string, any> }>>(`/api/inbox?auth=${encodeURIComponent(auth)}`);
}

export async function mandateStatus(jti: string) {
  return api<{ revoked: boolean; uses: number; max_uses: number; exp: number; dormant?: boolean }>(`/api/status/mandates/${jti}`);
}

// ---------------------------------------------------------------- Social recovery
/** While she still has her phone: name guardians (signed with the key her Aadhaar VC is bound to). */
export async function setGuardians(w: Wallet, guardians: string[], threshold: number) {
  const jwt = await C.createGuardianSet({ key: w.key.privateKey, jwk: w.key.publicJwk, guardians, threshold, now: new Date() });
  await api('/api/recovery/guardians', { guardians: jwt });
  w.guardians = { dids: guardians, threshold, at: new Date().toISOString() };
  await log(w, 'shared', { guardians: guardians.length, threshold });
  await saveWallet(w);
}
/** On the new phone: ask the guardians to move the Aadhaar VC to this phone's key. */
export async function startRecovery(w: Wallet, residentId: string) {
  const r = await api<{ id: string; threshold: number; guardians: number }>('/api/recovery', { residentId, auth: await didAuth(w, 'pratinidhi:recovery') });
  w.recovery = { id: r.id, startedAt: new Date().toISOString() };
  await saveWallet(w);
  return r;
}
export async function pollRecovery(w: Wallet) {
  if (!w.recovery) return null;
  const r = await api<{ status: string; approvals: number; threshold: number; guardians: number; offer?: string; deactivated?: number }>(`/api/recovery/${w.recovery.id}?auth=${encodeURIComponent(await didAuth(w, 'pratinidhi:recovery'))}`);
  if (r.offer) {
    await receiveCredential(w, r.offer, C.SIM_ISSUERS.UIDAI, 3);
    await log(w, 'credential.received', { recovered: true, old_copies_revoked: r.deactivated });
    w.recovery = undefined;
    await saveWallet(w);
  }
  return r;
}
export async function approveRecovery(w: Wallet, d: Record<string, any>) {
  const approval = await C.createRecoveryApproval({ key: w.key.privateKey, jwk: w.key.publicJwk, recoveryId: d.rid, newKeyThumbprint: d.new_key, holder: d.holder, now: new Date() });
  await api(`/api/recovery/${d.rid}/approve`, { approval });
  await log(w, 'shared', { recovery_approved_for: d.name, new_key: d.new_key_short });
  await saveWallet(w);
}

// ---------------------------------------------------------------- Offline (QR in, QR out, no network)
export interface OfflineLoaded { request: C.RequestObject; shop: C.OvseRegistration; held: Held }
export async function loadOffline(w: Wallet, code: string): Promise<OfflineLoaded> {
  const { jwt } = await C.unpackQr<{ jwt: string }>('PVR1', code);
  const reg = cachedRegistry();
  if (!reg) throw new Error('Open the wallet once with network so it can save the list of registered shops.');
  const { request } = await C.inspectOfflineRequest(jwt, reg, new Date());
  const shop = reg.ovses.find((o) => o.id === request.client_id)!;
  if (request.dcql_query.credentials.length !== 1) throw new Error('Offline requests ask for one card only.');
  const vct = request.dcql_query.credentials[0]!.meta.vct_values[0]!;
  // Kavach, offline: the shop may ask only what its registration allows for this purpose.
  const allowed = shop.purposes[request.purpose.code]?.[vct] ?? [];
  const extra = request.dcql_query.credentials[0]!.claims.map((c) => c.path[0]!).filter((c) => !allowed.includes(c));
  if (extra.length) throw new Error(`Kavach blocked this: the shop is not registered to ask for ${extra.join(', ')}.`);
  const pick = C.pickPairwiseCopy(w.credentials, w.pairwiseMap ?? {}, request.client_id, vct);
  const c = pick.cred ?? w.credentials.find((x) => x.vct === vct && !x.pairwise);
  if (!c) throw new Error('You do not have the card this shop asks for.');
  if (pick.cred && pick.assignments !== w.pairwiseMap) { w.pairwiseMap = pick.assignments; await saveWallet(w); }
  return { request, shop, held: { id: c.id, vct, sdJwt: c.sdJwt, key: c.key ?? w.key, pairwise: c.pairwise } };
}
export async function shareOffline(w: Wallet, o: OfflineLoaded) {
  const claims = o.request.dcql_query.credentials[0]!.claims.map((c) => c.path[0]!);
  const vp = await C.buildVpToken({ request: o.request, key: o.held.key.privateKey, now: new Date(), selections: [{ queryId: o.request.dcql_query.credentials[0]!.id, sdJwt: o.held.sdJwt, claims }] });
  await log(w, 'shared', { verifier: o.request.client_id, purpose: o.request.purpose.code, claims, offline: true });
  await saveWallet(w);
  return C.packQr('PVP1', vp);
}
