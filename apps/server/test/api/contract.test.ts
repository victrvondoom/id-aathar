/**
 * API contract suite: every endpoint is inventoried and probed for its documented status, error shape,
 * content negotiation, method handling, security headers, DID-auth abuse, limits and concurrency.
 */
import { describe, expect, it } from 'vitest';
import * as C from '@pratinidhi/core';
import { CONTRACT, ERROR_CODE, LIVE, boot } from './harness';

const SECURITY_HEADERS = { 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' };
const b64 = (s: string) => Buffer.from(s).toString('base64url');

describe('API contract', async () => {
  const { send, routes } = await boot();

  it.skipIf(LIVE)('inventory: every route has a contract entry and every entry is a real route', () => {
    const key = (r: { method: string; path: string }) => `${r.method} ${r.path}`;
    const served = new Set(routes.map(key));
    const documented = new Set(CONTRACT.map(key));
    expect([...served].filter((r) => !documented.has(r)), 'routes without a contract test').toEqual([]);
    expect([...documented].filter((r) => !served.has(r)), 'contract entries for missing routes').toEqual([]);
  });

  describe.each(CONTRACT)('$method $path', ({ method, sample, bare, error, type, form }) => {
    it(`bare request → ${bare}${error ? ' ' + error : ''}`, async () => {
      const r = await send(method, sample, method === 'POST' ? { json: {} } : {});
      expect(r.status, r.text.slice(0, 200)).toBe(bare);
      if (type) expect(r.headers.get('content-type')).toContain(type);
      else expect(r.headers.get('content-type')).toContain('application/json');
      if (error) {
        expect(r.json).toMatchObject({ error, message: expect.any(String) });
        expect(r.json.error).toMatch(ERROR_CODE);
      }
      for (const [h, v] of Object.entries(SECURITY_HEADERS)) expect(r.headers.get(h), h).toBe(v);
      expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    });

    it('wrong method → 405 JSON with Allow', async () => {
      const r = await send(method === 'GET' ? 'DELETE' : 'PUT', sample, {});
      expect(r.status).toBe(405);
      expect(r.json.error).toBe('request.method_not_allowed');
      expect(r.headers.get('allow')).toContain(method);
    });

    if (method === 'POST') {
      it('malformed JSON → 400 request.malformed_json (never 500)', async () => {
        const r = await send('POST', sample, { body: '{"a":', headers: { 'content-type': 'application/json' } });
        // Routes that check the URL resource first may answer 404 before reading the body; body-less routes ignore it.
        expect(bare === 200 ? [200] : [400, 401, 404]).toContain(r.status);
        if (r.status === 400) expect(r.json.error).toBe('request.malformed_json');
      });
      it(`text/plain${form ? '' : ', form'} or multipart → 415 before any handler runs (CSRF)`, async () => {
        for (const ct of ['text/plain', ...(form ? [] : ['application/x-www-form-urlencoded']), 'multipart/form-data; boundary=x']) {
          const r = await send('POST', sample, { body: '{}', headers: { 'content-type': ct } });
          expect(r.status, `${ct}: ${r.text}`).toBe(415);
          expect(r.json.error).toBe('request.content_type');
        }
      });
      it('non-object JSON (null, array, string, number) → 4xx JSON', async () => {
        for (const v of ['null', '[]', '"x"', '42', 'true']) {
          const r = await send('POST', sample, { body: v, headers: { 'content-type': 'application/json' } });
          if (bare === 200) continue; // endpoints that ignore their body
          expect(r.status, `${v}: ${r.text}`).toBeGreaterThanOrEqual(400);
          expect(r.status).toBeLessThan(500);
          expect(r.json.error).toMatch(ERROR_CODE);
        }
      });
    }
  });

  it('unknown API paths → 404 JSON (never the SPA HTML)', async () => {
    for (const p of ['/api/nope', '/api/', '/api/ovse', '/api/issuers/uidai/offer/extra', '/api/health/../registry/x']) {
      const r = await send('GET', p);
      expect(r.status, p).toBe(404);
      expect(r.json?.error, p).toBe('route.unknown');
    }
  });

  it('validation errors name the offending fields', async () => {
    const r = await send('POST', '/api/ovse/ovse:apollo-hospitals/requests', { json: { purpose: 5, claimSets: 'x' } });
    expect(r.status).toBe(400);
    expect(r.json.fields).toEqual(expect.arrayContaining(['purpose', 'claimSets']));
  });

  it('length caps are enforced at the edge', async () => {
    const r = await send('POST', '/api/issuers/token', { json: { code: 'x'.repeat(65) } });
    expect(r.status).toBe(400);
    expect(r.json.fields).toEqual(['code']);
  });

  it('oversized body → 413 body.too_large', async () => {
    const r = await send('POST', '/api/relay/drops', { json: { ciphertext: 'x'.repeat(300 * 1024) } });
    expect(r.status).toBe(413);
    expect(r.json.error).toBe('body.too_large');
    // The unread remainder must not poison the connection: the server closes it, so the next request still works.
    expect(r.headers.get('connection')).toBe('close');
    expect((await send('GET', '/api/health')).status).toBe(200);
  });

  it('error responses never leak stack traces or file paths', async () => {
    for (const { method, sample } of CONTRACT) {
      const r = await send(method, sample, method === 'POST' ? { body: '{"jwt":"a.b.c","auth":"a.b.c","token":"a.b.c","guardians":"a.b.c","approval":"a.b.c","attestation":"a.b.c"}', headers: { 'content-type': 'application/json' } } : {});
      expect(r.text, sample).not.toMatch(/\bat .+\.(ts|js):\d+|node_modules|\/home\/|\/src\//);
    }
  });

  describe('DID-auth abuse matrix (POST /api/status/heartbeat, aud pratinidhi:heartbeat)', async () => {
    const me = await C.generateSigningKey(true);
    const other = await C.generateSigningKey(true);
    const beat = (auth: string) => send('POST', '/api/status/heartbeat', { json: { auth } });
    const token = (aud = 'pratinidhi:heartbeat', now = new Date()) => C.createDidAuth({ key: me.privateKey, jwk: me.publicJwk, aud, now });

    it('valid token is accepted once', async () => {
      const t = await token();
      expect((await beat(t)).status).toBe(200);
      const again = await beat(t);
      expect(again.status).toBe(401);
      expect(again.json.error).toBe('didauth.replayed');
    });
    it('token for another audience is refused', async () => {
      const r = await beat(await token('pratinidhi:inbox'));
      expect(r.status).toBe(401);
      expect(r.json.error).toBe('didauth.aud_mismatch');
    });
    it('expired token is refused', async () => {
      const r = await beat(await token(undefined, new Date(Date.now() - 3600_000)));
      expect(r.status).toBe(401);
      expect(r.json.error).toMatch(/^didauth\./);
    });
    it('signature from another key (iss swapped) is refused', async () => {
      const [h, , s] = (await token()).split('.');
      const p = JSON.parse(Buffer.from((await token()).split('.')[1]!, 'base64url').toString());
      const forged = `${h}.${b64(JSON.stringify({ ...p, iss: C.didFromJwk(other.publicJwk) }))}.${s}`;
      const r = await beat(forged);
      expect(r.status).toBe(401);
      expect(r.json.error).toMatch(/^didauth\./);
    });
    it('alg=none is refused', async () => {
      const iat = Math.floor(Date.now() / 1000);
      const none = `${b64(JSON.stringify({ alg: 'none', typ: 'didauth+jwt' }))}.${b64(JSON.stringify({ iss: C.didFromJwk(me.publicJwk), aud: 'pratinidhi:heartbeat', iat, exp: iat + 60, jti: 'x' }))}.`;
      const r = await beat(none);
      expect(r.status).toBe(401);
    });
    it('garbage tokens are refused with 401, never 5xx', async () => {
      for (const t of ['', 'a', 'a.b', 'a.b.c', '...', 'eyJ.eyJ.eyJ', `${b64('{"alg":"ES256","typ":"didauth+jwt"}')}.${b64('{"iss":"did:jwk:e30"}')}.AAAA`, `${b64('[]')}.${b64('null')}.x`]) {
        const r = await beat(t);
        expect(r.status, `${JSON.stringify(t)} → ${r.text}`).toBe(401);
      }
    });
  });

  describe('OID4VP 1.0 direct_post (form-encoded Authorization Response)', async () => {
    const form = (fields: Record<string, string>, extra = '') => ({ body: new URLSearchParams(fields).toString() + extra, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    // A face-verified Aadhaar VC for Ravi, and a fresh bank request for each test.
    const offer = await send('POST', '/api/issuers/uidai/offer', { json: { residentId: 'ravi', faceAuth: true } });
    const tok = (await send('POST', '/api/issuers/token', { json: { code: offer.json.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'] } })).json;
    const holder = await C.generateSigningKey(true);
    const proof = await C.createIssuanceProof({ key: holder.privateKey, jwk: holder.publicJwk, issuer: tok.credential_issuer, nonce: tok.c_nonce, now: new Date() });
    const vc = (await send('POST', '/api/issuers/credential', { json: { proofs: { jwt: [proof] } }, headers: { authorization: `Bearer ${tok.access_token}` } })).json.credentials[0].credential as string;
    const claims = ['ResidentName', 'MaskedUID'];
    const fresh = async () => {
      const s = await send('POST', '/api/ovse/ovse:aravali-kisan-bank/requests', { json: { purpose: 'banking.document_collection', claimSets: [claims] } });
      const request = C.peekJwt((await send('GET', `/api/ovse/requests/${s.json.id}/object`)).text, 'req').payload as unknown as C.RequestObject;
      const vp = await C.buildVpToken({ request, key: holder.privateKey, now: new Date(), selections: [{ queryId: 'aadhaar', sdJwt: vc, claims }] });
      return { rid: s.json.id as string, request, vp: JSON.stringify(vp) };
    };
    it('a standard wallet response (form-encoded, vp_token as a JSON string) verifies', async () => {
      const { rid, request, vp } = await fresh();
      const r = await send('POST', `/api/ovse/requests/${rid}/response`, form({ vp_token: vp, state: request.state, presentation_submission: '{}' }));
      expect(r.status, r.text).toBe(200);
      expect(r.json.status).toBe('verified');
    });
    it('a wrong state is refused without burning the request; the right one then verifies', async () => {
      const { rid, request, vp } = await fresh();
      const bad = await send('POST', `/api/ovse/requests/${rid}/response`, form({ vp_token: vp, state: 'not-' + request.state }));
      expect(bad.status).toBe(400);
      expect(bad.json.error).toBe('session.state_mismatch');
      expect((await send('GET', `/api/ovse/requests/${rid}`)).json.status).toBe('pending');
      expect((await send('POST', `/api/ovse/requests/${rid}/response`, form({ vp_token: vp, state: request.state }))).json.status).toBe('verified');
    });
    it('missing state, missing vp_token, broken vp_token JSON and repeated parameters → 400', async () => {
      const { rid, request, vp } = await fresh();
      const cases: Array<[ReturnType<typeof form>, string]> = [
        [form({ vp_token: vp }), 'request.invalid'],
        [form({ state: request.state }), 'request.invalid'],
        [form({ vp_token: '{"aadhaar":', state: request.state }), 'request.malformed_json'],
        [form({ vp_token: vp, state: request.state }, '&state=' + request.state), 'request.invalid'],
      ];
      for (const [init, code] of cases) {
        const r = await send('POST', `/api/ovse/requests/${rid}/response`, init);
        expect(r.status, r.text).toBe(400);
        expect(r.json.error).toBe(code);
      }
      expect((await send('GET', `/api/ovse/requests/${rid}`)).json.status).toBe('pending');
    });
    it('form bodies stay refused (415) everywhere else', async () => {
      const r = await send('POST', '/api/status/mandates', form({ jwt: 'x' }));
      expect(r.status).toBe(415);
    });
  });

  describe('concurrency', () => {
    it('a pre-authorized code redeems exactly once under parallel requests', async () => {
      const offer = await send('POST', '/api/issuers/uidai/offer', { json: { residentId: 'kamla', faceAuth: true } });
      const code = offer.json.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'];
      const rs = await Promise.all(Array.from({ length: 8 }, () => send('POST', '/api/issuers/token', { json: { code } })));
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
      expect(rs.filter((r) => r.json.error === 'issuer.code_invalid')).toHaveLength(7);
    });
    it('an access token mints credentials exactly once', async () => {
      const offer = await send('POST', '/api/issuers/uidai/offer', { json: { residentId: 'ravi', faceAuth: true } });
      const code = offer.json.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'];
      const tok = (await send('POST', '/api/issuers/token', { json: { code } })).json;
      const holder = await C.generateSigningKey(true);
      const proof = await C.createIssuanceProof({ key: holder.privateKey, jwk: holder.publicJwk, issuer: tok.credential_issuer, nonce: tok.c_nonce, now: new Date() });
      const rs = await Promise.all(Array.from({ length: 5 }, () => send('POST', '/api/issuers/credential', { json: { proofs: { jwt: [proof] } }, headers: { authorization: `Bearer ${tok.access_token}` } })));
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
      expect(rs.filter((r) => r.status === 401)).toHaveLength(4);
    });
    it('junk posted to a live request does not burn it', async () => {
      const created = await send('POST', '/api/ovse/ovse:nha-enrolment/requests', { json: { purpose: 'issuance.pmjay_enrolment', claimSets: [['ResidentName', 'AgeAbove75']] } });
      expect(created.status, created.text).toBe(200);
      const rid = created.json.id as string;
      const junk = await Promise.all(Array.from({ length: 4 }, () => send('POST', `/api/ovse/requests/${rid}/response`, { json: { vp_token: { aadhaar: ['not-a-token'] } } })));
      for (const j of junk) expect(j.status).toBeLessThan(500);
      expect((await send('GET', `/api/ovse/requests/${rid}`)).json.status).toBe('pending');
    });
  });
});

describe.skipIf(LIVE)('rate limiting', async () => {
  const { send } = await boot({ rateLimit: true });
  it('sensitive authority endpoints cap at 60/min per client with Retry-After', async () => {
    const rs = [];
    for (let i = 0; i < 62; i++) rs.push(await send('GET', '/api/demo/secure-qr/nobody'));
    const limited = rs.filter((r) => r.status === 429);
    expect(limited.length).toBe(2);
    expect(limited[0]!.json.error).toBe('rate.limited');
    expect(Number(limited[0]!.headers.get('retry-after'))).toBeGreaterThan(0);
    // Ordinary read endpoints share a separate, larger budget.
    expect((await send('GET', '/api/health')).status).toBe(200);
  });
});

describe.skipIf(LIVE)('demo switch', async () => {
  const { send } = await boot({ demo: false });
  it('simulated-authority endpoints are 403 demo.disabled when PRATINIDHI_DEMO=0', async () => {
    for (const [m, p, j] of [
      ['GET', '/api/demo/secure-qr/kamla', undefined],
      ['POST', '/api/issuers/uidai/death-registration', { residentId: 'kamla' }],
      ['POST', '/api/ovse/ovse:apollo-hospitals/reader-cert', {}],
      ['POST', '/api/ovse/ovse:jhunjhunu-medical-board/attest', { mandate: 'x', basis: 'xxxxxx' }],
    ] as const) {
      const r = await send(m, p, j ? { json: j } : m === 'POST' ? { json: {} } : {});
      expect(r.status, p).toBe(403);
      expect(r.json.error).toBe('demo.disabled');
    }
  });
});
