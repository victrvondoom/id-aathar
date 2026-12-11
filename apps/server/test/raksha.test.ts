import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from '@pratinidhi/core';
import { createApp } from '../src/app';

const B = 'http://localhost';
const DAY = 86400_000;

describe('Raksha end-to-end', async () => {
  let clock = new Date();
  const { app } = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'raksha-')), now: () => clock });
  const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.request(B + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const kamla = await C.generateSigningKey();
  const ravi = await C.generateSigningKey();
  const meena = await C.generateSigningKey();
  const did = (k: C.SigningKey) => C.didFromJwk(k.publicJwk);
  const auth = (k: C.SigningKey, aud: string) => C.createDidAuth({ key: k.privateKey, jwk: k.publicJwk, aud, now: clock });

  // Batch issuance: primary + 2 pairwise copies
  const pairwise = [await C.generateSigningKey(), await C.generateSigningKey()];
  const offer = await call('/api/issuers/uidai/offer', { residentId: 'kamla', faceAuth: true });
  const tok = (await call('/api/issuers/token', { code: offer.json.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'] })).json;
  const proofs = await Promise.all([kamla, ...pairwise].map((k) => C.createIssuanceProof({ key: k.privateKey, jwk: k.publicJwk, issuer: C.SIM_ISSUERS.UIDAI, nonce: tok.c_nonce, now: clock })));
  const issued = await call('/api/issuers/credential', { proofs: { jwt: proofs } }, { authorization: `Bearer ${tok.access_token}` });
  const [aadhaar, copyA, copyB] = (issued.json.credentials as Array<{ credential: string }>).map((c) => c.credential) as [string, string, string];

  async function grant(scope: C.MandateScope, caveats: Partial<C.MandateCaveats>, label: string) {
    const m = await C.issueMandate({ delegatorKey: kamla.privateKey, delegatorJwk: kamla.publicJwk, delegateJwk: ravi.publicJwk, delegate: { kind: 'human', name: 'Ravi Kumar' },
      scope, caveats: { max_uses: 5, can_redelegate: false, max_depth: 1, allow_agents: false, ...caveats }, label, validFrom: clock, validUntil: new Date(clock.getTime() + 300 * DAY), statusBaseUri: `${B}/api/status/mandates`, now: clock });
    expect((await call('/api/status/mandates', { jwt: m.jwt })).status).toBe(200);
    return m;
  }
  async function session(ovse: string, purpose: string, claims: string[]) {
    const s = (await call(`/api/ovse/${ovse}/requests`, { purpose, claimSets: [claims] })).json;
    const jwt = (await Promise.resolve(app.request(s.request_uri)).then((r) => r.text()));
    return { id: s.id as string, request: (C.peekJwt(jwt, 'req').payload as unknown as C.RequestObject), claims };
  }
  const asDelegate = async (s: Awaited<ReturnType<typeof session>>, m: { jwt: string }, extra: { approvals?: string[]; presence?: string } = {}) => {
    const sd = await C.selectDisclosures(aadhaar, s.claims);
    const vp = await C.buildVpToken({ request: s.request, key: ravi.privateKey, now: clock, chain: [m.jwt], selections: [{ queryId: 'aadhaar', sdJwt: sd, claims: s.claims }], ...extra });
    return (await call(`/api/ovse/requests/${s.id}/response`, { vp_token: vp, state: s.request.state })).json;
  };
  const inbox = async (k: C.SigningKey) => (await call(`/api/inbox?auth=${encodeURIComponent(await auth(k, 'pratinidhi:inbox'))}`)).json as Array<{ kind: string; data: any }>;

  it('issues unlinkable copies, each bound to its own key', async () => {
    expect(issued.json.credentials).toHaveLength(3);
    const ids = [aadhaar, copyA, copyB].map((t) => C.peekJwt<any>(C.splitSdJwt(t).jwt, 'x').payload);
    expect(new Set(ids.map((p) => p.id)).size).toBe(3);
    expect(new Set(ids.map((p) => p.status.status_list.idx)).size).toBe(3);
  });

  it('₹80,000 withdrawal: Ravi alone is refused; with Meena co-signing it goes through', async () => {
    const m = await grant({ claims: { [C.VCT.AADHAAR]: ['ResidentName', 'MaskedUID'] }, purposes: ['banking.high_value_withdrawal'], verifier_categories: ['bank'], states: ['RJ'] },
      { cosign: { threshold: 2, signers: [did(ravi), did(meena)] } }, 'Large withdrawals (2-of-2)');
    const s = await session('ovse:aravali-kisan-bank', 'banking.high_value_withdrawal', ['ResidentName', 'MaskedUID']);
    expect((await asDelegate(s, m)).result.error.code).toBe('cosign.insufficient');
    const ask = (await call('/api/asks', { kind: 'cosign', rid: s.id, mandate: m.payload.jti, auth: await auth(ravi, 'pratinidhi:ask') })).json;
    const note = (await inbox(meena)).find((n) => n.kind === 'cosign.requested')!;
    expect(note.data.verifier).toContain('Aravali');
    const approval = await C.createApproval({ key: meena.privateKey, jwk: meena.publicJwk, mandate: note.data.mandate, clientId: note.data.client_id, nonce: note.data.nonce, purpose: note.data.purpose.code, now: clock });
    // Kamla is not a co-signer: her approval is refused at the ask
    // An approval made for another request (or letter, or verifier) is refused, not stored as if it were consent.
    const misbound = await C.createApproval({ key: meena.privateKey, jwk: meena.publicJwk, mandate: note.data.mandate, clientId: note.data.client_id, nonce: 'some-other-request', purpose: note.data.purpose.code, now: clock });
    expect((await call(`/api/asks/${ask.id}/answer`, { token: misbound })).json.error).toBe('ask.answer_mismatch');
    const kamlaApproval = await C.createApproval({ key: kamla.privateKey, jwk: kamla.publicJwk, mandate: note.data.mandate, clientId: note.data.client_id, nonce: note.data.nonce, purpose: note.data.purpose.code, now: clock });
    expect((await call(`/api/asks/${ask.id}/answer`, { token: kamlaApproval })).status).toBe(400);
    expect((await call(`/api/asks/${ask.id}/answer`, { token: approval })).json.answered).toBe(1);
    const approvals = (await call(`/api/asks/${ask.id}`)).json.answers;
    const r = await asDelegate(s, m, { approvals });
    expect(r.status, JSON.stringify(r.result.error)).toBe('verified');
    expect(r.result.checks.some((c: any) => c.id === 'family_cosign')).toBe(true);
  });

  it('life certificate: nominee submits, Kamla confirms in person; after death registration nothing works', async () => {
    const m = await grant({ claims: { [C.VCT.AADHAAR]: ['ResidentName', 'MaskedUID'] }, purposes: ['pension.life_certificate', 'pds.ration_collection'], verifier_categories: ['pension', 'fps'], states: ['RJ'] }, {}, 'Pension & ration nominee');
    const s = await session('ovse:rj-pension-office', 'pension.life_certificate', ['ResidentName', 'MaskedUID']);
    expect(s.request.purpose.presence_required).toBe(true);
    expect((await asDelegate(s, m)).result.error.code).toBe('presence.missing');
    const ask = (await call('/api/asks', { kind: 'presence', rid: s.id, mandate: m.payload.jti, auth: await auth(ravi, 'pratinidhi:ask') })).json;
    const note = (await inbox(kamla)).find((n) => n.kind === 'presence.requested')!;
    // Ravi cannot answer his own presence ask
    const fake = await C.createPresence({ key: ravi.privateKey, clientId: note.data.client_id, nonce: note.data.nonce, now: clock });
    expect((await call(`/api/asks/${ask.id}/answer`, { token: fake })).status).toBe(400);
    const real = await C.createPresence({ key: kamla.privateKey, clientId: note.data.client_id, nonce: note.data.nonce, now: clock });
    expect((await call(`/api/asks/${ask.id}/answer`, { token: real })).status).toBe(200);
    const r = await asDelegate(s, m, { presence: (await call(`/api/asks/${ask.id}`)).json.answers[0] });
    expect(r.status, JSON.stringify(r.result.error)).toBe('verified');

    // Ration collection needs no presence (that's what a PDS nominee is for)
    const rs = await session('ovse:fps-jhunjhunu-112', 'pds.ration_collection', ['ResidentName', 'MaskedUID']);
    expect((await asDelegate(rs, m)).status).toBe('verified');

    // Death registration deactivates every copy: the nominee can no longer collect ration
    expect((await call('/api/issuers/uidai/death-registration', { residentId: 'kamla' })).json.deactivated).toBe(3);
    const after = await session('ovse:fps-jhunjhunu-112', 'pds.ration_collection', ['ResidentName', 'MaskedUID']);
    expect((await asDelegate(after, m)).result.error.code).toBe('vp.credential_inactive');
  });
});

describe('Raksha: incapacity switch', async () => {
  let clock = new Date('2027-01-01T00:00:00Z');
  const { app } = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'raksha2-')), now: () => clock });
  const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.request(B + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const kamla = await C.generateSigningKey();
  const ravi = await C.generateSigningKey();
  const offer = await call('/api/issuers/uidai/offer', { residentId: 'kamla', faceAuth: true });
  const tok = (await call('/api/issuers/token', { code: offer.json.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'] })).json;
  const proof = await C.createIssuanceProof({ key: kamla.privateKey, jwk: kamla.publicJwk, issuer: C.SIM_ISSUERS.UIDAI, nonce: tok.c_nonce, now: clock });
  const aadhaar = (await call('/api/issuers/credential', { proofs: { jwt: [proof] } }, { authorization: `Bearer ${tok.access_token}` })).json.credentials[0].credential as string;

  async function grantDormant() {
    const m = await C.issueMandate({ delegatorKey: kamla.privateKey, delegatorJwk: kamla.publicJwk, delegateJwk: ravi.publicJwk, delegate: { kind: 'human', name: 'Ravi Kumar' },
      scope: { claims: { [C.VCT.AADHAAR]: ['ResidentName', 'ResidentImage', 'MaskedUID'] }, purposes: ['banking.document_collection'], verifier_categories: ['bank'], states: ['RJ'] },
      caveats: { max_uses: 5, can_redelegate: false, max_depth: 1, allow_agents: false, activation: { kind: 'incapacity', attester_categories: ['medical_board'], inactivity_days: 30 } },
      label: 'If I cannot decide (MHCA nominated representative)', validFrom: clock, validUntil: new Date(clock.getTime() + 365 * DAY), statusBaseUri: `${B}/api/status/mandates`, now: clock });
    await call('/api/status/mandates', { jwt: m.jwt });
    return m;
  }
  async function tryUse(m: { jwt: string }) {
    const s = (await call('/api/ovse/ovse:aravali-kisan-bank/requests', { purpose: 'banking.document_collection', claimSets: [['ResidentName', 'ResidentImage', 'MaskedUID']] })).json;
    const request = (C.peekJwt(await Promise.resolve(app.request(s.request_uri)).then((r) => r.text()), 'req').payload as unknown as C.RequestObject);
    const vp = await C.buildVpToken({ request, key: ravi.privateKey, now: clock, chain: [m.jwt], selections: [{ queryId: 'aadhaar', sdJwt: aadhaar, claims: ['ResidentName', 'ResidentImage', 'MaskedUID'] }] });
    return (await call(`/api/ovse/requests/${s.id}/response`, { vp_token: vp, state: request.state })).json;
  }

  it('stays dormant while Kamla checks in; activates after 30 silent days', async () => {
    const m = await grantDormant();
    expect((await tryUse(m)).result.error.code).toBe('status.dormant');
    clock = new Date(clock.getTime() + 20 * DAY);
    await call('/api/status/heartbeat', { auth: await C.createDidAuth({ key: kamla.privateKey, jwk: kamla.publicJwk, aud: 'pratinidhi:heartbeat', now: clock }) });
    clock = new Date(clock.getTime() + 20 * DAY); // 40 days since grant, but only 20 since check-in
    expect((await tryUse(m)).result.error.code).toBe('status.dormant');
    clock = new Date(clock.getTime() + 11 * DAY);
    expect((await tryUse(m)).status).toBe('verified');
  });

  it('activates on a medical board attestation; a non-board OVSE cannot activate it', async () => {
    const m = await grantDormant();
    const hospitalAtt = await C.createIncapacityAttestation({ key: (await C.generateSigningKey()).privateKey, attester: 'ovse:drishti-eye-hospital', principalDid: C.didFromJwk(kamla.publicJwk), mandate: m.payload.jti, basis: 'x', now: clock });
    expect((await call(`/api/status/mandates/${m.payload.jti}/activate`, { attestation: hospitalAtt })).json.error).toBe('incapacity.attester_unknown');
    expect((await tryUse(m)).result.error.code).toBe('status.dormant');
    const board = await call('/api/ovse/ovse:jhunjhunu-medical-board/attest', { mandate: m.payload.jti, basis: 'Assessment under Mental Healthcare Act 2017, s.81' });
    expect(board.status).toBe(200);
    expect((await tryUse(m)).status).toBe('verified');
  });
});
