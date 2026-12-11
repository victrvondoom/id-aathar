import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as C from '@pratinidhi/core';
import { api, directPost } from '../src/lib/api';
import { recordActivity } from '../src/lib/activity';
import { share, type LoadedRequest } from '../src/lib/ops';
import { log, saveWallet, type Wallet } from '../src/lib/store';
import { cachedRegistry, registry } from '../src/lib/trust';

vi.mock('../src/lib/api', () => ({ api: vi.fn(), directPost: vi.fn() }));
vi.mock('../src/lib/activity', () => ({ getActivity: vi.fn(), recordActivity: vi.fn() }));
vi.mock('../src/lib/store', () => ({ log: vi.fn(), saveWallet: vi.fn() }));
vi.mock('../src/lib/trust', () => ({ registry: vi.fn(), cachedRegistry: vi.fn() }));
vi.mock('@pratinidhi/core', async (original) => ({ ...await original<typeof import('@pratinidhi/core')>(), buildVpToken: vi.fn() }));

// Receipt creation, signature validation, hashing and request-context checks are real. Only
// presentation assembly and browser/server IO are replaced with local fixtures.
describe('receipt retention after successful sharing', async () => {
  const signing = await C.generateSigningKey();
  const otherSigning = await C.generateSigningKey();
  const policy = C.getServicePolicy('bank-passbook');
  const service = { id: policy.id, policy_version: policy.version, policy_digest: await C.servicePolicyDigest(policy) };
  const vp = { q: ['local-presentation-fixture'] };
  const presentationDigest = await C.sha256b64u(C.canonicalJson(vp));
  const verifier: C.OvseRegistration = {
    id: policy.verifierId, name: 'Local demo bank', name_hi: 'डेमो बैंक', categories: ['bank'],
    state: 'RJ', district: 'Jhunjhunu', status: 'active', purposes: {}, retention_days: 30,
    grievance: 'support@bank.example', jwk: signing.publicJwk,
  };
  const trusted: C.RegistrySnapshot = { ovses: [verifier], issuers: [], agents: [] };
  const base = {
    iss: verifier.id, verifier_name: verifier.name,
    purpose: { code: policy.purposeCode, text_en: 'Collect a passbook', text_hi: 'पासबुक लें', service },
    data: [{ vct: C.VCT.AADHAAR, claims: ['ResidentName', 'MaskedUID'] }],
    actor: { kind: 'self' as const }, principal_ref: 'local-demo-holder',
    retentionDays: 30, grievance: verifier.grievance, presentation_digest: presentationDigest,
  };
  const signed = await C.createReceipt(base, signing.privateKey, new Date());
  const request = {
    rid: 'local-request-123', request: { client_id: verifier.id, purpose: base.purpose,
      response_uri: '/api/ovse/requests/local-request-123/response', state: 'local-state+with/slash?=value' },
    assessment: { canShare: true, plan: [{ credentialId: 'local-card', queryId: 'q', claims: ['ResidentName', 'MaskedUID'] }] },
    held: [{ id: 'local-card', vct: C.VCT.AADHAAR, sdJwt: 'local-card', key: signing }],
  } as unknown as LoadedRequest;
  let wallet: Wallet;
  let savedReceipts: string[];

  beforeEach(() => {
    vi.resetAllMocks();
    wallet = { profile: 'kamla', name: 'Kamla Devi', key: signing, did: 'did:local:kamla', credentials: [], given: [], held: [], receipts: [], ledger: [] };
    savedReceipts = [];
    vi.mocked(C.buildVpToken).mockResolvedValue(vp);
    vi.mocked(directPost).mockResolvedValue({ status: 'verified', receipt: signed.jwt, result: { ok: true } });
    vi.mocked(registry).mockResolvedValue(trusted);
    vi.mocked(cachedRegistry).mockReturnValue(null);
    vi.mocked(saveWallet).mockImplementation(async (w) => { savedReceipts = [...w.receipts]; });
    vi.mocked(log).mockResolvedValue(undefined);
    vi.mocked(recordActivity).mockResolvedValue(undefined);
  });

  const recordedCheck = () => vi.mocked(recordActivity).mock.calls.at(-1)![0].receiptCheck;

  it('durably retains the bounded token before attempting the signature check', async () => {
    vi.mocked(registry).mockImplementation(async () => {
      expect(savedReceipts).toEqual([signed.jwt]);
      expect(wallet.receiptExpectations?.[await C.sha256b64u(signed.jwt)]).toEqual({ verifierId: verifier.id, service, presentationDigest });
      return trusted;
    });
    const result = await share(wallet, request);
    expect(result).toMatchObject({ status: 'verified' });
    expect(result.receipt_warning).toBeUndefined();
    expect(recordedCheck()).toMatchObject({ state: 'checked', receiptJti: signed.receipt.jti });
    expect(directPost).toHaveBeenCalledTimes(1);
    expect(directPost).toHaveBeenCalledWith(request.request.response_uri, vp, request.request.state);
    expect(api).not.toHaveBeenCalled();
  });

  it('retains evidence as unavailable without keys and permits a later independent check', async () => {
    vi.mocked(registry).mockRejectedValue(new Error('Local registry unavailable'));
    const result = await share(wallet, request);
    expect(result.receipt_warning).toBe('receipt.trust_unavailable');
    expect(savedReceipts).toEqual([signed.jwt]);
    expect(recordedCheck()).toMatchObject({ state: 'unavailable', code: 'receipt.trust_unavailable', receiptHash: await C.sha256b64u(signed.jwt) });
    expect(recordedCheck()?.receiptJti).toBeUndefined(); // No parsed field is promoted before checking.
    await expect(C.verifyRegisteredReceipt(savedReceipts[0]!, trusted, new Date(), { verifierId: verifier.id, service, presentationDigest }))
      .resolves.toEqual(signed.receipt);
  });

  it('uses a previously trusted snapshot when registry retrieval is unavailable', async () => {
    vi.mocked(registry).mockRejectedValue(new Error('Local registry unavailable'));
    vi.mocked(cachedRegistry).mockReturnValue(trusted);
    const result = await share(wallet, request);
    expect(result.receipt_warning).toBeUndefined();
    expect(recordedCheck()?.state).toBe('checked');
    expect(savedReceipts).toEqual([signed.jwt]);
  });

  it.each([
    ['receipt.issuer_unknown', { ...trusted, ovses: [] }],
    ['receipt.key_invalid', { ...trusted, ovses: [{ ...verifier, jwk: {} }] }],
    ['receipt.registry_invalid', { ...trusted, ovses: [verifier, verifier] }],
  ])('classifies %s as unavailable rather than invalid', async (code, snapshot) => {
    vi.mocked(registry).mockResolvedValue(snapshot as C.RegistrySnapshot);
    const result = await share(wallet, request);
    expect(result.receipt_warning).toBe(code);
    expect(recordedCheck()).toMatchObject({ state: 'unavailable', code });
    expect(savedReceipts).toEqual([signed.jwt]);
  });

  it('retains a plausible token with an invalid signature without trusting its fields', async () => {
    const altered = await C.createReceipt(base, otherSigning.privateKey, new Date());
    vi.mocked(directPost).mockResolvedValue({ status: 'verified', receipt: altered.jwt });
    const result = await share(wallet, request);
    expect(result.receipt_warning).toBe('receipt.signature_invalid');
    expect(recordedCheck()).toMatchObject({ state: 'invalid', code: 'receipt.signature_invalid' });
    expect(recordedCheck()?.receiptJti).toBeUndefined();
    expect(savedReceipts).toEqual([altered.jwt]);
  });

  it('keeps a signed receipt for another presentation invalid', async () => {
    const unrelated = await C.createReceipt({ ...base, presentation_digest: 'another-presentation' }, signing.privateKey, new Date());
    vi.mocked(directPost).mockResolvedValue({ status: 'verified', receipt: unrelated.jwt });
    const result = await share(wallet, request);
    expect(result.receipt_warning).toBe('receipt.presentation_mismatch');
    expect(recordedCheck()).toMatchObject({ state: 'invalid', code: 'receipt.presentation_mismatch' });
    expect(savedReceipts).toEqual([unrelated.jwt]);
    const savedContext = wallet.receiptExpectations?.[await C.sha256b64u(unrelated.jwt)];
    expect(savedContext?.presentationDigest).toBe(presentationDigest);
    // History must use this saved binding even though the raw token has a valid signature.
    await expect(C.verifyRegisteredReceipt(savedReceipts[0]!, trusted, new Date(), savedContext))
      .rejects.toMatchObject({ code: 'receipt.presentation_mismatch' });
  });

  it.each(['not-a-receipt', '', 'x'.repeat(65537), { receipt: 'not-a-string' }])('refuses malformed or oversized whole-token evidence', async (receipt) => {
    vi.mocked(directPost).mockResolvedValue({ status: 'verified', receipt });
    const result = await share(wallet, request);
    expect(result.receipt_warning).toBe('receipt.malformed');
    expect(recordedCheck()).toMatchObject({ state: 'invalid', code: 'receipt.malformed' });
    expect(savedReceipts).toEqual([]);
    expect(registry).not.toHaveBeenCalled();
  });

  it('keeps the completed response with a storage warning when wallet writes fail', async () => {
    vi.mocked(saveWallet).mockRejectedValue(new Error('Local storage full'));
    const result = await share(wallet, request);
    expect(result).toMatchObject({ status: 'verified', storage_warning: 'wallet.evidence_not_saved' });
    expect(wallet.receipts).toEqual([signed.jwt]);
    expect(savedReceipts).toEqual([]);
    expect(directPost).toHaveBeenCalledTimes(1);
  });

  it('clears a transient write warning after the final save succeeds', async () => {
    vi.mocked(saveWallet).mockRejectedValueOnce(new Error('Transient local write failure'));
    const result = await share(wallet, request);
    expect(result.storage_warning).toBeUndefined();
    expect(savedReceipts).toEqual([signed.jwt]);
  });
});
