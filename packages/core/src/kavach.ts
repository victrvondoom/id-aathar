/**
 * Kavach (कवच, "shield"): simulates a verification request *before* anything is shared — the identity
 * analogue of a crypto wallet's transaction simulation and phishing warnings.
 *
 * Deterministic: the same request always yields the same findings. An LLM may only re-word the
 * explanation; it never decides what is shared.
 */
import { claimInfo, claimLabel, purposeLabel, VCT, type Lang } from './catalog';
import type { MandateScope } from './mandate';
import { matchDcql, meetsAssurance, type HeldCredential, type QueryMatch, type RequestObject, type RequestTrust } from './oid4vp';
import type { OvseRegistration } from './registry-types';
import { peekJwt } from './jwt';
import { splitSdJwt } from './sdjwt';

export type Severity = 'info' | 'caution' | 'danger';
export type Verdict = 'safe' | 'caution' | 'danger';

export interface Finding {
  code: string;
  severity: Severity;
  params?: Record<string, string | number | string[]>;
}

export interface SharePlanItem {
  queryId: string;
  vct: string;
  credentialId: string | null;
  claims: string[];
}

export interface KavachAssessment {
  verdict: Verdict;
  findings: Finding[];
  plan: SharePlanItem[];
  /** Can a presentation be built at all (credentials + claims available)? */
  satisfiable: boolean;
  /** Should the UI allow sharing? Never for `danger`. */
  canShare: boolean;
  matches: QueryMatch[];
}

const PRESSURE = [
  'suspend', 'suspended', 'deactivat', 'blocked', 'will be blocked', 'arrest', 'police', 'legal action', 'within 24 hours',
  'immediately', 'urgent', 'last warning', 'penalty', 'cbi', 'customs', 'digital arrest', 'share otp', 'kyc expired',
  'निलंबित', 'बंद हो', 'ब्लॉक', 'गिरफ्तार', 'गिरफ़्तार', 'पुलिस', 'कानूनी कार्रवाई', 'तुरंत', '24 घंटे', 'जुर्माना', 'ओटीपी',
  'band ho', 'turant', 'giraftaar',
];

export function pressurePhrases(text: string): string[] {
  const t = text.toLowerCase();
  return PRESSURE.filter((p) => t.includes(p.toLowerCase()));
}

export interface KavachInput {
  request: RequestObject;
  trust: RequestTrust;
  registration: OvseRegistration | null;
  held: HeldCredential[];
  /** Set when a delegate (person or agent) evaluates a request against its mandate. */
  mandateScope?: MandateScope | null;
  now: Date;
}

