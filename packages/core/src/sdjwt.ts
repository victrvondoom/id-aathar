/**
 * Minimal SD-JWT / SD-JWT VC implementation (flat claims, sha-256).
 *
 *   <issuer-jwt>~<disclosure>~<disclosure>~[<kb-jwt>]
 *
 * Disclosure = base64url(JSON [salt, name, value]); digest = base64url(sha256(ascii(disclosure))).
 */
import type { JWK } from 'jose';
import { b64u, epochSeconds, randomId, sha256b64u } from './encoding';
import { ProtocolError } from './errors';
import { peekJwt, signJwt, verifyJwt } from './jwt';

/**
 * UIDAI's Aadhaar SD-JWT spec uses `vc+sd-jwt`; newer IETF drafts use `dc+sd-jwt`; UIDAI's published sample
 * token (docs.uidai.gov.in, portal-initiated journey) is `sd-JWT`. Compared case-insensitively, as JOSE does.
 */
export const SD_JWT_TYP = 'vc+sd-jwt';
export const SD_JWT_TYPS = new Set(['vc+sd-jwt', 'dc+sd-jwt', 'sd-jwt']);

/** RFC 9901 names the hash `sha-256` and makes it the default; UIDAI writes `SHA-256` (spec) and `SHA256` (sample). */
export function isSha256SdAlg(v: unknown): boolean {
  return v === undefined || (typeof v === 'string' && /^sha-?256$/i.test(v));
}
export const KB_JWT_TYP = 'kb+jwt';
const RESERVED = new Set(['_sd', '_sd_alg', '...', 'iss', 'iat', 'exp', 'nbf', 'cnf', 'vct', 'status', 'sub', 'id', 'issuer']);

export interface Disclosure {
  encoded: string;
  salt: string;
  name: string;
  value: unknown;
  digest: string;
}

export async function createDisclosure(name: string, value: unknown, salt: string = randomId(16)): Promise<Disclosure> {
  const encoded = b64u.encode(JSON.stringify([salt, name, value]));
  return { encoded, salt, name, value, digest: await sha256b64u(encoded) };
}

export async function decodeDisclosure(encoded: string): Promise<Disclosure> {
  let arr: unknown;
  try {
    arr = JSON.parse(b64u.decodeText(encoded));
  } catch {
    throw new ProtocolError('sdjwt.disclosure_malformed', 'Disclosure is not base64url JSON');
  }
  if (!Array.isArray(arr) || arr.length !== 3 || typeof arr[0] !== 'string' || typeof arr[1] !== 'string') {
    throw new ProtocolError('sdjwt.disclosure_malformed', 'Disclosure must be [salt, name, value]');
  }
  const [salt, name, value] = arr as [string, string, unknown];
  if (RESERVED.has(name)) throw new ProtocolError('sdjwt.disclosure_reserved_name', `Reserved claim name: ${name}`);
  return { encoded, salt, name, value, digest: await sha256b64u(encoded) };
}

export interface IssueInput {
  key: CryptoKey;
  kid: string;
  /** Always-visible claims: iss, vct, cnf, status, ... (iat/exp are added from `now`/`ttlSeconds`). */
  payload: Record<string, unknown>;
  /** Selectively disclosable claims. */
  sdClaims: Record<string, unknown>;
  now: Date;
  ttlSeconds: number;
  decoys?: number;
}

export async function issueSdJwt(input: IssueInput): Promise<{ token: string; disclosures: Disclosure[] }> {
  for (const k of Object.keys(input.sdClaims)) {
    if (RESERVED.has(k) || k in input.payload) throw new ProtocolError('sdjwt.claim_conflict', `Claim ${k} cannot be selectively disclosable`);
  }
  const disclosures = await Promise.all(Object.entries(input.sdClaims).map(([k, v]) => createDisclosure(k, v)));
  const decoys = await Promise.all(Array.from({ length: input.decoys ?? 3 }, () => sha256b64u(randomId(32))));
  const iat = epochSeconds(input.now);
  const jwt = await signJwt(
    {
      ...input.payload,
      iat,
      exp: iat + input.ttlSeconds,
      _sd: [...disclosures.map((d) => d.digest), ...decoys].sort(),
      _sd_alg: 'sha-256',
    },
    { key: input.key, kid: input.kid, typ: SD_JWT_TYP },
  );
  return { token: joinSdJwt(jwt, disclosures.map((d) => d.encoded)), disclosures };
}

