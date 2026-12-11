/**
 * OpenID4VP subset: signed request objects by reference, DCQL queries with claim_sets,
 * direct_post responses, and presentation building (direct or delegated).
 */
import type { JWK } from 'jose';
import { sensitivityScore } from './catalog';
import { epochSeconds, randomId } from './encoding';
import { ProtocolError } from './errors';
import { peekJwt, signJwt, verifyJwt } from './jwt';
import { addKeyBinding, disclosableClaims, selectDisclosures, splitSdJwt } from './sdjwt';
import { decodeMandate } from './mandate';

export const REQUEST_TYP = 'oauth-authz-req+jwt';

export interface DcqlClaim {
  id: string;
  path: [string];
}

export interface DcqlCredentialQuery {
  id: string;
  format: 'dc+sd-jwt';
  meta: { vct_values: string[] };
  claims: DcqlClaim[];
  /** Alternative claim combinations (claim ids), in the verifier's order of preference. */
  claim_sets?: string[][];
}

export interface DcqlQuery {
  credentials: DcqlCredentialQuery[];
}

export interface RequestPurpose {
  code: string;
  text_en: string;
  text_hi: string;
  /** Versioned demo service policy, covered by the verifier's signed request object. */
  service?: { id: string; policy_version: string; policy_digest: string };
  /** Raksha: the principal must personally sign (proof of life), even when a delegate presents. */
  presence_required?: boolean;
  /** Minimum identity assurance of the Aadhaar VC (how strongly the holder was checked at issuance). */
  min_assurance?: Assurance;
}
export type Assurance = 'substantial' | 'high';
export const ASSURANCE_RANK: Record<string, number> = { substantial: 1, high: 2 };
export function meetsAssurance(have: unknown, need: Assurance | undefined): boolean {
  return !need || (ASSURANCE_RANK[String(have)] ?? 0) >= ASSURANCE_RANK[need]!;
}

export interface RequestObject {
  iss: string;
  aud: string;
  client_id: string;
  response_type: 'vp_token';
  response_mode: 'direct_post';
  response_uri: string;
  nonce: string;
  state: string;
  dcql_query: DcqlQuery;
  purpose: RequestPurpose;
  client_metadata: { client_name: string; category?: string[]; state?: string };
  iat: number;
  exp: number;
}

export function claimsQuery(id: string, vct: string, claimSets: string[][]): DcqlCredentialQuery {
  const all = [...new Set(claimSets.flat())];
  return {
    id,
    format: 'dc+sd-jwt',
    meta: { vct_values: [vct] },
    claims: all.map((c) => ({ id: c, path: [c] })),
    ...(claimSets.length > 1 ? { claim_sets: claimSets } : {}),
  };
}

export async function createRequestObject(args: {
  key: CryptoKey;
  kid?: string;
  /** Unregistered/self-asserted verifiers embed their key so wallets can at least check integrity. */
  embedJwk?: JWK;
  clientId: string;
  clientName: string;
  category?: string[];
  state?: string;
  responseUri: string;
  dcql: DcqlQuery;
  purpose: RequestPurpose;
  now: Date;
  ttlSeconds?: number;
  /** Caller-chosen nonce and OAuth state (the Aadhaar App profile uses UUIDs); random by default. */
  requestNonce?: string;
  requestState?: string;
}): Promise<{ jwt: string; request: RequestObject }> {
  const iat = epochSeconds(args.now);
  const request: RequestObject = {
    iss: args.clientId,
    aud: 'https://self-issued.me/v2',
    client_id: args.clientId,
    response_type: 'vp_token',
    response_mode: 'direct_post',
    response_uri: args.responseUri,
    nonce: args.requestNonce ?? randomId(16),
    state: args.requestState ?? randomId(12),
    dcql_query: args.dcql,
    purpose: args.purpose,
    client_metadata: { client_name: args.clientName, category: args.category, state: args.state },
    iat,
    exp: iat + (args.ttlSeconds ?? 600),
  };
  const jwt = await signJwt(request as unknown as Record<string, unknown>, {
    key: args.key,
    typ: REQUEST_TYP,
    kid: args.kid,
    jwk: args.embedJwk,
  });
  return { jwt, request };
}

export type RequestTrust = 'registered' | 'self-signed' | 'invalid';

/**
 * Parse a request object and establish how far it can be trusted. A registered verifier's key comes
 * from the trust registry; anything else is at best "self-signed" (integrity only, no identity).
 */
