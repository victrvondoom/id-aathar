import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { exportJWK, SignJWT } from 'jose';
import {
  addKeyBinding, b64u, claimsFromPresentationDefinition, claimsQuery, createDisclosure, createUidaiQr, createUidaiRequestObject,
  decodeDisclosure, decodeUidaiQrValue, encodeUidaiQrValue, generateRsaSigningKey, isSha256SdAlg, normalizeRsaPublicJwk,
  normalizeUidaiToken, parseUidaiDeepLink, presentationDefinitionFor, ProtocolError, sha256b64u, splitSdJwt, uidaiDeepLink,
  uidaiIssuedAt, uidaiResponseCode, requestObjectFromUidai, assessRequest, buildVpToken, uidaiScopeBitmap, UIDAI_DESCRIPTOR_ID, VCT, verifyPresentation, verifySdJwt, verifyUidaiQrJwt,
  verifyUidaiRequestObject, type JWK, type VerifyEnv,
} from '../src';
import { makeWorld, NOW } from './fixtures';

/** UIDAI's own published sample Aadhaar SD-JWT (docs.uidai.gov.in, portal-initiated journey §1.9.2), unmodified. */
const UIDAI_SAMPLE = readFileSync(new URL('./fixtures/uidai-sample-sdjwt.txt', import.meta.url), 'utf8').trim();
const code = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return (e as ProtocolError).code ?? String(e); } };

/** A token shaped exactly like UIDAI's sample (RS256, typ sd-JWT, W3C `issuer`, `_sd_alg: SHA256`, no trailing '~'). */
async function uidaiShaped(key: CryptoKey, claims: Record<string, unknown>, extra: Record<string, unknown> = {}, alg = 'RS256') {
  const ds = await Promise.all(Object.entries(claims).map(([k, v]) => createDisclosure(k, v, crypto.randomUUID())));
  const jwt = await new SignJWT({ '@context': ['https://www.w3.org/ns/credentials/v1'], issuer: 'UIDAI', id: crypto.randomUUID(),
    _sd_alg: 'SHA256', _sd: ds.map((d) => d.digest).sort(), ...extra }).setProtectedHeader({ alg, typ: 'sd-JWT' }).sign(key);
  return [jwt, ...ds.map((d) => d.encoded)].join('~');
}

describe('UIDAI published sample SD-JWT', () => {
  it('parses without the RFC 9901 trailing "~" and its digests follow RFC 9901', async () => {
    const { jwt, disclosures, kbJwt } = splitSdJwt(UIDAI_SAMPLE);
    expect(kbJwt).toBeNull();
    expect(disclosures).toHaveLength(1);
    const d = await decodeDisclosure(disclosures[0]!);
    expect(d.name).toBe('CredentialIssuingDate');
    const payload = JSON.parse(b64u.decodeText(jwt.split('.')[1]!));
    expect(payload._sd).toContain(d.digest);
    expect(isSha256SdAlg(payload._sd_alg)).toBe(true);
  });

  it('reaches the RS256 signature check against a pinned key, and fails it for a key that is not UIDAI\'s', async () => {
    const other = await generateRsaSigningKey();
    const c = await code(verifySdJwt(UIDAI_SAMPLE, { resolveIssuerJwk: async (iss) => { expect(iss).toBe('UIDAI'); return other.publicJwk; }, now: NOW }));
    expect(c).toBe('sdjwt.issuer.signature_invalid');
  });
});

