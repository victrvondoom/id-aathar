/**
 * Verify a portable receipt using only the caller's trusted registry snapshot, then validate the
 * fields consumers render and, optionally, bind it to a locally recorded service activity.
 *
 * This is historical signature verification. A suspended OVSE's still-listed key can authenticate
 * an old receipt; that does not authorize a new request or establish when the verifier was trusted.
 * The registry has no key-validity history. A rotated/removed key needs an independently trusted
 * historical snapshot; never recover a verification key from the receipt header or a remote URL.
 */
import { epochSeconds, sha256b64u } from './encoding';
import { isProtocolError, ProtocolError } from './errors';
import { peekJwt } from './jwt';
import type { RequestPurpose } from './oid4vp';
import { verifyReceipt, type ConsentReceipt } from './receipt';
import type { RegistrySnapshot } from './registry-types';

export interface ReceiptExpectation {
  verifierId?: string;
  service?: RequestPurpose['service'];
  presentationDigest?: string;
  receiptJti?: string;
  /** SHA-256 of the exact compact JWT, encoded with sha256b64u. */
  receiptSha256?: string;
}

const MAX_RECEIPT_BYTES = 64 * 1024; // Compact JWT characters are ASCII, so length equals bytes.
const SHA256 = /^[A-Za-z0-9_-]{43}$/;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, max: number, min = 1): value is string =>
  typeof value === 'string' && value.length >= min && value.length <= max;
const strings = (value: unknown, maxItems: number, maxLength: number): value is string[] =>
  Array.isArray(value) && value.length <= maxItems && value.every((item) => text(item, maxLength));
const optional = (value: Record<string, unknown>, key: string, check: (value: unknown) => boolean) =>
  !Object.hasOwn(value, key) || check(value[key]);
const serviceShape = (value: unknown): value is NonNullable<RequestPurpose['service']> => record(value)
  && text(value.id, 160) && text(value.policy_version, 80)
  && typeof value.policy_digest === 'string' && SHA256.test(value.policy_digest);

function shapeError(): never {
  throw new ProtocolError('receipt.shape_invalid', 'The signed receipt has unsupported or malformed fields');
}

/** Bound extension fields as well as rendered fields, without recursive traversal of imported JSON. */
function boundedJson(value: unknown): boolean {
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  let visited = 0;
  while (pending.length) {
    const item = pending.pop()!;
    if (++visited > 4096 || item.depth > 12) return false;
    if (item.value === null || typeof item.value === 'boolean') continue;
    if (typeof item.value === 'number') { if (!Number.isFinite(item.value)) return false; continue; }
    if (typeof item.value === 'string') { if (item.value.length > 8192) return false; continue; }
    if (!record(item.value) && !Array.isArray(item.value)) return false;
    const values = Object.values(item.value);
    if (values.length > 128) return false;
    for (const child of values) pending.push({ value: child, depth: item.depth + 1 });
  }
  return true;
}

