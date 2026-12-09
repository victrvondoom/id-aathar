/**
 * Raksha (रक्षा): protections for the people most exposed to Aadhaar misuse.
 *
 * 1. Co-sign (Safe-style M-of-N): a mandate can require approvals from a set of family members
 *    before each use, so one relative alone cannot act (elder financial abuse).
 * 2. Presence (proof of life): a verifier can demand a fresh signature from the *principal's* own
 *    holder key. A nominee can carry the paperwork but cannot stand in for a living person.
 * 3. Incapacity switch (dormant mandate / social recovery): a mandate that only activates when a
 *    registered medical board attests incapacity or the principal stops checking in.
 * 4. Pairwise copies: see `issuePairwiseCopies` on the issuer and `pickPairwiseCopy` in wallets.
 *    Every verifier sees a different credential, key, id and salts, so colluding verifiers can't link them.
 */
import type { JWK } from 'jose';
import { epochSeconds, randomId } from './encoding';
import { ProtocolError } from './errors';
import { didFromJwk, jwkFromDid } from './keys';
import { peekJwt, signJwt, verifyJwt } from './jwt';

export const APPROVAL_TYP = 'pratinidhi-approval+jwt';
export const PRESENCE_TYP = 'pratinidhi-presence+jwt';
export const INCAPACITY_TYP = 'pratinidhi-incapacity+jwt';
/** Presence proofs older than this are refused: life certificates must be fresh. */
export const PRESENCE_MAX_AGE_S = 600;

export interface CosignRule {
  threshold: number;
  /** DIDs of people whose approval counts. The presenting delegate counts if listed. */
  signers: string[];
}
export interface ActivationRule {
  kind: 'incapacity';
  /** OVSE categories allowed to attest incapacity (e.g. a district medical board). */
  attester_categories: string[];
  /** Also activate if the principal has not checked in for this many days. */
  inactivity_days?: number;
}

export function validateCosign(r: CosignRule | undefined) {
  if (r === undefined) return;
  if (!r || !Array.isArray(r.signers) || !r.signers.every((s) => typeof s === 'string' && s.startsWith('did:jwk:'))) {
    throw new ProtocolError('mandate.cosign_invalid', 'Co-signers must be did:jwk identifiers');
  }
  if (new Set(r.signers).size !== r.signers.length) throw new ProtocolError('mandate.cosign_invalid', 'Duplicate co-signer');
  if (!Number.isInteger(r.threshold) || r.threshold < 2 || r.threshold > r.signers.length) {
    throw new ProtocolError('mandate.cosign_invalid', 'Threshold must be 2..number of co-signers');
  }
}
export function validateActivation(r: ActivationRule | undefined) {
  if (r === undefined) return;
  if (!r || r.kind !== 'incapacity' || !Array.isArray(r.attester_categories) || !r.attester_categories.length) {
    throw new ProtocolError('mandate.activation_invalid', 'Activation needs attester categories');
  }
  if (r.inactivity_days !== undefined && (!Number.isInteger(r.inactivity_days) || r.inactivity_days < 7 || r.inactivity_days > 365)) {
    throw new ProtocolError('mandate.activation_invalid', 'inactivity_days must be 7..365');
  }
}

/** A co-signer approves one specific use: this verifier, this request nonce, this mandate. */
export async function createApproval(args: { key: CryptoKey; jwk: JWK; mandate: string; clientId: string; nonce: string; purpose: string; now: Date }) {
  const iat = epochSeconds(args.now);
  return signJwt(
    { iss: didFromJwk(args.jwk), aud: args.clientId, nonce: args.nonce, mandate: args.mandate, purpose: args.purpose, iat, exp: iat + 900, jti: randomId(8) },
    { key: args.key, typ: APPROVAL_TYP },
  );
}

