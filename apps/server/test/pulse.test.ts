import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from '@pratinidhi/core';
import { createApp } from '../src/app';

const B = 'http://localhost';

describe('trust pulse: aggregate counters from the real code paths', () => {
  it('counts issuance, verification, refusal, grants, uses of none, revocations; survives restart; leaks no ids', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pulse-'));
    const clock = new Date();
    const mk = async () => (await createApp({ dataDir: dir, now: () => clock, rateLimit: false })).app;
    let app = await mk();
    const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
      const r = await app.request(B + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
      const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* jwt */ }
      return { status: r.status, json, text, headers: r.headers };
    };

    const empty = await call('/api/pulse');
    expect(empty.status).toBe(200);
    expect(empty.headers.get('cache-control')).toBe('no-store');
    expect(C.parsePulse(empty.json)).not.toBeNull();
    expect(Object.values(empty.json.counters)).toEqual(C.PULSE_COUNTERS.map(() => 0));

    const [kamla, ravi, meena] = await Promise.all([C.generateSigningKey(), C.generateSigningKey(), C.generateSigningKey()]);
    const offer = (await call('/api/issuers/uidai/offer', { residentId: 'kamla', faceAuth: true })).json.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'];
    const tok = (await call('/api/issuers/token', { code: offer })).json;
    const proof = await C.createIssuanceProof({ key: kamla.privateKey, jwk: kamla.publicJwk, issuer: C.SIM_ISSUERS.UIDAI, nonce: tok.c_nonce, now: clock });
    const aadhaar = (await call('/api/issuers/credential', { proofs: { jwt: [proof] } }, { authorization: `Bearer ${tok.access_token}` })).json.credentials[0].credential as string;

    // One junk response (refused) then the real presentation (verified) on the same session.
    const s = (await call('/api/ovse/ovse:nha-enrolment/requests', { purpose: 'issuance.pmjay_enrolment', claimSets: [['ResidentName', 'AgeAbove75']] })).json;
    const jwt = (await call(s.request_uri.replace(B, ''))).text;
    const reg = (await call('/api/registry')).json as C.RegistrySnapshot;
    const { request, trust } = await C.inspectRequestObject(jwt, async (id) => reg.ovses.find((o) => o.id === id)?.jwk ?? null, clock);
    const a = await C.assessRequest({ request, trust, registration: reg.ovses.find((o) => o.id === request.client_id) ?? null, held: [{ id: '0', vct: C.VCT.AADHAAR, sdJwt: aadhaar }], now: clock });
    expect((await call(`/api/ovse/requests/${s.id}/response`, { vp_token: { aadhaar: ['garbage~'] }, state: request.state })).json.status).toBe('rejected');
    const vp = await C.buildVpToken({ request, key: kamla.privateKey, now: clock, selections: a.plan.map((p) => ({ queryId: p.queryId, sdJwt: aadhaar, claims: p.claims })) });
    expect((await call(`/api/ovse/requests/${s.id}/response`, { vp_token: vp, state: request.state })).json.status).toBe('verified');

    const letter = (to: C.JWK, name: string) => C.issueMandate({ delegatorKey: kamla.privateKey, delegatorJwk: kamla.publicJwk, delegateJwk: to, delegate: { kind: 'human', name },
      scope: { claims: { [C.VCT.AADHAAR]: ['ResidentName'] }, purposes: ['pds.ration_collection'], verifier_categories: ['fps'], states: ['RJ'] },
      caveats: { max_uses: 2, can_redelegate: false, max_depth: 1, allow_agents: false }, label: 'Ration', validFrom: clock, validUntil: new Date(clock.getTime() + 86400_000), statusBaseUri: `${B}/api/status/mandates`, now: clock });
    const [m1, m2] = await Promise.all([letter(ravi.publicJwk, 'Ravi'), letter(meena.publicJwk, 'Meena')]);
    expect((await call('/api/status/mandates', { jwt: m1.jwt })).status).toBe(200);
    expect((await call('/api/status/mandates', { jwt: m2.jwt })).status).toBe(200);
    await call('/api/status/mandates/revoke', { jwt: await C.createRevocation({ key: kamla.privateKey, jwk: kamla.publicJwk, mandate: m1.payload.jti, now: clock }) });

    const p = (await call('/api/pulse')).json as C.PulseSnapshot;
    expect(p.counters).toEqual({ credentials_issued: 1, presentations_verified: 1, presentations_refused: 1, mandates_granted: 2, mandate_uses: 0, mandates_revoked: 1, recoveries_completed: 0 });
    expect(p.active_mandates).toBe(1);
    expect(p.tree_size).toBe(3);
    expect(p.recent.map((e) => e.type)).toEqual(['mandate.revoked', 'mandate.registered', 'mandate.registered']);
    // Aggregates only: no mandate id, DID or name anywhere in the body.
    const body = JSON.stringify(p);
    for (const secret of [m1.payload.jti, m2.payload.jti, C.didFromJwk(kamla.publicJwk), 'Ravi', 'Meena']) expect(body).not.toContain(secret);

    await new Promise((r) => setTimeout(r, 50)); // let the atomic snapshot land
    app = await mk(); // restart
    const after = (await call('/api/pulse')).json as C.PulseSnapshot;
    expect(after.counters).toEqual(p.counters);
    expect(after.since).toBe(p.since);
    expect(after.active_mandates).toBe(1);
  });

  it('letters active: a child whose parent was revoked is not counted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pulse-chain-'));
    const clock = new Date();
    const { app } = await createApp({ dataDir: dir, now: () => clock, rateLimit: false });
    const post = async (path: string, body: unknown) => (await app.request(B + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
    const active = async () => ((await (await app.request(B + '/api/pulse')).json()) as C.PulseSnapshot).active_mandates;
    const [kamla, ravi, sahayak] = await Promise.all([C.generateSigningKey(), C.generateSigningKey(), C.generateSigningKey()]);
    const scope = { claims: { [C.VCT.AADHAAR]: ['ResidentName'] }, purposes: ['pds.ration_collection'], verifier_categories: ['fps'], states: ['RJ'] };
    const base = { scope, label: 'Ration', validFrom: clock, validUntil: new Date(clock.getTime() + 86400_000), statusBaseUri: `${B}/api/status/mandates`, now: clock };
    const root = await C.issueMandate({ ...base, delegatorKey: kamla.privateKey, delegatorJwk: kamla.publicJwk, delegateJwk: ravi.publicJwk, delegate: { kind: 'human', name: 'Ravi' },
      caveats: { max_uses: 2, can_redelegate: true, max_depth: 2, allow_agents: true } });
    const child = await C.issueMandate({ ...base, delegatorKey: ravi.privateKey, delegatorJwk: ravi.publicJwk, delegateJwk: sahayak.publicJwk, delegate: { kind: 'human', name: 'Meena' },
      caveats: { max_uses: 1, can_redelegate: false, max_depth: 2, allow_agents: true }, parent: root.payload });
    expect(await post('/api/status/mandates', { jwt: root.jwt })).toBe(200);
    expect(await post('/api/status/mandates', { jwt: child.jwt })).toBe(200);
    expect(await active()).toBe(2);
    await post('/api/status/mandates/revoke', { jwt: await C.createRevocation({ key: kamla.privateKey, jwk: kamla.publicJwk, mandate: root.payload.jti, now: clock }) });
    expect(await active()).toBe(0); // the child's own record is unrevoked, but its chain is not usable
    // Revoking the same letter again changes nothing: no second log entry, no second count.
    const before = (await (await app.request(B + '/api/pulse')).json()) as C.PulseSnapshot;
    expect(await post('/api/status/mandates/revoke', { jwt: await C.createRevocation({ key: kamla.privateKey, jwk: kamla.publicJwk, mandate: root.payload.jti, now: clock }) })).toBe(200);
    const again = (await (await app.request(B + '/api/pulse')).json()) as C.PulseSnapshot;
    expect(again.counters.mandates_revoked).toBe(1);
    expect(again.tree_size).toBe(before.tree_size);
  });

  it('a corrupt or older pulse section in the state file is ignored field by field, never trusted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pulse-bad-'));
    let { app } = await createApp({ dataDir: dir, rateLimit: false });
    await app.request(B + '/api/issuers/uidai/offer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ residentId: 'kamla', faceAuth: true }) });
    await new Promise((r) => setTimeout(r, 50));
    const file = join(dir, 'state.json');
    const state = JSON.parse(readFileSync(file, 'utf8'));
    state.pulse = { since: 'not a date', counters: { credentials_issued: -4, presentations_verified: 7, mandates_granted: 1.5, mandate_uses: '9', injected: 99 } };
    writeFileSync(file, JSON.stringify(state));
    ({ app } = await createApp({ dataDir: dir, rateLimit: false }));
    const p = (await (await app.request(B + '/api/pulse')).json()) as C.PulseSnapshot;
    expect(p.counters.presentations_verified).toBe(7);
    expect(p.counters.credentials_issued).toBe(0);
    expect(p.counters.mandates_granted).toBe(0);
    expect(p.counters.mandate_uses).toBe(0);
    expect('injected' in p.counters).toBe(false);
    expect(Number.isNaN(Date.parse(p.since))).toBe(false);
  });
});

