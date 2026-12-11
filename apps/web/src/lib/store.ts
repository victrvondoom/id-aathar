import * as C from '@pratinidhi/core';

/** `pairwise` copies have their own key and are shown to one verifier each (unlinkable). */
export interface StoredCredential { id: string; vct: string; sdJwt: string; receivedAt: string; pairwise?: boolean; key?: C.SigningKey }
export interface GivenMandate { jwt: string; payload: C.MandatePayload; toName: string; parentJti?: string }
export interface HeldMandate { bundle: C.MandateBundle; jti: string; receivedAt: string }
export interface Wallet {
  profile: string;
  name: string;
  key: C.SigningKey; // privateKey is a non-extractable CryptoKey: it never leaves this browser
  did: string;
  credentials: StoredCredential[];
  given: GivenMandate[];
  held: HeldMandate[];
  receipts: string[];
  ledger: C.LedgerEntry[];
  /** `${vct}|${client_id}` → pairwise credential id */
  pairwiseMap?: Record<string, string>;
  /** Social recovery: who can move this Aadhaar to a new phone, and a recovery in progress on this (new) phone. */
  guardians?: { dids: string[]; threshold: number; at: string };
  recovery?: { id: string; startedAt: string };
}

const DB = 'pratinidhi-wallet';
function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('wallets', { keyPath: 'profile' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((res, rej) => {
    const transaction = d.transaction('wallets', mode), r = fn(transaction.objectStore('wallets'));
    let result: T;
    r.onsuccess = () => { result = r.result; };
    transaction.oncomplete = () => { d.close(); res(result); };
    transaction.onabort = transaction.onerror = () => { d.close(); rej(transaction.error ?? r.error); };
  });
}

export async function loadWallet(profile: string, name: string): Promise<Wallet> {
  const existing = await tx<Wallet | undefined>('readonly', (s) => s.get(profile));
  if (existing) return existing;
  const k = await C.generateSigningKey(false);
  const w: Wallet = {
    profile, name, key: { privateKey: k.privateKey, publicJwk: k.publicJwk, kid: k.kid }, did: C.didFromJwk(k.publicJwk),
    credentials: [], given: [], held: [], receipts: [], ledger: [],
  };
  await saveWallet(w);
  return w;
}
/** Read evidence without creating a new wallet or changing the selected resident. */
export async function getStoredWallet(profile: string): Promise<Wallet | undefined> {
  return tx<Wallet | undefined>('readonly', (s) => s.get(profile));
}
export async function saveWallet(w: Wallet) {
  await tx('readwrite', (s) => s.put(w));
  // Public contact card only (DID + name) so the demo's family profiles can find each other, like a scanned QR.
  try { localStorage.setItem(`contact:${w.profile}`, JSON.stringify({ name: w.name, did: w.did })); } catch { /* auxiliary contact card only */ }
}
export async function resetWallet(profile: string) {
  const { clearActivities } = await import('./activity');
  await clearActivities(profile);
  await tx('readwrite', (s) => s.delete(profile));
  localStorage.removeItem(`contact:${profile}`);
}
export function contact(profile: string): { name: string; did: string } | null {
  const v = localStorage.getItem(`contact:${profile}`);
  return v ? JSON.parse(v) : null;
}
export async function log(w: Wallet, kind: C.LedgerKind, data: Record<string, unknown>) {
  w.ledger = [...w.ledger, await C.appendLedger(w.ledger, kind, data, new Date())];
}
