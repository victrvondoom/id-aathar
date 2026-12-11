/**
 * Regression tests for the HTTP-layer hardening: Host allowlist (Host-header injection, DNS rebinding), trusted
 * proxy hops for rate limiting, cross-site POSTs, response headers, expiry and caps on server state, transparency
 * log proofs and strict sign-in tokens.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from '@pratinidhi/core';
import { createApp } from '../src/app';
import { BoundedMap, clientAddress, hostPolicy, normaliseIp, RateLimiter, sixDigitCode } from '../src/security';

const PRE = 'urn:ietf:params:oauth:grant-type:pre-authorized_code';
const json = { 'content-type': 'application/json' };
const mk = (o: Partial<Parameters<typeof createApp>[0]> = {}) => createApp({ dataDir: mkdtempSync(join(tmpdir(), 'sec-')), rateLimit: false, persist: false, ...o });

describe('Host header injection and DNS rebinding', async () => {
  const { app } = await mk();

  it('a request for another host name is refused before it reaches any route', async () => {
    // Before the fix, this returned a hospital-SIGNED request whose response_uri pointed at evil.example.
    const r = await app.request('http://evil.example/api/ovse/ovse:drishti-eye-hospital/requests', { method: 'POST', headers: json, body: JSON.stringify({ purpose: 'healthcare.appointment', claimSets: [['ResidentName']] }) });
    expect(r.status).toBe(421);
    expect(((await r.json()) as any).error).toBe('request.host_not_allowed');
  });

  it('a rebinding page (attacker name resolving to 127.0.0.1) cannot read the API or the app', async () => {
    for (const path of ['/api/registry', '/api/inbox?auth=x', '/', '/wallet/kamla']) expect((await app.request(`http://rebind.attacker.example:8787${path}`)).status).toBe(421);
  });

  it('loopback names work on any port; /api/health answers whatever the host (container health checks)', async () => {
    for (const h of ['localhost', '127.0.0.1:8787', '[::1]:5173', 'LOCALHOST:80']) expect((await app.request(`http://${h}/api/registry`)).status).toBe(200);
    expect((await app.request('http://10.1.2.3:8787/api/health')).status).toBe(200);
  });

  it('every signed URL uses the checked origin', async () => {
    const s = (await (await app.request('http://127.0.0.1:8787/api/ovse/ovse:drishti-eye-hospital/requests', { method: 'POST', headers: json, body: JSON.stringify({ purpose: 'healthcare.appointment', claimSets: [['ResidentName']] }) })).json()) as any;
    const jwt = await (await app.request(s.request_uri)).text();
    expect(C.peekJwt<{ response_uri: string }>(jwt, 'x').payload.response_uri).toBe(`http://127.0.0.1:8787/api/ovse/requests/${s.id}/response`);
    const reg = (await (await app.request('http://127.0.0.1:8787/api/registry')).json()) as C.RegistrySnapshot;
    expect(reg.ovses.every((o) => o.response_origins?.[0] === 'http://127.0.0.1:8787')).toBe(true);
    expect(reg.log?.id).toBe(C.REGISTRY_ID);
  });

  it('with PUBLIC_ORIGIN, URLs use it even if the request came in over plain HTTP behind a proxy', async () => {
    const { app: pub } = await mk({ publicOrigin: 'https://pratinidhi.example' });
    const r = await pub.request('http://pratinidhi.example/api/ovse/ovse:drishti-eye-hospital/requests', { method: 'POST', headers: json, body: JSON.stringify({ purpose: 'healthcare.appointment', claimSets: [['ResidentName']] }) });
    const s = (await r.json()) as any;
    expect(s.request_uri).toBe(`https://pratinidhi.example/api/ovse/requests/${s.id}/object`);
    expect(r.headers.get('strict-transport-security')).toMatch(/max-age=31536000/);
    expect((await pub.request('http://evil.example/api/registry')).status).toBe(421);
  });

  it('ALLOWED_HOSTS admits named hosts (e.g. a LAN address for a phone) and nothing else', async () => {
    const { app: lan } = await mk({ allowedHosts: ['192.168.1.20', 'demo.local:8787'] });
    expect((await lan.request('http://192.168.1.20:8787/api/registry')).status).toBe(200);
    expect((await lan.request('http://demo.local:8787/api/registry')).status).toBe(200);
    expect((await lan.request('http://demo.local:9999/api/registry')).status).toBe(421);
    expect((await lan.request('http://192.168.1.21:8787/api/registry')).status).toBe(421);
  });

  it('host policy refuses patterns and paths in its configuration', () => {
    expect(() => hostPolicy({ allowedHosts: ['*'] })).toThrow();
    expect(() => hostPolicy({ allowedHosts: ['*.example.com'] })).toThrow();
    expect(() => hostPolicy({ publicOrigin: 'https://x.example/app' })).toThrow();
    expect(() => hostPolicy({ publicOrigin: 'javascript:alert(1)' })).toThrow();
    const p = hostPolicy({});
    expect(p.allowed('localhost:8787')).toBe(true);
    expect(p.allowed('localhost:abc')).toBe(false);
    expect(p.allowed('localhost.evil.example')).toBe(false);
    expect(p.allowed('127.0.0.1.nip.io')).toBe(false);
    expect(p.allowed('')).toBe(false);
  });
});

describe('cross-site requests and response headers', async () => {
  const { app } = await mk();
  const post = (headers: Record<string, string>) => app.request('http://localhost/api/scam/request', { method: 'POST', headers: { ...json, ...headers }, body: '{}' });

  it('browsers tell us where a POST comes from: other sites are refused', async () => {
    for (const h of <Record<string, string>[]>[{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'https://evil.example' }, { origin: 'null' }]) {
      const r = await post(h);
      expect(r.status, JSON.stringify(h)).toBe(403);
      expect(((await r.json()) as any).error).toBe('request.cross_site');
    }
    for (const h of <Record<string, string>[]>[{}, { 'sec-fetch-site': 'same-origin', origin: 'http://localhost' }, { 'sec-fetch-site': 'none' }]) expect((await post(h)).status, JSON.stringify(h)).toBe(200);
  });

  it('API responses are never cached and carry isolation headers', async () => {
    const r = await app.request('http://localhost/api/registry');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(r.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(r.headers.get('x-permitted-cross-domain-policies')).toBe('none');
    expect(r.headers.get('content-security-policy')).toContain("object-src 'none'");
    expect(r.headers.get('strict-transport-security')).toBeNull(); // plain-HTTP dev server: no HSTS
    expect((await app.request('http://localhost/api/issuers/status')).headers.get('cache-control')).toBe('no-cache');
  });

  it('publishes security.txt', async () => {
    const r = await app.request('http://localhost/.well-known/security.txt');
    expect(r.status).toBe(200);
    expect(await r.text()).toMatch(/^Contact: https:\/\/github\.com\/.+\nExpires: \d{4}-/);
  });
});

describe('rate limiting cannot be dodged', () => {
  it('behind one proxy, the client is the rightmost X-Forwarded-For entry, not a spoofed leftmost one', () => {
    expect(clientAddress('6.6.6.6, 203.0.113.9', '10.0.0.1', 1)).toBe('203.0.113.9');
    expect(clientAddress('6.6.6.6, 203.0.113.9, 10.0.0.2', '10.0.0.1', 2)).toBe('203.0.113.9');
    expect(clientAddress('6.6.6.6', '10.0.0.1', 0)).toBe('10.0.0.1'); // no trusted proxy: the header is ignored
    expect(clientAddress('6.6.6.6', '10.0.0.1', 3)).toBe('6.6.6.6'); // fewer hops than proxies: leftmost known
  });

  it('IPv6 clients are grouped by /64, and IPv4-mapped addresses by their IPv4', () => {
    expect(normaliseIp('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(normaliseIp('2001:db8:1:2:bbbb:cccc:dddd:eeee')).toBe('2001:db8:1:2::/64');
    expect(normaliseIp('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(normaliseIp('::ffff:198.51.100.7')).toBe('198.51.100.7');
    expect(normaliseIp('[::1]')).toBe('0:0:0:0::/64');
  });

  it('a spoofed X-Forwarded-For does not buy a fresh budget', async () => {
    const { app } = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'rl-')), persist: false, rateLimit: true, trustProxy: 1 });
    const codes: number[] = [];
    for (let i = 0; i < 62; i++) codes.push((await app.request('http://localhost/api/demo/secure-qr/nobody', { headers: { 'x-forwarded-for': `10.9.${i}.1, 203.0.113.9` } })).status);
    expect(codes.filter((c) => c === 429)).toHaveLength(2);
  });

  it('flooding the limiter with fresh addresses evicts only the oldest windows, never the whole table', () => {
    let t = 0;
    const rl = new RateLimiter(() => t, 1000);
    for (let i = 0; i < 5; i++) rl.hit('attacker', 3);
    expect(rl.hit('attacker', 3)).toBeGreaterThan(0);
    for (let i = 0; i < 998; i++) rl.hit(`fresh-${i}`, 3); // the old code cleared every bucket at this point
    expect(rl.hit('attacker', 3)).toBeGreaterThan(0);
    t += 61_000;
    expect(rl.hit('attacker', 3)).toBe(0); // a new minute
  });
});

describe('bounded state', () => {
  it('BoundedMap expires entries, caps their number and their total weight', () => {
    let t = 0;
    const m = new BoundedMap<string, string>({ max: 3, ttlMs: 100, now: () => t, weigh: (v) => v.length, maxWeight: 10 });
    m.set('a', 'xx'); m.set('b', 'xx'); m.set('c', 'xx'); m.set('d', 'xx');
    expect([...m.keys()]).toEqual(['b', 'c', 'd']);
    m.set('e', 'xxxxxxxx'); // weight 2+2+8 > 10: oldest go first
    expect(m.has('b')).toBe(false);
    expect(m.totalWeight).toBeLessThanOrEqual(10);
    t = 150;
    expect(m.get('e')).toBeUndefined();
    m.sweep(true);
    expect(m.size).toBe(0);
    expect(m.totalWeight).toBe(0);
  });

  it('offer codes expire after 15 minutes and are single-use; access tokens after 5', async () => {
    const clock = new Date('2026-12-10T10:00:00Z');
    const { app } = await mk({ now: () => clock });
    const call = async (path: string, body: unknown, headers: Record<string, string> = {}) => (await (await app.request('http://localhost' + path, { method: 'POST', headers: { ...json, ...headers }, body: JSON.stringify(body) })).json()) as any;
    const code = (await call('/api/issuers/uidai/offer', { residentId: 'kamla', faceAuth: true })).grants[PRE]['pre-authorized_code'];
    clock.setTime(clock.getTime() + 16 * 60_000);
    expect((await call('/api/issuers/token', { code })).error).toBe('issuer.code_invalid');
    const code2 = (await call('/api/issuers/uidai/offer', { residentId: 'kamla', faceAuth: true })).grants[PRE]['pre-authorized_code'];
    const tok = await call('/api/issuers/token', { code: code2 });
    expect((await call('/api/issuers/token', { code: code2 })).error).toBe('issuer.code_invalid');
    clock.setTime(clock.getTime() + 6 * 60_000);
    const holder = await C.generateSigningKey();
    const proof = await C.createIssuanceProof({ key: holder.privateKey, jwk: holder.publicJwk, issuer: C.SIM_ISSUERS.UIDAI, nonce: tok.c_nonce, now: clock });
    expect((await call('/api/issuers/credential', { proofs: { jwt: [proof] } }, { authorization: `Bearer ${tok.access_token}` })).error).toBe('issuer.token_invalid');
  });

  it('relay drops vanish after a day', async () => {
    const clock = new Date('2026-12-10T10:00:00Z');
    const { app } = await mk({ now: () => clock });
    const { id } = (await (await app.request('http://localhost/api/relay/drops', { method: 'POST', headers: json, body: JSON.stringify({ ciphertext: 'abc' }) })).json()) as { id: string };
    expect((await app.request(`http://localhost/api/relay/drops/${id}`)).status).toBe(200);
    clock.setTime(clock.getTime() + 25 * 3600_000);
    expect((await app.request(`http://localhost/api/relay/drops/${id}`)).status).toBe(404);
  });

  it('check-ins from DIDs with no incapacity mandate are not stored (they cannot grow the state file)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sec-hb-'));
    const { app, flush } = await createApp({ dataDir: dir, rateLimit: false });
    for (let i = 0; i < 5; i++) {
      const k = await C.generateSigningKey();
      const auth = await C.createDidAuth({ key: k.privateKey, jwk: k.publicJwk, aud: 'pratinidhi:heartbeat', now: new Date() });
      expect((await app.request('http://localhost/api/status/heartbeat', { method: 'POST', headers: json, body: JSON.stringify({ auth }) })).status).toBe(200);
    }
    await flush();
    expect(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).lastSeen).toEqual([]);
  });

  it('one-time codes are six uniformly drawn digits', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) { const c = sixDigitCode(); expect(c).toMatch(/^\d{6}$/); seen.add(c); }
    expect(seen.size).toBeGreaterThan(1990);
  });
});

describe('sign-in tokens are short-lived and single-use', async () => {
  const { app } = await mk();
  const k = await C.generateSigningKey();
  const did = C.didFromJwk(k.publicJwk);
  const sign = (p: Record<string, unknown>) => C.signJwt({ iss: did, aud: 'pratinidhi:heartbeat', jti: C.randomId(8), ...p }, { key: k.privateKey, typ: C.DIDAUTH_TYP });
  const beat = async (auth: string) => (await (await app.request('http://localhost/api/status/heartbeat', { method: 'POST', headers: json, body: JSON.stringify({ auth }) })).json()) as any;
  const t = C.epochSeconds(new Date());

  it('a token without an expiry, with a long life, or dated in the future is refused', async () => {
    expect((await beat(await sign({ iat: t }))).error).toBe('didauth.lifetime_invalid');
    expect((await beat(await sign({ iat: t, exp: t + 86400 }))).error).toBe('didauth.lifetime_invalid');
    expect((await beat(await sign({ iat: t + 3600, exp: t + 3700 }))).error).toBe('didauth.iat_future');
    expect((await beat(await sign({ iat: t, exp: t + 60, jti: 'x' }))).error).toBe('didauth.no_jti');
  });

  it('a good token works once', async () => {
    const auth = await C.createDidAuth({ key: k.privateKey, jwk: k.publicJwk, aud: 'pratinidhi:heartbeat', now: new Date() });
    expect((await beat(auth)).ok).toBe(true);
    expect((await beat(auth)).error).toBe('didauth.replayed');
  });
});

describe('transparency log proofs', async () => {
  const { app } = await mk();
  const get = async (path: string) => { const r = await app.request('http://localhost' + path); return { status: r.status, json: (await r.json()) as any }; };
  const kamla = await C.generateSigningKey();
  const now = new Date();
  for (let i = 0; i < 7; i++) {
    const delegate = await C.generateSigningKey();
    const m = await C.issueMandate({
      delegatorKey: kamla.privateKey, delegatorJwk: kamla.publicJwk, delegateJwk: delegate.publicJwk, delegate: { kind: 'human', name: `Helper ${i}` },
      scope: { claims: { [C.VCT.AADHAAR]: ['ResidentName'] }, purposes: ['healthcare.appointment'], verifier_categories: ['hospital'] },
      caveats: { max_uses: 1, can_redelegate: false, max_depth: 1, allow_agents: false }, label: `Letter ${i}`, validFrom: now, validUntil: new Date(now.getTime() + 86400_000), statusBaseUri: 'http://localhost/api/status/mandates', now,
    });
    expect((await app.request('http://localhost/api/status/mandates', { method: 'POST', headers: json, body: JSON.stringify({ jwt: m.jwt }) })).status).toBe(200);
  }
  const reg = (await get('/api/registry')).json as C.RegistrySnapshot;

  it('the signed tree head verifies with the key the registry publishes', async () => {
    const head = (await get('/api/status/log')).json;
    const { payload } = await C.verifyJwt<{ tree_size: number; root_hash: string }>(head.sth, reg.log!.jwk, { typ: 'tree-head+jwt', now: new Date(), errorPrefix: 'sth' });
    expect(payload).toMatchObject({ tree_size: 7, root_hash: head.root_hash });
  });

  it('every entry has an inclusion proof against the current and earlier roots', async () => {
    for (let size = 1; size <= 7; size++) for (let i = 0; i < size; i++) {
      const p = (await get(`/api/status/log/proof?index=${i}&size=${size}`)).json;
      expect(await C.verifyInclusion(p.leaf, i, size, p.inclusion_proof, p.root_hash)).toBe(true);
    }
  });

  it('each earlier tree is a prefix of the current one (consistency)', async () => {
    const now7 = (await get('/api/status/log')).json.root_hash;
    for (let from = 1; from <= 7; from++) {
      const p = (await get(`/api/status/log/consistency?from=${from}`)).json;
      expect(p.to_root).toBe(now7);
      expect(await C.verifyConsistency(from, 7, p.from_root, now7, p.consistency_proof)).toBe(true);
      expect(await C.verifyConsistency(from, 7, p.from_root, now7, [...p.consistency_proof].reverse())).toBe(from === 7 || p.consistency_proof.length < 2);
    }
  });

  it('bad ranges are a 400, not a crash', async () => {
    for (const q of ['proof', 'proof?index=7', 'proof?index=0&size=8', 'proof?index=-1', 'proof?index=1e3', 'consistency?from=0', 'consistency?from=8', 'consistency?from=3&to=2']) {
      const r = await get(`/api/status/log/${q}`);
      expect(r.status, q).toBe(400);
      expect(r.json.error).toBe('log.range_invalid');
    }
  });
});
