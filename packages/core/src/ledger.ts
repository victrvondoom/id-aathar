/**
 * Holder-side consent ledger: an append-only hash chain. Editing, dropping or reordering any entry
 * breaks every hash after it, so the holder can prove what they did (and did not) consent to.
 */
import { canonicalJson, sha256b64u } from './encoding';

export const LEDGER_GENESIS = 'genesis';

export type LedgerKind =
  | 'credential.received'
  | 'shared'
  | 'share.blocked'
  | 'mandate.granted'
  | 'mandate.received'
  | 'mandate.revoked'
  | 'mandate.used'
  | 'erasure.requested'
  | 'erasure.confirmed';

export interface LedgerEntry {
  seq: number;
  ts: string;
  kind: LedgerKind;
  data: Record<string, unknown>;
  prev: string;
  hash: string;
}

async function entryHash(e: Omit<LedgerEntry, 'hash'>): Promise<string> {
  return sha256b64u(canonicalJson({ seq: e.seq, ts: e.ts, kind: e.kind, data: e.data, prev: e.prev }));
}

export async function appendLedger(entries: LedgerEntry[], kind: LedgerKind, data: Record<string, unknown>, now: Date): Promise<LedgerEntry> {
  const last = entries[entries.length - 1];
  const base = { seq: last ? last.seq + 1 : 0, ts: now.toISOString(), kind, data, prev: last ? last.hash : LEDGER_GENESIS };
  return { ...base, hash: await entryHash(base) };
}

export async function verifyLedger(entries: LedgerEntry[]): Promise<{ ok: true; head: string } | { ok: false; brokenAt: number }> {
  let prev = LEDGER_GENESIS;
  for (const [i, e] of entries.entries()) {
    if (e.seq !== i || e.prev !== prev || (await entryHash(e)) !== e.hash) return { ok: false, brokenAt: i };
    prev = e.hash;
  }
  return { ok: true, head: prev };
}
