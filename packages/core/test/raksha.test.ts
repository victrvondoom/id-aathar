import { describe, expect, it } from 'vitest';
import * as C from '../src';
import { makeWorld, NOW } from './fixtures';

const DAY = 86400_000;
const BANK_SCOPE: C.MandateScope = { claims: { [C.VCT.AADHAAR]: ['ResidentName', 'AgeAbove75'] }, purposes: ['healthcare.appointment'], verifier_categories: ['hospital.pmjay'], states: ['RJ'] };

async function world(caveats: Partial<C.MandateCaveats> = {}) {
  const w = await makeWorld();
  const meena = await C.generateSigningKey();
  const did = (k: C.SigningKey) => C.didFromJwk(k.publicJwk);
  const root = await C.issueMandate({
    delegatorKey: w.kamla.privateKey, delegatorJwk: w.kamla.publicJwk, delegateJwk: w.ravi.publicJwk, delegate: { kind: 'human', name: 'Ravi Kumar' },
    scope: BANK_SCOPE, caveats: { max_uses: 3, can_redelegate: false, max_depth: 1, allow_agents: false, ...caveats },
    label: 'Amma', validFrom: NOW, validUntil: new Date(NOW.getTime() + 30 * DAY), statusBaseUri: 'https://x/s', now: NOW,
  });
  w.mandateDb.set(root.payload.jti, { revoked: false, uses: 0, maxUses: 3 });
  const { jwt, request } = await w.hospitalRequest([['ResidentName', 'AgeAbove75']]);
  void jwt;
  const present = (extra: { approvals?: string[]; presence?: string; req?: C.RequestObject } = {}) =>
    C.buildVpToken({ request: extra.req ?? request, key: w.ravi.privateKey, now: NOW, chain: [root.jwt], approvals: extra.approvals, presence: extra.presence,
      selections: [{ queryId: 'aadhaar', sdJwt: w.aadhaar.token, claims: ['ResidentName', 'AgeAbove75'] }] });
  const verify = (vp: C.VpToken, req = request) => C.verifyPresentation(vp, req, { id: w.hospital.id, categories: w.hospital.categories, state: 'RJ' }, w.env);
  return { w, meena, did, root, request, present, verify };
}

describe('Raksha: family co-sign (M-of-N)', () => {
  it('one relative alone cannot use a 2-of-3 mandate; a second approval unlocks exactly that use', async () => {
    const x = await world();
    const { w, meena } = x;
    const signers = [x.did(w.ravi), x.did(meena), x.did(await C.generateSigningKey())];
    const root = await C.issueMandate({
      delegatorKey: w.kamla.privateKey, delegatorJwk: w.kamla.publicJwk, delegateJwk: w.ravi.publicJwk, delegate: { kind: 'human', name: 'Ravi Kumar' },
      scope: BANK_SCOPE, caveats: { max_uses: 3, can_redelegate: false, max_depth: 1, allow_agents: false, cosign: { threshold: 2, signers } },
      label: 'Amma (2-of-3)', validFrom: NOW, validUntil: new Date(NOW.getTime() + 30 * DAY), statusBaseUri: 'https://x/s', now: NOW,
    });
    w.mandateDb.set(root.payload.jti, { revoked: false, uses: 0, maxUses: 3 });
    const sel = [{ queryId: 'aadhaar', sdJwt: w.aadhaar.token, claims: ['ResidentName', 'AgeAbove75'] }];
    const r = x.request;
    const alone = await x.verify(await C.buildVpToken({ request: r, key: w.ravi.privateKey, now: NOW, chain: [root.jwt], selections: sel }));
    expect(alone.error?.code).toBe('cosign.insufficient');

    const approval = (k: C.SigningKey, over: Partial<{ nonce: string; mandate: string }> = {}) =>
      C.createApproval({ key: k.privateKey, jwk: k.publicJwk, mandate: over.mandate ?? root.payload.jti, clientId: r.client_id, nonce: over.nonce ?? r.nonce, purpose: r.purpose.code, now: NOW });
    // approvals for another request, from an outsider, or duplicated do not count
    const stale = await approval(meena, { nonce: 'other-nonce' });
    const outsider = await approval(await C.generateSigningKey());
    const ravisOwn = await approval(w.ravi);
    const weak = await x.verify(await C.buildVpToken({ request: r, key: w.ravi.privateKey, now: NOW, chain: [root.jwt], selections: sel, approvals: [stale, outsider, ravisOwn, ravisOwn] }));
    expect(weak.error?.code).toBe('cosign.insufficient');

    const good = await x.verify(await C.buildVpToken({ request: r, key: w.ravi.privateKey, now: NOW, chain: [root.jwt], selections: sel, approvals: [await approval(meena)] }));
    expect(good.ok, JSON.stringify(good.error)).toBe(true);
    expect(good.checks.some((c) => c.id === 'family_cosign')).toBe(true);
  });

  it('rejects malformed co-sign rules at issuance (threshold 1, duplicate signers)', async () => {
    const x = await world();
    await expect(world({ cosign: { threshold: 1, signers: [x.did(x.meena)] } })).rejects.toMatchObject({ code: 'mandate.cosign_invalid' });
    await expect(world({ cosign: { threshold: 2, signers: [x.did(x.meena), x.did(x.meena)] } })).rejects.toMatchObject({ code: 'mandate.cosign_invalid' });
  });
});

