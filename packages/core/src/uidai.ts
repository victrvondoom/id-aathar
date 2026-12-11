/**
 * UIDAI Aadhaar App interoperability: the documented OpenID4VP cross-device flow, as a verifier (OVSE) runs it.
 *
 *   1. The verifier signs a short "QR JWT" (RS256) and shows https://maadhaar.com/openid?value=<n>, where
 *      n = base10(bigint(gzip(ISO-8859-1(jwt) + 0xFF))).
 *   2. The app GETs request_uri with `Authorization: Bearer <QR JWT>` and receives a request object (RS256)
 *      carrying a DIF presentation_definition, call_back, nonce and txn (= the QR JWT's state).
 *   3. After face authentication the app POSTs {txn, token: <Aadhaar SD-JWT>} to call_back with the same Bearer
 *      token; the verifier answers {txn, responseCode, responseMsg}.
 *
 * Sources, read 2026-12-11: docs.uidai.gov.in "OPENID4VP Cross-Device Flow" and "Portal Initiated Credential
 * Exchange Journey". Where the pages leave a detail open (the GET response envelope, the width of `sc`), the
 * choice made here is named in docs/aadhaar-app-interop.md and must be confirmed in UIDAI's test environment.
 */
import type { JWK } from 'jose';
import { compress, decompress } from './compress';
import { b64u, epochSeconds, toHex } from './encoding';
import { ProtocolError } from './errors';
import { peekJwt, signJwt, verifyJwt } from './jwt';
import { RSA_ALG } from './keys';
import { VCT } from './catalog';
import { claimsQuery, type RequestObject, type RequestPurpose } from './oid4vp';

export const UIDAI_QR_BASE = 'https://maadhaar.com/openid?value=';
export const UIDAI_DESCRIPTOR_ID = 'aadhaar_credential';
export const UIDAI_SCOPE = 'openid vp_token';
/** typ of the QR JWT (the Bearer credential) and of the request object. Distinct, so one can never stand in for the other. */
export const UIDAI_QR_TYP = 'JWT';
export const UIDAI_REQUEST_TYP = 'oauth-authz-req+jwt';
/** A QR JWT is well under 2 KB; anything far larger is not one (and might be a decompression bomb). */
const MAX_QR_JWT_BYTES = 8 * 1024;
const MAX_QR_DIGITS = 12_000;

/** Every claim in UIDAI's Aadhaar SD-JWT specification (PascalCase), in specification order. */
export const UIDAI_CLAIMS = [
  'CredentialIssuingDate', 'EnrolmentDate', 'EnrolmentNumber', 'IsNRI', 'IsResidentForeigner', 'AadhaarType', 'AadhaarExpiresOn',
  'MaskedUID', 'ResidentName', 'LocalResidentName', 'Dob', 'Email', 'MaskedEmail', 'Mobile', 'MaskedMobile', 'Gender', 'ResidentImage',
  'AgeAbove18', 'AgeAbove50', 'AgeAbove60', 'AgeAbove75', 'CareOf', 'LocalCareOf', 'Building', 'LocalBuilding', 'Locality', 'LocalLocality',
  'Street', 'LocalStreet', 'Landmark', 'LocalLandmark', 'Vtc', 'LocalVtc', 'SubDistrict', 'LocalSubDistrict', 'District', 'LocalDistrict',
  'State', 'LocalState', 'PoName', 'LocalPoName', 'Pincode', 'Address', 'RegionalAddress',
] as const;
const CANONICAL = new Map(UIDAI_CLAIMS.map((c) => [c.toLowerCase(), c as string]));
/** Claims UIDAI does not document as strings; their presentation_definition field carries no string filter. */
const NOT_STRING = new Set(['AgeAbove18', 'AgeAbove50', 'AgeAbove60', 'AgeAbove75', 'IsNRI', 'IsResidentForeigner']);

/**
 * Bit positions of the `sc` scope bitmap (1-based), from the portal-initiated journey's claim table. Claims the
 * table does not list (MaskedUID, RegionalAddress, ...) have no bit; presentation_definition still names them.
 */