describe('UIDAI-profile SD-JWT verification', async () => {
  const w = await makeWorld();
  const rsa = await generateRsaSigningKey();
  const resolve = async () => rsa.publicJwk;

  it('verifies a token shaped like UIDAI\'s sample with a pinned RSA key', async () => {
    const t = await uidaiShaped(rsa.privateKey, { ResidentName: 'Meena Kumari', AgeAbove18: true });
    const v = await verifySdJwt(t, { resolveIssuerJwk: resolve, now: NOW });
    expect(v.payload.iss).toBe('UIDAI');
    expect(v.claims).toEqual({ ResidentName: 'Meena Kumari', AgeAbove18: true });
  });

  it('accepts SHA-256 spellings only', async () => {
    for (const ok of [undefined, 'sha-256', 'SHA-256', 'SHA256']) expect(isSha256SdAlg(ok)).toBe(true);
    for (const bad of ['sha-512', 'SHA-1', '', 'sha256 ', 1]) expect(isSha256SdAlg(bad)).toBe(false);
    const t = await uidaiShaped(rsa.privateKey, { ResidentName: 'x' }, { _sd_alg: 'sha-512' });
    expect(await code(verifySdJwt(t, { resolveIssuerJwk: resolve, now: NOW }))).toBe('sdjwt.alg_unsupported');
  });

  it('refuses conflicting iss and issuer', async () => {
    const t = await uidaiShaped(rsa.privateKey, { ResidentName: 'x' }, { iss: 'https://evil.example' });
    expect(await code(verifySdJwt(t, { resolveIssuerJwk: resolve, now: NOW }))).toBe('sdjwt.iss_conflict');
  });

  it('the pinned key fixes the algorithm: an ES256 token cannot pass against an RSA anchor, nor RS256 against an EC one', async () => {
    const es = await uidaiShaped(w.uidai.privateKey, { ResidentName: 'x' }, {}, 'ES256');
    expect(await code(verifySdJwt(es, { resolveIssuerJwk: resolve, now: NOW }))).toMatch(/^sdjwt\.issuer/);
    const rs = await uidaiShaped(rsa.privateKey, { ResidentName: 'x' });
    expect(await code(verifySdJwt(rs, { resolveIssuerJwk: async () => w.uidai.publicJwk, now: NOW }))).toMatch(/^sdjwt\.issuer/);
  });

  it('rejects RSA keys under 2048 bits', async () => {
    // jose itself will not make one; WebCrypto will.
    const k = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 1024, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    const jwk = await exportJWK(k.publicKey) as JWK;
    expect(() => normalizeRsaPublicJwk(jwk)).toThrow(/2048/);
  });

  describe('as a presentation', () => {
    const request = { client_id: w.hospital.id, nonce: 'n-1', dcql_query: { credentials: [claimsQuery(UIDAI_DESCRIPTOR_ID, VCT.AADHAAR, [['ResidentName', 'AgeAbove75']])] }, purpose: { code: 'healthcare.appointment', text_en: '', text_hi: '' } };
    const profile = { id: w.hospital.id, categories: w.hospital.categories, state: 'RJ' };
    const env = (more: Partial<VerifyEnv>): VerifyEnv => ({ ...w.env, resolveIssuerJwk: resolve, issuerAccreditedFor: async (iss, vct) => iss === 'UIDAI' && vct === VCT.AADHAAR, ...more });
    const uidaiEnv = env({ impliedVct: async (iss) => (iss === 'UIDAI' ? VCT.AADHAAR : null), allowBearer: true, discardUnrequested: true });

    it('accepts a typeless bearer token only with the implied type and bearer allowed, and keeps only what was asked', async () => {
      const t = await uidaiShaped(rsa.privateKey, { ResidentName: 'Kamla Devi', LocalResidentName: 'कमला देवी', AgeAbove75: true });
      const r = await verifyPresentation({ [UIDAI_DESCRIPTOR_ID]: [t] }, request, profile, uidaiEnv);
      expect(r.ok, r.error?.message).toBe(true);
      expect(r.credentials[0]!.disclosed).toEqual({ ResidentName: 'Kamla Devi', AgeAbove75: true });
      expect(r.checks.map((c) => c.id)).toEqual(expect.arrayContaining(['minimization', 'bearer_presentation']));
      expect(r.checks.some((c) => c.id === 'holder_binding')).toBe(false);

      expect((await verifyPresentation({ [UIDAI_DESCRIPTOR_ID]: [t] }, request, profile, env({ allowBearer: true, discardUnrequested: true }))).error?.code).toBe('vp.vct_mismatch');
      expect((await verifyPresentation({ [UIDAI_DESCRIPTOR_ID]: [t] }, request, profile, { ...uidaiEnv, allowBearer: false })).error?.code).toBe('vp.not_holder_bound');
      expect((await verifyPresentation({ [UIDAI_DESCRIPTOR_ID]: [t] }, request, profile, { ...uidaiEnv, discardUnrequested: false })).error?.code).toBe('vp.claims_unrequested');
    });

    it('still verifies key binding when the token carries one, and requires the request nonce', async () => {
      const holder = w.kamla;
      const raw = await uidaiShaped(rsa.privateKey, { ResidentName: 'Kamla Devi', AgeAbove75: true }, { cnf: { jwk: holder.publicJwk } });
      const presentation = `${raw}~`;
      const bound = await addKeyBinding({ presentation, key: holder.privateKey, aud: w.hospital.id, nonce: 'n-1', now: NOW });
      const ok = await verifyPresentation({ [UIDAI_DESCRIPTOR_ID]: [bound] }, request, profile, uidaiEnv);
      expect(ok.ok, ok.error?.message).toBe(true);
      expect(ok.checks.map((c) => c.id)).toContain('holder_binding');
      const replay = await verifyPresentation({ [UIDAI_DESCRIPTOR_ID]: [bound] }, { ...request, nonce: 'n-2' }, profile, uidaiEnv);
      expect(replay.error?.code).toBe('kb.nonce_mismatch');
    });

    it('lets a freshly issued token stand in for a status check, and only then', async () => {
      const ist = (msAgo: number) => new Date(NOW.getTime() - msAgo + 5.5 * 3600e3).toISOString().slice(0, 19);
      const fresh = { ...uidaiEnv, requireStatus: true, freshInsteadOfStatus: { maxAgeMs: 300_000, issuedAt: uidaiIssuedAt } };
      const present = async (claims: Record<string, unknown>, e: VerifyEnv = fresh, extra = {}) =>
        verifyPresentation({ [UIDAI_DESCRIPTOR_ID]: [await uidaiShaped(rsa.privateKey, { ResidentName: 'Kamla Devi', AgeAbove75: true, ...claims }, extra)] }, request, profile, e);
      const ok = await present({ CredentialIssuingDate: ist(30_000) });
      expect(ok.ok, ok.error?.message).toBe(true);
      expect(ok.checks.find((c) => c.id === 'credential_status')?.detail).toMatch(/issued 30 s ago, inside the 5-minute freshness window/);
      expect(ok.credentials[0]!.disclosed).not.toHaveProperty('CredentialIssuingDate'); // read, then discarded as unrequested
      expect((await present({}, fresh, { iat: Math.floor(NOW.getTime() / 1000) - 10 })).ok).toBe(true);
      for (const stale of [{ CredentialIssuingDate: ist(301_000) }, { CredentialIssuingDate: ist(-120_000) }, {}, { CredentialIssuingDate: 'yesterday' }]) {
        expect((await present(stale)).error?.code, JSON.stringify(stale)).toBe('status.ref_invalid');
      }
      // without the rule, a token with no status is refused as before
      expect((await present({ CredentialIssuingDate: ist(0) }, { ...fresh, freshInsteadOfStatus: undefined })).error?.code).toBe('status.ref_invalid');
      // a real status-list reference is never skipped, and the checker learns whose list it is
      let asked = '';
      const listed = await present({ CredentialIssuingDate: ist(0) }, { ...fresh, credentialActive: async (_s, iss) => { asked = iss; return false; } }, { status: { status_list: { idx: 3, uri: 'https://uidai.gov.in/status' } } });
      expect(listed.error?.code).toBe('vp.credential_inactive');
      expect(asked).toBe('UIDAI');
    });

    it('never accepts a bearer token for a composite request', async () => {
      const t = await uidaiShaped(rsa.privateKey, { ResidentName: 'Kamla Devi', AgeAbove75: true });
      const composite = { ...request, dcql_query: { credentials: [...request.dcql_query.credentials, claimsQuery('pmjay', VCT.PMJAY, [['PmjayId']])] } };
      const r = await verifyPresentation({ [UIDAI_DESCRIPTOR_ID]: [t], pmjay: ['x~'] }, composite, profile, uidaiEnv);
      expect(r.error?.code).toBe('vp.not_holder_bound');
    });
  });
});

