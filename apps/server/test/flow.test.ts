import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from '@pratinidhi/core';
import { createApp } from '../src/app';

const B = 'http://localhost';
const DAY = 86400_000;

describe('end-to-end: issue → delegate → agent books → revoke', async () => {
  const { app } = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'prat-')) });
  const call = async (path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => {
    const r = await app.request(B + path, { method: init?.method ?? (init?.body ? 'POST' : 'GET'), headers: { 'content-type': 'application/json', ...init?.headers }, body: init?.body ? JSON.stringify(init.body) : undefined });
    const text = await r.text();
    let json: any; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json };
  };
  const kamla = await C.generateSigningKey();
  const ravi = await C.generateSigningKey();

  async function issue(offerCode: string, issuer: string) {
    const tok = await call('/api/issuers/token', { body: { code: offerCode } });
    const proof = await C.createIssuanceProof({ key: kamla.privateKey, jwk: kamla.publicJwk, issuer, nonce: tok.json.c_nonce, now: new Date() });
    const cr = await call('/api/issuers/credential', { body: { proofs: { jwt: [proof] } }, headers: { authorization: `Bearer ${tok.json.access_token}` } });
    expect(cr.status).toBe(200);
    return cr.json.credentials[0].credential as string;
  }
  async function present(sessionLink: { request_uri: string }, held: Array<{ vct: string; sdJwt: string }>, key = kamla) {
    const jwt = (await call(sessionLink.request_uri.replace(B, ''))).json as string;
    const reg = (await call('/api/registry')).json as C.RegistrySnapshot;
    const { request, trust } = await C.inspectRequestObject(jwt, async (id) => reg.ovses.find((o) => o.id === id)?.jwk ?? null, new Date());
    const a = await C.assessRequest({ request, trust, registration: reg.ovses.find((o) => o.id === request.client_id) ?? null, held: held.map((h, i) => ({ id: String(i), ...h })), now: new Date() });
    return { a, request };
  }

  const offer = await call('/api/issuers/uidai/offer', { body: { residentId: 'kamla', faceAuth: true } });
  const aadhaar = await issue(offer.json.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'], C.SIM_ISSUERS.UIDAI);

  it('issued Aadhaar VC verifies and is holder-bound; offer is single-use', async () => {
    const reg = (await call('/api/registry')).json as C.RegistrySnapshot;
    const v = await C.verifySdJwt(aadhaar, { resolveIssuerJwk: async () => reg.issuers[0]!.jwks[0]!, now: new Date() });
    expect(v.claims.ResidentName).toBe('Kamla Devi');
    expect(v.claims.AgeAbove75).toBe(true);
    const again = await call('/api/issuers/token', { body: { code: offer.json.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'] } });
    expect(again.status).toBe(400);
  });

  let pmjay = '';
  it('NHA enrolment: Aadhaar VC presentation (AgeAbove75) yields an Ayushman Vay Vandana card', async () => {
    const s = (await call('/api/ovse/ovse:nha-enrolment/requests', { body: { purpose: 'issuance.pmjay_enrolment', claimSets: [['ResidentName', 'AgeAbove75', 'State']] } })).json;
    const { a, request } = await present(s, [{ vct: C.VCT.AADHAAR, sdJwt: aadhaar }]);
    expect(a.canShare).toBe(true);
    const vp = await C.buildVpToken({ request, key: kamla.privateKey, now: new Date(), selections: a.plan.map((p) => ({ queryId: p.queryId, sdJwt: aadhaar, claims: p.claims })) });
    const r = await call(`/api/ovse/requests/${s.id}/response`, { body: { vp_token: vp, state: request.state } });
    expect(r.json.status).toBe('verified');
    expect(r.json.offer).toBeTruthy();
    pmjay = await issue(r.json.offer, C.SIM_ISSUERS.NHA);
  });

  it('junk posted to a public request_uri does not burn the session', async () => {
    const s = (await call('/api/ovse/ovse:nha-enrolment/requests', { body: { purpose: 'issuance.pmjay_enrolment', claimSets: [['ResidentName', 'AgeAbove75']] } })).json;
    const { a, request } = await present(s, [{ vct: C.VCT.AADHAAR, sdJwt: aadhaar }]);
    const junk = await call(`/api/ovse/requests/${s.id}/response`, { body: { vp_token: { aadhaar: ['garbage~'] }, state: request.state } });
    expect(junk.json.status).toBe('rejected');
    const vp = await C.buildVpToken({ request, key: kamla.privateKey, now: new Date(), selections: a.plan.map((p) => ({ queryId: p.queryId, sdJwt: aadhaar, claims: p.claims })) });
    const [r1, r2] = await Promise.all([call(`/api/ovse/requests/${s.id}/response`, { body: { vp_token: vp, state: request.state } }), call(`/api/ovse/requests/${s.id}/response`, { body: { vp_token: vp, state: request.state } })]);
    expect([r1.json.status, r2.json.error].sort()).toEqual(['session.used', 'verified']);
  });

  it('Kavach blocks the fake "KYC update" request', async () => {
    const s = (await call('/api/scam/request', { body: {} })).json;
    const { a } = await present(s, [{ vct: C.VCT.AADHAAR, sdJwt: aadhaar }]);
    expect(a.verdict).toBe('danger');
    expect(a.canShare).toBe(false);
  });

  it('Kamla → Ravi → Sahayak: agent books, replay refused, revoke cascades', async () => {
    const agentInfo = (await call('/api/agent')).json;
    const agentJwk = C.jwkFromDid(agentInfo.did);
    const scope: C.MandateScope = { claims: { [C.VCT.AADHAAR]: ['ResidentName', 'AgeAbove75', 'ResidentImage'], [C.VCT.PMJAY]: ['PmjayId', 'Scheme'] }, purposes: ['healthcare.appointment'], verifier_categories: ['hospital.pmjay'], states: ['RJ'] };
    const now = new Date();
    const root = await C.issueMandate({ delegatorKey: kamla.privateKey, delegatorJwk: kamla.publicJwk, delegateJwk: ravi.publicJwk, delegate: { kind: 'human', name: 'Ravi Kumar' }, scope,
      caveats: { max_uses: 3, can_redelegate: true, max_depth: 2, allow_agents: true }, label: "Amma's eye care", validFrom: now, validUntil: new Date(now.getTime() + 30 * DAY), statusBaseUri: `${B}/api/status/mandates`, now });
    const child = await C.issueMandate({ delegatorKey: ravi.privateKey, delegatorJwk: ravi.publicJwk, delegateJwk: agentJwk, delegate: { kind: 'ai_agent', name: 'Sahayak AI', agent_id: 'agent:sahayak' },
      scope: { ...scope, claims: { [C.VCT.AADHAAR]: ['ResidentName', 'AgeAbove75'], [C.VCT.PMJAY]: ['PmjayId', 'Scheme'] } }, caveats: { max_uses: 1, can_redelegate: false, max_depth: 2, allow_agents: true },
      label: 'Book cataract appointment', parent: root.payload, validFrom: now, validUntil: new Date(now.getTime() + 7 * DAY), statusBaseUri: `${B}/api/status/mandates`, now });
    // child before parent is refused
    expect((await call('/api/status/mandates', { body: { jwt: child.jwt } })).status).toBe(400);
    const reg1 = await call('/api/status/mandates', { body: { jwt: root.jwt } });
    expect(reg1.status).toBe(200);
    expect(await C.verifyInclusion(reg1.json.leaf, reg1.json.log_index, reg1.json.tree_size, reg1.json.inclusion_proof, reg1.json.root_hash)).toBe(true);
    expect((await call('/api/status/mandates', { body: { jwt: child.jwt } })).status).toBe(200);

    const bundle = await C.buildBundle({ chain: [root.jwt, child.jwt], scope: child.payload.scope, credentials: [{ vct: C.VCT.AADHAAR, sdJwt: aadhaar }, { vct: C.VCT.PMJAY, sdJwt: pmjay }], principalName: 'Kamla Devi', from: { name: 'Ravi Kumar', did: C.didFromJwk(ravi.publicJwk) } });
    // A thief re-uploading the chain with their own DID as `from` gains nothing: the server rebinds `from` to the signer.
    const thief = await C.generateSigningKey();
    const spoof = await C.sealDrop(JSON.stringify({ ...bundle, from: { name: 'Thief', did: C.didFromJwk(thief.publicJwk) } }));
    const sid = (await call('/api/relay/drops', { body: { ciphertext: spoof.ciphertext } })).json.id;
    expect((await call('/api/agent/accept', { body: { dropId: sid, key: spoof.key } })).status).toBe(200);
    const thiefAuth = await C.createDidAuth({ key: thief.privateKey, jwk: thief.publicJwk, aud: 'pratinidhi:agent', now: new Date() });
    expect((await call('/api/agent/tasks', { body: { instruction: 'Book an eye check-up', auth: thiefAuth } })).status).toBe(400);
    const drop = await C.sealDrop(JSON.stringify(bundle));
    const { id } = (await call('/api/relay/drops', { body: { ciphertext: drop.ciphertext } })).json;
    expect((await call('/api/agent/accept', { body: { dropId: id, key: drop.key } })).status).toBe(200);

    const agentAuth = async (k: typeof ravi) => C.createDidAuth({ key: k.privateKey, jwk: k.publicJwk, aud: 'pratinidhi:agent', now: new Date() });
    // Strangers (even the principal, who gave the agent nothing directly) cannot instruct the agent
    expect((await call('/api/agent/tasks', { body: { instruction: 'Book an eye check-up', auth: await agentAuth(kamla) } })).status).toBe(400);
    const a1 = await agentAuth(ravi);
    const t1 = (await call('/api/agent/tasks', { body: { instruction: 'Book an eye check-up for Amma at a hospital near Jhunjhunu', auth: a1 } })).json;
    // the same signed instruction token cannot be replayed
    expect((await call('/api/agent/tasks', { body: { instruction: 'Book again', auth: a1 } })).json.error).toBe('didauth.replayed');
    expect(t1.ok, JSON.stringify(t1.trace)).toBe(true);
    const sess = (await call(`/api/ovse/requests/${t1.session}`)).json;
    expect(sess.result.credentials[0].disclosed.ResidentName).not.toBe('Kamla Devi'); // public view is masked
    expect(sess.result.actor.kind).toBe('delegate');
    expect(Object.keys(sess.result.credentials[0].disclosed).sort()).toEqual(['AgeAbove75', 'ResidentName']);
    const receipt = C.peekReceipt(sess.receipt);
    expect(receipt.actor.kind).toBe('delegate');
    expect(receipt.purpose.service?.id).toBe('eye-appointment');
    expect(receipt.outcome?.policy_digest).toBe(await C.servicePolicyDigest(C.getServicePolicy('eye-appointment')));
    expect(t1.trace).toContainEqual(expect.objectContaining({ step: 'Plan minimum evidence', ok: true }));
    // The agent reports the service adapter's answer; verification alone is not a completed booking.
    expect(t1.trace).toContainEqual(expect.objectContaining({ step: 'Hand to service', detail: expect.stringMatching(/Simulated service desk reference SIM-EYE-.*: submitted\. Not complete/) }));
    const journey = (await call(`/api/services/journeys/${t1.journey}`)).json;
    expect(journey.consent.actor).toEqual({ kind: 'delegate', delegates: [{ name: 'Ravi Kumar', kind: 'human' }, { name: 'Sahayak AI', kind: 'ai_agent' }] });
    expect(journey.journey).toMatchObject({ completed: false, simulated: true });
    expect(journey.action).toMatchObject({ simulated: true, request_ref: t1.session });

    // Kamla's inbox got the receipt
    const auth = await C.createDidAuth({ key: kamla.privateKey, jwk: kamla.publicJwk, aud: 'pratinidhi:inbox', now: new Date() });
    const inbox = (await call(`/api/inbox?auth=${encodeURIComponent(auth)}`)).json;
    expect(inbox.some((m: any) => m.kind === 'mandate.used')).toBe(true);

    // max_uses=1 → second task fails
    const t2 = (await call('/api/agent/tasks', { body: { instruction: 'Book another eye appointment', auth: await agentAuth(ravi) } })).json;
    expect(t2.ok).toBe(false);

    // Ravi cannot revoke Kamla's root; Kamla can, cascading to the agent link
    const bad = await C.createRevocation({ key: ravi.privateKey, jwk: ravi.publicJwk, mandate: root.payload.jti, now: new Date() });
    expect((await call('/api/status/mandates/revoke', { body: { jwt: bad } })).status).toBe(400);
    const rev = await C.createRevocation({ key: kamla.privateKey, jwk: kamla.publicJwk, mandate: root.payload.jti, now: new Date() });
    const rv = await call('/api/status/mandates/revoke', { body: { jwt: rev } });
    expect(rv.json.cascaded_to).toBe(1);
    expect((await call(`/api/status/mandates/${child.payload.jti}`)).json.revoked).toBe(true);
    const ravAuth = await C.createDidAuth({ key: ravi.privateKey, jwk: ravi.publicJwk, aud: 'pratinidhi:inbox', now: new Date() });
    expect((await call(`/api/inbox?auth=${encodeURIComponent(ravAuth)}`)).json.some((m: any) => m.kind === 'mandate.revoked')).toBe(true);
  });
});