const SC_BITS: Record<string, number> = {
  CredentialIssuingDate: 1, EnrolmentDate: 2, EnrolmentNumber: 3, IsNRI: 4, ResidentImage: 5, ResidentName: 6, LocalResidentName: 7,
  AgeAbove18: 8, AgeAbove50: 9, AgeAbove60: 10, AgeAbove75: 11, Dob: 12, Gender: 13, CareOf: 14, LocalCareOf: 15, Building: 16,
  LocalBuilding: 17, Locality: 18, LocalLocality: 19, Street: 20, LocalStreet: 21, Landmark: 22, LocalLandmark: 23, Vtc: 24, LocalVtc: 25,
  SubDistrict: 26, LocalSubDistrict: 27, District: 28, LocalDistrict: 29, State: 30, LocalState: 31, PoName: 32, LocalPoName: 33,
  Pincode: 34, Address: 35, RegionalAddress: 36, Mobile: 37, MaskedMobile: 38, Email: 39, MaskedEmail: 40,
};

// ------------------------------------------------------------------------------------------------ QR value

export async function encodeUidaiQrValue(jwt: string): Promise<string> {
  const bytes = new Uint8Array(jwt.length + 1);
  for (let i = 0; i < jwt.length; i++) {
    const c = jwt.charCodeAt(i);
    if (c > 0xfe) throw new ProtocolError('uidai.qr_charset', 'A QR JWT must be ISO-8859-1 text');
    bytes[i] = c;
  }
  bytes[jwt.length] = 0xff; // UIDAI's end-of-data delimiter
  return BigInt('0x' + toHex(await compress(bytes, 'gzip'))).toString(10);
}

export async function decodeUidaiQrValue(value: string): Promise<string> {
  if (typeof value !== 'string' || !/^\d{20,12000}$/.test(value) || value.length > MAX_QR_DIGITS) {
    throw new ProtocolError('uidai.qr_format', 'Not an Aadhaar App request (expected a long number)');
  }
  let hex = BigInt(value).toString(16);
  if (hex.length % 2) hex = '0' + hex;
  const packed = Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16));
  let raw: Uint8Array;
  try { raw = await decompress(packed, 'gzip', MAX_QR_JWT_BYTES + 1, 'uidai.qr_too_large'); }
  catch (e) { throw e instanceof ProtocolError ? e : new ProtocolError('uidai.qr_format', 'The number does not decode to compressed data'); }
  if (raw[raw.length - 1] !== 0xff) throw new ProtocolError('uidai.qr_format', 'Missing end-of-data delimiter');
  const jwt = Array.from(raw.subarray(0, -1), (c) => String.fromCharCode(c)).join('');
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(jwt)) throw new ProtocolError('uidai.qr_format', 'The QR does not carry a signed JWT');
  return jwt;
}

export function uidaiDeepLink(value: string): string {
  return UIDAI_QR_BASE + value;
}

/** Accepts the full https://maadhaar.com/openid?value=… link or the bare number (what a portal QR may hold). */
export function parseUidaiDeepLink(input: string): string {
  const text = String(input ?? '').trim();
  if (/^\d+$/.test(text)) return text;
  let u: URL;
  try { u = new URL(text); } catch { throw new ProtocolError('uidai.qr_format', 'Not an Aadhaar App link'); }
  if (u.protocol !== 'https:' || u.hostname !== 'maadhaar.com' || u.pathname !== '/openid') throw new ProtocolError('uidai.qr_format', 'Not an Aadhaar App link');
  const values = u.searchParams.getAll('value');
  if (values.length !== 1 || !/^\d+$/.test(values[0]!)) throw new ProtocolError('uidai.qr_format', 'The link carries no request value');
  return values[0]!;
}

export function isUidaiLink(input: string): boolean {
  try { parseUidaiDeepLink(input); return !/^\d+$/.test(String(input).trim()) || String(input).trim().length >= 200; } catch { return false; }
}

// ------------------------------------------------------------------------------------------------ presentation_definition