describe('parsePulse', () => {
  const ok = { since: '2026-12-12T00:00:00.000Z', counters: Object.fromEntries(C.PULSE_COUNTERS.map((k) => [k, 1])), active_mandates: 0, tree_size: 0, recent: [] };
  it('accepts a well-formed snapshot and rejects malformed ones', () => {
    expect(C.parsePulse(ok)).toEqual(ok);
    for (const bad of [null, 1, 'x', {}, { ...ok, since: 1 }, { ...ok, counters: { ...ok.counters, mandate_uses: -1 } }, { ...ok, tree_size: 1.2 }, { ...ok, tree_size: -1 }, { ...ok, active_mandates: -1 }, { ...ok, recent: 'no' }]) expect(C.parsePulse(bad)).toBeNull();
  });
  it('drops malformed recent events and keeps at most 20', () => {
    const recent = [{ type: 'mandate.used', ts: 'x' }, { type: 3 }, null, ...Array.from({ length: 30 }, () => ({ type: 'a', ts: 'b' }))];
    expect(C.parsePulse({ ...ok, recent })!.recent).toHaveLength(20);
  });
  it('labels known event types and keeps unknown ones visible', () => {
    expect(C.describePulseEvent('mandate.revoked').tone).toBe('revoke');
    expect(C.describePulseEvent('future.event').en).toBe('future.event');
    for (const inherited of ['constructor', '__proto__', 'toString']) expect(C.describePulseEvent(inherited)).toEqual({ en: inherited, hi: inherited, tone: 'guard' });
  });
});