describe('Raksha: proof of life (presence)', () => {
  async function presenceWorld() {
    const x = await world();
    const { request } = await C.createRequestObject({
      key: x.w.hospitalKey.privateKey, clientId: x.w.hospital.id, clientName: 'Pension office (demo)', category: x.w.hospital.categories, state: 'RJ', responseUri: 'https://x/r',
      dcql: { credentials: [C.claimsQuery('aadhaar', C.VCT.AADHAAR, [['ResidentName', 'AgeAbove75']])] },
      purpose: { code: 'healthcare.appointment', text_en: 'Annual life certificate', text_hi: 'जीवन प्रमाण', presence_required: true }, now: NOW,
    });
    return { ...x, req: request };
  }
  it('a nominee cannot submit a life certificate without a fresh signature from the holder', async () => {
    const x = await presenceWorld();
    const without = await x.verify(await x.present({ req: x.req }), x.req);
    expect(without.error?.code).toBe('presence.missing');
    // the nominee signing "presence" with their own key does not work
    const forged = await C.createPresence({ key: x.w.ravi.privateKey, clientId: x.req.client_id, nonce: x.req.nonce, now: NOW });
    expect((await x.verify(await x.present({ req: x.req, presence: forged }), x.req)).error?.code).toBe('presence.signature_invalid');
    // a proof made for a different request is refused
    const other = await C.createPresence({ key: x.w.kamla.privateKey, clientId: x.req.client_id, nonce: 'old', now: NOW });
    expect((await x.verify(await x.present({ req: x.req, presence: other }), x.req)).error?.code).toBe('presence.mismatch');
    const real = await C.createPresence({ key: x.w.kamla.privateKey, clientId: x.req.client_id, nonce: x.req.nonce, now: NOW });
    const ok = await x.verify(await x.present({ req: x.req, presence: real }), x.req);
    expect(ok.ok, JSON.stringify(ok.error)).toBe(true);
    expect(ok.checks.find((c) => c.id === 'principal_presence')?.ok).toBe(true);
  });
  it('refuses a stale proof of life (older than 10 minutes)', async () => {
    const x = await presenceWorld();
    const old = await C.createPresence({ key: x.w.kamla.privateKey, clientId: x.req.client_id, nonce: x.req.nonce, now: new Date(NOW.getTime() - 11 * 60_000) });
    expect((await x.verify(await x.present({ req: x.req, presence: old }), x.req)).error?.code).toBe('presence.stale');
  });
});