export interface PdField { path: string[]; filter?: { type: string; minLength?: number } }
export interface PresentationDefinition {
  input_descriptors: Array<{ id: string; constraints: { fields: PdField[] } }>;
}

export function presentationDefinitionFor(claims: string[]): PresentationDefinition {
  const names = canonicalClaims(claims);
  return {
    input_descriptors: [{
      id: UIDAI_DESCRIPTOR_ID,
      constraints: {
        fields: names.map((c) => ({ path: [`$.credentialSubject.${c}`], ...(NOT_STRING.has(c) ? {} : { filter: { type: 'string', minLength: 1 } }) })),
      },
    }],
  };
}

/**
 * The claims a presentation_definition asks for. Strict: one `aadhaar_credential` descriptor, plain paths to
 * known Aadhaar claims only ($.credentialSubject.Name as cross-device uses, or $.name as same-device uses).
 */
export function claimsFromPresentationDefinition(pd: unknown): string[] {
  const d = (pd as PresentationDefinition | undefined)?.input_descriptors;
  if (!Array.isArray(d) || d.length !== 1 || d[0]?.id !== UIDAI_DESCRIPTOR_ID || !Array.isArray(d[0].constraints?.fields)) {
    throw new ProtocolError('uidai.pd_unsupported', `Expected one "${UIDAI_DESCRIPTOR_ID}" input descriptor`);
  }
  const fields = d[0].constraints.fields;
  if (fields.length === 0 || fields.length > UIDAI_CLAIMS.length) throw new ProtocolError('uidai.pd_unsupported', 'Bad number of fields');
  const out: string[] = [];
  for (const f of fields) {
    if (!Array.isArray(f?.path) || f.path.length < 1 || f.path.length > 4) throw new ProtocolError('uidai.pd_unsupported', 'Field without a path');
    const names = new Set(f.path.map((p) => {
      const m = typeof p === 'string' ? /^\$\.(?:credentialSubject\.)?([A-Za-z0-9]{2,40})$/.exec(p) : null;
      const name = m ? CANONICAL.get(m[1]!.toLowerCase()) : undefined;
      if (!name) throw new ProtocolError('uidai.pd_unsupported', `Unsupported path ${String(p).slice(0, 60)}`);
      return name;
    }));
    if (names.size !== 1) throw new ProtocolError('uidai.pd_unsupported', 'One field names different claims');
    const name = [...names][0]!;
    if (out.includes(name)) throw new ProtocolError('uidai.pd_unsupported', `${name} requested twice`);
    out.push(name);
  }
  return out;
}

function canonicalClaims(claims: string[]): string[] {
  if (!Array.isArray(claims) || claims.length === 0) throw new ProtocolError('uidai.claims_invalid', 'Ask for at least one claim');
  const out = claims.map((c) => {
    const name = CANONICAL.get(String(c).toLowerCase());
    if (!name) throw new ProtocolError('uidai.claims_invalid', `${String(c).slice(0, 40)} is not an Aadhaar claim`);
    return name;
  });
  if (new Set(out).size !== out.length) throw new ProtocolError('uidai.claims_invalid', 'Duplicate claim');
  return out;
}

/** `sc`: '1' at each requested claim's documented bit position, as a 64-character string. */
export function uidaiScopeBitmap(claims: string[]): string {
  const bits = Array.from({ length: 64 }, () => '0');
  for (const c of canonicalClaims(claims)) { const pos = SC_BITS[c]; if (pos) bits[pos - 1] = '1'; }
  return bits.join('');
}

// ------------------------------------------------------------------------------------------------ JWTs

export interface UidaiQrClaims {
  client_id: string;
  response_type: 'vp_token';
  scope: string;
  redirect_uri: string;
  request_uri: string;
  nonce: string;
  state: string;
  iat: number;
  exp: number;
}

export interface UidaiRequestObject {
  iss: string;
  aud: string;
  client_id: string;
  ac: string;
  sc: string;
  response_type: 'vp_token';
  scope: string;
  call_back: string;
  nonce: string;
  txn: string;
  iat: number;
  exp: number;
  presentation_definition: PresentationDefinition;
  /** Pratinidhi extensions, ignored by the Aadhaar App: who is asking and why, so a wallet can explain it. */
  client_metadata?: { client_name: string };
  purpose?: Omit<RequestPurpose, 'service'>;
}

