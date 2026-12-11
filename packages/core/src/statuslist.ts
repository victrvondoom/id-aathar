/**
 * IETF OAuth Token Status List (draft-ietf-oauth-status-list): the issuer publishes one signed, zlib-compressed
 * bitstring; every credential carries `status.status_list = { idx, uri }`. A verifier fetches (or caches) the
 * list and reads one bit. The issuer never learns which credential was checked (herd privacy), and an offline
 * verifier can keep using a cached list until it expires: then it must fail closed.
 */
import type { JWK } from 'jose';
import { compress, decompress } from './compress';
import { b64u, epochSeconds } from './encoding';
import { ProtocolError } from './errors';
import { signJwt, verifyJwt } from './jwt';

export const STATUS_LIST_TYP = 'statuslist+jwt';
/** 2^17 slots = 16 KiB of bits; a random index among them gives every credential a large anonymity set. */
export const STATUS_LIST_SIZE = 1 << 17;

export interface StatusRef { status_list: { idx: number; uri: string } }
export interface StatusListPayload { sub: string; iat: number; exp: number; ttl: number; status_list: { bits: 1; lst: string } }

/** Largest status list accepted (8 Mi credentials); the lists this issuer publishes are 16 KiB. */
export const MAX_STATUS_LIST_BYTES = 1 << 20;
export const deflate = (b: Uint8Array) => compress(b, 'deflate');
/** zlib inflate, capped: a hostile list or QR cannot expand past `maxBytes`. */
export const inflate = (b: Uint8Array, maxBytes = MAX_STATUS_LIST_BYTES, errorCode?: string) => decompress(b, 'deflate', maxBytes, errorCode);

export function newStatusBits(size = STATUS_LIST_SIZE) { return new Uint8Array(size / 8); }
/** Bit order per the draft: index 0 is the least significant bit of byte 0. 1 = invalid. */
export function getStatus(bits: Uint8Array, idx: number): number {
  if (!Number.isInteger(idx) || idx < 0 || idx >= bits.length * 8) throw new ProtocolError('status.index_invalid', `Status index ${idx} out of range`);
  return (bits[idx >> 3]! >> (idx & 7)) & 1;
}
export function setStatus(bits: Uint8Array, idx: number, value: 0 | 1) {
  getStatus(bits, idx);
  bits[idx >> 3] = value ? bits[idx >> 3]! | (1 << (idx & 7)) : bits[idx >> 3]! & ~(1 << (idx & 7));
}

export async function signStatusList(args: { key: CryptoKey; kid: string; uri: string; bits: Uint8Array; now: Date; ttlSeconds: number }) {
  const iat = epochSeconds(args.now);
  const payload: StatusListPayload = { sub: args.uri, iat, exp: iat + args.ttlSeconds, ttl: args.ttlSeconds, status_list: { bits: 1, lst: b64u.encode(await deflate(args.bits)) } };
  return signJwt(payload as unknown as Record<string, unknown>, { key: args.key, kid: args.kid, typ: STATUS_LIST_TYP });
}

export interface VerifiedStatusList { uri: string; bits: Uint8Array; iat: number; exp: number }

/** Verify signature, subject and freshness. An expired list throws `status.list_stale` (fail closed). */
export async function verifyStatusList(token: string, issuerJwk: JWK, uri: string, now: Date): Promise<VerifiedStatusList> {
  let payload: StatusListPayload;
  try {
    payload = (await verifyJwt<StatusListPayload & Record<string, unknown>>(token, issuerJwk, { typ: STATUS_LIST_TYP, now, clockTolerance: 0, errorPrefix: 'status.list' })).payload;
  } catch (e) {
    if ((e as { code?: string }).code === 'status.list.expired' || /exp/.test(String((e as Error).message))) {
      throw new ProtocolError('status.list_stale', 'The cached revocation list has expired. Sync once before accepting credentials.');
    }
    throw e;
  }
  if (payload.sub !== uri) throw new ProtocolError('status.list_subject', 'Status list is for a different URI');
  if (payload.status_list?.bits !== 1) throw new ProtocolError('status.list_bits', 'Only 1-bit status lists are supported');
  if (typeof payload.status_list.lst !== 'string') throw new ProtocolError('status.list_malformed', 'Status list has no bitstring');
  let bits: Uint8Array;
  try { bits = await inflate(b64u.decode(payload.status_list.lst), MAX_STATUS_LIST_BYTES, 'status.list_too_large'); }
  catch (e) { throw (e as ProtocolError).code === 'status.list_too_large' ? e : new ProtocolError('status.list_malformed', 'Status list does not decompress'); }
  return { uri, bits, iat: payload.iat, exp: payload.exp };
}

/** `VerifyEnv.credentialActive` backed by verified lists. Unknown list URIs fail closed. */
export function statusListChecker(lists: VerifiedStatusList[]) {
  return async (ref: unknown) => {
    const s = (ref as Partial<StatusRef>)?.status_list;
    if (!s || typeof s.uri !== 'string') throw new ProtocolError('status.ref_invalid', 'Credential has no status_list reference');
    const list = lists.find((l) => l.uri === s.uri);
    if (!list) throw new ProtocolError('status.list_missing', 'No status list cached for this issuer; sync first');
    return getStatus(list.bits, s.idx) === 0;
  };
}
