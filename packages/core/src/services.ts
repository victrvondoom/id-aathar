/**
 * Versioned demo service policies and an entirely local evidence planner.
 *
 * A plan is a preview, never an eligibility or identity verdict. It inspects the wallet's stored
 * disclosure structure; the existing OVSE presentation verifier still checks issuer signatures,
 * holder binding, freshness, credential status, mandate scope and the signed request on submission.
 * No credential values, tokens or holder identifiers are included in the returned plan.
 */
import { VCT } from './catalog';
import { canonicalJson, sha256b64u } from './encoding';
import { ProtocolError } from './errors';
import { peekJwt } from './jwt';
import { meetsAssurance, type Assurance, type HeldCredential } from './oid4vp';
import { decodeDisclosure, disclosableClaims, SD_JWT_TYPS, splitSdJwt } from './sdjwt';

export interface ServiceText { en: string; hi: string }

export interface ServiceRequirement {
  queryId: string;
  vct: string;
  claims: string[];
  reason: ServiceText;
}

export interface ServicePolicy {
  id: string;
  version: string;
  demo: true;
  title: ServiceText;
  description: ServiceText;
  verifierId: string;
  purposeCode: string;
  requirements: ServiceRequirement[];
  /** Applies to the Aadhaar credential, matching the existing OVSE assurance check. */
  minAssurance: Assurance;
  presenceRequired: boolean;
  retentionDays: number;
  prerequisites: string[];
  notice: ServiceText;
}

export const SERVICE_POLICY_VERSION = '2026-12-10.1';

function freezeDeep<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}

const demoNotice: ServiceText = {
  en: 'Demo service policy. Planning does not verify identity or establish legal entitlement. The simulated verifier checks the signed credentials when you consent to share.',
  hi: 'डेमो सेवा नीति। योजना पहचान सत्यापित नहीं करती और कानूनी पात्रता तय नहीं करती। साझा करने की सहमति पर सिम्युलेटेड सत्यापक हस्ताक्षरित क्रेडेंशियल जाँचता है।',
};

