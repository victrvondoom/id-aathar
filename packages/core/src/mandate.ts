/**
 * Pratinidhi mandates: signed, scoped, time-boxed, use-limited, revocable delegations rooted in the
 * key that an Aadhaar VC is bound to (`cnf.jwk`).
 *
 * principal key ──signs──▶ mandate₀ (sub = delegate₁) ──delegate₁ signs──▶ mandate₁ (sub = delegate₂) …
 *
 * Redelegation can only narrow the scope (object-capability attenuation, as in UCAN / ERC-7710 caveats).
 */
import { validateActivation, validateCosign, type ActivationRule, type CosignRule } from './raksha';
import type { JWK } from 'jose';
import { VCT } from './catalog';
import { epochSeconds, randomId } from './encoding';
import { ProtocolError } from './errors';
import { didFromJwk, jwkFromDid, sameKey } from './keys';
import { peekJwt, signJwt, verifyJwt } from './jwt';
import { selectDisclosures } from './sdjwt';

export const MANDATE_TYP = 'pratinidhi-mandate+jwt';
export const MAX_CHAIN_LENGTH = 4;

export interface MandateScope {
  /** vct → claim names the delegate may disclose. */
  claims: Record<string, string[]>;
  purposes: string[];
  verifier_categories: string[];
  /** Optional: only verifiers located in these states. Undefined = any. */
  states?: string[];
  /** Optional: only these registered verifier ids. Undefined = any in the categories. */
  verifiers?: string[];
}

export interface MandateCaveats {
  max_uses: number;
  can_redelegate: boolean;
  /** Maximum total chain length that may hang below the principal (1 = no redelegation). */
  max_depth: number;
  /** May an AI agent act under this mandate (directly or via redelegation)? */
  allow_agents: boolean;
  /** Raksha: every use needs M-of-N family approvals. */
  cosign?: CosignRule;
  /** Raksha: dormant until incapacity is attested (or the principal stops checking in). */
  activation?: ActivationRule;
}

export interface MandateDelegate {
  kind: 'human' | 'ai_agent';
  name: string;
  agent_id?: string;
}

export interface MandatePayload {
  iss: string;
  sub: string;
  jti: string;
  iat: number;
  nbf: number;
  exp: number;
  vct: typeof VCT.MANDATE;
  cnf: { jwk: JWK };
  parent: string | null;
  depth: number;
  /** did:jwk of the root principal (the Aadhaar holder). */
  principal: string;
  /** Short label chosen by the delegator, e.g. "Amma's hospital visits". */
  label: string;
  template?: string;
  delegate: MandateDelegate;
  scope: MandateScope;
  caveats: MandateCaveats;
  status: { uri: string };
}

export interface IssueMandateInput {
  delegatorKey: CryptoKey;
  delegatorJwk: JWK;
  delegateJwk: JWK;
  delegate: MandateDelegate;
  scope: MandateScope;
  caveats: MandateCaveats;
  label: string;
  template?: string;
  /** Parent mandate payload when redelegating. */
  parent?: MandatePayload;
  validFrom: Date;
  validUntil: Date;
  statusBaseUri: string;
  now: Date;
}

const sub = (a: string[] | undefined, b: string[] | undefined) => (a ?? []).every((x) => (b ?? []).includes(x));

/** Returns the list of attenuation violations of `child` against `parent` (empty = valid). */
export function attenuationViolations(
  parent: Pick<MandatePayload, 'scope' | 'caveats' | 'exp' | 'nbf'>,
  child: Pick<MandatePayload, 'scope' | 'caveats' | 'exp' | 'nbf'>,
): string[] {
  const v: string[] = [];
  for (const [vct, claims] of Object.entries(child.scope.claims)) {
    const allowed = parent.scope.claims[vct];
    if (!allowed) v.push(`credential:${vct}`);
    else for (const c of claims) if (!allowed.includes(c)) v.push(`claim:${c}`);
  }
  if (!sub(child.scope.purposes, parent.scope.purposes)) v.push('purposes');
  if (!sub(child.scope.verifier_categories, parent.scope.verifier_categories)) v.push('verifier_categories');
  if (parent.scope.states && (!child.scope.states || !sub(child.scope.states, parent.scope.states))) v.push('states');
  if (parent.scope.verifiers && (!child.scope.verifiers || !sub(child.scope.verifiers, parent.scope.verifiers))) v.push('verifiers');
  if (child.exp > parent.exp) v.push('exp');
  if (child.nbf < parent.nbf) v.push('nbf');
  if (child.caveats.max_uses > parent.caveats.max_uses) v.push('max_uses');
  if (child.caveats.max_depth > parent.caveats.max_depth) v.push('max_depth');
  if (child.caveats.allow_agents && !parent.caveats.allow_agents) v.push('allow_agents');
  return v;
}

