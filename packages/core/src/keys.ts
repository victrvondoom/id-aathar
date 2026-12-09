import { calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, type JWK } from 'jose';
import { b64u } from './encoding';
import { ProtocolError } from './errors';

export type { JWK };

/** A P-256 signing key. The private key is a CryptoKey and is non-extractable on devices. */
export interface SigningKey {
  privateKey: CryptoKey;
  publicJwk: JWK;
  /** RFC 7638 thumbprint of the public key. */
  kid: string;
}

export const ALG = 'ES256' as const;

/** Keep only the public members of a P-256 JWK, in thumbprint order. Rejects anything else. */
export function normalizePublicJwk(jwk: JWK): JWK {
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
    throw new ProtocolError('key.unsupported', 'Only EC P-256 public keys are supported');
  }
  return { crv: 'P-256', kty: 'EC', x: jwk.x, y: jwk.y };
}

export async function thumbprint(jwk: JWK): Promise<string> {
  return calculateJwkThumbprint(normalizePublicJwk(jwk), 'sha256');
}

export async function sameKey(a: JWK, b: JWK): Promise<boolean> {
  return (await thumbprint(a)) === (await thumbprint(b));
}

/**
 * Generate an ES256 key. Wallet keys use extractable=false so the private key can never leave the
 * device's WebCrypto store; server keys are extractable so they can be persisted.
 */
export async function generateSigningKey(extractable = false): Promise<SigningKey & { publicKey: CryptoKey }> {
  const { privateKey, publicKey } = await generateKeyPair(ALG, { extractable });
  const publicJwk = normalizePublicJwk(await exportJWK(publicKey));
  return { privateKey, publicKey, publicJwk, kid: await thumbprint(publicJwk) };
}

export async function exportPrivateJwk(key: CryptoKey): Promise<JWK> {
  return exportJWK(key);
}

export async function signingKeyFromPrivateJwk(privateJwk: JWK): Promise<SigningKey> {
  if (!privateJwk.d) throw new ProtocolError('key.not_private', 'JWK has no private component');
  const privateKey = (await importJWK(privateJwk, ALG)) as CryptoKey;
  const publicJwk = normalizePublicJwk(privateJwk);
  return { privateKey, publicJwk, kid: await thumbprint(publicJwk) };
}

export async function importPublicJwk(jwk: JWK): Promise<CryptoKey> {
  return (await importJWK(normalizePublicJwk(jwk), ALG)) as CryptoKey;
}

/** did:jwk — a self-certifying DID that is just the public key. */
export function didFromJwk(jwk: JWK): string {
  return `did:jwk:${b64u.encode(JSON.stringify(normalizePublicJwk(jwk)))}`;
}

export function jwkFromDid(did: string): JWK {
  if (typeof did !== 'string' || !did.startsWith('did:jwk:')) {
    throw new ProtocolError('did.unsupported', `Unsupported DID: ${String(did).slice(0, 32)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(b64u.decodeText(did.slice('did:jwk:'.length)));
  } catch {
    throw new ProtocolError('did.malformed', 'did:jwk payload is not valid base64url JSON');
  }
  if (typeof parsed !== 'object' || parsed === null) throw new ProtocolError('did.malformed');
  if ('d' in parsed) throw new ProtocolError('did.private_key', 'did:jwk must not contain private key material');
  return normalizePublicJwk(parsed as JWK);
}

/** Short, human-checkable fingerprint for UI ("key ending 3F9A-21C0"). */
export async function shortFingerprint(jwk: JWK): Promise<string> {
  const tp = await thumbprint(jwk);
  const raw = Array.from(b64u.decode(tp).slice(0, 4), (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}
