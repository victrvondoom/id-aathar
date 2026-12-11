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
import type { OvseRegistration, RegistrySnapshot } from './registry-types';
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
  'immediately', 'urgent', 'last warning', 'final warning', 'final notice', 'last chance', 'penalty', 'cbi', 'customs',
  'digital arrest', 'share otp', 'kyc expired', 'money laundering', 'narcotic', 'cyber crime', 'cybercrime', 'disconnect',
  'freeze', 'frozen', 'act now', 'verify now',
  'निलंबित', 'बंद हो', 'ब्लॉक', 'गिरफ्तार', 'पुलिस', 'कानूनी कार्रवाई', 'तुरंत', 'तत्काल', '24 घंटे', 'जुर्माना', 'ओटीपी',
  'आखिरी चेतावनी', 'अंतिम चेतावनी', 'डिजिटल अरेस्ट', 'खाता बंद', 'वारंट',
  'band ho', 'turant', 'giraftaar', 'giraftar', 'jurmana',
];

// ---------------------------------------------------------------------------------------------
// Text normalisation. Scam text is written to slip past filters: Cyrillic "а" for Latin "a", zero-width spaces
// inside words, "urg3nt", "u r g e n t", mathematical bold letters, bidi overrides that reorder what is shown.
// Everything is folded to one comparable "skeleton" (in the spirit of Unicode TS #39) before matching.

/** Bidi embeddings, overrides and isolates: they make text display in a different order than it is stored. */
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/u;
/** Invisible characters with no business inside a verifier's name or purpose (ZWJ/ZWNJ are legitimate in Devanagari). */
const INVISIBLE = /[\u200B\u2060-\u2064\uFEFF\u00AD\u180E\u034F\u115F\u1160\u3164\uFFA0]/u;
const FORMAT_CHARS = /[\p{Cf}\u034F\u115F\u1160\u3164\uFFA0]/gu;

/** Common cross-script lookalikes (Cyrillic, Greek, Latin variants) → Latin. NFKC already folds fullwidth and math letters. */
const CONFUSABLES: Record<string, string> = {
  а: 'a', в: 'b', с: 'c', е: 'e', ё: 'e', һ: 'h', і: 'i', ї: 'i', ј: 'j', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', ѕ: 's', т: 't',
  у: 'y', ү: 'y', х: 'x', ԁ: 'd', ԛ: 'q', ԝ: 'w', ӏ: 'l', ь: 'b', г: 'r', п: 'n', и: 'u', л: 'n', д: 'a', ɡ: 'g', ı: 'i', ɩ: 'i',
  α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', μ: 'u', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ω: 'w', ς: 'c', σ: 'o',
  ℓ: 'l', ꭵ: 'i', ᴀ: 'a', ʙ: 'b', ᴄ: 'c', ᴅ: 'd', ᴇ: 'e', ɢ: 'g', ʜ: 'h', ɪ: 'i', ᴊ: 'j', ᴋ: 'k', ʟ: 'l', ᴍ: 'm', ɴ: 'n', ᴏ: 'o',
  ᴘ: 'p', ʀ: 'r', ꜱ: 's', ᴛ: 't', ᴜ: 'u', ᴠ: 'v', ᴡ: 'w', ʏ: 'y', ᴢ: 'z',
};
/** Digits and symbols used as letters ("urg3nt", "p0lice", "$uspend"). l, 1, | and ! all fold to i; 0 to o. */
const LEET: Record<string, string> = { '0': 'o', '1': 'i', '!': 'i', '|': 'i', l: 'i', '3': 'e', '4': 'a', '@': 'a', '5': 's', $: 's', '7': 't', '8': 'b', '9': 'g' };
const DEVANAGARI_DIGITS = /[\u0966-\u096F]/g;

