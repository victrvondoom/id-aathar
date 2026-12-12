/**
 * API test harness. By default each suite boots the app in-process (fast, isolated data dir, injectable clock).
 * Set API_BASE_URL=http://127.0.0.1:8787 to run the same suites black-box against a live server instead
 * (`npm run test:api:live`); tests that need internals (route table, fresh rate-limit buckets) are skipped then.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../src/app';

export const LIVE = process.env.API_BASE_URL?.replace(/\/$/, '');
const B = 'http://localhost';

export type Res = { status: number; headers: Headers; text: string; json: any };
export type Send = (method: string, path: string, init?: { body?: string | null; json?: unknown; headers?: Record<string, string> }) => Promise<Res>;

export async function boot(opts: { rateLimit?: boolean; demo?: boolean } = {}) {
  let fetcher: (url: string, init: RequestInit) => Promise<Response>;
  let routes: Array<{ method: string; path: string }> = [];
  if (LIVE) {
    fetcher = (url, init) => fetch(url.replace(B, LIVE), init);
  } else {
    const { app } = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'api-')), rateLimit: opts.rateLimit ?? false, demo: opts.demo, persist: false });
    fetcher = async (url, init) => app.request(url, init);
    routes = app.routes.filter((r) => r.method !== 'ALL' && r.path.startsWith('/api/')).map((r) => ({ method: r.method, path: r.path }));
  }
  const send: Send = async (method, path, init = {}) => {
    const headers: Record<string, string> = { ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}), ...init.headers };
    const r = await fetcher(B + path, { method, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body ?? undefined });
    const text = await r.text();
    let json: any = undefined;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, headers: r.headers, text, json };
  };
  return { send, routes };
}

/** Every route the server exposes, with a concrete sample path and what a bare request (no auth, `{}` body) must return. */
/** `form`: the route also accepts application/x-www-form-urlencoded (OID4VP direct_post), so a form body is not a 415. */
export const CONTRACT: Array<{ method: 'GET' | 'POST'; path: string; sample: string; bare: number; error?: string; type?: string; form?: boolean }> = [
  { method: 'GET', path: '/api/health', sample: '/api/health', bare: 200 },
  { method: 'GET', path: '/api/registry', sample: '/api/registry', bare: 200 },
  { method: 'GET', path: '/api/residents', sample: '/api/residents', bare: 200 },
  { method: 'GET', path: '/api/pulse', sample: '/api/pulse', bare: 200 },
  { method: 'GET', path: '/api/flow', sample: '/api/flow', bare: 200 },
  { method: 'POST', path: '/api/demo/traffic', sample: '/api/demo/traffic', bare: 200 },
  { method: 'POST', path: '/api/demo/traffic/asks/:id', sample: '/api/demo/traffic/asks/nope', bare: 400, error: 'request.invalid' },
  { method: 'GET', path: '/api/services', sample: '/api/services', bare: 200 },
  { method: 'POST', path: '/api/services/:id/requests', sample: '/api/services/bank-passbook/requests', bare: 400, error: 'request.invalid' },
  { method: 'GET', path: '/api/services/journeys/:rid', sample: '/api/services/journeys/nope', bare: 404, error: 'journey.unknown' },
  { method: 'POST', path: '/api/issuers/uidai/offer', sample: '/api/issuers/uidai/offer', bare: 400, error: 'request.invalid' },
  { method: 'GET', path: '/api/issuers/uidai/secure-qr/anchors', sample: '/api/issuers/uidai/secure-qr/anchors', bare: 200 },
  { method: 'POST', path: '/api/issuers/uidai/secure-qr/otp', sample: '/api/issuers/uidai/secure-qr/otp', bare: 400, error: 'request.invalid' },
  { method: 'POST', path: '/api/issuers/uidai/secure-qr/offer', sample: '/api/issuers/uidai/secure-qr/offer', bare: 400, error: 'request.invalid' },
  { method: 'GET', path: '/api/demo/secure-qr/:residentId', sample: '/api/demo/secure-qr/nobody', bare: 400, error: 'issuer.resident_unknown' },
  { method: 'POST', path: '/api/issuers/token', sample: '/api/issuers/token', bare: 400, error: 'request.invalid' },
  { method: 'POST', path: '/api/issuers/credential', sample: '/api/issuers/credential', bare: 401, error: 'issuer.token_invalid' },
  { method: 'POST', path: '/api/ovse/:id/requests', sample: '/api/ovse/ovse:nope/requests', bare: 400, error: 'request.invalid' },
  { method: 'POST', path: '/api/ovse/:id/uidai-requests', sample: '/api/ovse/ovse:nope/uidai-requests', bare: 400, error: 'request.invalid' },
  { method: 'GET', path: '/api/uidai/openid', sample: '/api/uidai/openid', bare: 401, error: 'uidai.unauthorized' },
  { method: 'POST', path: '/api/uidai/openid', sample: '/api/uidai/openid', bare: 401, error: 'uidai.unauthorized' },
  { method: 'GET', path: '/api/ovse/requests/:rid/object', sample: '/api/ovse/requests/nope/object', bare: 404, error: 'session.unknown' },
  { method: 'POST', path: '/api/ovse/requests/:rid/response', sample: '/api/ovse/requests/nope/response', bare: 400, error: 'request.invalid', form: true },
  { method: 'GET', path: '/api/ovse/requests/:rid', sample: '/api/ovse/requests/nope', bare: 404, error: 'session.unknown' },
  { method: 'GET', path: '/api/ovse/:id/sessions', sample: '/api/ovse/ovse:nope/sessions', bare: 200 },
  { method: 'POST', path: '/api/scam/request', sample: '/api/scam/request', bare: 200 },
  { method: 'POST', path: '/api/status/mandates', sample: '/api/status/mandates', bare: 400, error: 'request.invalid' },
  { method: 'POST', path: '/api/status/mandates/revoke', sample: '/api/status/mandates/revoke', bare: 400, error: 'request.invalid' },
  { method: 'GET', path: '/api/status/mandates/:jti', sample: '/api/status/mandates/nope', bare: 404, error: 'status.unknown' },
  { method: 'GET', path: '/api/status/log', sample: '/api/status/log', bare: 200 },
  { method: 'GET', path: '/api/status/log/proof', sample: '/api/status/log/proof', bare: 400, error: 'log.range_invalid' },
  { method: 'GET', path: '/api/status/log/consistency', sample: '/api/status/log/consistency', bare: 400, error: 'log.range_invalid' },
  { method: 'POST', path: '/api/relay/drops', sample: '/api/relay/drops', bare: 400, error: 'request.invalid' },
  { method: 'GET', path: '/api/relay/drops/:id', sample: '/api/relay/drops/nope', bare: 404, error: 'drop.unknown' },
  { method: 'GET', path: '/api/inbox', sample: '/api/inbox', bare: 401, error: 'didauth.malformed' },
  { method: 'POST', path: '/api/status/heartbeat', sample: '/api/status/heartbeat', bare: 400, error: 'request.invalid' },
  { method: 'POST', path: '/api/status/mandates/:jti/activate', sample: '/api/status/mandates/nope/activate', bare: 400, error: 'request.invalid' },
  { method: 'POST', path: '/api/ovse/ovse:jhunjhunu-medical-board/attest', sample: '/api/ovse/ovse:jhunjhunu-medical-board/attest', bare: 400, error: 'request.invalid' },
  { method: 'GET', path: '/api/status/dormant', sample: '/api/status/dormant', bare: 200 },
  { method: 'POST', path: '/api/asks', sample: '/api/asks', bare: 400, error: 'request.invalid' },
  { method: 'POST', path: '/api/asks/:id/answer', sample: '/api/asks/nope/answer', bare: 404, error: 'ask.unknown' },
  { method: 'GET', path: '/api/asks/:id', sample: '/api/asks/nope', bare: 404, error: 'ask.unknown' },
  { method: 'POST', path: '/api/asks/:id/decline', sample: '/api/asks/nope/decline', bare: 404, error: 'ask.unknown' },
  { method: 'POST', path: '/api/issuers/uidai/death-registration', sample: '/api/issuers/uidai/death-registration', bare: 400, error: 'request.invalid' },
  { method: 'GET', path: '/api/issuers/status', sample: '/api/issuers/status', bare: 200, type: 'application/statuslist+jwt' },
  { method: 'POST', path: '/api/recovery/guardians', sample: '/api/recovery/guardians', bare: 400, error: 'request.invalid' },
  { method: 'POST', path: '/api/recovery', sample: '/api/recovery', bare: 400, error: 'request.invalid' },
  { method: 'POST', path: '/api/recovery/:id/approve', sample: '/api/recovery/nope/approve', bare: 404, error: 'recovery.unknown' },
  { method: 'GET', path: '/api/recovery/:id', sample: '/api/recovery/nope', bare: 404, error: 'recovery.unknown' },
  { method: 'POST', path: '/api/ovse/:id/reader-cert', sample: '/api/ovse/ovse:nope/reader-cert', bare: 404, error: 'ovse.unknown' },
  { method: 'GET', path: '/api/agent', sample: '/api/agent', bare: 200 },
  { method: 'POST', path: '/api/agent/accept', sample: '/api/agent/accept', bare: 400, error: 'request.invalid' },
  { method: 'POST', path: '/api/agent/tasks', sample: '/api/agent/tasks', bare: 400, error: 'request.invalid' },
];

