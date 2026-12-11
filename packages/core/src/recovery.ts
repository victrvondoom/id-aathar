/**
 * Social recovery (the Argent / ERC-4337 guardian idea, on Aadhaar rails). While she still has her phone, the
 * holder signs a guardian set with her credential key. If the phone is lost or stolen, a new device asks the
 * issuer to move her Aadhaar VC to a new key; the issuer acts only on M distinct guardian approvals that name
 * that exact recovery and that exact new key. The issuer then flips the old copies' status bits, so the stolen
 * phone's credential, and every permission letter rooted in it, stops working everywhere.
 */
import type { JWK } from 'jose';
import { epochSeconds, randomId } from './encoding';
import { ProtocolError } from './errors';
import { peekJwt, signJwt, verifyJwt } from './jwt';
import { didFromJwk, jwkFromDid } from './keys';

export const GUARDIANS_TYP = 'pratinidhi-guardians+jwt';
export const RECOVERY_APPROVAL_TYP = 'pratinidhi-recovery+jwt';

export interface GuardianSet { iss: string; guardians: string[]; threshold: number; iat: number }

export function validateGuardianSet(s: Pick<GuardianSet, 'guardians' | 'threshold'>) {
  const g = s.guardians;
  if (!Array.isArray(g) || g.length < 2 || g.length > 7 || new Set(g).size !== g.length || !g.every((d) => typeof d === 'string' && d.startsWith('did:jwk:'))) {
    throw new ProtocolError('recovery.guardians_invalid', 'Choose 2 to 7 different guardians');
  }
  if (!Number.isInteger(s.threshold) || s.threshold < 2 || s.threshold > g.length) {
    throw new ProtocolError('recovery.threshold_invalid', 'At least 2 guardians must agree, and no more than you chose');
  }
}

export async function createGuardianSet(args: { key: CryptoKey; jwk: JWK; guardians: string[]; threshold: number; now: Date }) {
  validateGuardianSet(args);
  return signJwt({ iss: didFromJwk(args.jwk), guardians: args.guardians, threshold: args.threshold, iat: epochSeconds(args.now) }, { key: args.key, typ: GUARDIANS_TYP });
}

/** Self-signed by the holder key named in `iss`. The issuer separately checks that key holds an active credential. */
export async function verifyGuardianSet(token: string, now: Date): Promise<GuardianSet> {
  const iss = peekJwt<{ iss: string }>(token, 'recovery').payload.iss;
  if (typeof iss !== 'string' || !iss.startsWith('did:jwk:')) throw new ProtocolError('recovery.guardians_invalid');
  const { payload } = await verifyJwt<GuardianSet & Record<string, unknown>>(token, jwkFromDid(iss), { typ: GUARDIANS_TYP, now, errorPrefix: 'recovery' });
  validateGuardianSet(payload);
  // Sets are ordered by iat. A set dated in the future would outrank every later honest change (a thief with the
  // phone for a minute could pre-date one to 2099 and lock the owner out of ever replacing it).
  if (typeof payload.iat !== 'number' || !Number.isInteger(payload.iat) || payload.iat > epochSeconds(now) + 120) {
    throw new ProtocolError('recovery.guardians_iat_invalid', 'Guardian set is dated in the future');
  }
  return payload;
}

export async function createRecoveryApproval(args: { key: CryptoKey; jwk: JWK; recoveryId: string; newKeyThumbprint: string; holder: string; now: Date }) {
  const iat = epochSeconds(args.now);
  return signJwt(
    { iss: didFromJwk(args.jwk), aud: 'recovery', sub: args.holder, rid: args.recoveryId, new_key: args.newKeyThumbprint, iat, exp: iat + 3600, jti: randomId(8) },
    { key: args.key, typ: RECOVERY_APPROVAL_TYP },
  );
}

/** Count distinct, valid guardian approvals for this recovery and new key. Throws `recovery.insufficient`. */
export async function verifyRecoveryApprovals(args: { set: GuardianSet; approvals: string[]; recoveryId: string; newKeyThumbprint: string; now: Date }): Promise<string[]> {
  const ok = new Set<string>();
  for (const a of args.approvals.slice(0, 10)) {
    let iss: string;
    try { iss = peekJwt<{ iss: string }>(a, 'recovery').payload.iss; } catch { continue; }
    if (!args.set.guardians.includes(iss) || ok.has(iss)) continue;
    try {
      const { payload } = await verifyJwt<{ aud: string; sub: string; rid: string; new_key: string }>(a, jwkFromDid(iss), { typ: RECOVERY_APPROVAL_TYP, now: args.now, errorPrefix: 'recovery' });
      if (payload.aud === 'recovery' && payload.sub === args.set.iss && payload.rid === args.recoveryId && payload.new_key === args.newKeyThumbprint) ok.add(iss);
    } catch { /* an invalid approval simply does not count */ }
  }
  if (ok.size < args.set.threshold) {
    throw new ProtocolError('recovery.insufficient', `Needs ${args.set.threshold} of ${args.set.guardians.length} guardians; has ${ok.size}`);
  }
  return [...ok];
}