export function joinSdJwt(jwt: string, disclosures: string[], kbJwt?: string): string {
  return `${[jwt, ...disclosures].join('~')}~${kbJwt ?? ''}`;
}

export function splitSdJwt(token: string): { jwt: string; disclosures: string[]; kbJwt: string | null } {
  if (typeof token !== 'string' || !token.includes('~')) throw new ProtocolError('sdjwt.malformed', 'Not an SD-JWT');
  const parts = token.split('~');
  const jwt = parts[0] ?? '';
  const last = parts[parts.length - 1] ?? '';
  // RFC 9901 ends an SD-JWT without key binding with '~'. UIDAI's sample omits it; a final segment without
  // dots cannot be a KB-JWT (a compact JWS), so it is read as the last disclosure.
  const trailingDisclosure = last !== '' && !last.includes('.');
  const disclosures = parts.slice(1, trailingDisclosure ? undefined : -1);
  if (!jwt || disclosures.some((d) => d === '')) throw new ProtocolError('sdjwt.malformed', 'Empty SD-JWT segment');
  return { jwt, disclosures, kbJwt: last === '' || trailingDisclosure ? null : last };
}

/** The exact string the KB-JWT's sd_hash covers: issuer JWT + disclosures, with trailing '~'. */
export function sdHashInput(jwt: string, disclosures: string[]): string {
  return joinSdJwt(jwt, disclosures);
}

/** Names of the claims a stored SD-JWT can disclose (without verifying it). */
export async function disclosableClaims(token: string): Promise<Record<string, unknown>> {
  const { disclosures } = splitSdJwt(token);
  const out: Record<string, unknown> = {};
  for (const d of await Promise.all(disclosures.map(decodeDisclosure))) out[d.name] = d.value;
  return out;
}

/** Keep only the disclosures for `names`; drops any KB-JWT. Used for presentations AND for delegation bundles. */
export async function selectDisclosures(token: string, names: Iterable<string>): Promise<string> {
  const keep = new Set(names);
  const { jwt, disclosures } = splitSdJwt(token);
  const decoded = await Promise.all(disclosures.map(decodeDisclosure));
  const missing = [...keep].filter((n) => !decoded.some((d) => d.name === n));
  if (missing.length) throw new ProtocolError('sdjwt.claims_unavailable', `Cannot disclose: ${missing.join(', ')}`, { missing });
  return joinSdJwt(jwt, decoded.filter((d) => keep.has(d.name)).map((d) => d.encoded));
}

export interface KbInput {
  presentation: string; // jwt~d~...~ (no KB)
  key: CryptoKey;
  aud: string;
  nonce: string;
  now: Date;
  extra?: Record<string, unknown>;
}

export async function addKeyBinding(input: KbInput): Promise<string> {
  const { jwt, disclosures, kbJwt } = splitSdJwt(input.presentation);
  if (kbJwt) throw new ProtocolError('sdjwt.kb_present', 'Presentation already has a KB-JWT');
  const sd_hash = await sha256b64u(sdHashInput(jwt, disclosures));
  const kb = await signJwt(
    { ...(input.extra ?? {}), iat: epochSeconds(input.now), aud: input.aud, nonce: input.nonce, sd_hash },
    { key: input.key, typ: KB_JWT_TYP },
  );
  return joinSdJwt(jwt, disclosures, kb);
}

export interface VerifiedSdJwt {
  issuerJwt: string;
  header: Record<string, unknown>;
  /** Issuer-signed payload (always-visible claims, _sd digests). */
  payload: Record<string, unknown> & { iss: string; vct?: string; cnf?: { jwk?: JWK } };
  /** Disclosed selectively-disclosable claims only. */
  claims: Record<string, unknown>;
  disclosedNames: string[];
  disclosures: string[];
  kbJwt: string | null;
}

export interface VerifySdJwtOptions {
  resolveIssuerJwk: (iss: string, kid: string | undefined) => Promise<JWK>;
  now: Date;
}

