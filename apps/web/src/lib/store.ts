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
  /** Expected request context, indexed by the exact receipt hash; retained with the receipt. */
  receiptExpectations?: Record<string, C.ReceiptExpectation>;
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
    try {
      const transaction = d.transaction('wallets', mode), r = fn(transaction.objectStore('wallets'));
      let result: T;
      r.onsuccess = () => { result = r.result; };
      // A successful request can still be rolled back. Only a committed transaction is success.
      transaction.oncomplete = () => { d.close(); res(result); };
      transaction.onabort = transaction.onerror = () => { d.close(); rej(transaction.error ?? new Error('Wallet storage transaction did not commit')); };
    } catch (e) { d.close(); rej(e); }
  });
}

/** The generation check and write share a transaction, so a reset cannot slip between them. */
async function persistWallet(w: Wallet, mode: 'create-if-absent' | 'update-existing'): Promise<{ wallet: Wallet; wrote: boolean }> {
  const d = await db();
  return new Promise((resolve, reject) => {
    let transaction: IDBTransaction | undefined;
    let failure: unknown;
    let result: { wallet: Wallet; wrote: boolean } | undefined;
    try {
      transaction = d.transaction('wallets', 'readwrite');
      const active = transaction;
      const store = active.objectStore('wallets');
      active.oncomplete = () => {
        d.close();
        if (result) resolve(result);
        else reject(new Error('Wallet storage transaction did not commit a result'));
      };
      active.onabort = () => { d.close(); reject(failure ?? active.error ?? new Error('Wallet storage transaction did not commit')); };
      active.onerror = () => { failure ??= active.error; };
      const read = store.get(w.profile);
      read.onsuccess = () => {
        try {
          const current = read.result as Wallet | undefined;
          if (mode === 'create-if-absent' && current) {
            result = { wallet: current, wrote: false };
            return;
          }
          if (mode === 'update-existing' && (!current || current.did !== w.did)) {
            failure = new Error('This wallet was removed or replaced. Open the current wallet before saving.');
            active.abort();
            return;
          }
          store.put(w);
          result = { wallet: w, wrote: true };
        } catch (e) { failure = e; active.abort(); }
      };
    } catch (e) {
      failure = e;
      try { transaction?.abort(); } catch { /* no active transaction remains */ }
      d.close(); reject(e);
    }
  });
}

function saveContact(w: Wallet) {
  // Public contact card only (DID + name), written only after wallet persistence commits.
  try { localStorage.setItem(`contact:${w.profile}`, JSON.stringify({ name: w.name, did: w.did })); } catch { /* auxiliary contact card only */ }
}

export async function loadWallet(profile: string, name: string): Promise<Wallet> {
  const existing = await tx<Wallet | undefined>('readonly', (s) => s.get(profile));
  if (existing) return existing;
  const k = await C.generateSigningKey(false);
  const w: Wallet = {
    profile, name, key: { privateKey: k.privateKey, publicJwk: k.publicJwk, kid: k.kid }, did: C.didFromJwk(k.publicJwk),
    credentials: [], given: [], held: [], receipts: [], ledger: [],
  };
  const persisted = await persistWallet(w, 'create-if-absent');
  if (persisted.wrote) saveContact(persisted.wallet);
  return persisted.wallet;
}
/** Read evidence without creating a new wallet or changing the selected resident. */
export async function getStoredWallet(profile: string): Promise<Wallet | undefined> {
  return tx<Wallet | undefined>('readonly', (s) => s.get(profile));
}
export async function saveWallet(w: Wallet) {
  const persisted = await persistWallet(w, 'update-existing');
  saveContact(persisted.wallet);
}
export interface WalletResetResult {
  walletDeleted: true;
  cleanupIssues: Array<{ area: 'activity' | 'contact' | 'navigation'; message: string }>;
}

/** Delete the wallet first. Auxiliary history and browser hints cannot block key deletion. */
export async function resetWallet(profile: string): Promise<WalletResetResult> {
  await tx('readwrite', (s) => s.delete(profile));
  const result: WalletResetResult = { walletDeleted: true, cleanupIssues: [] };
  const failed = (area: WalletResetResult['cleanupIssues'][number]['area'], e: unknown) => {
    result.cleanupIssues.push({ area, message: e instanceof Error ? e.message : String(e) });
  };
  try {
    const { clearActivities } = await import('./activity');
    await clearActivities(profile);
  } catch (e) { failed('activity', e); }
  try { localStorage.removeItem(`contact:${profile}`); } catch (e) { failed('contact', e); }
  try { localStorage.removeItem(`handled:${profile}`); } catch (e) { failed('navigation', e); }
  // The activity store removes these hints on a best-effort basis. Check them independently so
  // a browser-storage failure is visible even when the activity transaction itself committed.
  try {
    const key = 'pratinidhi.seva.last';
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const all: unknown = JSON.parse(raw);
      if (!all || typeof all !== 'object' || Array.isArray(all)) throw new Error('Saved service navigation could not be read');
      const entries = all as Record<string, { profile?: string }>;
      let changed = false;
      for (const [key, value] of Object.entries(entries)) {
        if (value?.profile === profile) { delete entries[key]; changed = true; }
      }
      if (changed) localStorage.setItem(key, JSON.stringify(entries));
    }
  } catch (e) { failed('navigation', e); }
  try {
    const key = 'pratinidhi.seva.detour';
    const raw = localStorage.getItem(key);
    if (raw !== null && (JSON.parse(raw) as { profile?: string } | null)?.profile === profile) localStorage.removeItem(key);
  } catch (e) { failed('navigation', e); }
  try { sessionStorage.removeItem(`pratinidhi.return.${profile}`); } catch (e) { failed('navigation', e); }
  return result;
}
export function contact(profile: string): { name: string; did: string } | null {
  const v = localStorage.getItem(`contact:${profile}`);
  return v ? JSON.parse(v) : null;
}
export async function log(w: Wallet, kind: C.LedgerKind, data: Record<string, unknown>) {
  w.ledger = [...w.ledger, await C.appendLedger(w.ledger, kind, data, new Date())];
}