/** NFKC, drop invisible/format characters and combining marks (incl. the Devanagari nukta), fold case and lookalikes. */
export function foldText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(FORMAT_CHARS, '')
    .replace(DEVANAGARI_DIGITS, (d) => String(d.charCodeAt(0) - 0x0966))
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036F\u093C]/g, '') // Latin accents and the nukta; other Devanagari marks carry meaning and stay
    .normalize('NFC')
    .replace(/[^\p{ASCII}]/gu, (ch) => CONFUSABLES[ch] ?? ch);
}

/** Matching form: folded, leetspeak undone, and runs of spaced-out letters ("u r g e n t", "u.r.g.e.n.t") joined. */
function matchForm(text: string): string {
  const folded = foldText(text).replace(/[01!|l34@5$789]/g, (ch) => LEET[ch] ?? ch);
  return folded
    .replace(/(?:^|(?<=\s))(?:\p{L}[\s.\-_*·•,]+){2,}\p{L}(?=\s|$|[^\p{L}])/gu, (run) => run.replace(/[\s.\-_*·•,]+/g, ''))
    .replace(/\s+/g, ' ');
}

/** Identity skeleton for comparing names: matching form with everything but letters and digits removed. */
export function skeleton(text: string): string {
  return matchForm(text).replace(/[^\p{L}\p{N}]/gu, '');
}

const PRESSURE_FORMS = PRESSURE.map((p) => ({ phrase: p, form: matchForm(p) }));

export function pressurePhrases(text: string): string[] {
  const plain = text.toLowerCase();
  const t = matchForm(text);
  const compact = t.replace(/[^\p{L}\p{N}]/gu, '');
  return PRESSURE_FORMS.filter(({ phrase, form }) =>
    plain.includes(phrase.toLowerCase()) || t.includes(form) || (form.replace(/[^\p{L}\p{N}]/gu, '').length >= 6 && compact.includes(form.replace(/[^\p{L}\p{N}]/gu, '')))).map((x) => x.phrase);
}

/** Hidden-text tricks: 'bidi' (reordered display) is always hostile; 'invisible' characters are suspicious. */
export function hiddenCharacters(text: string): Array<'bidi' | 'invisible'> {
  const out: Array<'bidi' | 'invisible'> = [];
  if (BIDI_CONTROLS.test(text)) out.push('bidi');
  if (INVISIBLE.test(text)) out.push('invisible');
  return out;
}

/** Optimal string alignment distance (Damerau-Levenshtein with adjacent swaps), bounded for speed. */
export function editDistance(a: string, b: string, max = 8): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length]![b.length]!;
}

/** The distinctive part of an organisation name: before the first comma, without "(demo)"-style notes. */
const nameCore = (name: string) => skeleton(name.replace(/\([^)]*\)/g, ' ').split(',')[0]!);
const idCore = (id: string) => skeleton(id.replace(/^[a-z]+:/i, ''));

function looksLike(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  // A long distinctive name inside another ("Aravali Kisan Bank Ltd", "aravali-kisan-bank.co.in") is imitation too.
  if (Math.min(a.length, b.length) >= 10 && (a.includes(b) || b.includes(a))) return true;
  const len = Math.max(a.length, b.length);
  if (len < 6) return false;
  return editDistance(a, b, 3) <= (len >= 16 ? 2 : 1);
}

/** Registered verifiers that the request's name or id imitates (never the request's own registration). */
export function lookalikeOf(request: Pick<RequestObject, 'client_id' | 'client_metadata'>, ovses: OvseRegistration[], own: OvseRegistration | null): OvseRegistration | null {
  const name = request.client_metadata?.client_name ?? '';
  const n = nameCore(name), id = idCore(request.client_id ?? '');
  if (own && n && looksLike(n, nameCore(own.name))) return null; // the verifier uses its own registered name
  for (const o of ovses) {
    if (own && o.id === own.id) continue;
    if (o.id === request.client_id) continue;
    if (looksLike(n, nameCore(o.name)) || looksLike(id, idCore(o.id)) || (n && looksLike(n, idCore(o.id)))) return o;
  }
  return null;
}

