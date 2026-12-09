import { describe, expect, it } from 'vitest';
import {
  buildBundle,
  buildVpToken,
  disclosableClaims,
  issueMandate,
  signJwt,
  verifyMandateChain,
  verifyPresentation,
  VCT,
  MANDATE_TYP,
  decodeMandate,
} from '../src';
import { HOSPITAL_SCOPE, makeWorld, NOW } from './fixtures';

const DAY = 86400_000;

async function setup() {
  const w = await makeWorld();
  const root = await issueMandate({
    delegatorKey: w.kamla.privateKey,
    delegatorJwk: w.kamla.publicJwk,
    delegateJwk: w.ravi.publicJwk,
    delegate: { kind: 'human', name: 'Ravi Kumar' },
    scope: HOSPITAL_SCOPE,
    caveats: { max_uses: 3, can_redelegate: true, max_depth: 2, allow_agents: true },
    label: "Amma's eye check-ups",
    validFrom: NOW,
    validUntil: new Date(NOW.getTime() + 30 * DAY),
    statusBaseUri: 'https://x/status/mandates',
    now: NOW,
  });
  const child = await issueMandate({
    delegatorKey: w.ravi.privateKey,
    delegatorJwk: w.ravi.publicJwk,
    delegateJwk: w.agent.publicJwk,
    delegate: { kind: 'ai_agent', name: 'Sahayak AI', agent_id: 'agent:sahayak' },
    scope: { ...HOSPITAL_SCOPE, claims: { [VCT.AADHAAR]: ['ResidentName', 'AgeAbove75'], [VCT.PMJAY]: ['PmjayId', 'Scheme'] } },
    caveats: { max_uses: 1, can_redelegate: false, max_depth: 2, allow_agents: true },
    label: 'Book one appointment',
    parent: root.payload,
    validFrom: NOW,
    validUntil: new Date(NOW.getTime() + 2 * DAY),
    statusBaseUri: 'https://x/status/mandates',
    now: NOW,
  });
  for (const m of [root.payload, child.payload]) w.mandateDb.set(m.jti, { revoked: false, uses: 0, maxUses: m.caveats.max_uses });
  const agentDid = child.payload.sub;
  w.agents.add(agentDid);
  const creds = [
    { vct: VCT.AADHAAR, sdJwt: w.aadhaar.token },
    { vct: VCT.PMJAY, sdJwt: w.pmjay.token },
  ];
  const raviBundle = await buildBundle({ chain: [root.jwt], scope: root.payload.scope, credentials: creds, principalName: 'Kamla Devi', from: { name: 'Kamla', did: root.payload.iss } });
  const agentBundle = await buildBundle({
    chain: [root.jwt, child.jwt],
    scope: child.payload.scope,
    credentials: raviBundle.credentials,
    principalName: 'Kamla Devi',
    from: { name: 'Ravi', did: child.payload.iss },
  });
  return { w, root, child, raviBundle, agentBundle };
}