export async function assessRequest(input: KavachInput): Promise<KavachAssessment> {
  const { request, registration } = input;
  const f: Finding[] = [];
  const name = request.client_metadata?.client_name ?? request.client_id;

  if (input.trust === 'invalid') f.push({ code: 'request.signature_invalid', severity: 'danger' });
  if (!registration) f.push({ code: 'verifier.unregistered', severity: 'danger', params: { name } });
  else if (registration.status !== 'active') f.push({ code: 'verifier.suspended', severity: 'danger', params: { name: registration.name } });
  if (request.exp * 1000 < input.now.getTime()) f.push({ code: 'request.expired', severity: 'danger' });

  const phrases = pressurePhrases(`${request.purpose?.text_en ?? ''} ${request.purpose?.text_hi ?? ''} ${name}`);
  if (phrases.length) f.push({ code: 'purpose.pressure_language', severity: 'danger', params: { phrases } });

  const matches = await matchDcql(request.dcql_query, input.held);
  const allowedForPurpose = registration?.purposes[request.purpose?.code];
  if (registration && !allowedForPurpose) {
    f.push({ code: 'purpose.not_registered', severity: 'danger', params: { purpose: request.purpose?.code ?? '' } });
  }

  const plan: SharePlanItem[] = [];
  let satisfiable = true;
  for (const m of matches) {
    const scopeClaims = input.mandateScope ? input.mandateScope.claims[m.vct] ?? [] : null;
    // Prefer the least revealing option that the mandate (if any) can cover.
    const candidates = m.options
      .filter((o) => o.satisfiable && (!scopeClaims || o.claims.every((c) => scopeClaims.includes(c))))
      .sort((a, b) => a.score - b.score || a.index - b.index);
    const chosen = candidates[0] ?? null;
    if (!chosen) {
      satisfiable = false;
      if (scopeClaims && m.options.some((o) => o.satisfiable || o.claims.length)) {
        const wanted = (m.minimal ?? m.options[0])?.claims ?? [];
        f.push({ code: 'mandate.claims_out_of_scope', severity: 'danger', params: { vct: m.vct, claims: wanted.filter((c) => !scopeClaims.includes(c)) } });
      } else {
        f.push({ code: 'wallet.missing_credential', severity: 'caution', params: { vct: m.vct } });
      }
      plan.push({ queryId: m.queryId, vct: m.vct, credentialId: m.credentialId, claims: [] });
      continue;
    }
    if (m.preferred && chosen.index !== m.preferred.index && chosen.score < m.preferred.score) {
      f.push({ code: 'claims.minimised', severity: 'info', params: { vct: m.vct, from: m.preferred.claims, to: chosen.claims } });
    }
    const allowed = allowedForPurpose?.[m.vct];
    if (registration && allowedForPurpose) {
      const over = chosen.claims.filter((c) => !(allowed ?? []).includes(c));
      if (over.length) f.push({ code: 'claims.over_ask', severity: 'danger', params: { vct: m.vct, claims: over } });
    }
    const sensitive = chosen.claims.filter((c) => claimInfo(m.vct, c)?.sensitivity === 'high');
    if (sensitive.length) f.push({ code: 'claims.sensitive', severity: 'caution', params: { vct: m.vct, claims: sensitive } });
    const need = request.purpose?.min_assurance;
    const held = input.held.find((h) => h.id === m.credentialId);
    if (need && held && m.vct === VCT.AADHAAR) {
      const have = peekJwt<{ assurance?: string }>(splitSdJwt(held.sdJwt).jwt, 'kavach').payload.assurance;
      if (!meetsAssurance(have, need)) {
        // Sharing would be refused by the verifier anyway: say why, and that a face check upgrades the card.
        satisfiable = false;
        f.push({ code: 'credential.assurance_low', severity: 'caution', params: { need, have: have ?? 'unstated' } });
      }
    }
    plan.push({ queryId: m.queryId, vct: m.vct, credentialId: m.credentialId, claims: chosen.claims });
  }

  if (input.mandateScope) {
    const s = input.mandateScope;
    if (!s.purposes.includes(request.purpose?.code)) f.push({ code: 'mandate.purpose_out_of_scope', severity: 'danger', params: { purpose: request.purpose?.code ?? '' } });
    if (registration && !s.verifier_categories.some((c) => registration.categories.includes(c))) {
      f.push({ code: 'mandate.verifier_out_of_scope', severity: 'danger', params: { name: registration.name } });
    }
    if (registration && s.states && !s.states.includes(registration.state)) f.push({ code: 'mandate.state_out_of_scope', severity: 'danger', params: { state: registration.state } });
    if (registration && s.verifiers && !s.verifiers.includes(registration.id)) f.push({ code: 'mandate.verifier_out_of_scope', severity: 'danger', params: { name: registration.name } });
  }

  const verdict: Verdict = f.some((x) => x.severity === 'danger') ? 'danger' : f.some((x) => x.severity === 'caution') ? 'caution' : 'safe';
  return { verdict, findings: f, plan, satisfiable, canShare: satisfiable && verdict !== 'danger', matches };
}

// ---------------------------------------------------------------------------------------------
// Plain-language explanations (template layer; an LLM may rephrase these, never the decision).

const list = (vct: string | undefined, claims: unknown, lang: Lang) =>
  (Array.isArray(claims) ? claims : []).map((c) => (vct ? claimLabel(vct, String(c), lang) : String(c))).join(lang === 'hi' ? ', ' : ', ');

