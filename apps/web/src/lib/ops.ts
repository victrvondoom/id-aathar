import * as C from '@pratinidhi/core';
import { api } from './api';
import { log, saveWallet, type Wallet } from './store';

const PREAUTH = 'urn:ietf:params:oauth:grant-type:pre-authorized_code';
const statusBase = () => `${location.origin}/api/status/mandates`;
let registryCache: C.RegistrySnapshot | null = null;
export async function registry() {
  return (registryCache ??= await api<C.RegistrySnapshot>('/api/registry'));
}

/** OID4VCI pre-authorised code flow with a proof of possession of the wallet key. */
export async function receiveCredential(w: Wallet, code: string, issuer: string) {
  const tok = await api('/api/issuers/token', { code });
  const proof = await C.createIssuanceProof({ key: w.key.privateKey, jwk: w.key.publicJwk, issuer, nonce: tok.c_nonce, now: new Date() });
  const { credentials } = await api('/api/issuers/credential', { proofs: { jwt: [proof] } }, { authorization: `Bearer ${tok.access_token}` });
  const sdJwt = credentials[0].credential as string;
  const reg = await registry();
  const v = await C.verifySdJwt(sdJwt, { resolveIssuerJwk: async (iss) => reg.issuers.find((i) => i.id === iss)!.jwks[0]!, now: new Date() });
  w.credentials = [...w.credentials.filter((c) => c.vct !== v.payload.vct), { id: crypto.randomUUID(), vct: v.payload.vct as string, sdJwt, receivedAt: new Date().toISOString() }];
  await log(w, 'credential.received', { vct: v.payload.vct, issuer: v.payload.iss });
  await saveWallet(w);
}

export async function getAadhaar(w: Wallet, residentId: string) {
  const offer = await api('/api/issuers/uidai/offer', { residentId, faceAuth: true });
  await receiveCredential(w, offer.grants[PREAUTH]['pre-authorized_code'], C.SIM_ISSUERS.UIDAI);
}

export interface LoadedRequest { jwt: string; request: C.RequestObject; trust: C.RequestTrust; registration: C.OvseRegistration | null; assessment: C.KavachAssessment }
export async function loadRequest(w: Wallet, requestUri: string): Promise<LoadedRequest> {
  const u = new URL(requestUri, location.origin);
  if (u.origin !== location.origin) throw new Error('This demo wallet only fetches requests from its own server.');
  const jwt = await (await fetch(u.pathname)).text();
  const reg = await registry();
  const { request, trust } = await C.inspectRequestObject(jwt, async (id) => reg.ovses.find((o) => o.id === id && o.status === 'active')?.jwk ?? null, new Date());
  const registration = trust === 'registered' ? reg.ovses.find((o) => o.id === request.client_id) ?? null : null;
  const assessment = await C.assessRequest({ request, trust, registration, held: w.credentials.map((c) => ({ id: c.id, vct: c.vct, sdJwt: c.sdJwt })), now: new Date() });
  return { jwt, request, trust, registration, assessment };
}

export async function share(w: Wallet, r: LoadedRequest) {
  if (!r.assessment.canShare) throw new Error('Kavach blocked this request');
  const vp = await C.buildVpToken({
    request: r.request, key: w.key.privateKey, now: new Date(),
    selections: r.assessment.plan.map((p) => ({ queryId: p.queryId, sdJwt: w.credentials.find((c) => c.id === p.credentialId)!.sdJwt, claims: p.claims })),
  });
  const res = await api(r.request.response_uri, { vp_token: vp });
  if (res.receipt) w.receipts = [res.receipt, ...w.receipts];
  await log(w, 'shared', { verifier: r.request.client_id, purpose: r.request.purpose?.code, claims: r.assessment.plan.flatMap((p) => p.claims), status: res.status });
  if (res.offer) await receiveCredential(w, res.offer, C.SIM_ISSUERS.NHA);
  await saveWallet(w);
  return res as { status: string; result: C.VerificationResult; offer?: string };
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

export async function grant(w: Wallet, to: { name: string; did: string; kind: 'human' | 'ai_agent' }, tpl: TemplateId, caveats: C.MandateCaveats, days: number) {
  const now = new Date();
  const label = TEMPLATES[tpl].en;
  const { jwt, payload } = await C.issueMandate({
    delegatorKey: w.key.privateKey, delegatorJwk: w.key.publicJwk, delegateJwk: C.jwkFromDid(to.did),
    delegate: { kind: to.kind, name: to.name, ...(to.kind === 'ai_agent' ? { agent_id: 'agent:sahayak' } : {}) },
    scope: TEMPLATES[tpl].scope, caveats, label, template: tpl, validFrom: now, validUntil: new Date(now.getTime() + days * 86400_000), statusBaseUri: statusBase(), now,
  });
  return registerAndSend(w, [jwt], payload, w.credentials, w.name, to.name, to.kind === 'ai_agent');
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
  return api<{ revoked: boolean; uses: number; max_uses: number; exp: number }>(`/api/status/mandates/${jti}`);
}
