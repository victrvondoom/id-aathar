import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as C from '@pratinidhi/core';

const NAMES = ['uidai', 'nha', 'registry', 'agent', 'scam', 'hospital', 'bank', 'nhaOvse', 'pension', 'fps', 'board'] as const;
export interface ServerKeys {
  uidai: C.SigningKey; nha: C.SigningKey; registry: C.SigningKey; agent: C.SigningKey; scam: C.SigningKey;
  ovse: { hospital: C.SigningKey; bank: C.SigningKey; nha: C.SigningKey; pension: C.SigningKey; fps: C.SigningKey; board: C.SigningKey };
}

/** Service keys persist in dataDir/keys.json (gitignored) so issued credentials survive restarts. */
export async function loadKeys(dataDir: string): Promise<ServerKeys> {
  const file = join(dataDir, 'keys.json');
  let stored: Record<string, C.JWK> = {};
  try { stored = JSON.parse(await readFile(file, 'utf8')); } catch { /* first run */ }
  const out: Record<string, C.SigningKey> = {};
  let dirty = false;
  for (const n of NAMES) {
    if (!stored[n]) { const k = await C.generateSigningKey(true); stored[n] = await C.exportPrivateJwk(k.privateKey); dirty = true; }
    out[n] = await C.signingKeyFromPrivateJwk(stored[n]!);
  }
  if (dirty) { await mkdir(dataDir, { recursive: true }); await writeFile(file, JSON.stringify(stored), { mode: 0o600 }); }
  return { uidai: out.uidai!, nha: out.nha!, registry: out.registry!, agent: out.agent!, scam: out.scam!, ovse: { hospital: out.hospital!, bank: out.bank!, nha: out.nhaOvse!, pension: out.pension!, fps: out.fps!, board: out.board! } };
}

/**
 * RS256 keys for the UIDAI Aadhaar App profile, one per OVSE, made on first use (RSA generation is slow and most
 * runs never need them) and kept in dataDir/uidai-rsa.json. `known` lists the public keys made so far.
 */
export async function loadUidaiRsaKeys(dataDir: string) {
  const file = join(dataDir, 'uidai-rsa.json');
  let stored: Record<string, C.JWK> = {};
  try { stored = JSON.parse(await readFile(file, 'utf8')); } catch { /* first run */ }
  const ready = new Map<string, C.RsaSigningKey>();
  for (const [id, jwk] of Object.entries(stored)) ready.set(id, await C.rsaSigningKeyFromPrivateJwk(jwk));
  const pending = new Map<string, Promise<C.RsaSigningKey>>();
  let writes = Promise.resolve();
  return {
    known: (id: string) => ready.get(id),
    get(id: string): Promise<C.RsaSigningKey> {
      const have = ready.get(id);
      if (have) return Promise.resolve(have);
      let p = pending.get(id);
      if (!p) {
        p = (async () => {
          const k = await C.generateRsaSigningKey();
          stored[id] = k.privateJwk;
          const snapshot = JSON.stringify(stored);
          writes = writes.then(async () => { await mkdir(dataDir, { recursive: true }); await writeFile(file, snapshot, { mode: 0o600 }); });
          await writes;
          ready.set(id, k);
          return k;
        })().finally(() => pending.delete(id));
        pending.set(id, p);
      }
      return p;
    },
  };
}

/** UIDAI's Aadhaar VC signing keys (UIDAI_VC_JWKS: a JWKS file). P-256 or RSA ≥ 2048; anything else is refused at startup. */
export async function loadUidaiVcJwks(path?: string): Promise<C.JWK[]> {
  if (!path) return [];
  const jwks = JSON.parse(await readFile(path, 'utf8')) as { keys?: C.JWK[] };
  if (!Array.isArray(jwks.keys) || jwks.keys.length === 0) throw new Error('UIDAI_VC_JWKS must be a JWKS file with at least one key');
  return Promise.all(jwks.keys.map(async (k) => {
    const pub = k.kty === 'RSA' ? C.normalizeRsaPublicJwk(k) : C.normalizePublicJwk(k);
    return { ...pub, kid: typeof k.kid === 'string' ? k.kid : await C.anyThumbprint(pub) };
  }));
}