export function explainFinding(fd: Finding, lang: Lang): string {
  const p = fd.params ?? {};
  const vct = typeof p.vct === 'string' ? p.vct : undefined;
  const hi = lang === 'hi';
  switch (fd.code) {
    case 'request.signature_invalid':
      return hi ? 'यह अनुरोध किसी सत्यापित संस्था ने हस्ताक्षरित नहीं किया है।' : 'This request is not signed by any verified organisation.';
    case 'verifier.unregistered':
      return hi ? `"${p.name}" UIDAI की सूची में पंजीकृत सत्यापनकर्ता नहीं है।` : `"${p.name}" is not a registered verifier in the trust registry.`;
    case 'verifier.suspended':
      return hi ? `"${p.name}" का पंजीकरण निलंबित है।` : `"${p.name}" has been suspended.`;
    case 'request.expired':
      return hi ? 'यह अनुरोध पुराना हो चुका है।' : 'This request has expired.';
    case 'purpose.pressure_language':
      return hi ? 'अनुरोध में डराने या जल्दबाज़ी करवाने वाले शब्द हैं — यह ठगी का आम तरीका है।' : 'The request uses threats or urgency — a common sign of fraud.';
    case 'purpose.not_registered':
      return hi ? `यह संस्था "${purposeLabel(String(p.purpose), 'hi')}" के लिए पंजीकृत नहीं है।` : `This organisation is not registered for "${purposeLabel(String(p.purpose))}".`;
    case 'claims.over_ask':
      return hi ? `इस काम के लिए ${list(vct, p.claims, lang)} की ज़रूरत नहीं है।` : `They ask for more than this purpose needs: ${list(vct, p.claims, lang)}.`;
    case 'claims.sensitive':
      return hi ? `${list(vct, p.claims, lang)} संवेदनशील जानकारी है।` : `${list(vct, p.claims, lang)} is sensitive.`;
    case 'claims.minimised':
      return hi
        ? `कवच ${list(vct, p.from, lang)} की जगह केवल ${list(vct, p.to, lang)} भेजेगा।`
        : `Kavach will share ${list(vct, p.to, lang)} instead of ${list(vct, p.from, lang)}.`;
    case 'credential.assurance_low':
      return hi
        ? 'यह संस्था चेहरा-सत्यापित आधार माँगती है। आपका कार्ड सिक्योर QR से बना है — एक बार चेहरा सत्यापन करके उसे अपग्रेड करें।'
        : 'This verifier needs a face-verified Aadhaar. Your card was made from a Secure QR: upgrade it once with a face check.';
    case 'wallet.missing_credential':
      return hi ? 'आपके वॉलेट में माँगा गया कार्ड नहीं है।' : 'Your wallet does not have the requested card.';
    case 'mandate.claims_out_of_scope':
      return hi ? `अनुमति पत्र में ${list(vct, p.claims, lang)} शामिल नहीं है।` : `The permission letter does not include ${list(vct, p.claims, lang)}.`;
    case 'mandate.purpose_out_of_scope':
      return hi ? 'यह काम अनुमति पत्र में नहीं लिखा है।' : 'This purpose is not covered by the permission letter.';
    case 'mandate.verifier_out_of_scope':
      return hi ? `अनुमति पत्र "${p.name}" जैसी संस्था के लिए नहीं है।` : `The permission letter does not cover "${p.name}".`;
    case 'mandate.state_out_of_scope':
      return hi ? 'यह संस्था अनुमति पत्र में लिखे राज्य में नहीं है।' : 'This organisation is outside the states the permission letter allows.';
    default:
      return fd.code;
  }
}

export function explainVerdict(a: Pick<KavachAssessment, 'verdict'>, lang: Lang, verifierName: string): string {
  const hi = lang === 'hi';
  if (a.verdict === 'danger') return hi ? `रुकिए। ${verifierName} को कुछ भी न भेजें।` : `Stop. Do not share anything with ${verifierName}.`;
  if (a.verdict === 'caution') return hi ? `ध्यान से देखें कि ${verifierName} क्या माँग रहा है।` : `Check carefully what ${verifierName} is asking for.`;
  return hi ? `${verifierName} पंजीकृत है और केवल ज़रूरी जानकारी माँग रहा है।` : `${verifierName} is registered and asks only for what this purpose needs.`;
}
