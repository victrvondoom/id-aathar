/**
 * Credential types, claims, purposes and verifier categories, with EN/HI labels.
 * Aadhaar claim names follow UIDAI's published Aadhaar SD-JWT VC specification (PascalCase).
 */

export const VCT = {
  AADHAAR: 'urn:pratinidhi:sim:uidai:aadhaar:1',
  PMJAY: 'urn:pratinidhi:sim:nha:ayushman-vay-vandana:1',
  MANDATE: 'urn:pratinidhi:mandate:1',
} as const;

export const SIM_ISSUERS = {
  UIDAI: 'https://sim.pratinidhi.local/issuers/uidai',
  NHA: 'https://sim.pratinidhi.local/issuers/nha',
} as const;

export const REGISTRY_ID = 'https://sim.pratinidhi.local/registry';

export type Sensitivity = 'low' | 'medium' | 'high';
export type Lang = 'en' | 'hi';

export interface ClaimInfo {
  en: string;
  hi: string;
  sensitivity: Sensitivity;
  kind: 'text' | 'image' | 'date' | 'bool' | 'address';
  /** A less revealing claim a verifier could ask for instead. */
  privateAlternative?: string;
}

export const CLAIMS: Record<string, Record<string, ClaimInfo>> = {
  [VCT.AADHAAR]: {
    ResidentName: { en: 'Name', hi: 'नाम', sensitivity: 'medium', kind: 'text' },
    LocalResidentName: { en: 'Name in local script', hi: 'स्थानीय लिपि में नाम', sensitivity: 'medium', kind: 'text' },
    ResidentImage: { en: 'Photo', hi: 'फ़ोटो', sensitivity: 'medium', kind: 'image' },
    Dob: { en: 'Date of birth', hi: 'जन्म तिथि', sensitivity: 'high', kind: 'date', privateAlternative: 'AgeAbove18' },
    Gender: { en: 'Gender', hi: 'लिंग', sensitivity: 'medium', kind: 'text' },
    Address: { en: 'Full address', hi: 'पूरा पता', sensitivity: 'high', kind: 'address', privateAlternative: 'District' },
    District: { en: 'District', hi: 'ज़िला', sensitivity: 'low', kind: 'text' },
    State: { en: 'State', hi: 'राज्य', sensitivity: 'low', kind: 'text' },
    Pincode: { en: 'PIN code', hi: 'पिन कोड', sensitivity: 'medium', kind: 'text' },
    MaskedUID: { en: 'Masked Aadhaar (last 4 digits)', hi: 'मास्क्ड आधार (अंतिम 4 अंक)', sensitivity: 'medium', kind: 'text' },
    AgeAbove18: { en: 'Age above 18', hi: 'आयु 18 से अधिक', sensitivity: 'low', kind: 'bool' },
    AgeAbove50: { en: 'Age above 50', hi: 'आयु 50 से अधिक', sensitivity: 'low', kind: 'bool' },
    AgeAbove60: { en: 'Age above 60', hi: 'आयु 60 से अधिक', sensitivity: 'low', kind: 'bool' },
    AgeAbove75: { en: 'Age above 75', hi: 'आयु 75 से अधिक', sensitivity: 'low', kind: 'bool' },
  },
  [VCT.PMJAY]: {
    BeneficiaryName: { en: 'Beneficiary name', hi: 'लाभार्थी का नाम', sensitivity: 'medium', kind: 'text' },
    PmjayId: { en: 'Ayushman card number', hi: 'आयुष्मान कार्ड संख्या', sensitivity: 'medium', kind: 'text' },
    Scheme: { en: 'Scheme', hi: 'योजना', sensitivity: 'low', kind: 'text' },
    Coverage: { en: 'Cover', hi: 'बीमा राशि', sensitivity: 'low', kind: 'text' },
    ValidUntil: { en: 'Valid until', hi: 'वैधता', sensitivity: 'low', kind: 'date' },
    SchemeState: { en: 'Enrolled state', hi: 'नामांकन राज्य', sensitivity: 'low', kind: 'text' },
  },
};

