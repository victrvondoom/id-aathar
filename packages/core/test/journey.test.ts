import { describe, expect, it } from 'vitest';
import {
  createSimulatedServiceAdapter, deriveJourney, parseVoiceIntent, resumeSevaJourney, simulatedActionAt,
  SIMULATED_TIMING, type JourneyFacts, type SavedSevaJourney, type StoredSimulation,
} from '../src';

const T0 = Date.parse('2026-12-10T10:00:00Z');
const req = { ref: 'rid123', serviceId: 'eye-appointment', policyVersion: '2026-12-10.1', policyDigest: 'D'.repeat(43) };
const okChecks = [{ id: 'issuer_signature', ok: true }, { id: 'holder_binding', ok: true }, { id: 'service_policy', ok: true }, { id: 'service_age_predicate', ok: true }];
const consent = { receiptJti: 'urn:pratinidhi:receipt:abc', actor: { kind: 'self' as const } };
const base = { reference: 'SIM-EYE-rid123', request_ref: 'rid123', service_id: 'eye-appointment', policy_version: req.policyVersion, policy_digest: req.policyDigest, submittedAt: T0 };
const state = (f: JourneyFacts, id: string) => deriveJourney(f).dimensions.find((d) => d.id === id)!;

describe('journey evidence and outcome model', () => {
  it('keeps the six dimensions separate and in order', () => {
    expect(deriveJourney({}).dimensions.map((d) => d.id)).toEqual(['planned', 'consent', 'verification', 'policy', 'action-pending', 'action-outcome']);
  });

  it('labels a device plan as a preview, never as a verifier result', () => {
    const v = deriveJourney({ preview: { status: 'ready' } });
    expect(v.stage).toBe('planning');
    expect(state({ preview: { status: 'ready' } }, 'planned')).toMatchObject({ state: 'preview', source: 'device-preview' });
    expect(v.dimensions.filter((d) => d.source === 'verifier' || d.source === 'service-adapter')).toEqual([]);
    expect(v.completed).toBe(false);
  });

  it('a created request waits for consent; nothing is verified or sent', () => {
    const v = deriveJourney({ preview: { status: 'ready' }, request: req, verification: { status: 'pending', checks: [] } });
    expect(v.stage).toBe('awaiting-consent');
    expect(state({ request: req }, 'consent')).toMatchObject({ state: 'waiting', source: 'signed-request' });
    expect(state({ request: req }, 'verification').state).toBe('not-started');
    expect(state({ request: req }, 'action-outcome').state).toBe('not-started');
  });

  it('verification without a service response is NOT completed', () => {
    const f: JourneyFacts = { request: req, verification: { status: 'verified', checks: okChecks }, consent, action: null };
    const v = deriveJourney(f);
    expect(v.completed).toBe(false);
    expect(state(f, 'verification')).toMatchObject({ state: 'done', source: 'verifier' });
    expect(state(f, 'policy')).toMatchObject({ state: 'done', source: 'verifier' });
    expect(state(f, 'action-pending')).toMatchObject({ state: 'waiting' });
    expect(state(f, 'action-outcome')).toMatchObject({ state: 'not-started', source: null });
  });

  it('walks submitted → acknowledged → completed only from adapter records, labelled simulated', () => {
    const at = (ms: number) => simulatedActionAt({ ...base, scenario: 'confirm' }, T0 + ms);
    const steps = [0, SIMULATED_TIMING.acknowledgeMs, SIMULATED_TIMING.decideMs].map((ms) =>
      deriveJourney({ request: req, verification: { status: 'verified', checks: okChecks }, consent, action: at(ms) }));
    expect(steps.map((s) => s.stage)).toEqual(['with-service', 'service-pending', 'completed']);
    expect(steps.map((s) => s.completed)).toEqual([false, false, true]);
    for (const s of steps) {
      expect(s.simulated).toBe(true);
      expect(s.dimensions.filter((d) => d.source === 'service-adapter').every((d) => d.simulated)).toBe(true);
    }
    expect(steps[2]!.dimensions.find((d) => d.id === 'action-outcome')!.detail.en).toMatch(/Simulated/);
  });

  it('a pending scenario never completes; a failing one gives recovery guidance', () => {
    const late = T0 + 60 * 60_000;
    expect(simulatedActionAt({ ...base, scenario: 'pending' }, late).status).toBe('acknowledged');
    const failed = simulatedActionAt({ ...base, scenario: 'fail' }, late);
    expect(failed).toMatchObject({ status: 'failed', failure: { code: 'slot.unavailable' } });
    const v = deriveJourney({ request: req, verification: { status: 'verified', checks: okChecks }, consent, action: failed });
    expect(v).toMatchObject({ stage: 'service-failed', completed: false });
    expect(v.next.en).toMatch(/fresh request/);
    expect(v.next.hi.length).toBeGreaterThan(10);
  });

  it('separates identity failure from unmet policy conditions', () => {
    const idFail: JourneyFacts = { request: req, verification: { status: 'rejected', errorCode: 'status.revoked', checks: [{ id: 'issuer_signature', ok: true }, { id: 'status', ok: false }] } };
    expect(deriveJourney(idFail).stage).toBe('verification-failed');
    expect(state(idFail, 'verification').state).toBe('failed');
    expect(state(idFail, 'consent').state).toBe('failed');
    const predicate: JourneyFacts = { request: req, verification: { status: 'rejected', errorCode: 'service.predicate_not_met', checks: [{ id: 'issuer_signature', ok: true }, { id: 'service_policy', ok: true }, { id: 'service_age_predicate', ok: false }] } };
    expect(deriveJourney(predicate).stage).toBe('policy-not-met');
    expect(state(predicate, 'verification').state).toBe('done');
    expect(state(predicate, 'policy').detail.en).toMatch(/not a decision about real scheme eligibility/);
  });

  it('a changed policy needs a fresh review', () => {
    const f: JourneyFacts = { request: { ...req, currentPolicyDigest: 'E'.repeat(43) }, verification: { status: 'pending', checks: [] } };
    expect(deriveJourney(f).stage).toBe('policy-changed');
    expect(state(f, 'policy').state).toBe('failed');
    const refused: JourneyFacts = { request: req, verification: { status: 'rejected', errorCode: 'service.policy_changed', checks: [{ id: 'service_policy', ok: false }] } };
    expect(deriveJourney(refused).stage).toBe('policy-changed');
  });

  it('names the helper chain for delegated consent', () => {
    const f: JourneyFacts = { request: req, verification: { status: 'verified', checks: okChecks }, consent: { receiptJti: 'r1', actor: { kind: 'delegate', delegates: [{ name: 'Ravi Kumar', kind: 'person' }, { name: 'Sahayak AI', kind: 'agent' }] } } };
    expect(state(f, 'consent').detail.en).toMatch(/Ravi Kumar \(person\) → Sahayak AI \(agent\) on behalf of the resident/);
  });
});

