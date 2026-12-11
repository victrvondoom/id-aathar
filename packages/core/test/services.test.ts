import { describe, expect, it } from 'vitest';
import {
  buildServicePlan, DEMO_SERVICE_POLICIES, generateSigningKey, getServicePolicy, issueSdJwt,
  servicePolicyDigest, SIM_ISSUERS, VCT, type HeldCredential, type ServicePolicy,
} from '../src';
import { NOW } from './fixtures';

describe('local service evidence planner', async () => {
  const issuer = await generateSigningKey();
  const holder = await generateSigningKey();
  const aadhaarClaims = {
    ResidentName: 'Synthetic Resident 7519', AgeAbove75: true, State: 'Rajasthan',
    MaskedUID: 'xxxx-xxxx-7519', Dob: '1950-03-14', Address: 'Synthetic Street 8821',
    ResidentImage: 'data:image/jpeg;base64,PRIVATE', District: 'Jhunjhunu', Gender: 'F',
  };
  async function credential(id: string, opts: {
    vct?: string; assurance?: unknown; claims?: Record<string, unknown>; omitAssurance?: boolean;
  } = {}): Promise<HeldCredential> {
    const vct = opts.vct ?? VCT.AADHAAR;
    const { token } = await issueSdJwt({
      key: issuer.privateKey, kid: issuer.kid,
      payload: { iss: vct === VCT.AADHAAR ? SIM_ISSUERS.UIDAI : SIM_ISSUERS.NHA,
        vct, cnf: { jwk: holder.publicJwk },
        ...(opts.omitAssurance ? {} : { assurance: opts.assurance ?? 'high' }),
      },
      sdClaims: opts.claims ?? aadhaarClaims, now: NOW, ttlSeconds: 86400,
    });
    return { id, vct, sdJwt: token };
  }
  const aadhaar = await credential('card-aadhaar');
  const pmjay = await credential('card-pmjay', {
    vct: VCT.PMJAY, omitAssurance: true,
    claims: { PmjayId: 'PRIVATE-PMJAY-889', Scheme: 'Demo Vay Vandana', BeneficiaryName: 'Synthetic Resident 7519' },
  });
  const clinic = getServicePolicy('eye-appointment');
  const bank = getServicePolicy('bank-passbook');

  it('exposes five deeply frozen, explicitly simulated policies', () => {
    expect(DEMO_SERVICE_POLICIES).toHaveLength(5);
    expect(Object.isFrozen(DEMO_SERVICE_POLICIES)).toBe(true);
    for (const policy of DEMO_SERVICE_POLICIES) {
      expect(policy.demo).toBe(true);
      expect(policy.version).toBe('2026-12-10.1');
      expect(Object.isFrozen(policy)).toBe(true);
      expect(Object.isFrozen(policy.requirements[0]!.claims)).toBe(true);
      expect(policy.notice.en).not.toBe('');
      expect(policy.notice.hi).not.toBe('');
    }
    expect(() => clinic.requirements[0]!.claims.push('Dob')).toThrow();
  });

  it('refuses unknown policies rather than selecting a default service', () => {
    for (const id of ['', 'unknown', '__proto__', 'constructor']) {
      expect(() => getServicePolicy(id)).toThrow(expect.objectContaining({ code: 'service.unknown' }));
    }
  });

  it('prepares only four hospital fields and keeps credential values out of the plan', async () => {
    const plan = await buildServicePlan(clinic, [aadhaar, pmjay]);
    expect(plan).toMatchObject({ status: 'ready', previewOnly: true, requiredClaimCount: 4,
      sharedClaimCount: 4, availableClaimCount: 12, withheldClaimCount: 8,
      requiresPresence: false, missingCredentials: [], nextSteps: [], issues: [],
    });
    expect(plan.selections.map((s) => s.claims)).toEqual([['ResidentName', 'AgeAbove75'], ['PmjayId', 'Scheme']]);
    const serialized = JSON.stringify(plan);
    for (const secret of ['Synthetic Resident', '1950-03-14', 'Synthetic Street', '7519',
      'PRIVATE-PMJAY', 'data:image', aadhaar.sdJwt, pmjay.sdJwt, 'Dob', 'Address', 'ResidentImage']) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('adds enrolment only when the required benefit card is missing', async () => {
    const plan = await buildServicePlan(clinic, [aadhaar]);
    expect(plan.status).toBe('needs-credential');
    expect(plan.missingCredentials).toEqual([VCT.PMJAY]);
    expect(plan.nextSteps.map((s) => s.serviceId)).toEqual(['ayushman-enrolment']);
    expect(plan.selections[1]).toMatchObject({ credentialId: null, availableClaims: 0,
      missingClaims: ['PmjayId', 'Scheme'] });
    expect(plan.sharedClaimCount).toBe(2);
    expect(plan.availableClaimCount).toBe(9);
    expect(plan.withheldClaimCount).toBe(7);
    const missingAadhaar = await buildServicePlan(clinic, [pmjay]);
    expect(missingAadhaar.missingCredentials).toEqual([VCT.AADHAAR]);
    expect(missingAadhaar.nextSteps).toEqual([]);
  });

  it('does not invent an age predicate from a date of birth', async () => {
    const { AgeAbove75: omitted, ...claims } = aadhaarClaims;
    const card = await credential('no-age-predicate', { claims });
    const plan = await buildServicePlan(getServicePolicy('ayushman-enrolment'), [card]);
    expect(plan.status).toBe('needs-credential');
    expect(plan.selections[0]!.missingClaims).toEqual(['AgeAbove75']);
    expect(plan.selections[0]!.claims).not.toContain('Dob');
  });

  it.each([false, 'true', 1, null])('requires review for age predicate %j rather than claiming eligibility', async (age) => {
    const card = await credential('age-review', { claims: { ...aadhaarClaims, AgeAbove75: age } });
    const plan = await buildServicePlan(getServicePolicy('ayushman-enrolment'), [card]);
    expect(plan.status).toBe('needs-review');
    expect(plan.previewOnly).toBe(true);
    expect(plan.issues[0]).toMatchObject({ code: 'predicate-not-met' });
    expect(plan.issues[0]!.message.en).toContain('not a decision about real benefit eligibility');
  });

  it('chooses a sufficient assurance credential regardless of inventory order', async () => {
    const weak = await credential('a-weak', { assurance: 'substantial' });
    const strong = await credential('z-strong', { assurance: 'high' });
    const forward = await buildServicePlan(bank, [weak, strong]);
    const reverse = await buildServicePlan(bank, [strong, weak]);
    expect(forward).toEqual(reverse);
    expect(forward.status).toBe('ready');
    expect(forward.selections[0]!.credentialId).toBe('z-strong');
    expect(forward.availableClaimCount).toBe(9);
  });

  it('shows the assurance upgrade before handing off a bank request', async () => {
    const weak = await credential('weak', { assurance: 'substantial' });
    const plan = await buildServicePlan(bank, [weak]);
    expect(plan.status).toBe('needs-upgrade');
    expect(plan.missingCredentials).toEqual([]);
    expect(plan.selections[0]!.missingClaims).toEqual([]);
  });

  it.each(['trusted', '__proto__', 2, { high: true }])('does not treat unrecognized assurance %j as high', async (assurance) => {
    const card = await credential('unknown-assurance', { assurance });
    const plan = await buildServicePlan(bank, [card]);
    expect(plan.status).toBe('needs-upgrade');
    expect(plan.issues[0]!.code).toBe('assurance-unstated');
  });

  it('requires an upgrade when assurance is unstated, without requiring assurance on PMJAY', async () => {
    const unknown = await credential('unknown', { omitAssurance: true });
    expect((await buildServicePlan(bank, [unknown])).status).toBe('needs-upgrade');
    expect((await buildServicePlan(clinic, [aadhaar, pmjay])).status).toBe('ready');
  });

  it('keeps fresh principal presence separate from ready evidence', async () => {
    const plan = await buildServicePlan(getServicePolicy('pension-certificate'), [aadhaar]);
    expect(plan.status).toBe('ready');
    expect(plan.requiresPresence).toBe(true);
    expect(plan.previewOnly).toBe(true);
  });

  it('ignores malformed or mismatched stored credentials without throwing or displaying their contents', async () => {
    for (const card of [
      { ...aadhaar, sdJwt: 'PRIVATE-SENSITIVE-GARBAGE' },
      { ...pmjay, vct: VCT.AADHAAR },
      { ...aadhaar, sdJwt: aadhaar.sdJwt.replace(/~[^~]+~/, '~not-json~') },
    ]) {
      const plan = await buildServicePlan(bank, [card]);
      expect(plan.status).toBe('needs-credential');
      expect(plan.selections[0]!.credentialId).toBeNull();
      expect(plan.issues[0]!.code).toBe('credential-invalid');
      expect(JSON.stringify(plan)).not.toContain(card.sdJwt);
    }
  });

  it('deduplicates inventory and claim counts, including repeated requests against the same card', async () => {
    const repeated: ServicePolicy = { ...bank, requirements: [
      { ...bank.requirements[0]!, claims: ['ResidentName', 'MaskedUID', 'ResidentName'] },
      { ...bank.requirements[0]!, queryId: 'same-card-again', claims: ['ResidentName'] },
    ] };
    const plan = await buildServicePlan(repeated, [aadhaar, aadhaar]);
    expect(plan.status).toBe('ready');
    expect(plan.requiredClaimCount).toBe(2);
    expect(plan.sharedClaimCount).toBe(2);
    expect(plan.availableClaimCount).toBe(9);
    expect(plan.withheldClaimCount).toBe(7);
    expect(plan.selections[0]!.claims).toEqual(['ResidentName', 'MaskedUID']);
  });

  it('refuses ambiguous local IDs instead of selecting a different card depending on order', async () => {
    const conflict = await credential(aadhaar.id, { assurance: 'substantial' });
    const forward = await buildServicePlan(bank, [aadhaar, conflict]);
    const reverse = await buildServicePlan(bank, [conflict, aadhaar]);
    expect(forward).toEqual(reverse);
    expect(forward.status).toBe('needs-credential');
    expect(forward.availableClaimCount).toBe(0);
  });

  it('has stable selection for equally suitable credentials and leaves wallet data untouched', async () => {
    const another = { ...aadhaar, id: 'z-another-card' };
    const inventory = [another, aadhaar];
    const before = JSON.stringify(inventory);
    const plan = await buildServicePlan(bank, inventory);
    expect(plan.selections[0]!.credentialId).toBe(aadhaar.id);
    expect(JSON.stringify(inventory)).toBe(before);
    expect(plan).toEqual(await buildServicePlan(bank, [...inventory].reverse()));
  });

  it('hashes the whole policy deterministically regardless of object key order', async () => {
    const reordered = Object.fromEntries(Object.entries(bank).reverse()) as unknown as ServicePolicy;
    expect(await servicePolicyDigest(bank)).toBe(await servicePolicyDigest(reordered));
    expect(await servicePolicyDigest(bank)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('changes the digest for destination, purpose, disclosures, assurance, presence, retention or version changes', async () => {
    const digest = await servicePolicyDigest(bank);
    const changes: ServicePolicy[] = [
      { ...bank, verifierId: 'ovse:another-bank' },
      { ...bank, purposeCode: 'banking.high_value_withdrawal' },
      { ...bank, requirements: [{ ...bank.requirements[0]!, claims: ['ResidentName', 'Dob'] }] },
      { ...bank, minAssurance: 'substantial' },
      { ...bank, presenceRequired: true },
      { ...bank, retentionDays: 30 },
      { ...bank, version: '2026-12-11.1' },
      { ...bank, notice: { ...bank.notice, en: 'A changed explanation' } },
    ];
    for (const policy of changes) expect(await servicePolicyDigest(policy)).not.toBe(digest);
  });
});