export async function inspectRequestObject(
  jwt: string,
  resolveRegisteredJwk: (clientId: string) => Promise<JWK | null>,
  now: Date,
): Promise<{ request: RequestObject; trust: RequestTrust; error?: string }> {
  const { payload, header } = peekJwt<RequestObject & Record<string, unknown>>(jwt, 'request');
  if (typeof payload.client_id !== 'string' || !payload.dcql_query) throw new ProtocolError('request.malformed');
  const registered = await resolveRegisteredJwk(payload.client_id);
  try {
    if (registered) {
      await verifyJwt(jwt, registered, { typ: REQUEST_TYP, now, errorPrefix: 'request' });
      return { request: payload, trust: 'registered' };
    }
    if (header.jwk) {
      await verifyJwt(jwt, header.jwk as JWK, { typ: REQUEST_TYP, now, errorPrefix: 'request' });
      return { request: payload, trust: 'self-signed' };
    }
    return { request: payload, trust: 'invalid', error: 'request.unsigned' };
  } catch (e) {
    return { request: payload, trust: 'invalid', error: (e as { code?: string }).code ?? 'request.invalid' };
  }
}

/** A credential the wallet (or delegate) holds, as seen by the matcher. */
export interface HeldCredential {
  id: string;
  vct: string;
  sdJwt: string;
}

export interface ClaimSetOption {
  index: number;
  claims: string[];
  satisfiable: boolean;
  score: number;
}

export interface QueryMatch {
  queryId: string;
  vct: string;
  credentialId: string | null;
  options: ClaimSetOption[];
  /** Verifier's first satisfiable option. */
  preferred: ClaimSetOption | null;
  /** Least revealing satisfiable option (what Kavach shares). */
  minimal: ClaimSetOption | null;
}

export async function matchDcql(query: DcqlQuery, held: HeldCredential[]): Promise<QueryMatch[]> {
  const out: QueryMatch[] = [];
  for (const q of query.credentials) {
    const vct = q.meta.vct_values[0] ?? '';
    const sets = q.claim_sets ?? [q.claims.map((c) => c.id)];
    const byId = new Map(q.claims.map((c) => [c.id, c.path[0]]));
    const cred = held.find((h) => q.meta.vct_values.includes(h.vct)) ?? null;
    const available = cred ? Object.keys(await disclosableClaims(cred.sdJwt)) : [];
    const options = sets.map((ids, index) => {
      const claims = ids.map((id) => byId.get(id) ?? id);
      return { index, claims, satisfiable: !!cred && claims.every((c) => available.includes(c)), score: sensitivityScore(vct, claims) };
    });
    const satisfiable = options.filter((o) => o.satisfiable);
    out.push({
      queryId: q.id,
      vct,
      credentialId: cred?.id ?? null,
      options,
      preferred: satisfiable[0] ?? null,
      minimal: [...satisfiable].sort((a, b) => a.score - b.score || a.index - b.index)[0] ?? null,
    });
  }
  return out;
}

export interface PresentArgs {
  request: Pick<RequestObject, 'client_id' | 'nonce'>;
  /** queryId → { credential, claims to disclose } */
  selections: Array<{ queryId: string; sdJwt: string; claims: string[] }>;
  key: CryptoKey;
  now: Date;
  /** Present on someone's behalf: the mandate chain root → this delegate. */
  chain?: string[];
  /** Raksha: co-signer approvals and the principal's presence proof, carried in the KB-JWT. */
  approvals?: string[];
  presence?: string;
}

export type VpToken = Record<string, string[]>;

export async function buildVpToken(args: PresentArgs): Promise<VpToken> {
  const vp: VpToken = {};
  for (const s of args.selections) {
    const presentation = await selectDisclosures(s.sdJwt, s.claims);
    const withKb = await addKeyBinding({
      presentation,
      key: args.key,
      aud: args.request.client_id,
      nonce: args.request.nonce,
      now: args.now,
      extra: args.chain || args.presence
        ? { pratinidhi: { ...(args.chain ? { chain: args.chain } : {}), ...(args.approvals?.length ? { approvals: args.approvals } : {}), ...(args.presence ? { presence: args.presence } : {}) } }
        : undefined,
    });
    vp[s.queryId] = [withKb];
  }
  return vp;
}

/** Lightweight description of a vp_token for logs/UI without verifying it. */
export function describeVpToken(vp: VpToken): { queries: string[]; delegated: boolean; chainJtis: string[] } {
  const queries = Object.keys(vp);
  let chainJtis: string[] = [];
  for (const arr of Object.values(vp)) {
    const kb = splitSdJwt(arr[0] ?? '').kbJwt;
    if (!kb) continue;
    const p = peekJwt<{ pratinidhi?: { chain?: string[] } } & Record<string, unknown>>(kb, 'kb').payload;
    if (p.pratinidhi?.chain) chainJtis = p.pratinidhi.chain.map((m) => decodeMandate(m).jti);
  }
  return { queries, delegated: chainJtis.length > 0, chainJtis };
}