describe('simulated service adapter', () => {
  const store = new Map<string, StoredSimulation>();
  let clock = T0;
  let scenarios = 0;
  const adapter = createSimulatedServiceAdapter({ now: () => clock, store, scenarioFor: () => { scenarios++; return 'confirm'; } });
  const input = { idempotencyKey: 'rid9', requestRef: 'rid9', serviceId: 'eye-appointment', policyVersion: 'v', policyDigest: 'd', verifiedAt: new Date(T0), details: {} };

  it('is idempotent: retries return the same reference and do not restart the clock', async () => {
    const a = await adapter.submit(input);
    clock += SIMULATED_TIMING.acknowledgeMs;
    const b = await adapter.submit(input);
    expect(b.reference).toBe(a.reference);
    expect(b.events[0]!.at).toBe(a.events[0]!.at);
    expect(b.status).toBe('acknowledged');
    expect(scenarios).toBe(1);
    expect(a).toMatchObject({ simulated: true, request_ref: 'rid9', status: 'submitted' });
  });
  it('status is read-only and stable across repeated reads', async () => {
    clock = T0 + SIMULATED_TIMING.decideMs;
    const r1 = await adapter.status('SIM-EYE-rid9');
    const r2 = await adapter.status('SIM-EYE-rid9');
    expect(r1).toEqual(r2);
    expect(r1!.status).toBe('completed');
    expect(await adapter.status('SIM-EYE-unknown')).toBeNull();
  });
});

describe('prerequisite detour', () => {
  const cat = [{ id: 'eye-appointment', version: 'v1', digest: 'd1' }, { id: 'ayushman-enrolment', version: 'v1', digest: 'd2' }];
  const saved: SavedSevaJourney = { v: 1, profile: 'kamla', originServiceId: 'eye-appointment', originPolicyVersion: 'v1', originPolicyDigest: 'd1', detourServiceId: 'ayushman-enrolment', startedAt: '2026-12-10T10:00:00Z' };
  it('stays in the detour, then returns to the original service', () => {
    expect(resumeSevaJourney(saved, 'kamla', 'ayushman-enrolment', cat)).toEqual({ kind: 'in-detour', detourServiceId: 'ayushman-enrolment', originServiceId: 'eye-appointment' });
    expect(resumeSevaJourney(saved, 'kamla', 'eye-appointment', cat)).toEqual({ kind: 'return', originServiceId: 'eye-appointment', policyChanged: false });
  });
  it('never carries a journey to another principal', () => {
    expect(resumeSevaJourney(saved, 'ravi', 'eye-appointment', cat)).toEqual({ kind: 'other-profile' });
  });
  it('flags a changed origin policy for fresh review', () => {
    expect(resumeSevaJourney(saved, 'kamla', 'eye-appointment', [{ ...cat[0]!, digest: 'changed' }, cat[1]!])).toMatchObject({ kind: 'return', policyChanged: true });
    expect(resumeSevaJourney(null, 'kamla', 'eye-appointment', cat)).toEqual({ kind: 'none' });
  });
});

describe('voice intents', () => {
  it('maps read-only questions in English and Hindi', () => {
    expect(parseVoiceIntent('What is the status?')).toBe('status');
    expect(parseVoiceIntent('मेरी स्थिति बताइए')).toBe('status');
    expect(parseVoiceIntent('What evidence is needed')).toBe('needed');
    expect(parseVoiceIntent('क्या चाहिए')).toBe('needed');
    expect(parseVoiceIntent('what next')).toBe('next');
    expect(parseVoiceIntent('मदद')).toBe('help');
    expect(parseVoiceIntent('banana')).toBe('unknown');
  });
  it('never turns speech into approval', () => {
    for (const s of ['yes share it', 'approve', 'I agree', 'हाँ साझा करो', 'मंज़ूर है', 'submit now']) expect(parseVoiceIntent(s)).toBe('approve-refused');
  });
});
