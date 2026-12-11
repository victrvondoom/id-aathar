/**
 * OVSE-side verification of a vp_token, direct or delegated. Produces a list of named checks so
 * every green tick in the verifier console is backed by a real check.
 */
import type { JWK } from 'jose';
import { canonicalJson, sha256b64u } from './encoding';
import { isProtocolError, ProtocolError } from './errors';
import { thumbprint } from './keys';
import { verifyMandateChain, type MandateDelegate, type MandatePayload } from './mandate';
import type { RequestObject, VpToken } from './oid4vp';
import { meetsAssurance } from './oid4vp';
import { VCT } from './catalog';
import { peekJwt } from './jwt';
import { splitSdJwt, verifyKeyBinding, verifySdJwt } from './sdjwt';

/** Clock difference tolerated when an issuance time is a little in the future. */
const CLOCK_SKEW_MS = 60_000;
const isStatusListRef = (s: unknown): boolean => typeof (s as { status_list?: { idx?: unknown } } | null)?.status_list?.idx === 'number';
import { verifyApprovals, verifyPresence } from './raksha';

export interface VerifierProfile {
  id: string;
  categories: string[];
  state?: string;
}

export interface VerifyEnv {
  now: Date;
  /** Trust registry: issuer key for (iss, kid), only if the issuer is accredited for `vct`. */
  resolveIssuerJwk: (iss: string, kid: string | undefined) => Promise<JWK>;
  issuerAccreditedFor: (iss: string, vct: string) => Promise<boolean>;
  /** Credential status (e.g. Aadhaar suspended). Return true when active. */
  credentialActive?: (statusRef: unknown, iss: string) => Promise<boolean>;
  /**
   * For credentials minted at the moment they are shared (the Aadhaar App issues one per share): when the credential
   * has no status-list reference, accept it only if the issuer signed an issuance time at most `maxAgeMs` ago.
   */
  freshInsteadOfStatus?: { maxAgeMs: number; issuedAt: (payload: Record<string, unknown>, claims: Record<string, unknown>) => Date | null };
  /** Reject credentials that carry no status reference (offline verifiers must be able to check revocation). */
  requireStatus?: boolean;
  /** Mandate registry. */
  mandateState: (jti: string) => Promise<{ registered: boolean; revoked: boolean; revokedBy?: string; uses: number; maxUses: number; dormant?: boolean }>;
  /** Know-your-agent registry. */
  agentRegistration: (did: string) => Promise<{ registered: boolean; name?: string; provider?: string }>;
  /**
   * Credential type for an issuer whose credentials carry no `vct` (UIDAI's Aadhaar SD-JWT has none). Only a
   * registry entry may imply a type; the issuer must still be accredited for it.
   */
  impliedVct?: (iss: string) => Promise<string | null>;
  /**
   * Accept a presentation with no key binding (UIDAI: "optionally, verifiers may verify the device signature").
   * Off by default. A bearer token proves only that the issuer signed it, not who presented it; it is reported
   * as such and can never carry a delegation chain.
   */
  allowBearer?: boolean;
  /**
   * Drop disclosed claims the request did not ask for, and record that, instead of rejecting the presentation.
   * The Aadhaar App adds companion claims (e.g. the local-script name with the name); the verifier keeps only
   * what it asked for. Off by default: our own wallet never over-discloses, so there it is an error.
   */
  discardUnrequested?: boolean;
}

export interface Check {
  id: string;
  ok: boolean;
  detail?: string;
}

export interface VerifiedCredential {
  queryId: string;
  vct: string;
  issuer: string;
  disclosed: Record<string, unknown>;
}

export interface ChainLinkView {
  jti: string;
  from: string;
  to: string;
  delegate: MandateDelegate;
  label: string;
  exp: number;
  maxUses: number;
}

export interface VerificationResult {
  ok: boolean;
  checks: Check[];
  credentials: VerifiedCredential[];
  actor: { kind: 'self' } | { kind: 'delegate'; chain: ChainLinkView[]; final: MandateDelegate; agent?: { name?: string; provider?: string } };
  principalKeyThumbprint?: string;
  presentationDigest: string;
  error?: { code: string; message: string };
}

