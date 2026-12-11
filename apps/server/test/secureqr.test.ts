import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from '@pratinidhi/core';
import { createApp } from '../src/app';

const B = 'http://localhost';
const PRE = 'urn:ietf:params:oauth:grant-type:pre-authorized_code';

describe('Secure QR → Aadhaar VC bridge', async () => {
  const clock = new Date();
  const dir = mkdtempSync(join(tmpdir(), 'sqr-'));
  const { app } = await createApp({ dataDir: dir, now: () => clock, rateLimit: false });
  const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.request(B + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json()) as any };
  };
  const demo = (await call('/api/demo/secure-qr/kamla')).json as { qr: string; mobile: string };
  const anchors = (await call('/api/issuers/uidai/secure-qr/anchors')).json.anchors as C.SecureQrAnchor[];

  it('the wallet can verify the QR on-device against the published anchors', async () => {
    const d = await C.verifySecureQr(demo.qr, anchors);
    expect(d.fields.name).toBe('Kamla Devi');
    expect(d.signer.simulated).toBe(true);
    expect(d.signer.name).toMatch(/simulated/i);
  });

  it('a wrong mobile number is refused, then the QR locks', async () => {
    const own = (await call('/api/demo/secure-qr/ravi')).json as { qr: string; mobile: string };
    for (let i = 0; i < 5; i++) expect((await call('/api/issuers/uidai/secure-qr/otp', { qr: own.qr, mobile: '9999999999' })).json.error).toBe('secureqr.mobile_mismatch');
    const locked = await call('/api/issuers/uidai/secure-qr/otp', { qr: own.qr, mobile: own.mobile });
    expect(locked.status).toBe(429);
    expect(locked.json.error).toBe('secureqr.locked');
  });

  it('a photocopy is not enough: knowing the mobile number only sends a code to that SIM', async () => {
    const q = (await call('/api/demo/secure-qr/meena')).json as { qr: string; mobile: string };
    const sent = await call('/api/issuers/uidai/secure-qr/otp', { qr: q.qr, mobile: q.mobile });
    expect(sent.status).toBe(200);
    expect(sent.json.sent_to).toMatch(/^•+6402$/);
    expect(sent.json.simulated_sms.code).toMatch(/^\d{6}$/); // demo mode only: the "SMS" is shown on screen
    const wrong = sent.json.simulated_sms.code === '000000' ? '000001' : '000000';
    const r1 = await call('/api/issuers/uidai/secure-qr/offer', { challenge: sent.json.challenge, code: wrong });
    expect(r1.json.error).toBe('secureqr.otp_mismatch');
    expect(r1.json.message).toMatch(/2 tries left/);
    await call('/api/issuers/uidai/secure-qr/offer', { challenge: sent.json.challenge, code: wrong });
    expect((await call('/api/issuers/uidai/secure-qr/offer', { challenge: sent.json.challenge, code: wrong })).json.message).toMatch(/ask for a new one/);
    // Three strikes and the challenge is gone: even the right code no longer works.
    expect((await call('/api/issuers/uidai/secure-qr/offer', { challenge: sent.json.challenge, code: sent.json.simulated_sms.code })).json.error).toBe('secureqr.otp_expired');
  });

  it('codes are throttled per QR and expire after five minutes', async () => {
    const c2 = new Date(clock);
    const { app: a2 } = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'sqr-t-')), now: () => c2, rateLimit: false, persist: false });
    const post = async (path: string, body: unknown) => (await (await a2.request(B + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as any;
    const q = (await (await a2.request(B + '/api/demo/secure-qr/ravi')).json()) as { qr: string; mobile: string };
    const first = await post('/api/issuers/uidai/secure-qr/otp', { qr: q.qr, mobile: q.mobile });
    await post('/api/issuers/uidai/secure-qr/otp', { qr: q.qr, mobile: q.mobile });
    await post('/api/issuers/uidai/secure-qr/otp', { qr: q.qr, mobile: q.mobile });
    expect((await post('/api/issuers/uidai/secure-qr/otp', { qr: q.qr, mobile: q.mobile })).error).toBe('secureqr.otp_throttled');
    c2.setTime(c2.getTime() + 6 * 60_000);
    expect((await post('/api/issuers/uidai/secure-qr/offer', { challenge: first.challenge, code: first.simulated_sms.code })).error).toBe('secureqr.otp_expired');
    c2.setTime(c2.getTime() + 10 * 60_000); // the 15-minute window has passed: a new code may be sent
    expect((await post('/api/issuers/uidai/secure-qr/otp', { qr: q.qr, mobile: q.mobile })).challenge).toBeTruthy();
  });

  it('with an SMS gateway configured, the code goes only to the phone', async () => {
    const outbox: Array<{ to: string; text: string }> = [];
    const { app: a3 } = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'sqr-s-')), rateLimit: false, persist: false, sms: async (to, text) => { outbox.push({ to, text }); } });
    const q = (await (await a3.request(B + '/api/demo/secure-qr/kamla')).json()) as { qr: string; mobile: string };
    const r = (await (await a3.request(B + '/api/issuers/uidai/secure-qr/otp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ qr: q.qr, mobile: q.mobile }) })).json()) as any;
    expect(r.simulated_sms).toBeUndefined();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.to).toBe(q.mobile);
    expect(outbox[0]!.text).toMatch(/^\d{6} is your code/);
  });

  it('a QR signed by an unknown key is refused', async () => {
    const k = await C.generateSecureQrSigner();
    const forged = await C.encodeSecureQr({ privateKey: k.privateKey, mobile: '9000004821', fields: { referenceid: '48212026120810150012', name: 'Kamla Devi', dob: '14-03-1950', gender: 'F' } });
    const r = await call('/api/issuers/uidai/secure-qr/otp', { qr: forged, mobile: '9000004821' });
    expect(r.status).toBe(400);
    expect(r.json.error).toBe('secureqr.signature_invalid');
  });

  it('the right mobile and code get a holder-bound SD-JWT VC carrying the QR evidence', async () => {
    const sent = (await call('/api/issuers/uidai/secure-qr/otp', { qr: demo.qr, mobile: demo.mobile })).json;
    const o = await call('/api/issuers/uidai/secure-qr/offer', { challenge: sent.challenge, code: sent.simulated_sms.code });
    expect(o.status).toBe(200);
    // The challenge is single-use.
    expect((await call('/api/issuers/uidai/secure-qr/offer', { challenge: sent.challenge, code: sent.simulated_sms.code })).json.error).toBe('secureqr.otp_expired');
    const holder = await C.generateSigningKey();
    const tok = (await call('/api/issuers/token', { code: o.json.grants[PRE]['pre-authorized_code'] })).json;
    const proof = await C.createIssuanceProof({ key: holder.privateKey, jwk: holder.publicJwk, issuer: C.SIM_ISSUERS.UIDAI, nonce: tok.c_nonce, now: clock });
    const cred = (await call('/api/issuers/credential', { proofs: { jwt: [proof] } }, { authorization: `Bearer ${tok.access_token}` })).json.credentials[0].credential as string;
    const reg = (await call('/api/registry')).json as C.RegistrySnapshot;
    const v = await C.verifySdJwt(cred, { resolveIssuerJwk: async (iss) => reg.issuers.find((x) => x.id === iss)!.jwks[0]!, now: clock });
    expect(v.claims).toMatchObject({ ResidentName: 'Kamla Devi', Dob: '1950-03-14', MaskedUID: 'xxxx-xxxx-4821', State: 'RJ', AgeAbove75: true });
    expect(String(v.claims.ResidentImage)).toMatch(/^data:image\/svg\+xml;base64,/);
    expect((v.payload as any).evidence[0]).toMatchObject({ type: 'aadhaar_secure_qr', simulated: true, holder_check: 'registered_mobile_otp' });
  });

  it('with PRATINIDHI_DEMO=0 there is no demo signer and no sample QR', async () => {
    const prod = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'sqr-p-')), demo: false, rateLimit: false });
    expect((await prod.app.request(B + '/api/demo/secure-qr/kamla')).status).toBe(403);
    const a = (await (await prod.app.request(B + '/api/issuers/uidai/secure-qr/anchors')).json()) as { anchors: unknown[] };
    expect(a.anchors).toHaveLength(0);
    const r = await prod.app.request(B + '/api/issuers/uidai/secure-qr/otp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ qr: demo.qr, mobile: demo.mobile }) });
    expect(((await r.json()) as any).error).toBe('secureqr.signature_invalid');
  });
});