describe('UIDAI issuance time', () => {
  it('prefers a signed iat, reads an offset-less CredentialIssuingDate as IST, and rejects anything else', () => {
    expect(uidaiIssuedAt({ iat: 1742391211 }, { CredentialIssuingDate: '2000-01-01T00:00:00' })?.toISOString()).toBe('2025-03-19T13:33:31.000Z');
    expect(uidaiIssuedAt({}, { CredentialIssuingDate: '2025-03-19T19:03:31' })?.toISOString()).toBe('2025-03-19T13:33:31.000Z');
    expect(uidaiIssuedAt({}, { CredentialIssuingDate: '2025-03-19T19:03:31+05:30' })?.toISOString()).toBe('2025-03-19T13:33:31.000Z');
    expect(uidaiIssuedAt({}, { CredentialIssuingDate: '2025-03-19T19:03:31.5Z' })?.toISOString()).toBe('2025-03-19T19:03:31.500Z');
    for (const bad of ['19/03/2025', '2025-13-45T99:99:99', '2025-03-19', 42, null]) expect(uidaiIssuedAt({ iat: 'x' }, { CredentialIssuingDate: bad })).toBeNull();
  });
});

describe('Aadhaar App QR value and deep link', () => {
  const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdGF0ZSI6IngifQ.c2ln';

  it('round-trips through ISO-8859-1 + 0xFF + gzip + base10, as UIDAI specifies', async () => {
    const value = await encodeUidaiQrValue(jwt);
    expect(value).toMatch(/^\d+$/);
    expect(await decodeUidaiQrValue(value)).toBe(jwt);
    expect(parseUidaiDeepLink(uidaiDeepLink(value))).toBe(value);
    expect(parseUidaiDeepLink(value)).toBe(value);
  });

  it('rejects other links, non-numbers, missing delimiters and decompression bombs', async () => {
    for (const bad of ['https://maadhaar.com.evil.example/openid?value=123', 'http://maadhaar.com/openid?value=123', 'https://maadhaar.com/openid?value=12&value=34', 'openid4vp://?request_uri=x']) {
      expect(() => parseUidaiDeepLink(bad)).toThrow(ProtocolError);
    }
    expect(await code(decodeUidaiQrValue('12ab'))).toBe('uidai.qr_format');
    const { compress, toHex } = await import('../src');
    const noDelimiter = BigInt('0x' + toHex(await compress(new TextEncoder().encode(jwt), 'gzip'))).toString(10);
    expect(await code(decodeUidaiQrValue(noDelimiter))).toBe('uidai.qr_format');
    const bomb = BigInt('0x' + toHex(await compress(new Uint8Array(200_000).fill(0x41), 'gzip'))).toString(10);
    expect(await code(decodeUidaiQrValue(bomb))).toBe('uidai.qr_too_large');
  });
});