/** Count distinct valid approvals from the rule's signers. Throws `cosign.insufficient` if under threshold. */
export async function verifyApprovals(args: {
  rule: CosignRule; approvals: string[]; mandate: string; clientId: string; nonce: string; purpose: string; presenterDid: string; now: Date;
}): Promise<string[]> {
  const ok = new Set<string>();
  if (args.rule.signers.includes(args.presenterDid)) ok.add(args.presenterDid); // the KB-JWT already proves the presenter
  for (const a of args.approvals.slice(0, 10)) {
    let iss: string;
    try { iss = peekJwt<{ iss: string }>(a, 'approval').payload.iss; } catch { continue; }
    if (!args.rule.signers.includes(iss) || ok.has(iss)) continue;
    try {
      const { payload } = await verifyJwt<{ aud: string; nonce: string; mandate: string; purpose: string }>(a, jwkFromDid(iss), { typ: APPROVAL_TYP, now: args.now, errorPrefix: 'approval' });
      if (payload.aud === args.clientId && payload.nonce === args.nonce && payload.mandate === args.mandate && payload.purpose === args.purpose) ok.add(iss);
    } catch { /* invalid approvals simply don't count */ }
  }
  if (ok.size < args.rule.threshold) {
    throw new ProtocolError('cosign.insufficient', `Needs ${args.rule.threshold} of ${args.rule.signers.length} family approvals; has ${ok.size}`);
  }
  return [...ok];
}

/** Signed by the principal's holder key on their own device, after (simulated) face liveness. */
export async function createPresence(args: { key: CryptoKey; clientId: string; nonce: string; now: Date; liveness?: 'face' }) {
  const iat = epochSeconds(args.now);
  return signJwt({ aud: args.clientId, nonce: args.nonce, iat, liveness: args.liveness ?? 'face', jti: randomId(8) }, { key: args.key, typ: PRESENCE_TYP });
}

export async function verifyPresence(token: string, holderJwk: JWK, clientId: string, nonce: string, now: Date) {
  const { payload } = await verifyJwt<{ aud: string; nonce: string; iat: number; liveness?: string }>(token, holderJwk, { typ: PRESENCE_TYP, now, errorPrefix: 'presence' });
  if (payload.aud !== clientId || payload.nonce !== nonce) throw new ProtocolError('presence.mismatch', 'Proof of presence was made for another request');
  if (typeof payload.iat !== 'number' || epochSeconds(now) - payload.iat > PRESENCE_MAX_AGE_S) throw new ProtocolError('presence.stale', 'Proof of presence is too old');
  if (payload.liveness !== 'face') throw new ProtocolError('presence.no_liveness');
}

/** A registered medical board attests that the principal cannot currently decide for themselves. */
export async function createIncapacityAttestation(args: { key: CryptoKey; attester: string; principalDid: string; mandate: string; basis: string; now: Date }) {
  const iat = epochSeconds(args.now);
  return signJwt({ iss: args.attester, sub: args.principalDid, mandate: args.mandate, basis: args.basis, iat, jti: randomId(8) }, { key: args.key, typ: INCAPACITY_TYP });
}

export async function verifyIncapacityAttestation(token: string, resolveAttesterJwk: (iss: string) => Promise<JWK | null>, now: Date) {
  const iss = peekJwt<{ iss: string }>(token, 'incapacity').payload.iss;
  const jwk = await resolveAttesterJwk(iss);
  if (!jwk) throw new ProtocolError('incapacity.attester_unknown', 'Attester is not a registered medical board');
  const { payload } = await verifyJwt<{ iss: string; sub: string; mandate: string; basis: string }>(token, jwk, { typ: INCAPACITY_TYP, now, errorPrefix: 'incapacity' });
  return payload;
}

/** Wallet side: one credential copy per verifier, reused for that verifier only (stable pseudonym, no cross-linking). */
export function pickPairwiseCopy<T extends { id: string; vct: string; pairwise?: boolean }>(
  creds: T[], assignments: Record<string, string>, clientId: string, vct: string,
): { cred: T | null; assignments: Record<string, string> } {
  const key = `${vct}|${clientId}`;
  const assigned = creds.find((c) => c.id === assignments[key]);
  if (assigned) return { cred: assigned, assignments };
  const used = new Set(Object.values(assignments));
  const fresh = creds.find((c) => c.vct === vct && c.pairwise && !used.has(c.id));
  if (!fresh) return { cred: null, assignments };
  return { cred: fresh, assignments: { ...assignments, [key]: fresh.id } };
}
