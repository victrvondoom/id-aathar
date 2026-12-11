import { describe, expect, it } from 'vitest';
import {
  b64u, createReceipt, generateSigningKey, getServicePolicy, RECEIPT_TYP, servicePolicyDigest,
  sha256b64u, signJwt, verifyReceipt, verifyRegisteredReceipt, VCT,
  type OvseRegistration, type ReceiptExpectation, type RegistrySnapshot,
} from '../src';

const NOW = new Date('2026-12-11T08:00:00.000Z');

describe('registered consent receipt verification', async () => {
  const verifierKey = await generateSigningKey();
  const anotherKey = await generateSigningKey();
  const policy = getServicePolicy('bank-passbook');
  const service = { id: policy.id, policy_version: policy.version, policy_digest: await servicePolicyDigest(policy) };
  const verifier: OvseRegistration = {
    id: policy.verifierId, name: 'Demo bank', name_hi: 'डेमो बैंक', categories: ['bank'],
    state: 'RJ', district: 'Jhunjhunu', status: 'active', purposes: {}, retention_days: 365,
    grievance: 'support@bank.example', jwk: verifierKey.publicJwk,
  };
  const registry: RegistrySnapshot = { ovses: [verifier], issuers: [], agents: [] };
  const base = {
    iss: verifier.id, verifier_name: verifier.name,
    purpose: { code: policy.purposeCode, text_en: 'Collect a passbook', text_hi: 'पासबुक लें', min_assurance: 'high' as const, service },
    data: [{ vct: VCT.AADHAAR, claims: ['ResidentName', 'MaskedUID'] }],
    actor: { kind: 'self' as const }, principal_ref: await sha256b64u('local-test-reference'),
    retentionDays: policy.retentionDays, grievance: verifier.grievance,
    presentation_digest: await sha256b64u('local-test-presentation'),
    outcome: { service_id: service.id, policy_version: service.policy_version, policy_digest: service.policy_digest, mode: 'demo-service-verification' },
  };
  const { jwt, receipt } = await createReceipt(base, verifierKey.privateKey, NOW);
  const exact: ReceiptExpectation = { verifierId: verifier.id, service,
    presentationDigest: receipt.presentation_digest, receiptJti: receipt.jti, receiptSha256: await sha256b64u(jwt) };
  const sign = (payload: Record<string, unknown>, typ = RECEIPT_TYP) => signJwt(payload, { key: verifierKey.privateKey, typ });

  it('verifies a receipt produced by the existing creator and all supplied activity context', async () => {
    expect(await verifyRegisteredReceipt(jwt, registry, NOW, exact)).toEqual(receipt);
    expect(await verifyReceipt(jwt, verifierKey.publicJwk, NOW)).toEqual(receipt);
  });

  it('also accepts legacy receipts without service or outcome fields', async () => {
    const { outcome: _outcome, ...legacy } = base;
    const { jwt: token, receipt: old } = await createReceipt({ ...legacy,
      purpose: { code: base.purpose.code, text_en: 'Collect a passbook', text_hi: '' },
    }, verifierKey.privateKey, NOW);
    expect(await verifyRegisteredReceipt(token, registry, NOW)).toEqual(old);
    await expect(verifyRegisteredReceipt(token, registry, NOW, { service })).rejects.toMatchObject({ code: 'receipt.service_mismatch' });
  });

  it('accepts the existing delegated receipt shape without changing the wire format', async () => {
    const { jwt: token, receipt: delegated } = await createReceipt({ ...base, actor: {
      kind: 'delegate', chain: ['urn:mandate:root', 'urn:mandate:child'],
      delegates: [{ name: 'Demo relative', kind: 'person' }, { name: 'Demo assistant', kind: 'ai_agent' }],
    } }, verifierKey.privateKey, NOW);
    expect(await verifyRegisteredReceipt(token, registry, NOW)).toEqual(delegated);
  });

  it('treats a listed suspended key as historical evidence, not current service authorization', async () => {
    const suspended: RegistrySnapshot = { ...registry, ovses: [{ ...verifier, status: 'suspended', purposes: {}, retention_days: 1 }] };
    const later = new Date('2028-12-11T08:00:00Z');
    expect(await verifyRegisteredReceipt(jwt, suspended, later, exact)).toEqual(receipt);
  });

  it('requires a trusted registry entry instead of trusting the receipt’s embedded key', async () => {
    const unknown = await signJwt({ ...receipt, iss: 'ovse:unknown' }, {
      key: anotherKey.privateKey, jwk: anotherKey.publicJwk, typ: RECEIPT_TYP,
    });
    await expect(verifyRegisteredReceipt(unknown, registry, NOW)).rejects.toMatchObject({ code: 'receipt.issuer_unknown' });
    const untrustedSigner = await signJwt({ ...receipt }, {
      key: anotherKey.privateKey, jwk: anotherKey.publicJwk, typ: RECEIPT_TYP,
    });
    await expect(verifyRegisteredReceipt(untrustedSigner, registry, NOW)).rejects.toMatchObject({ code: 'receipt.signature_invalid' });
  });

  it('requires the trusted historical key after rotation, even when the old key is embedded', async () => {
    const withEmbeddedKey = await signJwt({ ...receipt }, {
      key: verifierKey.privateKey, jwk: verifierKey.publicJwk, typ: RECEIPT_TYP,
    });
    const rotated = { ...registry, ovses: [{ ...verifier, jwk: anotherKey.publicJwk }] };
    await expect(verifyRegisteredReceipt(withEmbeddedKey, rotated, NOW)).rejects.toMatchObject({ code: 'receipt.signature_invalid' });
    expect(await verifyRegisteredReceipt(withEmbeddedKey, registry, NOW)).toEqual(receipt);
  });

  it('refuses an altered signed payload and a different signed object type', async () => {
    const [header, payload, signature] = jwt.split('.');
    const altered = { ...JSON.parse(b64u.decodeText(payload!)), verifier_name: 'Changed name' };
    await expect(verifyRegisteredReceipt(`${header}.${b64u.encode(JSON.stringify(altered))}.${signature}`, registry, NOW))
      .rejects.toMatchObject({ code: 'receipt.signature_invalid' });
    await expect(verifyRegisteredReceipt(await sign({ ...receipt }, 'unrelated+jwt'), registry, NOW))
      .rejects.toMatchObject({ code: 'receipt.typ_invalid' });
  });

  it.each([
    ['verifier', { verifierId: 'ovse:other' }, 'receipt.verifier_mismatch'],
    ['service id', { service: { ...service, id: 'ration-collection' } }, 'receipt.service_mismatch'],
    ['service version', { service: { ...service, policy_version: 'older' } }, 'receipt.service_mismatch'],
    ['service digest', { service: { ...service, policy_digest: 'A'.repeat(43) } }, 'receipt.service_mismatch'],
    ['presentation', { presentationDigest: 'a-different-presentation' }, 'receipt.presentation_mismatch'],
    ['receipt id', { receiptJti: 'urn:receipt:another' }, 'receipt.id_mismatch'],
    ['receipt file', { receiptSha256: 'B'.repeat(43) }, 'receipt.hash_mismatch'],
  ] as const)('rejects the wrong %s context', async (_label, expected, code) => {
    await expect(verifyRegisteredReceipt(jwt, registry, NOW, expected)).rejects.toMatchObject({ code });
  });

  it('checks the exact compact receipt bytes rather than accepting another valid receipt', async () => {
    const otherReceipt = await createReceipt(base, verifierKey.privateKey, NOW);
    await expect(verifyRegisteredReceipt(otherReceipt.jwt, registry, NOW, { receiptSha256: exact.receiptSha256 }))
      .rejects.toMatchObject({ code: 'receipt.hash_mismatch' });
  });

  it.each([
    ['purpose', { purpose: null }], ['claims', { data: [{ vct: VCT.AADHAAR, claims: 'ResidentName' }] }],
    ['data entry', { data: [null] }], ['actor', { actor: { kind: 'unknown' } }],
    ['delegates', { actor: { kind: 'delegate', delegates: [{ name: 123, kind: 'person' }] } }],
    ['retention', { retention: { days: '30', delete_by: '2027-01-10' } }],
    ['invalid calendar date', { retention: { days: 30, delete_by: '2027-02-30' } }],
    ['negative retention', { retention: { days: -1, delete_by: '2027-01-10' } }],
    ['future issuance', { iat: Math.floor(NOW.getTime() / 1000) + 61 }],
    ['fractional issuance', { iat: 1.25 }], ['outcome', { outcome: { detail: {} } }],
    ['service', { purpose: { ...base.purpose, service: { ...service, policy_digest: 'short' } } }],
  ])('returns a stable error for a signed malformed %s', async (_field, patch) => {
    await expect(verifyRegisteredReceipt(await sign({ ...receipt, ...patch }), registry, NOW))
      .rejects.toMatchObject({ code: 'receipt.shape_invalid' });
  });

  it('rejects contradictory duplicated service metadata', async () => {
    const token = await sign({ ...receipt, outcome: { ...receipt.outcome, service_id: 'another-service' } });
    await expect(verifyRegisteredReceipt(token, registry, NOW)).rejects.toMatchObject({ code: 'receipt.shape_invalid' });
  });

  it('bounds imported token size, claim arrays and nested extension fields', async () => {
    await expect(verifyRegisteredReceipt('a'.repeat(65537), registry, NOW)).rejects.toMatchObject({ code: 'receipt.malformed' });
    const manyClaims = await sign({ ...receipt, data: [{ vct: VCT.AADHAAR, claims: Array(65).fill('Field') }] });
    await expect(verifyRegisteredReceipt(manyClaims, registry, NOW)).rejects.toMatchObject({ code: 'receipt.shape_invalid' });
    let nested: unknown = 'value';
    for (let i = 0; i < 14; i++) nested = { next: nested };
    await expect(verifyRegisteredReceipt(await sign({ ...receipt, extension: nested }), registry, NOW))
      .rejects.toMatchObject({ code: 'receipt.shape_invalid' });
  });

  it.each([null, undefined, 42, {}, '', 'a.b', 'a.b.c', 'a..c', 'a.b.c.d'])('normalizes invalid compact token input %j', async (input) => {
    await expect(verifyRegisteredReceipt(input as string, registry, NOW)).rejects.toMatchObject({ code: 'receipt.malformed' });
  });

  it('rejects malformed or ambiguous registry data and normalizes an invalid registered key', async () => {
    for (const bad of [null, {}, { ovses: [null] }, { ...registry, ovses: [verifier, verifier] }]) {
      await expect(verifyRegisteredReceipt(jwt, bad as RegistrySnapshot, NOW)).rejects.toMatchObject({ code: 'receipt.registry_invalid' });
    }
    await expect(verifyRegisteredReceipt(jwt, { ...registry, ovses: [{ ...verifier, jwk: {} }] }, NOW))
      .rejects.toMatchObject({ code: 'receipt.key_invalid' });
  });

  it('normalizes invalid expected context and time while allowing omitted optional expectations', async () => {
    for (const context of [null, [], { service: {} }, { receiptSha256: 'not-a-sha256-digest' }, { receiptJti: 3 }, { typo: 'x' }]) {
      await expect(verifyRegisteredReceipt(jwt, registry, NOW, context as ReceiptExpectation))
        .rejects.toMatchObject({ code: 'receipt.context_invalid' });
    }
    await expect(verifyRegisteredReceipt(jwt, registry, new Date('invalid'))).rejects.toMatchObject({ code: 'receipt.context_invalid' });
    expect(await verifyRegisteredReceipt(jwt, registry, NOW, { verifierId: undefined, service: undefined })).toEqual(receipt);
  });

  it('does not expose malformed signed field values through validation errors', async () => {
    const token = await sign({ ...receipt, retention: { days: 'PRIVATE-FIELD-CONTENT', delete_by: 'bad-date' } });
    try { await verifyRegisteredReceipt(token, registry, NOW); throw new Error('Expected validation to fail'); }
    catch (error) {
      expect(error).toMatchObject({ code: 'receipt.shape_invalid' });
      expect((error as Error).message).not.toContain('PRIVATE-FIELD-CONTENT');
    }
  });
});
