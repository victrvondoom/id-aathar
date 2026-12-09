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