describe('assurance levels: the bank needs a face-verified Aadhaar', async () => {
  const { app } = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'asr-')), rateLimit: false });
  const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.request(B + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text(); try { return JSON.parse(text); } catch { return text; }
  };
  const holder = await C.generateSigningKey();
  const issue = async (offer: any) => {
    const tok = await call('/api/issuers/token', { code: offer.grants[PRE]['pre-authorized_code'] });
    const proof = await C.createIssuanceProof({ key: holder.privateKey, jwk: holder.publicJwk, issuer: C.SIM_ISSUERS.UIDAI, nonce: tok.c_nonce, now: new Date() });
    return (await call('/api/issuers/credential', { proofs: { jwt: [proof] } }, { authorization: `Bearer ${tok.access_token}` })).credentials[0].credential as string;
  };
  const demo = await call('/api/demo/secure-qr/ravi');
  const sent = await call('/api/issuers/uidai/secure-qr/otp', { qr: demo.qr, mobile: demo.mobile });
  const qrVc = await issue(await call('/api/issuers/uidai/secure-qr/offer', { challenge: sent.challenge, code: sent.simulated_sms.code }));
  const faceVc = await issue(await call('/api/issuers/uidai/offer', { residentId: 'ravi', faceAuth: true }));
  const reg = (await call('/api/registry')) as C.RegistrySnapshot;
  async function tryBank(sdJwt: string, purpose = 'banking.document_collection') {
    const s = await call('/api/ovse/ovse:aravali-kisan-bank/requests', { purpose, claimSets: [['ResidentName', 'MaskedUID']] });
    const jwt = await call(s.request_uri.replace(B, ''));
    const { request, trust } = await C.inspectRequestObject(jwt, async (id) => reg.ovses.find((o) => o.id === id)?.jwk ?? null, new Date());
    const a = await C.assessRequest({ request, trust, registration: reg.ovses.find((o) => o.id === request.client_id) ?? null, held: [{ id: '0', vct: C.VCT.AADHAAR, sdJwt }], now: new Date() });
    const vp = await C.buildVpToken({ request, key: holder.privateKey, now: new Date(), selections: [{ queryId: 'aadhaar', sdJwt, claims: ['ResidentName', 'MaskedUID'] }] });
    return { a, request, r: await call(`/api/ovse/requests/${s.id}/response`, { vp_token: vp, state: request.state }) };
  }

  it('credentials state how the holder was checked', () => {
    const p = (t: string) => C.peekJwt<any>(C.splitSdJwt(t).jwt, 'x').payload;
    expect(p(qrVc).assurance).toBe('substantial');
    expect(p(faceVc).assurance).toBe('high');
  });

  it('Kavach warns before sharing a Secure-QR VC with the bank, and the bank refuses it', async () => {
    const { a, request, r } = await tryBank(qrVc);
    expect(request.purpose.min_assurance).toBe('high');
    expect(a.canShare).toBe(false);
    expect(a.findings.map((f) => f.code)).toContain('credential.assurance_low');
    expect(r.status).toBe('rejected');
    expect(r.result.error.code).toBe('vp.assurance_insufficient');
  });

  it('the face-verified VC is accepted by the bank', async () => {
    const { a, r } = await tryBank(faceVc);
    expect(a.canShare).toBe(true);
    expect(r.status).toBe('verified');
    expect(r.result.checks.some((c: { id: string }) => c.id === 'assurance')).toBe(true);
  });
});
