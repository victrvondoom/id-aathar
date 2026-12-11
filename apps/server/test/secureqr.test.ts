import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from '@pratinidhi/core';
import { createApp } from '../src/app';

const B = 'http://t.local';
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

  it('a photocopy is not enough: wrong mobile is refused, then the QR locks', async () => {
    const own = (await call('/api/demo/secure-qr/ravi')).json as { qr: string; mobile: string };
    for (let i = 0; i < 5; i++) expect((await call('/api/issuers/uidai/secure-qr/offer', { qr: own.qr, mobile: '9999999999' })).json.error).toBe('secureqr.mobile_mismatch');
    expect((await call('/api/issuers/uidai/secure-qr/offer', { qr: own.qr, mobile: own.mobile })).json.error).toBe('secureqr.locked');
  });

  it('a QR signed by an unknown key is refused', async () => {
    const k = await C.generateSecureQrSigner();
    const forged = await C.encodeSecureQr({ privateKey: k.privateKey, mobile: '9000004821', fields: { referenceid: '48212026120810150012', name: 'Kamla Devi', dob: '14-03-1950', gender: 'F' } });
    const r = await call('/api/issuers/uidai/secure-qr/offer', { qr: forged, mobile: '9000004821' });
    expect(r.status).toBe(400);
    expect(r.json.error).toBe('secureqr.signature_invalid');
  });

  it('the right mobile gets a holder-bound SD-JWT VC carrying the QR evidence', async () => {
    const o = await call('/api/issuers/uidai/secure-qr/offer', { qr: demo.qr, mobile: demo.mobile });
    expect(o.status).toBe(200);
    const holder = await C.generateSigningKey();
    const tok = (await call('/api/issuers/token', { code: o.json.grants[PRE]['pre-authorized_code'] })).json;
    const proof = await C.createIssuanceProof({ key: holder.privateKey, jwk: holder.publicJwk, issuer: C.SIM_ISSUERS.UIDAI, nonce: tok.c_nonce, now: clock });
    const cred = (await call('/api/issuers/credential', { proofs: { jwt: [proof] } }, { authorization: `Bearer ${tok.access_token}` })).json.credentials[0].credential as string;
    const reg = (await call('/api/registry')).json as C.RegistrySnapshot;
    const v = await C.verifySdJwt(cred, { resolveIssuerJwk: async (iss) => reg.issuers.find((x) => x.id === iss)!.jwks[0]!, now: clock });
    expect(v.claims).toMatchObject({ ResidentName: 'Kamla Devi', Dob: '1950-03-14', MaskedUID: 'xxxx-xxxx-4821', State: 'RJ', AgeAbove75: true });
    expect(String(v.claims.ResidentImage)).toMatch(/^data:image\/svg\+xml;base64,/);
    expect((v.payload as any).evidence[0]).toMatchObject({ type: 'aadhaar_secure_qr', simulated: true, holder_check: 'registered_mobile' });
  });

  it('with PRATINIDHI_DEMO=0 there is no demo signer and no sample QR', async () => {
    const prod = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'sqr-p-')), demo: false, rateLimit: false });
    expect((await prod.app.request(B + '/api/demo/secure-qr/kamla')).status).toBe(403);
    const a = (await (await prod.app.request(B + '/api/issuers/uidai/secure-qr/anchors')).json()) as { anchors: unknown[] };
    expect(a.anchors).toHaveLength(0);
    const r = await prod.app.request(B + '/api/issuers/uidai/secure-qr/offer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ qr: demo.qr, mobile: demo.mobile }) });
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
  const qrVc = await issue(await call('/api/issuers/uidai/secure-qr/offer', { qr: demo.qr, mobile: demo.mobile }));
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