describe('presentation_definition and scope', () => {
  it('builds UIDAI\'s documented structure and parses it back strictly', () => {
    const pd = presentationDefinitionFor(['ResidentName', 'AgeAbove75']);
    expect(pd.input_descriptors[0]).toEqual({ id: 'aadhaar_credential', constraints: { fields: [
      { path: ['$.credentialSubject.ResidentName'], filter: { type: 'string', minLength: 1 } },
      { path: ['$.credentialSubject.AgeAbove75'] },
    ] } });
    expect(claimsFromPresentationDefinition(pd)).toEqual(['ResidentName', 'AgeAbove75']);
    // same-device style lowercase paths map to the canonical names
    expect(claimsFromPresentationDefinition({ input_descriptors: [{ id: 'aadhaar_credential', constraints: { fields: [{ path: ['$.dob'] }, { path: ['$.name'.replace('name', 'residentName')] }] } }] })).toEqual(['Dob', 'ResidentName']);
  });

  it('refuses wildcards, unknown claims, duplicates and extra descriptors', () => {
    const f = (fields: unknown[], id = 'aadhaar_credential') => () => claimsFromPresentationDefinition({ input_descriptors: [{ id, constraints: { fields } }] });
    expect(f([{ path: ['$..ResidentName'] }])).toThrow(/Unsupported path/);
    expect(f([{ path: ['$.credentialSubject.*'] }])).toThrow(/Unsupported path/);
    expect(f([{ path: ['$.credentialSubject.AadhaarNumber'] }])).toThrow(/Unsupported path/);
    expect(f([{ path: ['$.credentialSubject.Dob'] }, { path: ['$.dob'] }])).toThrow(/twice/);
    expect(f([{ path: ['$.Dob', '$.Gender'] }])).toThrow(/different claims/);
    expect(f([{ path: ['$.Dob'] }], 'other')).toThrow(/input descriptor/);
    expect(() => presentationDefinitionFor(['ResidentName', 'Aadhaar'])).toThrow(/not an Aadhaar claim/);
  });

  it('sets the documented sc bits (name = 6, age above 75 = 11), 64 wide', () => {
    const sc = uidaiScopeBitmap(['ResidentName', 'AgeAbove75', 'MaskedUID']);
    expect(sc).toHaveLength(64);
    expect([...sc].flatMap((b, i) => (b === '1' ? [i + 1] : []))).toEqual([6, 11]);
  });
});

