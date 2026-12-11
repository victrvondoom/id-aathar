import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from '@pratinidhi/core';
import { createApp } from '../src/app';

const B = 'http://localhost';

describe('stolen phone: guardian recovery, status list, offline shop', async () => {
  const clock = new Date();
  const { app } = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'rec-')), now: () => clock });
  const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.request(B + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let json: any = null; try { json = JSON.parse(text); } catch { /* jwt body */ }
    return { status: r.status, json, text, headers: r.headers };
  };
  const [oldPhone, newPhone, thief, ravi, meena] = await Promise.all(Array.from({ length: 5 }, () => C.generateSigningKey()));
  const did = (k: C.SigningKey) => C.didFromJwk(k.publicJwk);
  const auth = (k: C.SigningKey, aud: string) => C.createDidAuth({ key: k.privateKey, jwk: k.publicJwk, aud, now: clock });
  async function issue(code: string, keys: C.SigningKey[]) {
    const tok = (await call('/api/issuers/token', { code })).json;
    const proofs = await Promise.all(keys.map((k) => C.createIssuanceProof({ key: k.privateKey, jwk: k.publicJwk, issuer: C.SIM_ISSUERS.UIDAI, nonce: tok.c_nonce, now: clock })));
    return call('/api/issuers/credential', { proofs: { jwt: proofs } }, { authorization: `Bearer ${tok.access_token}` });
  }
  const offer = (await call('/api/issuers/uidai/offer', { residentId: 'kamla', faceAuth: true })).json.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'];
  const oldCred = (await issue(offer, [oldPhone])).json.credentials[0].credential as string;
  const registry = (await call('/api/registry')).json as C.RegistrySnapshot;
  const uidaiJwk = registry.issuers.find((i) => i.id === C.SIM_ISSUERS.UIDAI)!.jwks[0]!;
  const idxOf = (cred: string) => C.peekJwt<any>(C.splitSdJwt(cred).jwt, 'x').payload.status.status_list.idx as number;
  const list = async () => {
    const r = await call('/api/issuers/status');
    expect(r.headers.get('content-type')).toContain('application/statuslist+jwt');
    return C.verifyStatusList(r.text, uidaiJwk, `${B}/api/issuers/status`, clock);
  };

  it('publishes a signed Token Status List with the credential active', async () => {
    expect(C.getStatus((await list()).bits, idxOf(oldCred))).toBe(0);
  });

  it('only the current holder can name guardians', async () => {
    const forged = await C.createGuardianSet({ key: thief.privateKey, jwk: thief.publicJwk, guardians: [did(thief), did(ravi)], threshold: 2, now: clock });
    expect((await call('/api/recovery/guardians', { guardians: forged })).json.error).toBe('recovery.not_holder');
    const real = await C.createGuardianSet({ key: oldPhone.privateKey, jwk: oldPhone.publicJwk, guardians: [did(ravi), did(meena)], threshold: 2, now: clock });
    expect((await call('/api/recovery/guardians', { guardians: real })).json).toMatchObject({ ok: true, threshold: 2 });
  });

  it('a thief holding the old phone cannot swap the guardians before the owner recovers', async () => {
    const swap = await C.createGuardianSet({ key: oldPhone.privateKey, jwk: oldPhone.publicJwk, guardians: [did(thief), did(await C.generateSigningKey())], threshold: 2, now: new Date(clock.getTime() + 1000) });
    const r = (await call('/api/recovery/guardians', { guardians: swap })).json;
    expect(r.pending).toBe(true); // waits 7 days; the real guardians are notified and recovery still uses them
    const inbox = (await call(`/api/inbox?auth=${encodeURIComponent(await auth(meena, 'pratinidhi:inbox'))}`)).json as Array<{ kind: string }>;
    expect(inbox.some((e) => e.kind === 'guardian.change_pending')).toBe(true);
  });

  it('thief cannot recover with one guardian; the real new phone recovers with two, and the old copy dies', async () => {
    const tr = (await call('/api/recovery', { residentId: 'kamla', auth: await auth(thief, 'pratinidhi:recovery') })).json;
    const r = (await call('/api/recovery', { residentId: 'kamla', auth: await auth(newPhone, 'pratinidhi:recovery') })).json;
    const ravisInbox = (await call(`/api/inbox?auth=${encodeURIComponent(await auth(ravi, 'pratinidhi:inbox'))}`)).json as Array<{ kind: string; data: any }>;
    const asks = ravisInbox.filter((e) => e.kind === 'recovery.requested');
    expect(asks).toHaveLength(2);
    const holder = asks[0]!.data.holder;
    const approve = async (g: C.SigningKey, rid: string, tp: string) => call(`/api/recovery/${rid}/approve`, { approval: await C.createRecoveryApproval({ key: g.privateKey, jwk: g.publicJwk, recoveryId: rid, newKeyThumbprint: tp, holder, now: clock }) });
    const tpThief = await C.thumbprint(thief.publicJwk), tpNew = await C.thumbprint(newPhone.publicJwk);
    expect((await approve(ravi, tr.id, tpThief)).json).toMatchObject({ status: 'pending', approvals: 1 });
    // an approval naming a different key, or from a non-guardian, is refused outright
    expect((await approve(meena, tr.id, tpNew)).json.error).toBe('recovery.insufficient');
    expect((await approve(thief, tr.id, tpThief)).json.error).toBe('recovery.insufficient');
    // the thief cannot collect an offer, even by polling
    expect((await call(`/api/recovery/${tr.id}?auth=${encodeURIComponent(await auth(thief, 'pratinidhi:recovery'))}`)).json.offer).toBeUndefined();

    expect((await approve(ravi, r.id, tpNew)).json.status).toBe('pending');
    const done = (await approve(meena, r.id, tpNew)).json;
    expect(done).toMatchObject({ status: 'approved', deactivated: 1 });
    expect((await call(`/api/recovery/${r.id}?auth=${encodeURIComponent(await auth(thief, 'pratinidhi:recovery'))}`)).json.offer).toBeUndefined();
    const mine = (await call(`/api/recovery/${r.id}?auth=${encodeURIComponent(await auth(newPhone, 'pratinidhi:recovery'))}`)).json;
    expect(mine.offer).toBeTruthy();
    // the offer is bound to the approved key
    const tok = (await call('/api/issuers/token', { code: mine.offer })).json;
    const wrong = await C.createIssuanceProof({ key: thief.privateKey, jwk: thief.publicJwk, issuer: C.SIM_ISSUERS.UIDAI, nonce: tok.c_nonce, now: clock });
    expect((await call('/api/issuers/credential', { proofs: { jwt: [wrong] } }, { authorization: `Bearer ${tok.access_token}` })).json.error).toBe('issuer.key_not_approved');
    expect(C.getStatus((await list()).bits, idxOf(oldCred))).toBe(1);
  });

  it('offline shop: a reader cert from the OVSE, then local verification against the cached list', async () => {
    const device = await C.generateSigningKey();
    const id = 'ovse:fps-jhunjhunu-112';
    const { cert } = (await call(`/api/ovse/${id}/reader-cert`, { auth: await auth(device, `pratinidhi:reader:${id}`) })).json;
    const bundle: C.TrustBundle = { syncedAt: clock.toISOString(), registry, statusLists: [{ iss: C.SIM_ISSUERS.UIDAI, uri: `${B}/api/issuers/status`, jwt: (await call('/api/issuers/status')).text }] };
    const { jwt, request } = await C.createOfflineRequest({ deviceKey: device.privateKey, readerCert: cert, clientId: id, clientName: 'FPS 112', category: ['fps'], state: 'RJ', now: clock,
      dcql: { credentials: [C.claimsQuery('aadhaar', C.VCT.AADHAAR, [['ResidentName', 'MaskedUID']])] }, purpose: { code: 'pds.ration_collection', text_en: 'Ration', text_hi: 'राशन' } });
    expect((await C.inspectOfflineRequest(jwt, registry, clock)).request.nonce).toBe(request.nonce);
    const vp = await C.buildVpToken({ request, key: oldPhone.privateKey, now: clock, selections: [{ queryId: 'aadhaar', sdJwt: oldCred, claims: ['ResidentName', 'MaskedUID'] }] });
    const qr = await C.packQr('PVP1', vp);
    expect(qr.length).toBeLessThan(2900); // fits one QR code
    const res = await C.verifyOffline({ vp: await C.unpackQr('PVP1', qr), request, verifier: { id, categories: ['fps'], state: 'RJ' }, bundle, now: clock, usedNonces: new Set() });
    expect(res.error?.code).toBe('vp.credential_inactive'); // the stolen phone's copy was revoked by recovery
  });

  it('hardening: security headers, body cap, demo gate', async () => {
    const r = await app.request(B + '/api/health');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const big = await app.request(B + '/api/relay/drops', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ciphertext: 'x'.repeat(300_000) }) });
    expect(big.status).toBe(413);
    const { app: prod } = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'prod-')), demo: false });
    const d = await prod.request(B + '/api/issuers/uidai/death-registration', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ residentId: 'kamla' }) });
    expect(d.status).toBe(403);
  });

  it('rate limits sensitive endpoints per client', async () => {
    const { app: a } = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'rl-')) });
    let last = 0;
    for (let i = 0; i < 65; i++) last = (await a.request(B + '/api/recovery/nope')).status;
    expect(last).toBe(429);
  });
});