export interface KavachInput {
  request: RequestObject;
  trust: RequestTrust;
  registration: OvseRegistration | null;
  held: HeldCredential[];
  /** Set when a delegate (person or agent) evaluates a request against its mandate. */
  mandateScope?: MandateScope | null;
  /** The trust registry, to spot requests that imitate a registered verifier's name or id. */
  registry?: Pick<RegistrySnapshot, 'ovses'> | null;
  now: Date;
}

export async function assessRequest(input: KavachInput): Promise<KavachAssessment> {
  const { request, registration } = input;
  const f: Finding[] = [];
  const name = request.client_metadata?.client_name ?? request.client_id;

  if (input.trust === 'invalid') f.push({ code: 'request.signature_invalid', severity: 'danger' });
  if (!registration) f.push({ code: 'verifier.unregistered', severity: 'danger', params: { name } });
  else if (registration.status !== 'active') f.push({ code: 'verifier.suspended', severity: 'danger', params: { name: registration.name } });
  if (typeof request.exp !== 'number' || !Number.isFinite(request.exp) || request.exp * 1000 < input.now.getTime()) f.push({ code: 'request.expired', severity: 'danger' });

  // Where the answer goes: a request signed by a registered verifier must send it to that verifier's registered
  // origin. A tricked or compromised verifier front-end (e.g. a forged Host header) cannot redirect the data.
  if (registration?.response_origins?.length) {
    let origin = '';
    try { origin = new URL(String(request.response_uri)).origin; } catch { /* not a URL */ }
    if (!registration.response_origins.includes(origin)) {
      f.push({ code: 'request.response_uri_unregistered', severity: 'danger', params: { origin: origin || String(request.response_uri).slice(0, 80), name: registration.name } });
    }
  }

  const shown = `${request.purpose?.text_en ?? ''} ${request.purpose?.text_hi ?? ''} ${name}`;
  const hidden = hiddenCharacters(shown);
  if (hidden.includes('bidi')) f.push({ code: 'request.hidden_characters', severity: 'danger', params: { kinds: hidden } });
  else if (hidden.length) f.push({ code: 'request.hidden_characters', severity: 'caution', params: { kinds: hidden } });

  const phrases = pressurePhrases(shown);
  if (phrases.length) f.push({ code: 'purpose.pressure_language', severity: 'danger', params: { phrases } });

  if (input.registry?.ovses?.length) {
    const imitated = lookalikeOf(request, input.registry.ovses, registration);
    if (imitated) f.push({ code: 'verifier.lookalike', severity: 'danger', params: { name, imitates: imitated.name, imitates_hi: imitated.name_hi } });
    else if (registration && request.client_metadata?.client_name && nameCore(request.client_metadata.client_name) !== nameCore(registration.name)) {
      f.push({ code: 'verifier.name_mismatch', severity: 'caution', params: { name, registered: registration.name } });
    }
  }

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
    case 'request.response_uri_unregistered':
      return hi
        ? `जवाब "${p.origin}" पर भेजा जाएगा, जो "${p.name}" का पंजीकृत पता नहीं है। आपकी जानकारी किसी और के पास जा सकती है।`
        : `Your answer would go to "${p.origin}", which is not ${p.name}'s registered address. Someone could be intercepting it.`;
    case 'request.hidden_characters':
      return hi ? 'अनुरोध के शब्दों में छिपे हुए अक्षर हैं, जो दिखने वाले शब्द बदल सकते हैं।' : 'The request text contains hidden characters that can change what you see.';
    case 'verifier.lookalike':
      return hi
        ? `यह "${p.imitates_hi || p.imitates}" जैसा दिखता है, पर वह संस्था नहीं है। ठग असली नामों की नकल करते हैं।`
        : `This imitates "${p.imitates}", but it is not them. Fraudsters copy the names of real organisations.`;
    case 'verifier.name_mismatch':
      return hi ? `अनुरोध खुद को "${p.name}" बताता है, पर पंजीकृत नाम "${p.registered}" है।` : `The request calls itself "${p.name}", but the registered name is "${p.registered}".`;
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
