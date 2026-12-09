import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from '@pratinidhi/core';
import { createApp } from '../src/app';

const B = 'http://t.local';

describe('restart keeps revocations, letters, log and guardians', () => {
  it('state survives a server restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'persist-'));
    const clock = new Date();
    const mk = async () => (await createApp({ dataDir: dir, now: () => clock })).app;
    let app = await mk();
    const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const r = await app.request(B + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
      const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* jwt */ }
      return { status: r.status, json, text };
    };
    const [kamla, ravi, meena] = await Promise.all([C.generateSigningKey(), C.generateSigningKey(), C.generateSigningKey()]);
    const offer = (await call('/api/issuers/uidai/offer', { residentId: 'kamla', faceAuth: true })).json.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'];
    const tok = (await call('/api/issuers/token', { code: offer })).json;
    const proof = await C.createIssuanceProof({ key: kamla.privateKey, jwk: kamla.publicJwk, issuer: C.SIM_ISSUERS.UIDAI, nonce: tok.c_nonce, now: clock });
    const cred = (await call('/api/issuers/credential', { proofs: { jwt: [proof] } }, { authorization: `Bearer ${tok.access_token}` })).json.credentials[0].credential as string;
    const idx = C.peekJwt<any>(C.splitSdJwt(cred).jwt, 'x').payload.status.status_list.idx as number;
    const m = await C.issueMandate({ delegatorKey: kamla.privateKey, delegatorJwk: kamla.publicJwk, delegateJwk: ravi.publicJwk, delegate: { kind: 'human', name: 'Ravi' },
      scope: { claims: { [C.VCT.AADHAAR]: ['ResidentName'] }, purposes: ['pds.ration_collection'], verifier_categories: ['fps'], states: ['RJ'] },
      caveats: { max_uses: 2, can_redelegate: false, max_depth: 1, allow_agents: false }, label: 'Ration', validFrom: clock, validUntil: new Date(clock.getTime() + 86400_000), statusBaseUri: `${B}/api/status/mandates`, now: clock });
    expect((await call('/api/status/mandates', { jwt: m.jwt })).status).toBe(200);
    expect((await call('/api/recovery/guardians', { guardians: await C.createGuardianSet({ key: kamla.privateKey, jwk: kamla.publicJwk, guardians: [C.didFromJwk(ravi.publicJwk), C.didFromJwk(meena.publicJwk)], threshold: 2, now: clock }) })).json.ok).toBe(true);
    await call('/api/status/mandates/revoke', { jwt: await C.createRevocation({ key: kamla.privateKey, jwk: kamla.publicJwk, mandate: m.payload.jti, now: clock }) });
    expect((await call('/api/issuers/uidai/death-registration', { residentId: 'kamla' })).json.deactivated).toBe(1);
    const head = (await call('/api/status/log')).json;

    app = await mk(); // restart
    const uidai = (await call('/api/registry')).json.issuers.find((i: any) => i.id === C.SIM_ISSUERS.UIDAI).jwks[0];
    const list = await C.verifyStatusList((await call('/api/issuers/status')).text, uidai, `${B}/api/issuers/status`, clock);
    expect(C.getStatus(list.bits, idx)).toBe(1);
    expect((await call(`/api/status/mandates/${m.payload.jti}`)).json.revoked).toBe(true);
    expect((await call('/api/status/log')).json.root_hash).toBe(head.root_hash);
    const auth = await C.createDidAuth({ key: ravi.privateKey, jwk: ravi.publicJwk, aud: 'pratinidhi:inbox', now: clock });
    expect(((await call(`/api/inbox?auth=${encodeURIComponent(auth)}`)).json as Array<{ kind: string }>).some((e) => e.kind === 'guardian.added')).toBe(true);
  });
});

describe('restart keeps the Secure QR lockout', () => {
  it('a locked QR stays locked after a restart (same demo signer key)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'persist-qr-'));
    const mk = async () => (await createApp({ dataDir: dir, rateLimit: false })).app;
    let app = await mk();
    const post = async (path: string, body: unknown) => (await (await app.request(B + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as any;
    const demo = (await (await app.request(B + '/api/demo/secure-qr/meena')).json()) as { qr: string; mobile: string };
    for (let i = 0; i < 5; i++) await post('/api/issuers/uidai/secure-qr/offer', { qr: demo.qr, mobile: '9999999999' });
    await new Promise((r) => setTimeout(r, 50)); // let the atomic snapshot land
    app = await mk();
    expect((await post('/api/issuers/uidai/secure-qr/offer', { qr: demo.qr, mobile: demo.mobile })).error).toBe('secureqr.locked');
  });
});