export const CREDENTIAL_NAMES: Record<string, { en: string; hi: string }> = {
  [VCT.AADHAAR]: { en: 'Aadhaar', hi: 'आधार' },
  [VCT.PMJAY]: { en: 'Ayushman Vay Vandana card', hi: 'आयुष्मान वय वंदना कार्ड' },
  [VCT.MANDATE]: { en: 'Permission letter', hi: 'अनुमति पत्र' },
};

export function claimLabel(vct: string, claim: string, lang: Lang = 'en'): string {
  return CLAIMS[vct]?.[claim]?.[lang] ?? claim;
}

export function claimInfo(vct: string, claim: string): ClaimInfo | undefined {
  return CLAIMS[vct]?.[claim];
}

export interface PurposeInfo {
  en: string;
  hi: string;
}

export const PURPOSES: Record<string, PurposeInfo> = {
  'healthcare.appointment': { en: 'Book a hospital appointment', hi: 'अस्पताल में अपॉइंटमेंट बुक करना' },
  'healthcare.admission': { en: 'Cashless hospital admission', hi: 'कैशलेस अस्पताल भर्ती' },
  'banking.document_collection': { en: 'Collect bank documents', hi: 'बैंक के दस्तावेज़ लेना' },
  'pension.life_certificate': { en: 'Submit pension life certificate', hi: 'पेंशन जीवन प्रमाण पत्र जमा करना' },
  'education.parental_consent': { en: "Parent's consent for a child's app", hi: 'बच्चे के ऐप के लिए माता-पिता की सहमति' },
  'issuance.pmjay_enrolment': { en: 'Get Ayushman Vay Vandana card', hi: 'आयुष्मान वय वंदना कार्ड पाना' },
  'kyc.update': { en: 'KYC update', hi: 'केवाईसी अपडेट' },
  'banking.high_value_withdrawal': { en: 'Withdraw a large amount from the bank', hi: 'बैंक से बड़ी रकम निकालना' },
  'pds.ration_collection': { en: 'Collect monthly ration (PDS nominee)', hi: 'मासिक राशन लेना (PDS नामांकित)' },
};

export const VERIFIER_CATEGORIES: Record<string, PurposeInfo> = {
  hospital: { en: 'Hospitals', hi: 'अस्पताल' },
  'hospital.pmjay': { en: 'Ayushman-empanelled hospitals', hi: 'आयुष्मान से जुड़े अस्पताल' },
  bank: { en: 'Banks', hi: 'बैंक' },
  edtech: { en: 'Learning apps', hi: 'शिक्षा ऐप' },
  issuer: { en: 'Government issuers', hi: 'सरकारी जारीकर्ता' },
  pension: { en: 'Pension offices', hi: 'पेंशन कार्यालय' },
  fps: { en: 'Ration shops (fair price shops)', hi: 'राशन की दुकानें' },
  medical_board: { en: 'District medical boards', hi: 'ज़िला मेडिकल बोर्ड' },
};

export const STATES: Record<string, PurposeInfo> = {
  RJ: { en: 'Rajasthan', hi: 'राजस्थान' },
  KA: { en: 'Karnataka', hi: 'कर्नाटक' },
  DL: { en: 'Delhi', hi: 'दिल्ली' },
  MH: { en: 'Maharashtra', hi: 'महाराष्ट्र' },
};

export function purposeLabel(code: string, lang: Lang = 'en'): string {
  return PURPOSES[code]?.[lang] ?? code;
}

/** Age predicates in UIDAI's credential, highest first. */
export const AGE_PREDICATES = [75, 60, 50, 18] as const;

export function ageOn(dob: string, now: Date): number {
  const [y, m, d] = dob.split('-').map(Number) as [number, number, number];
  let age = now.getUTCFullYear() - y;
  const beforeBirthday = now.getUTCMonth() + 1 < m || (now.getUTCMonth() + 1 === m && now.getUTCDate() < d);
  if (beforeBirthday) age -= 1;
  return age;
}

export function sensitivityScore(vct: string, claims: string[]): number {
  const weight: Record<Sensitivity, number> = { low: 1, medium: 3, high: 8 };
  return claims.reduce((n, c) => n + weight[claimInfo(vct, c)?.sensitivity ?? 'high'], 0);
}