describe('mandate issuance and attenuation', () => {
  it('builds a verifiable chain from the holder key to the agent', async () => {
    const { w, root, child } = await setup();
    const vc = await verifyMandateChain([root.jwt, child.jwt], w.kamla.publicJwk, NOW);
    expect(vc.links).toHaveLength(2);
    expect(vc.finalDelegate.kind).toBe('ai_agent');
    expect(vc.scope.claims[VCT.AADHAAR]).toEqual(['ResidentName', 'AgeAbove75']);
  });

  it('refuses to issue a redelegation that widens scope', async () => {
    const { w, root } = await setup();
    await expect(
      issueMandate({
        delegatorKey: w.ravi.privateKey,
        delegatorJwk: w.ravi.publicJwk,
        delegateJwk: w.agent.publicJwk,
        delegate: { kind: 'ai_agent', name: 'Sahayak' },
        scope: { ...HOSPITAL_SCOPE, claims: { [VCT.AADHAAR]: ['ResidentName', 'Address'] } },
        caveats: { max_uses: 1, can_redelegate: false, max_depth: 2, allow_agents: true },
        label: 'x',
        parent: root.payload,
        validFrom: NOW,
        validUntil: new Date(NOW.getTime() + DAY),
        statusBaseUri: 'https://x',
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: 'mandate.attenuation_violated' });
  });

  it('detects a hand-forged widening link even if signed by the delegate', async () => {
    const { w, root, child } = await setup();
    const widened = { ...decodeMandate(child.jwt), caveats: { max_uses: 50, can_redelegate: false, max_depth: 2, allow_agents: true } };
    const forged = await signJwt(widened as unknown as Record<string, unknown>, { key: w.ravi.privateKey, typ: MANDATE_TYP });
    await expect(verifyMandateChain([root.jwt, forged], w.kamla.publicJwk, NOW)).rejects.toMatchObject({ code: 'chain.attenuation_violated' });
  });

  it('rejects a hand-signed child that drops max_depth to escape the depth limit', async () => {
    const { w, root, child } = await setup();
    const c = decodeMandate(child.jwt) as unknown as Record<string, any>;
    const noDepth = { ...c, caveats: { max_uses: 1, can_redelegate: true, allow_agents: true } };
    const forged = await signJwt(noDepth, { key: w.ravi.privateKey, typ: MANDATE_TYP });
    await expect(verifyMandateChain([root.jwt, forged], w.kamla.publicJwk, NOW)).rejects.toMatchObject({ code: 'mandate.caveat_invalid' });
    const deep = await signJwt({ ...c, depth: 3 }, { key: w.ravi.privateKey, typ: MANDATE_TYP });
    await expect(verifyMandateChain([root.jwt, deep], w.kamla.publicJwk, NOW)).rejects.toMatchObject({ code: 'mandate.depth_exceeded' });
  });

  it('rejects a chain not rooted in the credential holder', async () => {
    const { w, root } = await setup();
    await expect(verifyMandateChain([root.jwt], w.ravi.publicJwk, NOW)).rejects.toMatchObject({ code: 'chain.root_not_principal' });
  });

  it('forbids AI agents when the principal disallows them', async () => {
    const { w } = await setup();
    await expect(
      issueMandate({
        delegatorKey: w.kamla.privateKey,
        delegatorJwk: w.kamla.publicJwk,
        delegateJwk: w.agent.publicJwk,
        delegate: { kind: 'ai_agent', name: 'Bot' },
        scope: HOSPITAL_SCOPE,
        caveats: { max_uses: 1, can_redelegate: false, max_depth: 1, allow_agents: false },
        label: 'x',
        validFrom: NOW,
        validUntil: new Date(NOW.getTime() + DAY),
        statusBaseUri: 'https://x',
        now: NOW,
      }),
    ).rejects.toMatchObject({ code: 'mandate.agents_forbidden' });
  });

  it('gives the delegate only the in-scope disclosures (cryptographic minimisation)', async () => {
    const { agentBundle } = await setup();
    const aadhaar = agentBundle.credentials.find((c) => c.vct === VCT.AADHAAR)!;
    expect(Object.keys(await disclosableClaims(aadhaar.sdJwt)).sort()).toEqual(['AgeAbove75', 'ResidentName']);
    expect(aadhaar.sdJwt).not.toContain('1950');
  });

  it('expires with its window', async () => {
    const { w, root, child } = await setup();
    await expect(verifyMandateChain([root.jwt, child.jwt], w.kamla.publicJwk, new Date(NOW.getTime() + 3 * DAY))).rejects.toMatchObject({
      code: 'mandate.expired',
    });
  });
});

describe('verifying delegated presentations at an OVSE', () => {
  const verifier = { id: 'ovse:drishti-eye-hospital', categories: ['hospital', 'hospital.pmjay'], state: 'RJ' };

  async function agentPresents(s: Awaited<ReturnType<typeof setup>>, claims = ['ResidentName', 'AgeAbove75']) {
    const { request } = await s.w.hospitalRequest([claims], true);
    const vp = await buildVpToken({
      request,
      selections: [
        { queryId: 'aadhaar', sdJwt: s.agentBundle.credentials[0]!.sdJwt, claims },
        { queryId: 'pmjay', sdJwt: s.agentBundle.credentials[1]!.sdJwt, claims: ['PmjayId', 'Scheme'] },
      ],
      key: s.w.agent.privateKey,
      now: NOW,
      chain: s.agentBundle.chain,
    });
    return { vp, request };
  }

  it('accepts a composite presentation by a registered agent under a valid chain', async () => {
    const s = await setup();
    const { vp, request } = await agentPresents(s);
    const r = await verifyPresentation(vp, request, verifier, s.w.env);
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(r.actor.kind).toBe('delegate');
    expect(r.checks.map((c) => c.id)).toEqual(
      expect.arrayContaining(['issuer_signature', 'mandate_chain', 'delegate_binding', 'mandate_scope', 'mandate_status', 'agent_registered', 'composite_binding']),
    );
    expect(r.credentials[0]!.disclosed).toEqual({ ResidentName: 'Kamla Devi', AgeAbove75: true });
  });

  it('rejects once any link in the chain is revoked (cascade)', async () => {
    const s = await setup();
    s.w.mandateDb.get(s.root.payload.jti)!.revoked = true;
    const { vp, request } = await agentPresents(s);
    const r = await verifyPresentation(vp, request, verifier, s.w.env);
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('status.revoked');
  });

  it('rejects when the mandate has no uses left', async () => {
    const s = await setup();
    s.w.mandateDb.get(s.child.payload.jti)!.uses = 1;
    const { vp, request } = await agentPresents(s);
    expect((await verifyPresentation(vp, request, verifier, s.w.env)).error?.code).toBe('status.exhausted');
  });

  it('rejects an unregistered AI agent (know-your-agent)', async () => {
    const s = await setup();
    s.w.agents.clear();
    const { vp, request } = await agentPresents(s);
    expect((await verifyPresentation(vp, request, verifier, s.w.env)).error?.code).toBe('agent.unregistered');
  });

  it('rejects a delegate disclosing beyond the mandate even if it somehow holds the data', async () => {
    const s = await setup();
    const { request } = await s.w.hospitalRequest([['ResidentName', 'Dob']]);
    const vp = await buildVpToken({
      request,
      selections: [{ queryId: 'aadhaar', sdJwt: s.w.aadhaar.token, claims: ['ResidentName', 'Dob'] }],
      key: s.w.agent.privateKey,
      now: NOW,
      chain: s.agentBundle.chain,
    });
    expect((await verifyPresentation(vp, request, verifier, s.w.env)).error?.code).toBe('scope.claims');
  });

  it('rejects a verifier outside the mandate (wrong state)', async () => {
    const s = await setup();
    const { vp, request } = await agentPresents(s);
    const r = await verifyPresentation(vp, request, { ...verifier, state: 'KA' }, s.w.env);
    expect(r.error?.code).toBe('scope.state');
  });

  it('rejects a replay to another verifier (audience binding)', async () => {
    const s = await setup();
    const { vp, request } = await agentPresents(s);
    const r = await verifyPresentation(vp, { ...request, client_id: 'ovse:other' }, verifier, s.w.env);
    expect(r.error?.code).toBe('kb.aud_mismatch');
  });

  it('accepts a direct presentation by the holder', async () => {
    const s = await setup();
    const { request } = await s.w.hospitalRequest();
    const vp = await buildVpToken({
      request,
      selections: [{ queryId: 'aadhaar', sdJwt: s.w.aadhaar.token, claims: ['ResidentName', 'ResidentImage', 'AgeAbove75'] }],
      key: s.w.kamla.privateKey,
      now: NOW,
    });
    const r = await verifyPresentation(vp, request, verifier, s.w.env);
    expect(r.ok).toBe(true);
    expect(r.actor.kind).toBe('self');
  });

  it('rejects a delegate trying to present as if it were the holder', async () => {
    const s = await setup();
    const { request } = await s.w.hospitalRequest([['ResidentName', 'AgeAbove75']]);
    const vp = await buildVpToken({
      request,
      selections: [{ queryId: 'aadhaar', sdJwt: s.agentBundle.credentials[0]!.sdJwt, claims: ['ResidentName', 'AgeAbove75'] }],
      key: s.w.agent.privateKey,
      now: NOW,
    });
    expect((await verifyPresentation(vp, request, verifier, s.w.env)).error?.code).toBe('kb.signature_invalid');
  });
});