/** Server and wallet share these policies; clients cannot supply a new verifier or broader query. */
export const DEMO_SERVICE_POLICIES: readonly ServicePolicy[] = freezeDeep([
  {
    id: 'ayushman-enrolment', version: SERVICE_POLICY_VERSION, demo: true,
    title: { en: 'Get a demo Ayushman card', hi: 'डेमो आयुष्मान कार्ड लें' },
    description: {
      en: 'Try the above-75 demo enrolment path without sharing a birth date or full address.',
      hi: 'जन्मतिथि या पूरा पता बताए बिना 75 से अधिक आयु वाला डेमो नामांकन आज़माएँ।',
    },
    verifierId: 'ovse:nha-enrolment', purposeCode: 'issuance.pmjay_enrolment',
    requirements: [{ queryId: 'aadhaar', vct: VCT.AADHAAR, claims: ['ResidentName', 'AgeAbove75', 'State'], reason: {
      en: 'Name for the demo card, the issuer-provided age predicate and state for the demo enrolment desk.',
      hi: 'डेमो कार्ड का नाम, जारीकर्ता का आयु संकेत और नामांकन डेस्क के लिए राज्य।',
    } }],
    minAssurance: 'substantial', presenceRequired: false, retentionDays: 30, prerequisites: [],
    notice: {
      en: 'This demo uses AgeAbove75=true. It does not implement the complete 70+ scheme rules; a missing or false predicate is not a denial of real benefits.',
      hi: 'यह डेमो AgeAbove75=true का उपयोग करता है। इसमें 70+ योजना के सभी नियम नहीं हैं; संकेत न होना या गलत होना वास्तविक लाभ से इनकार नहीं है।',
    },
  },
  {
    id: 'eye-appointment', version: SERVICE_POLICY_VERSION, demo: true,
    title: { en: 'Book an eye appointment', hi: 'आँखों का अपॉइंटमेंट बुक करें' },
    description: {
      en: 'Prepare the four fields needed by the demo hospital, and get the missing Ayushman card first.',
      hi: 'डेमो अस्पताल के लिए चार फ़ील्ड तैयार करें और ज़रूरत हो तो पहले आयुष्मान कार्ड लें।',
    },
    verifierId: 'ovse:drishti-eye-hospital', purposeCode: 'healthcare.appointment',
    requirements: [
      { queryId: 'aadhaar', vct: VCT.AADHAAR, claims: ['ResidentName', 'AgeAbove75'], reason: {
        en: 'Name the appointment and use the issuer-provided age predicate instead of the birth date.',
        hi: 'अपॉइंटमेंट का नाम और जन्मतिथि की जगह जारीकर्ता का आयु संकेत।',
      } },
      { queryId: 'pmjay', vct: VCT.PMJAY, claims: ['PmjayId', 'Scheme'], reason: {
        en: 'Identify the demo benefit card and its scheme without repeating the full identity record.',
        hi: 'पूरी पहचान दोबारा दिए बिना डेमो लाभ कार्ड और योजना की पहचान।',
      } },
    ],
    minAssurance: 'substantial', presenceRequired: false, retentionDays: 180, prerequisites: ['ayushman-enrolment'],
    notice: demoNotice,
  },
  {
    id: 'bank-passbook', version: SERVICE_POLICY_VERSION, demo: true,
    title: { en: 'Collect a bank passbook', hi: 'बैंक की पासबुक लें' },
    description: {
      en: 'Prepare a passbook collection request with the bank’s required identity assurance.',
      hi: 'बैंक के अपेक्षित पहचान आश्वासन के साथ पासबुक लेने का अनुरोध तैयार करें।',
    },
    verifierId: 'ovse:aravali-kisan-bank', purposeCode: 'banking.document_collection',
    requirements: [{ queryId: 'aadhaar', vct: VCT.AADHAAR, claims: ['ResidentName', 'MaskedUID'], reason: {
      en: 'Identify the named customer using the masked reference; no income, balance or credit score is inferred.',
      hi: 'नाम और मास्क्ड संदर्भ से ग्राहक की पहचान; आय, शेष राशि या क्रेडिट स्कोर का अनुमान नहीं।',
    } }],
    minAssurance: 'high', presenceRequired: false, retentionDays: 365, prerequisites: [],
    notice: {
      en: 'Demo document collection only. This is not regulatory KYC, a credit decision or permission to move money. Face authentication in this build is simulated.',
      hi: 'केवल डेमो दस्तावेज़ संग्रह। यह नियामकीय KYC, ऋण निर्णय या पैसे निकालने की अनुमति नहीं है। इस संस्करण में चेहरा प्रमाणीकरण सिम्युलेटेड है।',
    },
  },
  {
    id: 'pension-certificate', version: SERVICE_POLICY_VERSION, demo: true,
    title: { en: 'Prepare a pension life certificate', hi: 'पेंशन जीवन प्रमाण पत्र तैयार करें' },
    description: {
      en: 'Plan the pension errand while keeping the principal’s fresh presence check as a separate required step.',
      hi: 'पेंशन का काम तैयार करें; मूल धारक की नई उपस्थिति जाँच अलग आवश्यक कदम है।',
    },
    verifierId: 'ovse:rj-pension-office', purposeCode: 'pension.life_certificate',
    requirements: [{ queryId: 'aadhaar', vct: VCT.AADHAAR, claims: ['ResidentName', 'MaskedUID'], reason: {
      en: 'Identify the pensioner by name and masked reference. A delegate cannot replace the principal’s presence.',
      hi: 'नाम और मास्क्ड संदर्भ से पेंशनर की पहचान। प्रतिनिधि मूल धारक की उपस्थिति की जगह नहीं ले सकता।',
    } }],
    minAssurance: 'substantial', presenceRequired: true, retentionDays: 400, prerequisites: [],
    notice: demoNotice,
  },
  {
    id: 'ration-collection', version: SERVICE_POLICY_VERSION, demo: true,
    title: { en: 'Collect demo ration', hi: 'डेमो राशन लें' },
    description: {
      en: 'Prepare a minimal identity request for the demo ration counter.',
      hi: 'डेमो राशन दुकान के लिए न्यूनतम पहचान अनुरोध तैयार करें।',
    },
    verifierId: 'ovse:fps-jhunjhunu-112', purposeCode: 'pds.ration_collection',
    requirements: [{ queryId: 'aadhaar', vct: VCT.AADHAAR, claims: ['ResidentName', 'MaskedUID'], reason: {
      en: 'Identify the holder with name and masked reference; this does not determine ration entitlement.',
      hi: 'नाम और मास्क्ड संदर्भ से धारक की पहचान; इससे राशन की पात्रता तय नहीं होती।',
    } }],
    minAssurance: 'substantial', presenceRequired: false, retentionDays: 90, prerequisites: [],
    notice: demoNotice,
  },
]);

