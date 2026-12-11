import { decodeJwt, decodeProtectedHeader, jwtVerify, SignJWT, type JWK, type JWTHeaderParameters, type JWTPayload, type ProtectedHeaderParameters } from 'jose';
import { ProtocolError, toProtocolError } from './errors';
import { ALG, importPublicJwk, importRsaPublicJwk, RSA_ALG } from './keys';

export interface SignOptions {
  key: CryptoKey;
  typ: string;
  kid?: string;
  /** Embed the public key in the header (used for OID4VCI proofs and self-signed requests). */
  jwk?: JWK;
  /** RS256 only for UIDAI interoperability (see keys.ts); everything else is ES256. */
  alg?: typeof ALG | typeof RSA_ALG;
}

export async function signJwt(payload: Record<string, unknown>, opts: SignOptions): Promise<string> {
  const header: JWTHeaderParameters = { alg: opts.alg ?? ALG, typ: opts.typ };
  if (opts.kid) header.kid = opts.kid;
  if (opts.jwk) header.jwk = opts.jwk;
  return new SignJWT(payload as JWTPayload).setProtectedHeader(header).sign(opts.key);
}

export interface VerifyOptions {
  typ: string;
  now: Date;
  /** Seconds of clock skew tolerated for exp/nbf. */
  clockTolerance?: number;
  errorPrefix: string;
  /**
   * Also accept an RSA key (then RS256). The algorithm always follows the pinned key's type, never the token
   * header, so a token cannot choose a weaker or different algorithm than the key it is checked against.
   */
  rsa?: boolean;
}

export async function verifyJwt<T extends Record<string, unknown> = Record<string, unknown>>(
  token: string,
  publicJwk: JWK,
  opts: VerifyOptions,
): Promise<{ payload: T; header: ProtectedHeaderParameters }> {
  let key: CryptoKey;
  const alg = opts.rsa && publicJwk?.kty === 'RSA' ? RSA_ALG : ALG;
  try {
    key = alg === RSA_ALG ? await importRsaPublicJwk(publicJwk) : await importPublicJwk(publicJwk);
  } catch (e) {
    throw toProtocolError(e, `${opts.errorPrefix}.key_invalid`);
  }
  try {
    const { payload, protectedHeader } = await jwtVerify(token, key, {
      typ: opts.typ,
      algorithms: [alg],
      currentDate: opts.now,
      clockTolerance: opts.clockTolerance ?? 60,
    });
    return { payload: payload as unknown as T, header: protectedHeader };
  } catch (e) {
    const err = e as { code?: string };
    if (err?.code === 'ERR_JWT_CLAIM_VALIDATION_FAILED' && String((e as Error).message).includes('typ')) {
      throw new ProtocolError(`${opts.errorPrefix}.typ_invalid`, (e as Error).message);
    }
    throw toProtocolError(e, opts.errorPrefix);
  }
}

export function peekJwt<T extends Record<string, unknown> = Record<string, unknown>>(
  token: string,
  errorPrefix: string,
): { payload: T; header: ProtectedHeaderParameters } {
  try {
    return { payload: decodeJwt(token) as unknown as T, header: decodeProtectedHeader(token) as ProtectedHeaderParameters };
  } catch (e) {
    throw toProtocolError(e, `${errorPrefix}.malformed`);
  }
}
