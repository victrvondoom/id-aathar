/**
 * Transport helpers: E2E-encrypted one-time drops (key travels in the URL fragment, the relay only
 * ever stores ciphertext), DID-auth tokens for reading an inbox, and OID4VCI proofs of possession.
 */
import type { JWK } from 'jose';
import { b64u, concatBytes, epochSeconds, fromUtf8, randomBytes, randomId, utf8 } from './encoding';
import { ProtocolError } from './errors';
import { didFromJwk, jwkFromDid } from './keys';
import { peekJwt, signJwt, verifyJwt } from './jwt';

export async function sealDrop(plaintext: string): Promise<{ ciphertext: string; key: string }> {
  const raw = randomBytes(32);
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, utf8(plaintext)));
  return { ciphertext: b64u.encode(concatBytes(iv, ct)), key: b64u.encode(raw) };
}

export async function openDrop(ciphertext: string, keyB64: string): Promise<string> {
  try {
    const raw = b64u.decode(keyB64) as Uint8Array<ArrayBuffer>;
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    const bytes = b64u.decode(ciphertext) as Uint8Array<ArrayBuffer>;
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12));
    return fromUtf8(new Uint8Array(pt));
  } catch {
    throw new ProtocolError('drop.decrypt_failed', 'This link is damaged or the key is wrong');
  }
}

export const DIDAUTH_TYP = 'didauth+jwt';
/** Longest accepted sign-in token lifetime, and the clock skew tolerated on its iat. */
export const DIDAUTH_MAX_LIFETIME_S = 300;
export const DIDAUTH_SKEW_S = 60;

export async function createDidAuth(args: { key: CryptoKey; jwk: JWK; aud: string; now: Date }): Promise<string> {
  const iat = epochSeconds(args.now);
  return signJwt({ iss: didFromJwk(args.jwk), aud: args.aud, iat, exp: iat + 300, jti: randomId(8) }, { key: args.key, typ: DIDAUTH_TYP });
}

/** Returns the authenticated DID. */
export async function verifyDidAuth(token: string, aud: string, now: Date): Promise<string> {
  const peek = peekJwt<{ iss: string } & Record<string, unknown>>(token, 'didauth').payload;
  const { payload } = await verifyJwt<{ iss: string; aud: string } & Record<string, unknown>>(token, jwkFromDid(peek.iss), {
    typ: DIDAUTH_TYP,
    now,
    errorPrefix: 'didauth',
  });
  if (payload.aud !== aud) throw new ProtocolError('didauth.aud_mismatch');
  // A sign-in token is a short-lived, single-use proof of key possession. Without exp the server's replay cache
  // could not know how long to remember it; a far-future exp or iat would let one captured token work for days.
  const { iat, exp, jti } = payload as { iat?: unknown; exp?: unknown; jti?: unknown };
  if (typeof iat !== 'number' || typeof exp !== 'number' || !Number.isFinite(iat) || !Number.isFinite(exp)) {
    throw new ProtocolError('didauth.lifetime_invalid', 'Sign-in token must carry iat and exp');
  }
  if (exp - iat > DIDAUTH_MAX_LIFETIME_S || exp <= iat) throw new ProtocolError('didauth.lifetime_invalid', `Sign-in token may live at most ${DIDAUTH_MAX_LIFETIME_S} s`);
  if (iat > epochSeconds(now) + DIDAUTH_SKEW_S) throw new ProtocolError('didauth.iat_future', 'Sign-in token is dated in the future');
  if (typeof jti !== 'string' || jti.length < 8 || jti.length > 128) throw new ProtocolError('didauth.no_jti', 'Sign-in token needs a unique id');
  return payload.iss;
}

export const PROOF_TYP = 'openid4vci-proof+jwt';

export async function createIssuanceProof(args: { key: CryptoKey; jwk: JWK; issuer: string; nonce: string; now: Date }): Promise<string> {
  return signJwt({ aud: args.issuer, iat: epochSeconds(args.now), nonce: args.nonce }, { key: args.key, typ: PROOF_TYP, jwk: args.jwk });
}

/** Verifies the holder's proof of possession; returns the holder public key to bind into `cnf`. */
export async function verifyIssuanceProof(proof: string, issuer: string, nonce: string, now: Date): Promise<JWK> {
  const { header } = peekJwt(proof, 'proof');
  if (!header.jwk) throw new ProtocolError('proof.no_key', 'Proof must carry the holder key');
  const jwk = jwkFromDid(didFromJwk(header.jwk as JWK));
  const { payload } = await verifyJwt(proof, jwk, { typ: PROOF_TYP, now, errorPrefix: 'proof' });
  if (payload.aud !== issuer) throw new ProtocolError('proof.aud_mismatch');
  if (payload.nonce !== nonce) throw new ProtocolError('proof.nonce_mismatch');
  const age = epochSeconds(now) - Number(payload.iat);
  if (!(age <= 300 && age >= -60)) throw new ProtocolError('proof.stale');
  return jwk;
}

export const REVOCATION_TYP = 'mandate-revocation+jwt';
/** Signed by the grantor (or any ancestor) to revoke a mandate; the registry cascades it to descendants. */
export async function createRevocation(args: { key: CryptoKey; jwk: JWK; mandate: string; now: Date }): Promise<string> {
  const iat = epochSeconds(args.now);
  return signJwt({ iss: didFromJwk(args.jwk), mandate: args.mandate, iat, exp: iat + 300, jti: randomId(8) }, { key: args.key, typ: REVOCATION_TYP });
}