function dateOnly(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validateReceiptShape(value: unknown, now: Date): asserts value is ConsentReceipt {
  if (!record(value) || !boundedJson(value)
    || !text(value.jti, 256) || !text(value.iss, 512) || !text(value.verifier_name, 512)
    || !Number.isSafeInteger(value.iat) || (value.iat as number) < 0 || (value.iat as number) > epochSeconds(now) + 60
    || !text(value.principal_ref, 512) || !text(value.presentation_digest, 256)
    || !text(value.legal_basis, 2048) || !text(value.grievance, 1024)) shapeError();

  const purpose = value.purpose;
  if (!record(purpose) || !text(purpose.code, 160) || !text(purpose.text_en, 2048, 0) || !text(purpose.text_hi, 2048, 0)
    || !optional(purpose, 'service', serviceShape)
    || !optional(purpose, 'presence_required', (x) => typeof x === 'boolean')
    || !optional(purpose, 'min_assurance', (x) => x === 'substantial' || x === 'high')) shapeError();

  if (!Array.isArray(value.data) || value.data.length > 16 || !value.data.every((item) =>
    record(item) && text(item.vct, 512) && strings(item.claims, 64, 160))) shapeError();

  const actor = value.actor;
  if (!record(actor) || (actor.kind !== 'self' && actor.kind !== 'delegate')
    || !optional(actor, 'chain', (x) => strings(x, 16, 512))
    || !optional(actor, 'delegates', (x) => Array.isArray(x) && x.length <= 16 && x.every((d) =>
      record(d) && text(d.name, 512) && text(d.kind, 80)))) shapeError();

  const retention = value.retention;
  if (!record(retention) || !Number.isSafeInteger(retention.days) || (retention.days as number) < 0
    || (retention.days as number) > 36500 || !dateOnly(retention.delete_by)) shapeError();

  if (!optional(value, 'outcome', (outcome) => record(outcome) && Object.keys(outcome).length <= 32
    && Object.entries(outcome).every(([key, v]) => text(key, 160) && text(v, 2048, 0)))) shapeError();

  // New service receipts repeat the binding in outcome for activity views. Reject contradictions
  // while retaining compatibility with older receipts that have no service metadata in outcome.
  if (purpose.service && record(value.outcome)) {
    const service = purpose.service as NonNullable<RequestPurpose['service']>;
    const binding = { service_id: service.id, policy_version: service.policy_version, policy_digest: service.policy_digest };
    for (const [key, expected] of Object.entries(binding)) {
      if (Object.hasOwn(value.outcome, key) && value.outcome[key] !== expected) shapeError();
    }
  }
}

function validateExpected(expected: unknown): asserts expected is ReceiptExpectation | undefined {
  if (expected === undefined) return;
  if (!record(expected) || Object.keys(expected).some((key) =>
    !['verifierId', 'service', 'presentationDigest', 'receiptJti', 'receiptSha256'].includes(key))
    || (expected.verifierId !== undefined && !text(expected.verifierId, 512))
    || (expected.service !== undefined && !serviceShape(expected.service))
    || (expected.presentationDigest !== undefined && !text(expected.presentationDigest, 256))
    || (expected.receiptJti !== undefined && !text(expected.receiptJti, 256))
    || (expected.receiptSha256 !== undefined && !(typeof expected.receiptSha256 === 'string' && SHA256.test(expected.receiptSha256)))) {
    throw new ProtocolError('receipt.context_invalid', 'The expected receipt context is malformed');
  }
}

export async function verifyRegisteredReceipt(
  jwt: string,
  registry: RegistrySnapshot,
  now: Date,
  expected?: ReceiptExpectation,
): Promise<ConsentReceipt> {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new ProtocolError('receipt.context_invalid', 'A valid verification time is required');
  }
  validateExpected(expected);
  if (typeof jwt !== 'string' || jwt.length > MAX_RECEIPT_BYTES || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(jwt)) {
    throw new ProtocolError('receipt.malformed', 'Expected a compact signed receipt of at most 64 KiB');
  }
  let issuer: unknown;
  try { issuer = peekJwt(jwt, 'receipt').payload.iss; }
  catch { throw new ProtocolError('receipt.malformed', 'The receipt is not a valid compact JWT'); }
  if (!text(issuer, 512)) shapeError();

  if (!record(registry) || !Array.isArray(registry.ovses) || registry.ovses.length > 10_000
    || !registry.ovses.every((entry) => record(entry) && text(entry.id, 512))) {
    throw new ProtocolError('receipt.registry_invalid', 'The trusted verifier registry is malformed');
  }
  const entries = registry.ovses.filter((entry) => entry.id === issuer);
  if (!entries.length) throw new ProtocolError('receipt.issuer_unknown', 'The receipt issuer is not in the trusted registry');
  if (entries.length !== 1) throw new ProtocolError('receipt.registry_invalid', 'The trusted registry contains an ambiguous verifier identity');

  let receipt: ConsentReceipt;
  try { receipt = await verifyReceipt(jwt, entries[0]!.jwk, now); }
  catch (error) {
    const code = isProtocolError(error) && error.code.startsWith('key.') ? 'receipt.key_invalid'
      : isProtocolError(error) && error.code.startsWith('receipt.') ? error.code : 'receipt.invalid';
    throw new ProtocolError(code, 'Receipt signature or token validation failed');
  }
  validateReceiptShape(receipt, now);

  if (expected?.verifierId !== undefined && receipt.iss !== expected.verifierId) {
    throw new ProtocolError('receipt.verifier_mismatch', 'The receipt names a different verifier');
  }
  if (expected?.service !== undefined) {
    const actual = receipt.purpose.service;
    if (!actual || actual.id !== expected.service.id || actual.policy_version !== expected.service.policy_version
      || actual.policy_digest !== expected.service.policy_digest) {
      throw new ProtocolError('receipt.service_mismatch', 'The receipt does not match the reviewed service policy');
    }
  }
  if (expected?.presentationDigest !== undefined && receipt.presentation_digest !== expected.presentationDigest) {
    throw new ProtocolError('receipt.presentation_mismatch', 'The receipt covers a different presentation');
  }
  if (expected?.receiptJti !== undefined && receipt.jti !== expected.receiptJti) {
    throw new ProtocolError('receipt.id_mismatch', 'The receipt identifier does not match the recorded activity');
  }
  if (expected?.receiptSha256 !== undefined && await sha256b64u(jwt) !== expected.receiptSha256) {
    throw new ProtocolError('receipt.hash_mismatch', 'The receipt file does not match the recorded activity');
  }
  return receipt;
}