const isStrings = (v: unknown, max: number, len = 120): v is string[] =>
  Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= len);

/**
 * Structural check of a mandate's scope and caveats. Runs at issuance and again on every link at verification:
 * a delegate can hand-sign a child mandate, so nothing in it may be trusted to have the right types (a string
 * where an array belongs would turn `includes` into a substring test and silently widen the scope).
 */
function validateShape(scope: MandateScope, caveats: MandateCaveats) {
  if (!scope || typeof scope !== 'object' || !caveats || typeof caveats !== 'object') throw new ProtocolError('mandate.scope_invalid', 'Scope and caveats must be objects');
  if (!scope.claims || typeof scope.claims !== 'object' || Array.isArray(scope.claims)) throw new ProtocolError('mandate.scope_invalid', 'scope.claims must map credential types to claim lists');
  const vcts = Object.entries(scope.claims);
  if (vcts.length > 8 || vcts.some(([vct, claims]) => vct.length > 200 || !isStrings(claims, 40, 64))) {
    throw new ProtocolError('mandate.scope_invalid', 'scope.claims must map at most 8 credential types to lists of claim names');
  }
  if (!isStrings(scope.purposes, 20) || !isStrings(scope.verifier_categories, 20)) throw new ProtocolError('mandate.scope_invalid', 'purposes and verifier_categories must be lists of names');
  if (scope.states !== undefined && !isStrings(scope.states, 40, 8)) throw new ProtocolError('mandate.scope_invalid', 'states must be a list of state codes');
  if (scope.verifiers !== undefined && !isStrings(scope.verifiers, 50, 200)) throw new ProtocolError('mandate.scope_invalid', 'verifiers must be a list of verifier ids');
  if (!vcts.some(([, c]) => c.length)) {
    throw new ProtocolError('mandate.scope_empty', 'A mandate must allow at least one claim');
  }
  if (!scope.purposes?.length) throw new ProtocolError('mandate.scope_empty', 'A mandate needs at least one purpose');
  if (!scope.verifier_categories?.length) throw new ProtocolError('mandate.scope_empty', 'A mandate needs at least one verifier category');
  validateCosign(caveats.cosign);
  validateActivation(caveats.activation);
  if (!Number.isInteger(caveats.max_uses) || caveats.max_uses < 1 || caveats.max_uses > 100) {
    throw new ProtocolError('mandate.caveat_invalid', 'max_uses must be 1..100');
  }
  if (!Number.isInteger(caveats.max_depth) || caveats.max_depth < 1 || caveats.max_depth > MAX_CHAIN_LENGTH) {
    throw new ProtocolError('mandate.caveat_invalid', `max_depth must be 1..${MAX_CHAIN_LENGTH}`);
  }
}

