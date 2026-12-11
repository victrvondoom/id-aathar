import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from '@pratinidhi/core';
import { createApp } from '../src/app';

const BASE = 'http://localhost';
const PRE = 'urn:ietf:params:oauth:grant-type:pre-authorized_code';
const T0 = Date.parse('2026-12-10T10:00:00Z');

describe('service journey: evidence is separate from the service outcome', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pratinidhi-journey-'));
  let clock = T0;
  const now = () => new Date(clock);
  const { app } = await createApp({ dataDir: dir, now, rateLimit: false, persist: false });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.request(BASE + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let json: any; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json, text };
  };
  const registry = (await call('/api/registry')).json as C.RegistrySnapshot;
  const holder = await C.generateSigningKey();
  async function redeem(code: string, issuer = C.SIM_ISSUERS.UIDAI as string) {
    const token = (await call('/api/issuers/token', { code })).json;
    const proof = await C.createIssuanceProof({ key: holder.privateKey, jwk: holder.publicJwk, issuer, nonce: token.c_nonce, now: now() });
    return (await call('/api/issuers/credential', { proofs: { jwt: [proof] } }, { authorization: `Bearer ${token.access_token}` })).json.credentials[0].credential as string;
  }
  const issue = async (residentId = 'kamla') => redeem((await call('/api/issuers/uidai/offer', { residentId, faceAuth: true })).json.grants[PRE]['pre-authorized_code']);
  async function start(serviceId: string, simulate?: C.SimulatedScenario) {
    const policy = C.getServicePolicy(serviceId);
    const response = await call(`/api/services/${serviceId}/requests`, { policyVersion: policy.version, policyDigest: await C.servicePolicyDigest(policy), ...(simulate ? { simulate } : {}) });
    expect(response.status).toBe(200);
    const jwt = (await call(response.json.request_uri.replace(BASE, ''))).json as string;
    const { request } = await C.inspectRequestObject(jwt, async (id) => registry.ovses.find((o) => o.id === id)?.jwk ?? null, now());
    return { id: response.json.id as string, request, policy };
  }
  const present = async (s: Awaited<ReturnType<typeof start>>, creds: Record<string, string>) => call(`/api/ovse/requests/${s.id}/response`, {
    vp_token: await C.buildVpToken({ request: s.request, key: holder.privateKey, now: now(), selections: s.policy.requirements.map((r) => ({ queryId: r.queryId, sdJwt: creds[r.vct]!, claims: r.claims })) }),
    state: s.request.state,
  });
  const journey = async (rid: string) => (await call(`/api/services/journeys/${rid}`)).json;
  const dim = (j: any, id: string) => j.journey.dimensions.find((d: any) => d.id === id);
  const aadhaar = await issue();
  const ravi = await issue('ravi');

  it('a fresh request is awaiting consent: nothing verified, nothing sent', async () => {
    const s = await start('bank-passbook');
    const j = await journey(s.id);
    expect(j.journey.stage).toBe('awaiting-consent');
    expect(j.journey.completed).toBe(false);
    expect(j.consent).toBeNull();
    expect(j.action).toBeNull();
    expect(j.service).toEqual({ id: 'bank-passbook', policy_version: s.policy.version, policy_digest: await C.servicePolicyDigest(s.policy) });
    expect(j.current_policy.digest).toBe(j.service.policy_digest);
  });

  it('verification hands off to the adapter but is not completion; the adapter alone moves the outcome', async () => {
    const s = await start('bank-passbook');
    const res = (await present(s, { [C.VCT.AADHAAR]: aadhaar })).json;
    expect(res.status).toBe('verified');
    expect(res.journey_ref).toBe(s.id);
    let j = await journey(s.id);
    expect(j.journey).toMatchObject({ stage: 'with-service', completed: false, simulated: true });
    expect(dim(j, 'verification')).toMatchObject({ state: 'done', source: 'verifier' });
    expect(dim(j, 'policy')).toMatchObject({ state: 'done', source: 'verifier' });
    expect(dim(j, 'action-outcome')).toMatchObject({ state: 'waiting', source: 'service-adapter', simulated: true });
    expect(j.action).toMatchObject({ status: 'submitted', simulated: true, request_ref: s.id, reference: `SIM-BAN-${s.id}`, policy_digest: j.service.policy_digest });
    clock += C.SIMULATED_TIMING.acknowledgeMs;
    j = await journey(s.id);
    expect(j.journey).toMatchObject({ stage: 'service-pending', completed: false });
    clock += C.SIMULATED_TIMING.decideMs;
    j = await journey(s.id);
    expect(j.journey).toMatchObject({ stage: 'completed', completed: true });
    expect(j.action.events.map((e: any) => e.status)).toEqual(['submitted', 'acknowledged', 'completed']);
    expect(await journey(s.id)).toEqual(j); // reloading the status does not change it
  });

  it('keeps the signed receipt unchanged and links it by hash, without exposing values or tokens', async () => {
    const s = await start('bank-passbook');
    const res = (await present(s, { [C.VCT.AADHAAR]: aadhaar })).json;
    const bank = registry.ovses.find((o) => o.id === s.policy.verifierId)!;
    const receipt = await C.verifyReceipt(res.receipt, bank.jwk, now());
    expect(Object.keys(receipt).sort()).toEqual(['actor', 'data', 'grievance', 'iat', 'iss', 'jti', 'legal_basis', 'outcome', 'presentation_digest', 'principal_ref', 'purpose', 'retention', 'verifier_name']);
    expect(receipt.outcome).toEqual({ service_id: 'bank-passbook', policy_version: s.policy.version, policy_digest: await C.servicePolicyDigest(s.policy), mode: 'demo-service-verification' });
    const j = await call(`/api/services/journeys/${s.id}`);
    expect(j.json.consent).toMatchObject({ receipt_jti: receipt.jti, receipt_sha256: await C.sha256b64u(res.receipt), actor: { kind: 'self', delegates: [] } });
    expect(j.json.consent.disclosed).toEqual([{ vct: C.VCT.AADHAAR, claims: ['ResidentName', 'MaskedUID'] }]);
    expect(j.text).not.toMatch(/Kamla|कमला|4821|~|eyJ|principal_ref|presentation_digest/);
    expect(j.text).not.toContain(res.receipt);
  });

  it('a retried or replayed response neither duplicates the action nor changes its reference', async () => {
    const s = await start('bank-passbook');
    await present(s, { [C.VCT.AADHAAR]: aadhaar });
    const before = (await journey(s.id)).action;
    expect((await present(s, { [C.VCT.AADHAAR]: aadhaar })).json.error).toBe('session.used');
    expect((await journey(s.id)).action).toEqual(before);
  });

  it('simulated pending never completes and simulated failure gives recovery guidance', async () => {
    const p = await start('bank-passbook', 'pending');
    const f = await start('bank-passbook', 'fail');
    await present(p, { [C.VCT.AADHAAR]: aadhaar });
    await present(f, { [C.VCT.AADHAAR]: aadhaar });
    clock += 2 * 3600_000; // long after the decision time, within the session lifetime
    const jp = await journey(p.id), jf = await journey(f.id);
    expect(jp.journey).toMatchObject({ stage: 'service-pending', completed: false });
    expect(jf.journey).toMatchObject({ stage: 'service-failed', completed: false });
    expect(jf.action.failure).toMatchObject({ code: 'service.declined' });
    expect(jf.journey.next.en).toMatch(/fresh request/);
    expect(dim(jf, 'verification').state).toBe('done'); // the evidence stands; only the action failed
  });

  it('an unmet demo predicate stops before the service: no receipt, no action', async () => {
    const s = await start('ayushman-enrolment');
    const res = (await present(s, { [C.VCT.AADHAAR]: ravi })).json;
    expect(res.status).toBe('rejected');
    const j = await journey(s.id);
    expect(j.journey.stage).toBe('policy-not-met');
    expect(dim(j, 'verification').state).toBe('done');
    expect(dim(j, 'policy').state).toBe('failed');
    expect(j.action).toBeNull();
    expect(j.consent).toBeNull();
  });

  it('identity failure is reported as verification failure and never reaches the service', async () => {
    const s = await start('bank-passbook');
    const other = await C.generateSigningKey(); // wrong holder key: holder binding fails
    const vp = await C.buildVpToken({ request: s.request, key: other.privateKey, now: now(), selections: [{ queryId: s.policy.requirements[0]!.queryId, sdJwt: aadhaar, claims: s.policy.requirements[0]!.claims }] });
    expect((await call(`/api/ovse/requests/${s.id}/response`, { vp_token: vp, state: s.request.state })).json.status).toBe('rejected');
    const j = await journey(s.id);
    expect(j.journey.stage).toBe('verification-failed');
    expect(j.action).toBeNull();
  });

  it('refuses unknown references, non-service sessions and unknown simulation modes', async () => {
    expect((await call('/api/services/journeys/nope')).status).toBe(404);
    const plain = (await call('/api/ovse/ovse:drishti-eye-hospital/requests', { purpose: 'healthcare.appointment', claimSets: [['ResidentName']] })).json;
    expect((await call(`/api/services/journeys/${plain.id}`)).json.error).toBe('journey.unknown');
    const policy = C.getServicePolicy('bank-passbook');
    const bad = await call('/api/services/bank-passbook/requests', { policyVersion: policy.version, policyDigest: await C.servicePolicyDigest(policy), simulate: 'complete-anyway' });
    expect(bad.json.error).toBe('request.invalid');
  });
});
