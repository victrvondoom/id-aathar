/**
 * Every protocol failure carries a stable machine-readable code so UIs can map it to plain-language
 * messages (EN/HI) and tests can assert on the exact reason a check failed.
 */
export class ProtocolError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message?: string, details?: Record<string, unknown>) {
    super(message ?? code);
    this.name = 'ProtocolError';
    this.code = code;
    this.details = details;
  }
}

export function isProtocolError(e: unknown): e is ProtocolError {
  return e instanceof ProtocolError || (typeof e === 'object' && e !== null && (e as { name?: string }).name === 'ProtocolError');
}

/** Normalise any thrown value (including jose errors) into a ProtocolError with a code. */
export function toProtocolError(e: unknown, fallbackCode: string): ProtocolError {
  if (isProtocolError(e)) return e as ProtocolError;
  const err = e as { code?: string; message?: string } | undefined;
  // jose error codes look like ERR_JWS_SIGNATURE_VERIFICATION_FAILED, ERR_JWT_EXPIRED, ...
  if (err?.code === 'ERR_JWT_EXPIRED') return new ProtocolError(`${fallbackCode}.expired`, err.message);
  if (err?.code === 'ERR_JWT_CLAIM_VALIDATION_FAILED') return new ProtocolError(`${fallbackCode}.claim_invalid`, err.message);
  if (err?.code === 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED') return new ProtocolError(`${fallbackCode}.signature_invalid`, err.message);
  return new ProtocolError(fallbackCode, err?.message ?? String(e));
}
