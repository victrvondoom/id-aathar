import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from '@pratinidhi/core';
import { createApp } from '../src/app';

const B = 'http://localhost';
const HOSPITAL = 'ovse:drishti-eye-hospital';

async function world(opts: { uidaiAllowBearer?: boolean; uidaiVcJwks?: string } = {}) {
  const { app } = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'prat-uidai-')), ...opts });
  const call = async (path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => {
    const r = await app.request(B + path, { method: init?.method ?? (init?.body !== undefined ? 'POST' : 'GET'), headers: { 'content-type': 'application/json', ...init?.headers }, body: init?.body !== undefined ? JSON.stringify(init.body) : undefined });
    const text = await r.text();
    let json: any; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json, type: r.headers.get('content-type') ?? '' };
  };
  const kamla = await C.generateSigningKey();
  const tok = await call('/api/issuers/token', { body: { code: (await call('/api/issuers/uidai/offer', { body: { residentId: 'kamla', faceAuth: true } })).json.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'] } });
  const proof = await C.createIssuanceProof({ key: kamla.privateKey, jwk: kamla.publicJwk, issuer: C.SIM_ISSUERS.UIDAI, nonce: tok.json.c_nonce, now: new Date() });
  const aadhaar = (await call('/api/issuers/credential', { body: { proofs: { jwt: [proof] } }, headers: { authorization: `Bearer ${tok.json.access_token}` } })).json.credentials[0].credential as string;

  /** What the Aadhaar App does: decode the QR, GET the request with the QR JWT as Bearer, answer the callback. */
  async function scan(claims = ['ResidentName', 'AgeAbove75'], purpose = 'healthcare.appointment', ovse = HOSPITAL) {
    const created = await call(`/api/ovse/${ovse}/uidai-requests`, { body: { purpose, claims } });
    expect(created.status, JSON.stringify(created.json)).toBe(200);
    const qrJwt = await C.decodeUidaiQrValue(C.parseUidaiDeepLink(created.json.link));
    const reg = (await call('/api/registry')).json as C.RegistrySnapshot;
    const jwk = reg.ovses.find((o) => o.id === ovse)!.uidai_jwk!;
    const qr = await C.verifyUidaiQrJwt(qrJwt, async (id) => (id === ovse ? jwk : null), new Date());
    const got = await call(qr.request_uri.replace(B, ''), { headers: { authorization: `Bearer ${qrJwt}` } });
    expect(got.status).toBe(200);
    const { request, claims: asked } = await C.verifyUidaiRequestObject(got.json.request, jwk, qr, new Date());
    return { created, qrJwt, qr, request, asked };
  }
  async function token(s: Awaited<ReturnType<typeof scan>>, claims: string[], bind = true) {
    const p = await C.selectDisclosures(aadhaar, claims);
    return bind ? C.addKeyBinding({ presentation: p, key: kamla.privateKey, aud: s.request.client_id, nonce: s.request.nonce, now: new Date() }) : p;
  }
  const answer = (s: { qrJwt: string; request: C.UidaiRequestObject }, body: unknown, bearer = s.qrJwt) =>
    call(s.request.call_back.replace(B, ''), { body, headers: { authorization: `Bearer ${bearer}` } });
  return { call, scan, token, answer, aadhaar, kamla };
}

describe('Aadhaar App profile: UIDAI OpenID4VP cross-device flow', async () => {
  const w = await world();

  it('shows a maadhaar.com QR whose RS256 JWT carries the documented claims, and serves UIDAI\'s request object', async () => {
    const s = await w.scan();
    expect(s.created.json.link).toMatch(/^https:\/\/maadhaar\.com\/openid\?value=\d+$/);
    expect(JSON.parse(C.b64u.decodeText(s.qrJwt.split('.')[0]!))).toMatchObject({ alg: 'RS256' });
    expect(s.qr).toMatchObject({ client_id: HOSPITAL, response_type: 'vp_token', scope: 'openid vp_token' });
    expect(s.qr.nonce).toMatch(/^[0-9a-f-]{36}$/);
    expect(s.request).toMatchObject({ txn: s.qr.state, nonce: s.qr.nonce, response_type: 'vp_token', ac: '000', call_back: `${B}/api/uidai/openid` });
    expect(s.request.presentation_definition.input_descriptors[0]!.id).toBe('aadhaar_credential');
    expect(s.asked).toEqual(['ResidentName', 'AgeAbove75']);
    const raw = await w.call('/api/uidai/openid', { headers: { authorization: `Bearer ${s.qrJwt}`, accept: 'application/oauth-authz-req+jwt' } });
    expect(raw.type).toContain('application/oauth-authz-req+jwt');
  });

  it('verifies the callback {txn, token}, answers {txn, responseCode: "200", responseMsg: "Success"} with a receipt, and refuses a replay with 102', async () => {
    const s = await w.scan();
    const t = await w.token(s, ['ResidentName', 'AgeAbove75']);
    const r = await w.answer(s, { txn: s.request.txn, token: t });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json).toMatchObject({ txn: s.request.txn, responseCode: '200', responseMsg: 'Success', status: 'verified' });
    expect(r.json.result.checks.map((c: C.Check) => c.id)).toEqual(expect.arrayContaining(['issuer_signature', 'holder_binding', 'claims_match_request']));
    expect(typeof r.json.receipt).toBe('string');
    const desk = await w.call(`/api/ovse/requests/${s.created.json.id}`);
    expect(desk.json).toMatchObject({ status: 'verified', meta: { mode: 'aadhaar-app' } });
    const again = await w.answer(s, { txn: s.request.txn, token: t });
    expect(again.json.responseCode).toBe('102');
  });

  it('accepts the base64 form of the token (intent journey) and discards claims it did not ask for', async () => {
    const s = await w.scan();
    const t = await w.token(s, ['ResidentName', 'AgeAbove75', 'District']);
    const r = await w.answer(s, { txn: s.request.txn, token: Buffer.from(t).toString('base64') });
    expect(r.json.responseCode, JSON.stringify(r.json)).toBe('200');
    expect(Object.keys(r.json.result.credentials[0].disclosed).sort()).toEqual(['AgeAbove75', 'ResidentName']);
    expect(r.json.result.checks.find((c: C.Check) => c.id === 'minimization')?.detail).toContain('District');
  });

  it('requires the QR JWT as Bearer, a matching txn and a fresh nonce', async () => {
    const s = await w.scan();
    expect((await w.call('/api/uidai/openid')).status).toBe(401);
    const forged = `${s.qrJwt.slice(0, -4)}AAAA`;
    expect((await w.call('/api/uidai/openid', { headers: { authorization: `Bearer ${forged}` } })).status).toBe(401);
    const t = await w.token(s, ['ResidentName', 'AgeAbove75']);
    const wrongTxn = await w.answer(s, { txn: crypto.randomUUID(), token: t });
    expect(wrongTxn.json).toMatchObject({ responseCode: '801', error: 'uidai.txn_mismatch' });
    const other = await w.scan();
    const crossed = await w.answer(other, { txn: other.request.txn, token: t }); // bound to the first request's nonce
    expect(crossed.json).toMatchObject({ responseCode: '801', status: 'rejected' });
    expect(crossed.json.result.error.code).toBe('kb.nonce_mismatch');
    // a failed attempt does not burn the request
    expect((await w.answer(s, { txn: s.request.txn, token: t })).json.responseCode).toBe('200');
  });

  it('refuses a bearer token unless UIDAI_ALLOW_BEARER is set, and then says it is bearer', async () => {
    const s = await w.scan();
    const t = await w.token(s, ['ResidentName', 'AgeAbove75'], false);
    const r = await w.answer(s, { txn: s.request.txn, token: t });
    expect(r.json.result.error.code).toBe('kb.missing');
    const lenient = await world({ uidaiAllowBearer: true });
    const s2 = await lenient.scan();
    const r2 = await lenient.answer(s2, { txn: s2.request.txn, token: await lenient.token(s2, ['ResidentName', 'AgeAbove75'], false) });
    expect(r2.json.responseCode, JSON.stringify(r2.json)).toBe('200');
    expect(r2.json.result.checks.map((c: C.Check) => c.id)).toContain('bearer_presentation');
  });

  it('only creates requests the trust registry allows the desk to make', async () => {
    expect((await w.call(`/api/ovse/${HOSPITAL}/uidai-requests`, { body: { purpose: 'healthcare.appointment', claims: ['MaskedUID'] } })).json.error).toBe('scope.claims');
    expect((await w.call(`/api/ovse/${HOSPITAL}/uidai-requests`, { body: { purpose: 'banking.document_collection', claims: ['ResidentName'] } })).json.error).toBe('purpose.not_registered');
    expect((await w.call(`/api/ovse/${HOSPITAL}/uidai-requests`, { body: { purpose: 'healthcare.appointment', claims: ['AadhaarNumber'] } })).json.error).toBe('uidai.claims_invalid');
    expect((await w.call('/api/ovse/ovse:nowhere/uidai-requests', { body: { purpose: 'x', claims: ['ResidentName'] } })).status).toBe(404);
  });

  it('keeps a bank KYC purpose high-assurance: a face-checked credential passes the assurance check', async () => {
    const s = await w.scan(['ResidentName', 'MaskedUID'], 'banking.document_collection', 'ovse:aravali-kisan-bank');
    const r = await w.answer(s, { txn: s.request.txn, token: await w.token(s, ['ResidentName', 'MaskedUID']) });
    expect(r.json.responseCode, JSON.stringify(r.json)).toBe('200');
    expect(r.json.result.checks.find((c: C.Check) => c.id === 'assurance')?.detail).toMatch(/high ≥ high/);
  });
});

/** A token shaped like UIDAI's published sample: RS256, typ "sd-JWT", W3C `issuer`, no vct, no cnf, no trailing "~". */
async function uidaiToken(key: CryptoKey, claims: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const ds = await Promise.all(Object.entries(claims).map(([k, v]) => C.createDisclosure(k, v, crypto.randomUUID())));
  const jwt = await C.signJwt({ '@context': ['https://www.w3.org/ns/credentials/v1'], issuer: 'UIDAI', id: crypto.randomUUID(), _sd_alg: 'SHA256', _sd: ds.map((d) => d.digest).sort(), ...extra }, { key, typ: 'sd-JWT', alg: 'RS256' });
  return [jwt, ...ds.map((d) => d.encoded)].join('~');
}
const istAgo = (ms: number) => new Date(Date.now() - ms + 5.5 * 3600e3).toISOString().slice(0, 19);

describe('Aadhaar App profile with UIDAI keys configured', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prat-uidai-real-'));
  const uidai = await C.generateRsaSigningKey();
  writeFileSync(join(dir, 'jwks.json'), JSON.stringify({ keys: [uidai.publicJwk] }));
  const w = await world({ uidaiVcJwks: join(dir, 'jwks.json'), uidaiAllowBearer: true });
  const kamla = { ResidentName: 'Kamla Devi', AgeAbove75: true };

  it('verifies a fresh UIDAI-format bearer token end to end; its issuance time stands in for a status check', async () => {
    const s = await w.scan();
    const r = await w.answer(s, { txn: s.request.txn, token: await uidaiToken(uidai.privateKey, { ...kamla, CredentialIssuingDate: istAgo(20_000) }) });
    expect(r.json.responseCode, JSON.stringify(r.json)).toBe('200');
    expect(r.json.result.credentials[0]).toMatchObject({ issuer: 'UIDAI', vct: C.VCT.AADHAAR, disclosed: kamla });
    expect(r.json.result.checks.map((c: C.Check) => c.id)).toEqual(expect.arrayContaining(['issuer_signature', 'credential_status', 'bearer_presentation', 'minimization']));
  });

  it('refuses a UIDAI token that is stale, undated, or for a purpose needing high assurance it does not state', async () => {
    for (const [claims, purpose, ovse, err] of [
      [{ ...kamla, CredentialIssuingDate: istAgo(10 * 60_000) }, 'healthcare.appointment', HOSPITAL, 'status.ref_invalid'],
      [kamla, 'healthcare.appointment', HOSPITAL, 'status.ref_invalid'],
      [{ ResidentName: 'Kamla Devi', MaskedUID: 'xxxx-xxxx-1234', CredentialIssuingDate: istAgo(0) }, 'banking.document_collection', 'ovse:aravali-kisan-bank', 'vp.assurance_insufficient'],
    ] as const) {
      const s = await w.scan(purpose === 'healthcare.appointment' ? ['ResidentName', 'AgeAbove75'] : ['ResidentName', 'MaskedUID'], purpose, ovse);
      const r = await w.answer(s, { txn: s.request.txn, token: await uidaiToken(uidai.privateKey, claims) });
      expect(r.json.result?.error?.code, JSON.stringify(r.json)).toBe(err);
    }
  });

  it('never reads another issuer\'s status-list index against this server\'s own list', async () => {
    const s = await w.scan();
    const t = await uidaiToken(uidai.privateKey, { ...kamla, CredentialIssuingDate: istAgo(0) }, { status: { status_list: { idx: 0, uri: 'https://uidai.gov.in/status' } } });
    expect((await w.answer(s, { txn: s.request.txn, token: t })).json.result.error.code).toBe('status.unsupported');
  });

  it('registers UIDAI (both issuer names) with an implied type, and rejects UIDAI\'s unsigned-by-us sample on signature, not format', async () => {
    const reg = (await w.call('/api/registry')).json as C.RegistrySnapshot;
    expect(reg.issuers.filter((i) => i.vct_implied).map((i) => i.id)).toEqual(['https://uidai.gov.in', 'UIDAI']);
    const s = await w.scan();
    const sample = (await import('node:fs')).readFileSync(new URL('../../../packages/core/test/fixtures/uidai-sample-sdjwt.txt', import.meta.url), 'utf8').trim();
    const r = await w.answer(s, { txn: s.request.txn, token: sample });
    expect(r.json.result.error.code).toBe('sdjwt.issuer.signature_invalid');
  });
});