describe('QR JWT and request object', async () => {
  const ovse = await generateRsaSigningKey();
  const stranger = await generateRsaSigningKey();
  const endpoint = 'https://ovse.example/api/uidai/openid';
  const resolve = async (id: string) => (id === 'ovse:drishti-eye-hospital' ? ovse.publicJwk : null);
  const qr = await createUidaiQr({ key: ovse.privateKey, kid: ovse.kid, clientId: 'ovse:drishti-eye-hospital', endpoint, nonce: crypto.randomUUID(), state: crypto.randomUUID(), now: NOW });

  it('carries the documented claims, is RS256, and decodes from the deep link', async () => {
    expect(qr.link.startsWith('https://maadhaar.com/openid?value=')).toBe(true);
    const jwt = await decodeUidaiQrValue(parseUidaiDeepLink(qr.link));
    expect(JSON.parse(b64u.decodeText(jwt.split('.')[0]!))).toMatchObject({ alg: 'RS256', typ: 'JWT' });
    const claims = await verifyUidaiQrJwt(jwt, resolve, NOW);
    expect(claims).toMatchObject({ client_id: 'ovse:drishti-eye-hospital', response_type: 'vp_token', scope: 'openid vp_token', request_uri: endpoint, redirect_uri: endpoint });
  });

  it('refuses unknown verifiers, forged signatures and expired QRs', async () => {
    expect(await code(verifyUidaiQrJwt(qr.jwt, async () => null, NOW))).toBe('uidai.client_unknown');
    expect(await code(verifyUidaiQrJwt(qr.jwt, async () => stranger.publicJwk, NOW))).toBe('uidai.qr.signature_invalid');
    expect(await code(verifyUidaiQrJwt(qr.jwt, resolve, new Date(NOW.getTime() + 10 * 60_000)))).toBe('uidai.qr.expired');
  });

  it('binds the request object to the QR and keeps the two JWT kinds apart', async () => {
    const { jwt } = await createUidaiRequestObject({ key: ovse.privateKey, kid: ovse.kid, qr: qr.claims, ac: '000', claims: ['ResidentName', 'AgeAbove75'], callBack: endpoint, now: NOW });
    const { request, claims } = await verifyUidaiRequestObject(jwt, ovse.publicJwk, qr.claims, NOW);
    expect(request).toMatchObject({ txn: qr.claims.state, nonce: qr.claims.nonce, call_back: endpoint, response_type: 'vp_token' });
    expect(claims).toEqual(['ResidentName', 'AgeAbove75']);
    expect(await code(verifyUidaiRequestObject(jwt, ovse.publicJwk, { ...qr.claims, state: 'other' }, NOW))).toBe('uidai.request_mismatch');
    expect(await code(verifyUidaiRequestObject(qr.jwt, ovse.publicJwk, qr.claims, NOW))).toBe('uidai.request.typ_invalid');
    expect(await code(verifyUidaiQrJwt(jwt, resolve, NOW))).toBe('uidai.qr.typ_invalid');
  });
});

