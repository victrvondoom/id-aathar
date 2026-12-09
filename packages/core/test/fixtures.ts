import {
  createRequestObject,
  claimsQuery,
  generateSigningKey,
  issueSdJwt,
  SIM_ISSUERS,
  VCT,
  type JWK,
  type OvseRegistration,
  type VerifyEnv,
} from '../src';

export const NOW = new Date('2026-12-08T10:00:00Z');

export async function makeWorld() {
  const uidai = await generateSigningKey(true);
  const nha = await generateSigningKey(true);
  const hospitalKey = await generateSigningKey(true);
  const kamla = await generateSigningKey();
  const ravi = await generateSigningKey();
  const agent = await generateSigningKey();

  const aadhaar = await issueSdJwt({
    key: uidai.privateKey,
    kid: uidai.kid,
    payload: { iss: SIM_ISSUERS.UIDAI, vct: VCT.AADHAAR, id: 'urn:uuid:1', cnf: { jwk: kamla.publicJwk }, status: { uri: 'https://x/status/1' } },
    sdClaims: {
      ResidentName: 'Kamla Devi',
      Dob: '1950-03-14',
      Gender: 'F',
      ResidentImage: 'data:image/jpeg;base64,AAAA',
      Address: { Vtc: 'Jhunjhunu', State: 'Rajasthan', Pincode: '333001' },
      District: 'Jhunjhunu',
      State: 'Rajasthan',
      MaskedUID: 'xxxx-xxxx-4821',
      AgeAbove18: true,
      AgeAbove60: true,
      AgeAbove75: true,
    },
    now: NOW,
    ttlSeconds: 365 * 86400,
  });
  const pmjay = await issueSdJwt({
    key: nha.privateKey,
    kid: nha.kid,
    payload: { iss: SIM_ISSUERS.NHA, vct: VCT.PMJAY, cnf: { jwk: kamla.publicJwk } },
    sdClaims: { BeneficiaryName: 'Kamla Devi', PmjayId: 'PMJAY-RJ-0001', Scheme: 'Ayushman Vay Vandana' },
    now: NOW,
    ttlSeconds: 365 * 86400,
  });

  const hospital: OvseRegistration = {
    id: 'ovse:drishti-eye-hospital',
    name: 'Drishti Eye Hospital (demo)',
    name_hi: 'दृष्टि नेत्र अस्पताल (डेमो)',
    categories: ['hospital', 'hospital.pmjay'],
    state: 'RJ',
    district: 'Jhunjhunu',
    status: 'active',
    purposes: {
      'healthcare.appointment': {
        [VCT.AADHAAR]: ['ResidentName', 'ResidentImage', 'AgeAbove60', 'AgeAbove75', 'District', 'Dob'],
        [VCT.PMJAY]: ['BeneficiaryName', 'PmjayId', 'Scheme'],
      },
    },
    retention_days: 180,
    grievance: 'dpo@drishti.example',
    jwk: hospitalKey.publicJwk,
  };

  const mandateDb = new Map<string, { revoked: boolean; uses: number; maxUses: number }>();
  const agents = new Set<string>();

  const issuerKeys: Record<string, JWK> = { [SIM_ISSUERS.UIDAI]: uidai.publicJwk, [SIM_ISSUERS.NHA]: nha.publicJwk };
  const env: VerifyEnv = {
    now: NOW,
    resolveIssuerJwk: async (iss) => {
      const k = issuerKeys[iss];
      if (!k) throw new Error('unknown issuer');
      return k;
    },
    issuerAccreditedFor: async (iss, vct) => (iss === SIM_ISSUERS.UIDAI && vct === VCT.AADHAAR) || (iss === SIM_ISSUERS.NHA && vct === VCT.PMJAY),
    mandateState: async (jti) => {
      const m = mandateDb.get(jti);
      return m ? { registered: true, ...m } : { registered: false, revoked: false, uses: 0, maxUses: 0 };
    },
    agentRegistration: async (did) => (agents.has(did) ? { registered: true, name: 'Sahayak', provider: 'Demo Labs' } : { registered: false }),
  };

  async function hospitalRequest(claimSets: string[][] = [['ResidentName', 'ResidentImage', 'AgeAbove75']], withPmjay = false) {
    const credentials = [claimsQuery('aadhaar', VCT.AADHAAR, claimSets)];
    if (withPmjay) credentials.push(claimsQuery('pmjay', VCT.PMJAY, [['PmjayId', 'Scheme']]));
    return createRequestObject({
      key: hospitalKey.privateKey,
      clientId: hospital.id,
      clientName: hospital.name,
      category: hospital.categories,
      state: 'RJ',
      responseUri: 'https://x/response',
      dcql: { credentials },
      purpose: { code: 'healthcare.appointment', text_en: 'Book a cataract consultation', text_hi: 'मोतियाबिंद जाँच बुक करना' },
      now: NOW,
    });
  }

  return { uidai, nha, hospitalKey, kamla, ravi, agent, aadhaar, pmjay, hospital, env, mandateDb, agents, hospitalRequest };
}

export const HOSPITAL_SCOPE = {
  claims: { [VCT.AADHAAR]: ['ResidentName', 'ResidentImage', 'AgeAbove75'], [VCT.PMJAY]: ['PmjayId', 'Scheme'] },
  purposes: ['healthcare.appointment'],
  verifier_categories: ['hospital.pmjay'],
  states: ['RJ'],
};