describe('Raksha: incapacity switch (dormant mandate)', () => {
  it('is unusable while dormant or when the registry does not know, usable once activated', async () => {
    const x = await world({ activation: { kind: 'incapacity', attester_categories: ['medical_board'], inactivity_days: 30 } });
    const vp = await x.present();
    expect((await x.verify(vp)).error?.code).toBe('status.dormant'); // registry has no `dormant` flag → fail closed
    x.w.mandateDb.set(x.root.payload.jti, { revoked: false, uses: 0, maxUses: 3, dormant: true } as never);
    expect((await x.verify(await x.present())).error?.code).toBe('status.dormant');
    x.w.mandateDb.set(x.root.payload.jti, { revoked: false, uses: 0, maxUses: 3, dormant: false } as never);
    expect((await x.verify(await x.present())).ok).toBe(true);
  });
  it('verifies medical-board attestations and rejects unknown attesters', async () => {
    const board = await C.generateSigningKey();
    const att = await C.createIncapacityAttestation({ key: board.privateKey, attester: 'ovse:board', principalDid: 'did:jwk:x', mandate: 'm1', basis: 'MHCA 2017 s.81 assessment', now: NOW });
    expect((await C.verifyIncapacityAttestation(att, async (i) => (i === 'ovse:board' ? board.publicJwk : null), NOW)).mandate).toBe('m1');
    await expect(C.verifyIncapacityAttestation(att, async () => null, NOW)).rejects.toMatchObject({ code: 'incapacity.attester_unknown' });
  });
});

describe('Raksha: pairwise copies are unlinkable across colluding verifiers', () => {
  it('two copies share no identifier, key, signature or disclosure string', async () => {
    const w = await makeWorld();
    const keys = [await C.generateSigningKey(), await C.generateSigningKey()];
    const claims = { ResidentName: 'Kamla Devi', AgeAbove75: true };
    const copies = await Promise.all(keys.map(async (k, i) => (await C.issueSdJwt({
      key: w.uidai.privateKey, kid: w.uidai.kid, payload: { iss: C.SIM_ISSUERS.UIDAI, vct: C.VCT.AADHAAR, id: `urn:uuid:${crypto.randomUUID()}`, cnf: { jwk: k.publicJwk }, status: { idx: 10 + i } },
      sdClaims: claims, now: NOW, ttlSeconds: 86400,
    })).token));
    const handles = async (t: string) => {
      const { jwt, disclosures } = C.splitSdJwt(await C.selectDisclosures(t, ['AgeAbove75']));
      const p = C.peekJwt<any>(jwt, 'x').payload;
      return new Set<string>([jwt.split('.')[2]!, p.id, JSON.stringify(p.status), await C.thumbprint(p.cnf.jwk), ...p._sd, ...disclosures]);
    };
    const [a, b] = await Promise.all(copies.map(handles));
    expect([...a].filter((h) => b.has(h))).toEqual([]);
  });
  it('the wallet sticks to one copy per verifier and never reuses a copy elsewhere', () => {
    const creds = [{ id: 'p', vct: 'v' }, { id: 'c1', vct: 'v', pairwise: true }, { id: 'c2', vct: 'v', pairwise: true }];
    let as: Record<string, string> = {};
    const h1 = C.pickPairwiseCopy(creds, as, 'hospital', 'v'); as = h1.assignments;
    const b1 = C.pickPairwiseCopy(creds, as, 'bank', 'v'); as = b1.assignments;
    expect(h1.cred!.id).not.toBe(b1.cred!.id);
    expect(C.pickPairwiseCopy(creds, as, 'hospital', 'v').cred!.id).toBe(h1.cred!.id);
    expect(C.pickPairwiseCopy(creds, as, 'ration-shop', 'v').cred).toBeNull(); // pool exhausted → ask issuer for more, never reuse
  });
});
