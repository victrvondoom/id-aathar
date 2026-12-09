import { describe, expect, it } from 'vitest';
import {
  appendLedger,
  assessRequest,
  b64u,
  claimsQuery,
  createDidAuth,
  createRequestObject,
  explainFinding,
  generateSigningKey,
  inclusionProof,
  inspectRequestObject,
  leafHash,
  merkleRoot,
  openDrop,
  sealDrop,
  utf8,
  VCT,
  verifyDidAuth,
  verifyInclusion,
  verifyLedger,
  type LedgerEntry,
} from '../src';
import { HOSPITAL_SCOPE, makeWorld, NOW } from './fixtures';

describe('Kavach pre-share assessment', async () => {
  const w = await makeWorld();
  const held = [
    { id: 'c1', vct: VCT.AADHAAR, sdJwt: w.aadhaar.token },
    { id: 'c2', vct: VCT.PMJAY, sdJwt: w.pmjay.token },
  ];
  const resolve = async (id: string) => (id === w.hospital.id ? w.hospital.jwk : null);

  it('marks a registered, proportionate request safe and picks the least revealing option', async () => {
    const { jwt } = await w.hospitalRequest([
      ['ResidentName', 'Dob'],
      ['ResidentName', 'AgeAbove75'],
    ]);
    const { request, trust } = await inspectRequestObject(jwt, resolve, NOW);
    expect(trust).toBe('registered');
    const a = await assessRequest({ request, trust, registration: w.hospital, held, now: NOW });
    expect(a.verdict).toBe('safe');
    expect(a.plan[0]!.claims).toEqual(['ResidentName', 'AgeAbove75']);
    expect(a.findings.map((f) => f.code)).toContain('claims.minimised');
  });

  it('blocks a scam: unregistered, threatening, over-asking', async () => {
    const scamKey = await generateSigningKey(true);
    const { jwt } = await createRequestObject({
      key: scamKey.privateKey,
      embedJwk: scamKey.publicJwk,
      clientId: 'kyc-update-kendra.in',
      clientName: 'Aadhaar KYC Update Kendra',
      responseUri: 'https://evil/response',
      dcql: { credentials: [claimsQuery('aadhaar', VCT.AADHAAR, [['ResidentName', 'Dob', 'Address', 'MaskedUID']])] },
      purpose: { code: 'kyc.update', text_en: 'Your Aadhaar will be suspended within 24 hours. Verify immediately to avoid police action.', text_hi: '' },
      now: NOW,
    });
    const { request, trust } = await inspectRequestObject(jwt, resolve, NOW);
    expect(trust).toBe('self-signed');
    const a = await assessRequest({ request, trust, registration: null, held, now: NOW });
    expect(a.verdict).toBe('danger');
    expect(a.canShare).toBe(false);
    const codes = a.findings.map((f) => f.code);
    expect(codes).toEqual(expect.arrayContaining(['verifier.unregistered', 'purpose.pressure_language', 'claims.sensitive']));
    expect(explainFinding(a.findings.find((f) => f.code === 'claims.sensitive')!, 'hi')).toContain('जन्म तिथि');
  });

  it('flags over-asking by a registered verifier', async () => {
    const { jwt } = await w.hospitalRequest([['ResidentName', 'Address']]);
    const { request, trust } = await inspectRequestObject(jwt, resolve, NOW);
    const a = await assessRequest({ request, trust, registration: w.hospital, held, now: NOW });
    expect(a.findings.find((f) => f.code === 'claims.over_ask')?.params?.claims).toEqual(['Address']);
    expect(a.verdict).toBe('danger');
  });

  it('stops a delegate from presenting outside its mandate', async () => {
    const { jwt } = await w.hospitalRequest([['ResidentName', 'Dob']]);
    const { request, trust } = await inspectRequestObject(jwt, resolve, NOW);
    const a = await assessRequest({ request, trust, registration: w.hospital, held, mandateScope: HOSPITAL_SCOPE, now: NOW });
    expect(a.canShare).toBe(false);
    expect(a.findings.map((f) => f.code)).toContain('mandate.claims_out_of_scope');
  });

  it('detects a request whose signature does not match the registered key', async () => {
    const other = await generateSigningKey(true);
    const { jwt } = await createRequestObject({
      key: other.privateKey,
      clientId: w.hospital.id,
      clientName: w.hospital.name,
      responseUri: 'https://x',
      dcql: { credentials: [claimsQuery('aadhaar', VCT.AADHAAR, [['ResidentName']])] },
      purpose: { code: 'healthcare.appointment', text_en: 'x', text_hi: 'x' },
      now: NOW,
    });
    expect((await inspectRequestObject(jwt, resolve, NOW)).trust).toBe('invalid');
  });
});

describe('consent ledger', () => {
  it('detects edits, deletions and reordering', async () => {
    const entries: LedgerEntry[] = [];
    for (let i = 0; i < 4; i++) entries.push(await appendLedger(entries, 'shared', { i }, NOW));
    expect((await verifyLedger(entries)).ok).toBe(true);
    const edited = entries.map((e, i) => (i === 1 ? { ...e, data: { i: 99 } } : e));
    expect(await verifyLedger(edited)).toEqual({ ok: false, brokenAt: 1 });
    expect((await verifyLedger([entries[0]!, entries[2]!, entries[3]!])).ok).toBe(false);
  });
});

describe('Merkle transparency log', () => {
  it('proves inclusion for every leaf of trees of size 1..17', async () => {
    for (let n = 1; n <= 17; n++) {
      const leaves = await Promise.all(Array.from({ length: n }, (_, i) => leafHash(utf8(`event-${i}`))));
      const root = await merkleRoot(leaves);
      for (let i = 0; i < n; i++) {
        const proof = await inclusionProof(i, leaves);
        expect(await verifyInclusion(b64u.encode(leaves[i]!), i, n, proof, root)).toBe(true);
        if (n > 1) expect(await verifyInclusion(b64u.encode(leaves[(i + 1) % n]!), i, n, proof, root)).toBe(false);
      }
    }
  });
});

describe('transport', () => {
  it('round-trips an encrypted drop and rejects a wrong key', async () => {
    const { ciphertext, key } = await sealDrop('{"hello":"नमस्ते"}');
    expect(await openDrop(ciphertext, key)).toBe('{"hello":"नमस्ते"}');
    const other = await sealDrop('x');
    await expect(openDrop(ciphertext, other.key)).rejects.toMatchObject({ code: 'drop.decrypt_failed' });
  });

  it('authenticates a DID for inbox access', async () => {
    const k = await generateSigningKey();
    const token = await createDidAuth({ key: k.privateKey, jwk: k.publicJwk, aud: 'inbox', now: NOW });
    expect(await verifyDidAuth(token, 'inbox', NOW)).toMatch(/^did:jwk:/);
    await expect(verifyDidAuth(token, 'other', NOW)).rejects.toMatchObject({ code: 'didauth.aud_mismatch' });
  });
});