/** Error codes are lowercase dotted identifiers, e.g. `session.unknown`, `didauth.replayed`. */
export const ERROR_CODE = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;

/** Deterministic PRNG (mulberry32) so a failing fuzz case reproduces from its seed. */
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]!;
  return { next, pick, int: (n: number) => Math.floor(next() * n) };
}

const b64 = (s: string) => Buffer.from(s).toString('base64url');
const STRINGS = [
  '', ' ', 'a', 'kamla', 'ravi', 'meena', '9000004821', 'ovse:apollo-hospitals', 'did:jwk:e30', 'did:key:z6Mk', 'urn:uuid:0',
  'a.b.c', `${b64('{"alg":"none","typ":"didauth+jwt"}')}.${b64('{"iss":"did:jwk:e30","aud":"pratinidhi:inbox"}')}.`,
  `${b64('{"alg":"ES256"}')}.${b64('{}')}.${b64('sig')}`, 'eyJ', '...', '../../../etc/passwd', '%2e%2e%2f', '\u0000', '￿', '\uD800',
  '<script>alert(1)</script>', "' OR 1=1 --", '${7*7}', '{{7*7}}', '__proto__', 'constructor', '🙂'.repeat(50), 'किशोर', 'A'.repeat(5000),
  '1e309', '-0', 'NaN', 'true', 'null', '[]', '{}',
];
const KEYS = [
  'residentId', 'faceAuth', 'qr', 'mobile', 'code', 'purpose', 'claimSets', 'withPmjay', 'vp_token', 'state', 'jwt', 'ciphertext', 'auth',
  'attestation', 'mandate', 'basis', 'kind', 'rid', 'token', 'guardians', 'approval', 'dropId', 'key', 'instruction', 'proofs',
  '__proto__', 'constructor', 'prototype', '',
];