describe('a wallet answering a UIDAI-format request', async () => {
  const w = await makeWorld();
  const ovse = await generateRsaSigningKey();
  const purpose = { code: 'healthcare.appointment', text_en: 'Appointment', text_hi: 'अपॉइंटमेंट' };
  const open = async (p?: typeof purpose) => {
    const qr = await createUidaiQr({ key: ovse.privateKey, kid: ovse.kid, clientId: w.hospital.id, endpoint: 'https://ovse.example/api/uidai/openid', nonce: crypto.randomUUID(), state: crypto.randomUUID(), now: NOW });
    const ro = await createUidaiRequestObject({ key: ovse.privateKey, kid: ovse.kid, qr: qr.claims, ac: '000', claims: ['ResidentName', 'AgeAbove75'], callBack: qr.claims.request_uri, now: NOW, clientName: w.hospital.name, ...(p ? { purpose: p } : {}) });
    const v = await verifyUidaiRequestObject(ro.jwt, ovse.publicJwk, qr.claims, NOW);
    return requestObjectFromUidai(v.request, v.claims);
  };
  const assess = (request: Awaited<ReturnType<typeof open>>) => assessRequest({ request, trust: 'registered', registration: w.hospital, held: [{ id: 'a', vct: VCT.AADHAAR, sdJwt: w.aadhaar.token }], registry: { ovses: [w.hospital] }, now: NOW });

  it('maps to a request Kavach clears, and the answer verifies against it', async () => {
    const request = await open(purpose);
    expect(request).toMatchObject({ client_id: w.hospital.id, response_uri: 'https://ovse.example/api/uidai/openid', response_mode: 'direct_post', purpose });
    const a = await assess(request);
    expect(a.canShare, JSON.stringify(a.findings)).toBe(true);
    expect(a.plan[0]!.claims.sort()).toEqual(['AgeAbove75', 'ResidentName']);
    const vp = await buildVpToken({ request, key: w.kamla.privateKey, now: NOW, selections: [{ queryId: UIDAI_DESCRIPTOR_ID, sdJwt: w.aadhaar.token, claims: a.plan[0]!.claims }] });
    const r = await verifyPresentation(vp, request, { id: w.hospital.id, categories: w.hospital.categories, state: 'RJ' }, w.env);
    expect(r.ok, r.error?.message).toBe(true);
  });

  it('a request that states no purpose is blocked, not guessed', async () => {
    const a = await assess(await open());
    expect(a.canShare).toBe(false);
  });
});

describe('callback contract', () => {
  it('accepts the SD-JWT raw or base64-encoded (intent journey), nothing else', async () => {
    expect(normalizeUidaiToken(UIDAI_SAMPLE)).toBe(UIDAI_SAMPLE);
    expect(normalizeUidaiToken(Buffer.from(UIDAI_SAMPLE).toString('base64'))).toBe(UIDAI_SAMPLE);
    expect(() => normalizeUidaiToken(Buffer.from('hello').toString('base64'))).toThrow(ProtocolError);
    expect(() => normalizeUidaiToken('')).toThrow(ProtocolError);
  });

  it('maps outcomes to UIDAI\'s documented codes', () => {
    expect(uidaiResponseCode(undefined)).toBe('200');
    expect(uidaiResponseCode('session.used')).toBe('102');
    expect(uidaiResponseCode('session.expired')).toBe('161');
    expect(uidaiResponseCode('vp.claims_unrequested')).toBe('802');
    expect(uidaiResponseCode('sdjwt.issuer.signature_invalid')).toBe('801');
  });

  it('digest helper agrees with the sample', async () => {
    const d = splitSdJwt(UIDAI_SAMPLE).disclosures[0]!;
    expect(await sha256b64u(d)).toBe('h5yKMhfK-Hx9EKgU0oEeTxmRcp8Drz4_bbuPHkqd1qU');
  });
});