export async function verifySdJwt(token: string, opts: VerifySdJwtOptions): Promise<VerifiedSdJwt> {
  const { jwt, disclosures, kbJwt } = splitSdJwt(token);
  const peek = peekJwt(jwt, 'sdjwt');
  const iss = issuerOf(peek.payload);
  const typ = String(peek.header.typ ?? '');
  if (!SD_JWT_TYPS.has(typ.toLowerCase())) throw new ProtocolError('sdjwt.typ_invalid', `Unexpected typ ${typ}`);
  // The key comes only from the trust registry, never from the token, and fixes the algorithm (ES256 or RS256).
  const jwk = await opts.resolveIssuerJwk(iss, peek.header.kid);
  const verified = await verifyJwt(jwt, jwk, { typ, now: opts.now, errorPrefix: 'sdjwt.issuer', rsa: true });
  const header = verified.header;
  const payload: Record<string, unknown> & { iss: string } = { ...verified.payload, iss };
  if (!isSha256SdAlg(payload._sd_alg)) throw new ProtocolError('sdjwt.alg_unsupported', 'Only SHA-256 digests supported');
  const sd = payload._sd;
  if (!Array.isArray(sd) || sd.some((x) => typeof x !== 'string')) throw new ProtocolError('sdjwt.sd_malformed');
  const sdSet = new Set(sd as string[]);
  const seen = new Set<string>();
  const claims: Record<string, unknown> = {};
  for (const enc of disclosures) {
    const d = await decodeDisclosure(enc);
    if (!sdSet.has(d.digest)) throw new ProtocolError('sdjwt.disclosure_unreferenced', `Disclosure for ${d.name} not signed by issuer`);
    if (seen.has(d.digest)) throw new ProtocolError('sdjwt.disclosure_duplicate', `Duplicate disclosure for ${d.name}`);
    if (d.name in payload || d.name in claims) throw new ProtocolError('sdjwt.claim_conflict', `Claim ${d.name} disclosed twice`);
    seen.add(d.digest);
    claims[d.name] = d.value;
  }
  return {
    issuerJwt: jwt,
    header: header as Record<string, unknown>,
    payload: payload as VerifiedSdJwt['payload'],
    claims,
    disclosedNames: Object.keys(claims),
    disclosures,
    kbJwt,
  };
}

/** `iss` (SD-JWT VC), or W3C VC v1 `issuer` as in UIDAI's sample token. Both present must agree. */
function issuerOf(payload: Record<string, unknown>): string {
  const { iss, issuer } = payload;
  if (iss !== undefined && typeof iss !== 'string') throw new ProtocolError('sdjwt.iss_missing', 'Issuer is not a string');
  if (issuer !== undefined && typeof issuer !== 'string') {
    if (iss === undefined) throw new ProtocolError('sdjwt.iss_missing', 'Issuer is not a string');
  } else if (iss !== undefined && issuer !== undefined && iss !== issuer) {
    throw new ProtocolError('sdjwt.iss_conflict', 'iss and issuer name different issuers');
  }
  const out = (iss ?? issuer) as string | undefined;
  if (!out) throw new ProtocolError('sdjwt.iss_missing', 'Issuer missing');
  return out;
}

export interface KbVerifyOptions {
  aud: string;
  nonce: string;
  now: Date;
  maxAgeSeconds?: number;
}

export async function verifyKeyBinding(
  verified: Pick<VerifiedSdJwt, 'issuerJwt' | 'disclosures' | 'kbJwt'>,
  holderJwk: JWK,
  opts: KbVerifyOptions,
): Promise<Record<string, unknown>> {
  if (!verified.kbJwt) throw new ProtocolError('kb.missing', 'Presentation is not bound to a holder key');
  const { payload } = await verifyJwt(verified.kbJwt, holderJwk, { typ: KB_JWT_TYP, now: opts.now, errorPrefix: 'kb' });
  if (payload.aud !== opts.aud) throw new ProtocolError('kb.aud_mismatch', 'Presentation was made for a different verifier');
  if (payload.nonce !== opts.nonce) throw new ProtocolError('kb.nonce_mismatch', 'Presentation nonce does not match this request');
  const iat = typeof payload.iat === 'number' ? payload.iat : NaN;
  const age = epochSeconds(opts.now) - iat;
  if (!Number.isFinite(iat) || age > (opts.maxAgeSeconds ?? 300) || age < -60) {
    throw new ProtocolError('kb.stale', 'Presentation is too old or from the future');
  }
  const expected = await sha256b64u(sdHashInput(verified.issuerJwt, verified.disclosures));
  if (payload.sd_hash !== expected) throw new ProtocolError('kb.sd_hash_mismatch', 'Disclosures were altered after signing');
  return payload;
}