/** A random JSON value biased toward the shapes the API expects (objects with known field names, near-miss types). */
export function randomJson(r: ReturnType<typeof rng>, depth = 0): unknown {
  const k = r.int(depth > 3 ? 6 : 10);
  switch (k) {
    case 0: return null;
    case 1: return r.next() < 0.5;
    case 2: return r.pick([0, -1, 1, 2 ** 53, -(2 ** 31), 1.5, 1e308, -1e-308]);
    case 3: case 4: case 5: return r.pick(STRINGS);
    case 6: return Array.from({ length: r.int(4) }, () => randomJson(r, depth + 1));
    default: {
      const o: Record<string, unknown> = {};
      for (let i = r.int(5); i >= 0; i--) o[r.pick(KEYS)] = randomJson(r, depth + 1);
      return o;
    }
  }
}

/** Serialise, occasionally corrupting the JSON text itself (truncation, trailing junk, duplicate keys, BOM). */
export function randomBody(r: ReturnType<typeof rng>): string {
  const v = JSON.stringify(randomJson(r)) ?? 'null';
  switch (r.int(12)) {
    case 0: return v.slice(0, Math.max(1, r.int(v.length)));
    case 1: return v + r.pick(['}', ']', ',', 'x', '\u0000']);
    case 2: return '﻿' + v;
    case 3: return '{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}}}';
    case 4: return '[' .repeat(2000) + ']'.repeat(2000);
    default: return v;
  }
}
