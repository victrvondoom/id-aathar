import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from '@pratinidhi/core';
import { createApp } from '../src/app';

const BASE = 'http://localhost'; // only allowed hosts are answered (Host-injection protection)
const PRE = 'urn:ietf:params:oauth:grant-type:pre-authorized_code';
const NOW = new Date('2026-12-10T10:00:00Z');

describe('service navigator: reviewed policy → signed request → verified receipt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pratinidhi-services-'));
  const { app } = await createApp({ dataDir: dir, now: () => NOW, rateLimit: false, persist: false });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.request(BASE + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: any; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json };
  };
  const registry = (await call('/api/registry')).json as C.RegistrySnapshot;
  const holder = await C.generateSigningKey();
  async function redeem(code: string, issuer = C.SIM_ISSUERS.UIDAI as string) {
    const token = (await call('/api/issuers/token', { code })).json;
    const proof = await C.createIssuanceProof({ key: holder.privateKey, jwk: holder.publicJwk, issuer, nonce: token.c_nonce, now: NOW });
    const response = await call('/api/issuers/credential', { proofs: { jwt: [proof] } }, { authorization: `Bearer ${token.access_token}` });
    expect(response.status).toBe(200);
    return response.json.credentials[0].credential as string;
  }
  async function issue(residentId = 'kamla') {
    const offer = (await call('/api/issuers/uidai/offer', { residentId, faceAuth: true })).json;
    return redeem(offer.grants[PRE]['pre-authorized_code']);
  }
  async function start(serviceId: string) {
    const policy = C.getServicePolicy(serviceId);
    const response = await call(`/api/services/${serviceId}/requests`, {
      policyVersion: policy.version, policyDigest: await C.servicePolicyDigest(policy),
    });
    expect(response.status).toBe(200);
    const jwt = (await call(response.json.request_uri.replace(BASE, ''))).json as string;
    const inspected = await C.inspectRequestObject(jwt, async (id) => registry.ovses.find((o) => o.id === id)?.jwk ?? null, NOW);
    expect(inspected.trust).toBe('registered');
    return { id: response.json.id as string, request: inspected.request, policy };
  }
  async function present(session: Awaited<ReturnType<typeof start>>, credentials: Record<string, string>, when = NOW) {
    const vp = await C.buildVpToken({
      request: session.request, key: holder.privateKey, now: when,
      selections: session.policy.requirements.map((r) => ({ queryId: r.queryId, sdJwt: credentials[r.vct]!, claims: r.claims })),
    });
    return call(`/api/ovse/requests/${session.id}/response`, { vp_token: vp, state: session.request.state });
  }

  it('publishes only versioned policies, with deterministic fingerprints and no resident inventory', async () => {
    const catalog = (await call('/api/services')).json;
    expect(catalog).toMatchObject({ demo: true, enabled: true });
    expect(catalog.policies).toHaveLength(5);
    for (const p of catalog.policies) {
      expect(p.digest).toBe(await C.servicePolicyDigest(C.getServicePolicy(p.id)));
      expect(JSON.stringify(p)).not.toMatch(/Kamla|4821|1950-03-14|sdJwt|privateKey/);
    }
  });

  it.each(C.DEMO_SERVICE_POLICIES.map((p) => p.id))('derives the exact registered query and signed policy binding for %s', async (id) => {
    const { request, policy } = await start(id);
    expect(request.client_id).toBe(policy.verifierId);
    expect(request.purpose).toMatchObject({ code: policy.purposeCode, min_assurance: policy.minAssurance,
      service: { id, policy_version: policy.version, policy_digest: await C.servicePolicyDigest(policy) } });
    expect(!!request.purpose.presence_required).toBe(policy.presenceRequired);
    expect(request.dcql_query.credentials.map((q) => q.claims.map((c) => c.path[0]))).toEqual(policy.requirements.map((r) => r.claims));
  });

  it('requires review again when the policy version or fingerprint changes', async () => {
    const policy = C.getServicePolicy('bank-passbook');
    for (const body of [
      { policyVersion: 'old', policyDigest: await C.servicePolicyDigest(policy) },
      { policyVersion: policy.version, policyDigest: 'x'.repeat(43) },
    ]) {
      const response = await call('/api/services/bank-passbook/requests', body);
      expect(response.status).toBe(400);
      expect(response.json.error).toBe('service.policy_changed');
    }
  });

  it('accepts only reviewed policy metadata, never caller-supplied fields or wallet contents', async () => {
    const policy = C.getServicePolicy('bank-passbook');
    for (const extra of [{ claimSets: [['Dob', 'Address']] }, { verifierId: 'ovse:other' }, { credentials: [] }]) {
      const response = await call('/api/services/bank-passbook/requests', {
        policyVersion: policy.version, policyDigest: await C.servicePolicyDigest(policy), ...extra,
      });
      expect(response.status).toBe(400);
      expect(response.json.error).toBe('request.invalid');
    }
    expect((await call('/api/services/unknown/requests', { policyVersion: policy.version, policyDigest: await C.servicePolicyDigest(policy) })).json.error).toBe('service.unknown');
  });

  it('a complete bank journey discloses exactly two fields and issues a policy-bound signed receipt', async () => {
    const credential = await issue();
    const session = await start('bank-passbook');
    const response = (await present(session, { [C.VCT.AADHAAR]: credential })).json;
    expect(response.status).toBe('verified');
    expect(Object.keys(response.result.credentials[0].disclosed).sort()).toEqual(['MaskedUID', 'ResidentName']);
    const bank = registry.ovses.find((o) => o.id === session.policy.verifierId)!;
    const receipt = await C.verifyReceipt(response.receipt, bank.jwk, NOW);
    expect(receipt.outcome).toMatchObject({ service_id: 'bank-passbook', policy_version: session.policy.version,
      policy_digest: await C.servicePolicyDigest(session.policy), mode: 'demo-service-verification' });
    expect(receipt.purpose.service?.policy_digest).toBe(receipt.outcome!.policy_digest);
    expect(receipt.retention.days).toBe(session.policy.retentionDays);
    expect(JSON.stringify(receipt)).not.toMatch(/Kamla Devi|4821|1950-03-14/);
    expect((await present(session, { [C.VCT.AADHAAR]: credential })).json.error).toBe('session.used');
  });

  it('rejects a lower-assurance bank credential without issuing a success receipt', async () => {
    const sample = (await call('/api/demo/secure-qr/kamla')).json;
    const otp = (await call('/api/issuers/uidai/secure-qr/otp', { qr: sample.qr, mobile: sample.mobile })).json;
    const offer = (await call('/api/issuers/uidai/secure-qr/offer', { challenge: otp.challenge, code: otp.simulated_sms.code })).json;
    const credential = await redeem(offer.grants[PRE]['pre-authorized_code']);
    const session = await start('bank-passbook');
    const response = (await present(session, { [C.VCT.AADHAAR]: credential })).json;
    expect(response.status).toBe('rejected');
    expect(response.result.error.code).toBe('vp.assurance_insufficient');
    expect(response.receipt).toBeUndefined();
    expect((await call(`/api/ovse/requests/${session.id}`)).json.status).toBe('pending');
  });

  it('a false issuer age predicate produces no Ayushman offer or success receipt', async () => {
    const credential = await issue('ravi');
    const session = await start('ayushman-enrolment');
    const response = (await present(session, { [C.VCT.AADHAAR]: credential })).json;
    expect(response.status).toBe('rejected');
    expect(response.result.error.code).toBe('service.predicate_not_met');
    expect(response.receipt).toBeUndefined();
    expect(response.offer).toBeUndefined();
  });

  it('the missing-card step creates a usable composite credential for the hospital', async () => {
    const credential = await issue();
    const enrollment = await start('ayushman-enrolment');
    const enrollmentResponse = (await present(enrollment, { [C.VCT.AADHAAR]: credential })).json;
    expect(enrollmentResponse.status).toBe('verified');
    expect(enrollmentResponse.offer).toEqual(expect.any(String));
    const pmjay = await redeem(enrollmentResponse.offer, C.SIM_ISSUERS.NHA);
    const appointment = await start('eye-appointment');
    const response = (await present(appointment, { [C.VCT.AADHAAR]: credential, [C.VCT.PMJAY]: pmjay })).json;
    expect(response.status).toBe('verified');
    expect(response.result.credentials.flatMap((r: C.VerifiedCredential) => Object.keys(r.disclosed)).sort()).toEqual(['AgeAbove75', 'PmjayId', 'ResidentName', 'Scheme']);
    expect(response.result.checks).toContainEqual(expect.objectContaining({ id: 'service_age_predicate', ok: true }));
  });

  it('service requests are unavailable when simulated authorities are disabled', async () => {
    const prodDir = mkdtempSync(join(tmpdir(), 'pratinidhi-services-off-'));
    try {
      const prod = await createApp({ dataDir: prodDir, demo: false, rateLimit: false, persist: false });
      const policy = C.getServicePolicy('bank-passbook');
      const catalog = await (await prod.app.request(BASE + '/api/services')).json() as { enabled: boolean };
      expect(catalog.enabled).toBe(false);
      const response = await prod.app.request(BASE + '/api/services/bank-passbook/requests', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ policyVersion: policy.version, policyDigest: await C.servicePolicyDigest(policy) }),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: 'demo.disabled' });
    } finally { rmSync(prodDir, { recursive: true, force: true }); }
  });
});