export async function createUidaiQr(args: {
  key: CryptoKey; kid: string; clientId: string; endpoint: string; nonce: string; state: string; now: Date; ttlSeconds?: number;
}): Promise<{ jwt: string; claims: UidaiQrClaims; value: string; link: string }> {
  const iat = epochSeconds(args.now);
  const claims: UidaiQrClaims = {
    client_id: args.clientId, response_type: 'vp_token', scope: UIDAI_SCOPE,
    // UIDAI's prose says the app GETs request_uri; its example puts the GET on redirect_uri and the callback on
    // request_uri. One endpoint serves GET (request object) and POST (callback), so both readings work.
    redirect_uri: args.endpoint, request_uri: args.endpoint,
    nonce: args.nonce, state: args.state, iat, exp: iat + (args.ttlSeconds ?? 300),
  };
  const jwt = await signJwt(claims as unknown as Record<string, unknown>, { key: args.key, kid: args.kid, typ: UIDAI_QR_TYP, alg: RSA_ALG });
  const value = await encodeUidaiQrValue(jwt);
  return { jwt, claims, value, link: uidaiDeepLink(value) };
}

/** Check a QR JWT (as the verifier's Bearer credential, or as a wallet reading a scanned QR). */
export async function verifyUidaiQrJwt(jwt: string, resolveJwk: (clientId: string) => Promise<JWK | null>, now: Date): Promise<UidaiQrClaims> {
  const { payload } = peekJwt<Partial<UidaiQrClaims> & Record<string, unknown>>(jwt, 'uidai.qr');
  if (typeof payload.client_id !== 'string') throw new ProtocolError('uidai.qr_invalid', 'QR JWT has no client_id');
  const jwk = await resolveJwk(payload.client_id);
  if (!jwk) throw new ProtocolError('uidai.client_unknown', 'This verifier is not registered for the Aadhaar App profile');
  const { payload: p } = await verifyJwt<UidaiQrClaims & Record<string, unknown>>(jwt, jwk, { typ: UIDAI_QR_TYP, now, errorPrefix: 'uidai.qr', rsa: true });
  if (p.response_type !== 'vp_token' || typeof p.nonce !== 'string' || typeof p.state !== 'string' || typeof p.exp !== 'number'
    || typeof p.request_uri !== 'string' || !p.nonce || !p.state) {
    throw new ProtocolError('uidai.qr_invalid', 'QR JWT is missing required claims');
  }
  return p;
}

export async function createUidaiRequestObject(args: {
  key: CryptoKey; kid: string; qr: UidaiQrClaims; ac: string; claims: string[]; callBack: string; now: Date; ttlSeconds?: number;
  clientName?: string; purpose?: UidaiRequestObject['purpose'];
}): Promise<{ jwt: string; request: UidaiRequestObject }> {
  const iat = epochSeconds(args.now);
  const request: UidaiRequestObject = {
    iss: args.qr.client_id, aud: 'https://uidai.gov.in/', client_id: args.qr.client_id, ac: args.ac, sc: uidaiScopeBitmap(args.claims),
    response_type: 'vp_token', scope: UIDAI_SCOPE, call_back: args.callBack, nonce: args.qr.nonce, txn: args.qr.state,
    iat, exp: Math.min(args.qr.exp, iat + (args.ttlSeconds ?? 600)), presentation_definition: presentationDefinitionFor(args.claims),
    ...(args.clientName ? { client_metadata: { client_name: args.clientName } } : {}), ...(args.purpose ? { purpose: args.purpose } : {}),
  };
  const jwt = await signJwt(request as unknown as Record<string, unknown>, { key: args.key, kid: args.kid, typ: UIDAI_REQUEST_TYP, alg: RSA_ALG });
  return { jwt, request };
}

