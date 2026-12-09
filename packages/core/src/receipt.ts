/**
 * Consent receipts (DPDP Act 2023 notice items, shaped after ISO/IEC TS 27560 consent records) and
 * erasure requests/confirmations. All are JWS so they are portable evidence.
 */
import type { JWK } from 'jose';
import { epochSeconds, randomId } from './encoding';
import { jwkFromDid } from './keys';
import { peekJwt, signJwt, verifyJwt } from './jwt';
import type { RequestPurpose } from './oid4vp';

export const RECEIPT_TYP = 'consent-receipt+jwt';
export const ERASURE_REQUEST_TYP = 'erasure-request+jwt';
export const ERASURE_CONFIRMATION_TYP = 'erasure-confirmation+jwt';

export interface ConsentReceipt {
  jti: string;
  iss: string;
  iat: number;
  verifier_name: string;
  purpose: RequestPurpose;
  data: Array<{ vct: string; claims: string[] }>;
  actor: { kind: 'self' | 'delegate'; chain?: string[]; delegates?: Array<{ name: string; kind: string }> };
  /** Pairwise reference: the verifier's handle for this holder, not reusable across verifiers. */
  principal_ref: string;
  retention: { days: number; delete_by: string };
  legal_basis: string;
  grievance: string;
  presentation_digest: string;
  outcome?: Record<string, string>;
}

export async function createReceipt(
  data: Omit<ConsentReceipt, 'jti' | 'iat' | 'retention' | 'legal_basis'> & { retentionDays: number },
  key: CryptoKey,
  now: Date,
): Promise<{ jwt: string; receipt: ConsentReceipt }> {
  const { retentionDays, ...rest } = data;
  const receipt: ConsentReceipt = {
    ...rest,
    jti: `urn:pratinidhi:receipt:${randomId(12)}`,
    iat: epochSeconds(now),
    retention: { days: retentionDays, delete_by: new Date(now.getTime() + retentionDays * 86400_000).toISOString().slice(0, 10) },
    legal_basis: 'Consent of the Data Principal — DPDP Act 2023, s.6',
  };
  return { jwt: await signJwt(receipt as unknown as Record<string, unknown>, { key, typ: RECEIPT_TYP }), receipt };
}

export async function verifyReceipt(jwt: string, verifierJwk: JWK, now: Date): Promise<ConsentReceipt> {
  const { payload } = await verifyJwt<ConsentReceipt & Record<string, unknown>>(jwt, verifierJwk, { typ: RECEIPT_TYP, now, errorPrefix: 'receipt' });
  return payload;
}

export function peekReceipt(jwt: string): ConsentReceipt {
  return peekJwt<ConsentReceipt & Record<string, unknown>>(jwt, 'receipt').payload;
}

export async function createErasureRequest(args: { receiptJti: string; verifierId: string; holderDid: string; key: CryptoKey; now: Date }) {
  return signJwt(
    { iss: args.holderDid, aud: args.verifierId, receipt: args.receiptJti, request: 'erase', iat: epochSeconds(args.now), jti: randomId(12) },
    { key: args.key, typ: ERASURE_REQUEST_TYP },
  );
}

export async function verifyErasureRequest(jwt: string, now: Date) {
  const peek = peekJwt<{ iss: string } & Record<string, unknown>>(jwt, 'erasure').payload;
  const { payload } = await verifyJwt<{ iss: string; aud: string; receipt: string } & Record<string, unknown>>(jwt, jwkFromDid(peek.iss), {
    typ: ERASURE_REQUEST_TYP,
    now,
    errorPrefix: 'erasure',
  });
  return payload;
}

export async function createErasureConfirmation(args: { receiptJti: string; verifierId: string; key: CryptoKey; now: Date }) {
  return signJwt(
    { iss: args.verifierId, receipt: args.receiptJti, erased_at: args.now.toISOString(), iat: epochSeconds(args.now) },
    { key: args.key, typ: ERASURE_CONFIRMATION_TYP },
  );
}
