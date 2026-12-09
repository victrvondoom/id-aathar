import { describe, expect, it } from 'vitest';
import * as C from '../src';

describe('attack console: every attack is blocked and its honest twin passes', () => {
  const suite = C.attackSuite(new Date('2026-12-08T10:00:00Z'));
  for (const a of suite) {
    it(`${a.id}: ${a.title[0]}`, async () => {
      const r = await a.run();
      expect(r.controlOk, `control for ${a.id}`).toBe(true);
      expect(r.blocked, `${a.id}: ${r.detail}`).toBe(true);
      expect(r.code).toBe(a.expect);
    });
  }
});

describe('Token Status List', () => {
  const NOW = new Date('2026-12-08T10:00:00Z');
  it('round-trips bits through a signed, compressed list and fails closed when stale or for another URI', async () => {
    const k = await C.generateSigningKey(true);
    const bits = C.newStatusBits();
    C.setStatus(bits, 0, 1); C.setStatus(bits, 131071, 1); C.setStatus(bits, 77, 1); C.setStatus(bits, 77, 0);
    const jwt = await C.signStatusList({ key: k.privateKey, kid: k.kid, uri: 'https://i/s', bits, now: NOW, ttlSeconds: 3600 });
    expect(jwt.length).toBeLessThan(1500); // 16 KiB of bits compresses to a few hundred bytes
    const list = await C.verifyStatusList(jwt, k.publicJwk, 'https://i/s', NOW);
    expect([0, 1, 77, 131071].map((i) => C.getStatus(list.bits, i))).toEqual([1, 0, 0, 1]);
    const check = C.statusListChecker([list]);
    expect(await check({ status_list: { idx: 0, uri: 'https://i/s' } })).toBe(false);
    expect(await check({ status_list: { idx: 5, uri: 'https://i/s' } })).toBe(true);
    await expect(check({ status_list: { idx: 5, uri: 'https://other/s' } })).rejects.toMatchObject({ code: 'status.list_missing' });
    await expect(check({ status_list: { idx: 1 << 17, uri: 'https://i/s' } })).rejects.toMatchObject({ code: 'status.index_invalid' });
    await expect(C.verifyStatusList(jwt, k.publicJwk, 'https://i/s', new Date(NOW.getTime() + 7200_000))).rejects.toMatchObject({ code: 'status.list_stale' });
    await expect(C.verifyStatusList(jwt, k.publicJwk, 'https://evil/s', NOW)).rejects.toMatchObject({ code: 'status.list_subject' });
    await expect(C.verifyStatusList(jwt, (await C.generateSigningKey()).publicJwk, 'https://i/s', NOW)).rejects.toBeTruthy();
  });
});

describe('social recovery guardian sets', () => {
  const NOW = new Date('2026-12-08T10:00:00Z');
  it('rejects weak guardian sets and counts each guardian once', async () => {
    const [h, a, b] = await Promise.all([C.generateSigningKey(), C.generateSigningKey(), C.generateSigningKey()]);
    const did = (k: C.SigningKey) => C.didFromJwk(k.publicJwk);
    await expect(C.createGuardianSet({ key: h.privateKey, jwk: h.publicJwk, guardians: [did(a)], threshold: 1, now: NOW })).rejects.toMatchObject({ code: 'recovery.guardians_invalid' });
    await expect(C.createGuardianSet({ key: h.privateKey, jwk: h.publicJwk, guardians: [did(a), did(b)], threshold: 1, now: NOW })).rejects.toMatchObject({ code: 'recovery.threshold_invalid' });
    const set = await C.verifyGuardianSet(await C.createGuardianSet({ key: h.privateKey, jwk: h.publicJwk, guardians: [did(a), did(b)], threshold: 2, now: NOW }), NOW);
    const ap = await C.createRecoveryApproval({ key: a.privateKey, jwk: a.publicJwk, recoveryId: 'r', newKeyThumbprint: 't', holder: set.iss, now: NOW });
    await expect(C.verifyRecoveryApprovals({ set, approvals: [ap, ap], recoveryId: 'r', newKeyThumbprint: 't', now: NOW })).rejects.toMatchObject({ code: 'recovery.insufficient' });
  });
});

describe('offline QR packing', () => {
  it('round-trips and rejects the wrong kind of QR', async () => {
    const q = await C.packQr('PVP1', { a: ['x'.repeat(500)] });
    expect(q.length).toBeLessThan(200);
    expect(await C.unpackQr('PVP1', q)).toEqual({ a: ['x'.repeat(500)] });
    await expect(C.unpackQr('PVR1', q)).rejects.toMatchObject({ code: 'offline.qr_kind' });
    await expect(C.unpackQr('PVP1', 'PVP1:!!!')).rejects.toMatchObject({ code: 'offline.qr_corrupt' });
  });
});