export async function issueMandate(input: IssueMandateInput): Promise<{ jwt: string; payload: MandatePayload }> {
  validateShape(input.scope, input.caveats);
  const iss = didFromJwk(input.delegatorJwk);
  const parent = input.parent;
  if (parent && parent.sub !== iss) throw new ProtocolError('mandate.not_delegate', 'Only the delegate of the parent mandate can redelegate it');
  if (parent && !parent.caveats.can_redelegate) throw new ProtocolError('mandate.redelegation_forbidden', 'The parent mandate does not allow redelegation');
  const depth = parent ? parent.depth + 1 : 1;
  const maxDepth = parent ? parent.caveats.max_depth : input.caveats.max_depth;
  if (depth > maxDepth) throw new ProtocolError('mandate.depth_exceeded', 'Redelegation depth exceeded');
  if (input.delegate.kind === 'ai_agent' && !input.caveats.allow_agents) {
    throw new ProtocolError('mandate.agents_forbidden', 'This mandate does not allow AI agents');
  }
  const payload: MandatePayload = {
    iss,
    sub: didFromJwk(input.delegateJwk),
    jti: `urn:pratinidhi:mandate:${randomId(12)}`,
    iat: epochSeconds(input.now),
    nbf: epochSeconds(input.validFrom),
    exp: epochSeconds(input.validUntil),
    vct: VCT.MANDATE,
    cnf: { jwk: jwkFromDid(didFromJwk(input.delegateJwk)) },
    parent: parent?.jti ?? null,
    depth,
    principal: parent?.principal ?? iss,
    label: input.label.slice(0, 80),
    ...(input.template ? { template: input.template } : {}),
    delegate: input.delegate,
    scope: input.scope,
    caveats: { ...input.caveats, can_redelegate: input.caveats.can_redelegate && depth < input.caveats.max_depth },
    status: { uri: '' },
  };
  payload.status.uri = `${input.statusBaseUri.replace(/\/$/, '')}/${encodeURIComponent(payload.jti)}`;
  if (payload.exp <= payload.nbf) throw new ProtocolError('mandate.window_invalid', 'Mandate must end after it starts');
  if (parent) {
    const violations = attenuationViolations(parent, payload);
    if (violations.length) throw new ProtocolError('mandate.attenuation_violated', `Redelegation widens: ${violations.join(', ')}`, { violations });
  }
  const jwt = await signJwt(payload as unknown as Record<string, unknown>, { key: input.delegatorKey, typ: MANDATE_TYP });
  return { jwt, payload };
}

export function decodeMandate(jwt: string): MandatePayload {
  return peekJwt<MandatePayload & Record<string, unknown>>(jwt, 'mandate').payload;
}

export async function verifyMandateJwt(jwt: string, now: Date): Promise<MandatePayload> {
  const peek = decodeMandate(jwt);
  const issuerJwk = jwkFromDid(peek.iss);
  const { payload } = await verifyJwt<MandatePayload & Record<string, unknown>>(jwt, issuerJwk, {
    typ: MANDATE_TYP,
    now,
    clockTolerance: 30,
    errorPrefix: 'mandate',
  });
  if (payload.vct !== VCT.MANDATE) throw new ProtocolError('mandate.vct_invalid');
  // Re-check shape on every link, not only at issuance: a delegate can hand-sign a malformed child.
  validateShape(payload.scope, payload.caveats);
  if (typeof payload.caveats.can_redelegate !== 'boolean' || typeof payload.caveats.allow_agents !== 'boolean') {
    throw new ProtocolError('mandate.caveat_invalid', 'can_redelegate and allow_agents must be booleans');
  }
  if (!Array.isArray(payload.scope.purposes) || !Array.isArray(payload.scope.verifier_categories) || (payload.scope.states && !Array.isArray(payload.scope.states))) {
    throw new ProtocolError('mandate.scope_invalid', 'Scope fields must be arrays');
  }
  if (!Number.isInteger(payload.depth) || payload.depth < 1 || payload.depth > payload.caveats.max_depth) {
    throw new ProtocolError('mandate.depth_exceeded', 'Mandate depth is invalid or exceeds max_depth');
  }
  if (typeof payload.exp !== 'number') throw new ProtocolError('mandate.no_expiry', 'Mandates must expire');
  if (typeof payload.nbf !== 'number' || payload.exp <= payload.nbf) throw new ProtocolError('mandate.window_invalid', 'Mandate must end after it starts');
  const d = payload.delegate as Partial<MandateDelegate> | undefined;
  if (!d || (d.kind !== 'human' && d.kind !== 'ai_agent') || typeof d.name !== 'string' || d.name.length > 80 || (d.agent_id !== undefined && typeof d.agent_id !== 'string')) {
    throw new ProtocolError('mandate.delegate_invalid', 'Delegate must be a human or an AI agent with a name');
  }
  if (typeof payload.label !== 'string' || payload.label.length > 80 || typeof payload.jti !== 'string' || payload.jti.length > 200) {
    throw new ProtocolError('mandate.label_invalid', 'Mandate label or id is malformed');
  }
  if (!(await sameKey(payload.cnf.jwk, jwkFromDid(payload.sub)))) throw new ProtocolError('mandate.cnf_mismatch', 'Delegate key does not match subject');
  return payload;
}