export function getServicePolicy(id: string): ServicePolicy {
  const policy = DEMO_SERVICE_POLICIES.find((p) => p.id === id);
  if (!policy) throw new ProtocolError('service.unknown', 'Unknown demo service');
  return policy;
}

/** Binds the complete policy, including destination, query, assurance, presence and retention. */
export async function servicePolicyDigest(policy: ServicePolicy): Promise<string> {
  return sha256b64u(canonicalJson(policy));
}

export interface ServiceSelection {
  queryId: string;
  vct: string;
  credentialId: string | null;
  claims: string[];
  availableClaims: number;
  missingClaims: string[];
}

export interface ServicePlanIssue {
  queryId: string;
  code: 'predicate-not-met' | 'credential-invalid' | 'assurance-unstated';
  message: ServiceText;
}

export interface ServicePlan {
  serviceId: string;
  policyVersion: string;
  policyDigest: string;
  /** Even ready means only structurally prepared; verification occurs at the OVSE. */
  status: 'ready' | 'needs-credential' | 'needs-upgrade' | 'needs-review';
  previewOnly: true;
  selections: ServiceSelection[];
  /** Requested fields, including those not held yet. */
  requiredClaimCount: number;
  /** Available fields that would be disclosed by this selection. */
  sharedClaimCount: number;
  /** All available disclosure fields in the selected credentials only. */
  availableClaimCount: number;
  withheldClaimCount: number;
  missingCredentials: string[];
  requiresPresence: boolean;
  nextSteps: Array<{ serviceId: string; label: ServiceText }>;
  issues: ServicePlanIssue[];
}

interface InspectedCredential {
  held: HeldCredential;
  claims: Record<string, unknown>;
  assurance: unknown;
}

/** Only checks structure and disclosure references, not the issuer's signature or current status. */
async function inspect(held: HeldCredential): Promise<InspectedCredential | null> {
  try {
    if (!held || typeof held.id !== 'string' || !held.id || typeof held.vct !== 'string') return null;
    const { jwt, disclosures } = splitSdJwt(held.sdJwt);
    const { payload, header } = peekJwt(jwt, 'service');
    if (payload.vct !== held.vct || typeof payload.iss !== 'string' || !payload.iss || header.alg !== 'ES256'
      || !SD_JWT_TYPS.has(String(header.typ)) || payload._sd_alg !== 'sha-256'
      || !Array.isArray(payload._sd) || payload._sd.some((d) => typeof d !== 'string')) return null;
    const decoded = await Promise.all(disclosures.map(decodeDisclosure));
    const names = new Set<string>();
    const digests = new Set(payload._sd as string[]);
    for (const d of decoded) {
      if (names.has(d.name) || !digests.has(d.digest) || Object.hasOwn(payload, d.name)) return null;
      names.add(d.name);
    }
    return { held, claims: await disclosableClaims(held.sdJwt), assurance: payload.assurance };
  } catch {
    return null;
  }
}

function compareId(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0; }