const requiredClaimsSatisfied = (q: RequestObject['dcql_query']['credentials'][number], disclosed: string[]) => {
  const byId = new Map(q.claims.map((c) => [c.id, c.path[0]]));
  const sets = q.claim_sets ?? [q.claims.map((c) => c.id)];
  return sets.some((ids) => ids.every((id) => disclosed.includes(byId.get(id) ?? id)));
};

export async function verifyPresentation(
  vpToken: VpToken,
  request: Pick<RequestObject, 'client_id' | 'nonce' | 'dcql_query' | 'purpose'>,
  verifier: VerifierProfile,
  env: VerifyEnv,
): Promise<VerificationResult> {
  const checks: Check[] = [];
  const credentials: VerifiedCredential[] = [];
  const presentationDigest = await sha256b64u(canonicalJson(vpToken));
  let actor: VerificationResult['actor'] = { kind: 'self' };
  let principalKeyThumbprint: string | undefined;
  const pass = (id: string, detail?: string) => checks.push({ id, ok: true, detail });

  try {
    if (!vpToken || typeof vpToken !== 'object') throw new ProtocolError('vp.malformed');
    let holderJwk: JWK | null = null;
    let chainSignature: string | null = null;

    for (const q of request.dcql_query.credentials) {
      const entry = vpToken[q.id];
      if (!Array.isArray(entry) || entry.length !== 1 || typeof entry[0] !== 'string') {
        throw new ProtocolError('vp.missing_credential', `No presentation for ${q.id}`);
      }
      const token = entry[0];
      const v = await verifySdJwt(token, { resolveIssuerJwk: env.resolveIssuerJwk, now: env.now });
      pass('issuer_signature', `${q.id}: signed by ${v.payload.iss}`);

      const vct = String(v.payload.vct ?? '') || ((await env.impliedVct?.(v.payload.iss)) ?? '');
      if (!q.meta.vct_values.includes(vct)) throw new ProtocolError('vp.vct_mismatch', `${q.id}: unexpected credential type`);
      if (!(await env.issuerAccreditedFor(v.payload.iss, vct))) throw new ProtocolError('vp.issuer_not_accredited', `${v.payload.iss} may not issue ${vct}`);
      pass('issuer_accredited', `${q.id}: issuer accredited in trust registry`);

      const fresh = env.freshInsteadOfStatus && !isStatusListRef(v.payload.status) ? env.freshInsteadOfStatus : null;
      if (fresh) {
        // Read before unrequested claims are discarded: the issuance time may be a disclosed claim.
        const at = fresh.issuedAt(v.payload, v.claims);
        const age = at ? env.now.getTime() - at.getTime() : NaN;
        const mins = Math.round(fresh.maxAgeMs / 60_000);
        if (!(age >= -CLOCK_SKEW_MS && age <= fresh.maxAgeMs)) throw new ProtocolError('status.ref_invalid', `${q.id}: no revocation reference the verifier can check, and the issuer did not sign an issuance time within the last ${mins} minutes`);
        pass('credential_status', `${q.id}: no revocation reference; issued ${Math.max(0, Math.round(age / 1000))} s ago, inside the ${mins}-minute freshness window`);
      } else if (env.requireStatus && !v.payload.status) throw new ProtocolError('status.ref_invalid', `${q.id}: credential carries no revocation reference`);
      if (!fresh && env.credentialActive && v.payload.status) {
        if (!(await env.credentialActive(v.payload.status, v.payload.iss))) throw new ProtocolError('vp.credential_inactive', `${q.id}: credential suspended or revoked by issuer`);
        pass('credential_status', `${q.id}: active`);
      }
      if (request.purpose.min_assurance && vct === VCT.AADHAAR) {
        if (!meetsAssurance(v.payload.assurance, request.purpose.min_assurance)) throw new ProtocolError('vp.assurance_insufficient', `${q.id}: needs ${request.purpose.min_assurance} assurance, credential is ${String(v.payload.assurance ?? 'unstated')}`);
        pass('assurance', `${q.id}: ${String(v.payload.assurance)} ≥ ${request.purpose.min_assurance}`);
      }

      if (!requiredClaimsSatisfied(q, v.disclosedNames)) throw new ProtocolError('vp.claims_missing', `${q.id}: requested claims not disclosed`);
      const requested = new Set(q.claims.map((c) => c.path[0]));
      const extra = v.disclosedNames.filter((n) => !requested.has(n));
      if (extra.length && !env.discardUnrequested) throw new ProtocolError('vp.claims_unrequested', `${q.id}: disclosed unrequested claims ${extra.join(', ')}`);
      for (const n of extra) delete v.claims[n];
      pass('claims_match_request', `${q.id}: ${v.disclosedNames.filter((n) => requested.has(n)).join(', ')}`);
      if (extra.length) pass('minimization', `${q.id}: discarded ${extra.length} claim(s) the request did not ask for: ${extra.join(', ')}`);

      const cnf = v.payload.cnf?.jwk;
      // Bearer only for a single credential: a composite needs key binding to prove one holder behind both.
      if (!v.kbJwt && env.allowBearer && request.dcql_query.credentials.length === 1) {
        if (request.purpose.presence_required) throw new ProtocolError('presence.missing', 'This needs the holder to confirm in person; a bearer token cannot show that');
        pass('bearer_presentation', `${q.id}: issuer-signed, but not bound to the presenter's key (bearer)`);
        credentials.push({ queryId: q.id, vct, issuer: v.payload.iss, disclosed: v.claims });
        continue;
      }
      if (!cnf) throw new ProtocolError('vp.not_holder_bound', `${q.id}: credential has no holder key`);
      if (holderJwk && (await thumbprint(holderJwk)) !== (await thumbprint(cnf))) {
        throw new ProtocolError('vp.composite_holder_mismatch', 'Credentials belong to different holders');
      }
      holderJwk = cnf;

      if (!v.kbJwt) throw new ProtocolError('kb.missing', `${q.id}: no key binding`);
      const kbPeek = peekJwt<{ pratinidhi?: { chain?: string[]; approvals?: string[]; presence?: string } } & Record<string, unknown>>(v.kbJwt, 'kb').payload;
      const chain = kbPeek.pratinidhi?.chain;

      if (!chain) {
        if (chainSignature !== null && chainSignature !== '') throw new ProtocolError('vp.composite_actor_mismatch');
        chainSignature = '';
        await verifyKeyBinding(v, cnf, { aud: request.client_id, nonce: request.nonce, now: env.now });
        pass('holder_binding', `${q.id}: presented by the credential holder`);
        if (request.purpose.presence_required) pass('principal_presence', 'The holder signed this request personally');
      } else {
        const sig = chain.join('.');
        if (chainSignature !== null && chainSignature !== sig) throw new ProtocolError('vp.composite_actor_mismatch', 'Credentials presented under different mandates');
        chainSignature = sig;
        const vc = await verifyMandateChain(chain, cnf, env.now);
        pass('mandate_chain', `${vc.links.length} link(s), rooted in the holder's key`);
        await verifyKeyBinding(v, vc.finalDelegateJwk, { aud: request.client_id, nonce: request.nonce, now: env.now });
        pass('delegate_binding', `${q.id}: presented by ${vc.finalDelegate.name}`);

        const allowed = vc.scope.claims[vct] ?? [];
        const outside = v.disclosedNames.filter((n) => !allowed.includes(n));
        if (outside.length) throw new ProtocolError('scope.claims', `Mandate does not allow: ${outside.join(', ')}`);
        if (!vc.scope.purposes.includes(request.purpose.code)) throw new ProtocolError('scope.purpose', `Mandate does not cover purpose ${request.purpose.code}`);
        if (!vc.scope.verifier_categories.some((c) => verifier.categories.includes(c))) throw new ProtocolError('scope.verifier_category', 'Mandate does not cover this kind of verifier');
        if (vc.scope.verifiers && !vc.scope.verifiers.includes(verifier.id)) throw new ProtocolError('scope.verifier', 'Mandate names other verifiers');
        if (vc.scope.states && (!verifier.state || !vc.scope.states.includes(verifier.state))) throw new ProtocolError('scope.state', 'Mandate does not cover this state');
        pass('mandate_scope', `${q.id}: claims, purpose, verifier and state within mandate`);

        if (actor.kind === 'self') {
          for (const link of vc.links) {
            const st = await env.mandateState(link.jti);
            if (!st.registered) throw new ProtocolError('status.unregistered', `Mandate ${link.jti} is not registered`);
            if (st.revoked) throw new ProtocolError('status.revoked', `Mandate "${link.label}" was revoked`, { jti: link.jti });
            if (st.uses >= st.maxUses) throw new ProtocolError('status.exhausted', `Mandate "${link.label}" has no uses left`, { jti: link.jti });
          }
          for (const link of vc.links) {
            if (!link.caveats.activation) continue;
            const st = await env.mandateState(link.jti);
            // Fail closed: an activation mandate is usable only when the registry positively says it is active.
            if (st.dormant !== false) throw new ProtocolError('status.dormant', `Mandate "${link.label}" is dormant until incapacity is attested`, { jti: link.jti });
          }
          pass('mandate_status', 'No link revoked or dormant; uses remaining on every link');

          const presenterDid = vc.links[vc.links.length - 1]!.sub;
          const approvals = Array.isArray(kbPeek.pratinidhi?.approvals) ? kbPeek.pratinidhi.approvals.filter((a): a is string => typeof a === 'string') : [];
          for (const link of vc.links) {
            if (!link.caveats.cosign) continue;
            const who = await verifyApprovals({ rule: link.caveats.cosign, approvals, mandate: link.jti, clientId: request.client_id, nonce: request.nonce, purpose: request.purpose.code, presenterDid, now: env.now });
            pass('family_cosign', `"${link.label}": ${who.length} of ${link.caveats.cosign.signers.length} family members approved this use`);
          }

          if (request.purpose.presence_required) {
            const presence = kbPeek.pratinidhi?.presence;
            if (typeof presence !== 'string') throw new ProtocolError('presence.missing', 'This needs the holder to confirm in person; a delegate cannot stand in');
            await verifyPresence(presence, cnf, request.client_id, request.nonce, env.now);
            pass('principal_presence', 'The holder personally confirmed (fresh liveness signature) while the delegate submitted');
          }
          let agent: { name?: string; provider?: string } | undefined;
          if (vc.finalDelegate.kind === 'ai_agent') {
            const reg = await env.agentRegistration(vc.links[vc.links.length - 1]!.sub);
            if (!reg.registered) throw new ProtocolError('agent.unregistered', 'AI agent is not in the trust registry');
            agent = { name: reg.name, provider: reg.provider };
            pass('agent_registered', `${reg.name ?? 'agent'} (${reg.provider ?? 'unknown provider'}) is a registered agent`);
          }
          actor = { kind: 'delegate', chain: vc.links.map(linkView), final: vc.finalDelegate, agent };
        }
      }
      credentials.push({ queryId: q.id, vct, issuer: v.payload.iss, disclosed: v.claims });
    }
    const unexpected = Object.keys(vpToken).filter((k) => !request.dcql_query.credentials.some((q) => q.id === k));
    if (unexpected.length) throw new ProtocolError('vp.unexpected_entries');
    if (holderJwk) principalKeyThumbprint = await thumbprint(holderJwk);
    if (credentials.length > 1) pass('composite_binding', 'All credentials bound to the same holder key');
    return { ok: true, checks, credentials, actor, principalKeyThumbprint, presentationDigest };
  } catch (e) {
    const code = isProtocolError(e) ? (e as ProtocolError).code : 'verify.error';
    const message = e instanceof Error ? e.message : String(e);
    checks.push({ id: code, ok: false, detail: message });
    return { ok: false, checks, credentials: [], actor, principalKeyThumbprint, presentationDigest, error: { code, message } };
  }
}

function linkView(m: MandatePayload): ChainLinkView {
  return { jti: m.jti, from: m.iss, to: m.sub, delegate: m.delegate, label: m.label, exp: m.exp, maxUses: m.caveats.max_uses };
}

/** Cheap pre-check used by relays/logs: is this vp_token delegated? */
export function isDelegated(vp: VpToken): boolean {
  const first = Object.values(vp)[0]?.[0];
  if (!first) return false;
  const kb = splitSdJwt(first).kbJwt;
  return !!kb && !!peekJwt<{ pratinidhi?: unknown } & Record<string, unknown>>(kb, 'kb').payload.pratinidhi;
}