export interface VerifiedChain {
  links: MandatePayload[];
  /** The narrowest (last) link's scope and caveats. */
  scope: MandateScope;
  caveats: MandateCaveats;
  finalDelegateJwk: JWK;
  finalDelegate: MandateDelegate;
  principalDid: string;
}

/**
 * Verify a mandate chain from the principal (whose key is `principalJwk`, i.e. the Aadhaar VC's
 * cnf.jwk) down to the final delegate. Does not check revocation (that needs the status registry).
 */
export async function verifyMandateChain(chain: string[], principalJwk: JWK, now: Date): Promise<VerifiedChain> {
  if (!Array.isArray(chain) || chain.length === 0) throw new ProtocolError('chain.empty');
  if (chain.length > MAX_CHAIN_LENGTH) throw new ProtocolError('chain.too_long');
  const links: MandatePayload[] = [];
  for (const [i, jwt] of chain.entries()) {
    const m = await verifyMandateJwt(jwt, now);
    if (i === 0) {
      if (!(await sameKey(jwkFromDid(m.iss), principalJwk))) {
        throw new ProtocolError('chain.root_not_principal', 'First mandate was not signed by the credential holder');
      }
      if (m.parent !== null || m.depth !== 1 || m.principal !== m.iss) throw new ProtocolError('chain.root_malformed');
    } else {
      const p = links[i - 1]!;
      if (m.iss !== p.sub) throw new ProtocolError('chain.link_broken', `Link ${i} was not signed by the previous delegate`);
      if (m.parent !== p.jti) throw new ProtocolError('chain.parent_mismatch', `Link ${i} does not reference its parent`);
      if (m.depth !== p.depth + 1) throw new ProtocolError('chain.depth_mismatch');
      if (!p.caveats.can_redelegate) throw new ProtocolError('chain.redelegation_forbidden', `Link ${i - 1} does not allow redelegation`);
      if (m.depth > p.caveats.max_depth) throw new ProtocolError('chain.depth_exceeded');
      if (m.principal !== links[0]!.iss) throw new ProtocolError('chain.principal_mismatch');
      const violations = attenuationViolations(p, m);
      if (violations.length) throw new ProtocolError('chain.attenuation_violated', `Link ${i} widens: ${violations.join(', ')}`, { violations });
    }
    if (m.delegate.kind === 'ai_agent' && !m.caveats.allow_agents) throw new ProtocolError('chain.agents_forbidden');
    links.push(m);
  }
  const last = links[links.length - 1]!;
  return {
    links,
    scope: last.scope,
    caveats: last.caveats,
    finalDelegateJwk: last.cnf.jwk,
    finalDelegate: last.delegate,
    principalDid: links[0]!.iss,
  };
}

/** What a delegator hands to a delegate (encrypted in transit). */
export interface MandateBundle {
  version: 1;
  /** Full chain root → this delegate. */
  chain: string[];
  /** Credentials reduced to the in-scope disclosures only. */
  credentials: Array<{ vct: string; sdJwt: string }>;
  principalName: string;
  from: { name: string; did: string };
}

/**
 * Build the bundle for a delegate: every credential is stripped down to the disclosures the mandate
 * allows. The delegate never receives salts/values for anything else, so it *cannot* over-share.
 */
export async function buildBundle(args: {
  chain: string[];
  scope: MandateScope;
  credentials: Array<{ vct: string; sdJwt: string }>;
  principalName: string;
  from: { name: string; did: string };
}): Promise<MandateBundle> {
  const creds: MandateBundle['credentials'] = [];
  for (const [vct, claims] of Object.entries(args.scope.claims)) {
    if (!claims.length) continue;
    const source = args.credentials.find((c) => c.vct === vct);
    if (!source) throw new ProtocolError('bundle.credential_missing', `No ${vct} credential to delegate`);
    creds.push({ vct, sdJwt: await selectDisclosures(source.sdJwt, claims) });
  }
  return { version: 1, chain: args.chain, credentials: creds, principalName: args.principalName, from: args.from };
}