/** Wallet side: the request object must be signed by the same registered key as the QR, and match its nonce and txn. */
export async function verifyUidaiRequestObject(jwt: string, jwk: JWK, qr: UidaiQrClaims, now: Date): Promise<{ request: UidaiRequestObject; claims: string[] }> {
  const { payload } = await verifyJwt<UidaiRequestObject & Record<string, unknown>>(jwt, jwk, { typ: UIDAI_REQUEST_TYP, now, errorPrefix: 'uidai.request', rsa: true });
  if (payload.client_id !== qr.client_id || payload.nonce !== qr.nonce || payload.txn !== qr.state || typeof payload.call_back !== 'string') {
    throw new ProtocolError('uidai.request_mismatch', 'The request does not belong to the scanned QR');
  }
  return { request: payload, claims: claimsFromPresentationDefinition(payload.presentation_definition) };
}

/**
 * The callback's `token` is the SD-JWT. The intent journey sends it base64-encoded; accept either, but only when
 * decoding yields an SD-JWT (a JWS followed by '~').
 */
export function normalizeUidaiToken(token: string): string {
  if (typeof token !== 'string' || token.length === 0) throw new ProtocolError('uidai.token_invalid', 'token is missing');
  if (token.includes('~')) return token;
  let decoded = '';
  try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(b64u.decode(token.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''))); }
  catch { throw new ProtocolError('uidai.token_invalid', 'token is neither an SD-JWT nor base64 of one'); }
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+~/.test(decoded)) throw new ProtocolError('uidai.token_invalid', 'token is neither an SD-JWT nor base64 of one');
  return decoded;
}

/** UIDAI's documented error codes, for callback answers. 200 is the documented success value. */
export function uidaiResponseCode(errorCode: string | undefined): string {
  if (!errorCode) return '200';
  if (errorCode === 'session.used') return '102';
  if (errorCode === 'session.expired' || errorCode.endsWith('.expired')) return '161';
  if (errorCode === 'vp.claims_unrequested' || errorCode.startsWith('scope.') || errorCode === 'purpose.not_registered') return '802';
  return '801';
}

/** India Standard Time: UIDAI writes local timestamps without an offset. */
const IST_OFFSET = '+05:30';
const ISSUING_DATE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * When UIDAI signed this credential: `iat` if the token has one, else the disclosed `CredentialIssuingDate`
 * (UIDAI's sample has only the latter, e.g. "2025-03-19T19:03:31"). A timestamp without an offset is read as IST;
 * if it were really UTC, the token would look 5½ hours older and be refused, so a wrong guess can only fail closed.
 */
export function uidaiIssuedAt(payload: Record<string, unknown>, claims: Record<string, unknown>): Date | null {
  if (typeof payload.iat === 'number' && Number.isFinite(payload.iat)) return new Date(payload.iat * 1000);
  const m = typeof claims.CredentialIssuingDate === 'string' ? ISSUING_DATE.exec(claims.CredentialIssuingDate) : null;
  if (!m) return null;
  const d = new Date(`${m[1]}${m[2] ?? ''}${m[3] ?? IST_OFFSET}`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * The internal OpenID4VP view of a verified UIDAI request object, so Kavach can assess it and the wallet can answer it
 * like any other request. The answer still goes to `call_back` as {txn, token}; `state` carries the txn.
 */
export function requestObjectFromUidai(ro: UidaiRequestObject, claims: string[]): RequestObject {
  return {
    iss: ro.iss, aud: ro.aud, client_id: ro.client_id, response_type: 'vp_token', response_mode: 'direct_post', response_uri: ro.call_back,
    nonce: ro.nonce, state: ro.txn, dcql_query: { credentials: [claimsQuery(UIDAI_DESCRIPTOR_ID, VCT.AADHAAR, [claims])] },
    // No stated purpose is not a purpose the verifier registered, so Kavach blocks it.
    purpose: ro.purpose ?? { code: 'unstated', text_en: 'Purpose not stated', text_hi: 'उद्देश्य नहीं बताया' },
    client_metadata: { client_name: ro.client_metadata?.client_name ?? ro.client_id }, iat: ro.iat, exp: ro.exp,
  };
}