export async function buildServicePlan(policy: ServicePolicy, held: HeldCredential[]): Promise<ServicePlan> {
  // Duplicate identical records are harmless. Conflicting records with one local ID cannot be
  // selected unambiguously by the wallet, so leave them out instead of depending on input order.
  const byId = new Map<string, HeldCredential>();
  const conflicts = new Set<string>();
  for (const credential of held) {
    if (!credential || typeof credential.id !== 'string') continue;
    const prior = byId.get(credential.id);
    if (prior && (prior.sdJwt !== credential.sdJwt || prior.vct !== credential.vct)) conflicts.add(credential.id);
    else byId.set(credential.id, credential);
  }
  const inspected = await Promise.all([...byId.values()].filter((h) => !conflicts.has(h.id)).map(inspect));
  const valid = inspected.filter((h): h is InspectedCredential => h !== null);
  const selections: ServiceSelection[] = [];
  const issues: ServicePlanIssue[] = [];
  const missing = new Set<string>();
  const selected = new Map<string, InspectedCredential>();
  const shared = new Map<string, Set<string>>();
  const required = new Set<string>();
  let needsUpgrade = false;
  let needsReview = false;

  for (const requirement of policy.requirements) {
    const claims = [...new Set(requirement.claims)];
    for (const claim of claims) required.add(`${requirement.vct}\0${claim}`);
    const candidates = valid.filter((h) => h.held.vct === requirement.vct).map((h) => ({
      credential: h,
      missing: claims.filter((c) => !Object.hasOwn(h.claims, c)),
      predicates: claims.filter((c) => /^AgeAbove\d+$/.test(c) && Object.hasOwn(h.claims, c) && h.claims[c] !== true),
      assuranceOk: requirement.vct !== VCT.AADHAAR || meetsAssurance(h.assurance, policy.minAssurance),
    })).sort((a, b) => Number(a.missing.length > 0) - Number(b.missing.length > 0)
      || a.predicates.length - b.predicates.length
      || Number(!a.assuranceOk) - Number(!b.assuranceOk)
      || a.missing.length - b.missing.length
      || compareId(a.credential.held.id, b.credential.held.id));
    const match = candidates[0];
    const h = match?.credential;
    const missingClaims = match?.missing ?? claims;
    if (missingClaims.length) missing.add(requirement.vct);

    if (!h && held.some((c) => c?.vct === requirement.vct)) issues.push({
      queryId: requirement.queryId, code: 'credential-invalid',
      message: {
        en: 'The stored credential cannot be used for this preview. Open the wallet to obtain a valid copy.',
        hi: 'संग्रहित क्रेडेंशियल इस पूर्वावलोकन के लिए उपयुक्त नहीं है। वैध प्रति लेने के लिए वॉलेट खोलें।',
      },
    });
    if (match && !match.assuranceOk) {
      needsUpgrade = true;
      if (h!.assurance !== 'substantial' && h!.assurance !== 'high') issues.push({
        queryId: requirement.queryId, code: 'assurance-unstated',
        message: {
          en: 'The stored credential does not state a recognized assurance level. The wallet needs a fresh or upgraded credential.',
          hi: 'संग्रहित क्रेडेंशियल में मान्य आश्वासन स्तर नहीं है। वॉलेट को नया या उन्नत क्रेडेंशियल चाहिए।',
        },
      });
    }
    if (match?.predicates.length) {
      needsReview = true;
      issues.push({
        queryId: requirement.queryId, code: 'predicate-not-met',
        message: {
          en: 'The required age predicate is not true in this card. This demo path needs review; it is not a decision about real benefit eligibility.',
          hi: 'इस कार्ड में अपेक्षित आयु संकेत सही नहीं है। इस डेमो मार्ग की समीक्षा चाहिए; यह वास्तविक लाभ पात्रता का निर्णय नहीं है।',
        },
      });
    }
    if (h) {
      selected.set(h.held.id, h);
      const names = shared.get(h.held.id) ?? new Set<string>();
      for (const claim of claims) if (Object.hasOwn(h.claims, claim)) names.add(claim);
      shared.set(h.held.id, names);
    }
    selections.push({ queryId: requirement.queryId, vct: requirement.vct, credentialId: h?.held.id ?? null,
      claims, availableClaims: h ? Object.keys(h.claims).length : 0, missingClaims });
  }

  const availableClaimCount = [...selected.values()].reduce((n, c) => n + Object.keys(c.claims).length, 0);
  const sharedClaimCount = [...shared.values()].reduce((n, claims) => n + claims.size, 0);
  // The enrolment service supplies a PMJAY credential. Merely lacking Aadhaar does not justify
  // asking the user to enrol again if they already hold a complete benefit card.
  const nextSteps = missing.has(VCT.PMJAY) ? policy.prerequisites.map((id) => {
    const prerequisite = getServicePolicy(id);
    return { serviceId: id, label: { ...prerequisite.title } };
  }) : [];
  return {
    serviceId: policy.id, policyVersion: policy.version, policyDigest: await servicePolicyDigest(policy),
    status: missing.size ? 'needs-credential' : needsReview ? 'needs-review' : needsUpgrade ? 'needs-upgrade' : 'ready',
    previewOnly: true, selections, requiredClaimCount: required.size, sharedClaimCount, availableClaimCount,
    withheldClaimCount: availableClaimCount - sharedClaimCount,
    missingCredentials: [...missing], requiresPresence: policy.presenceRequired, nextSteps, issues,
  };
}
