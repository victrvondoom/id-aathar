import type { JWK } from 'jose';

/** A registered Offline Verification Seeking Entity, with what it may ask for, per purpose. */
export interface OvseRegistration {
  id: string;
  name: string;
  name_hi: string;
  categories: string[];
  state: string;
  district: string;
  status: 'active' | 'suspended';
  /** purpose code → vct → allowed claims. */
  purposes: Record<string, Record<string, string[]>>;
  retention_days: number;
  grievance: string;
  jwk: JWK;
  /** Origins its OID4VP `response_uri` may point to. Wallets refuse to send an answer anywhere else. */
  response_origins?: string[];
  /** RS256 public key for the UIDAI Aadhaar App profile (its QR and request JWTs). Present once the key exists. */
  uidai_jwk?: JWK;
}

export interface IssuerRegistration {
  id: string;
  name: string;
  vcts: string[];
  jwks: JWK[];
  simulated: boolean;
  /** Its credentials may omit `vct` (UIDAI's Aadhaar SD-JWT); they are then of its only accredited type. */
  vct_implied?: boolean;
}

export interface AgentRegistration {
  id: string;
  did: string;
  name: string;
  provider: string;
  capabilities: string[];
  status: 'active' | 'suspended';
  human_in_loop: string;
}

export interface RegistrySnapshot {
  issuers: IssuerRegistration[];
  ovses: OvseRegistration[];
  agents: AgentRegistration[];
  /** The mandate transparency log and the key that signs its tree heads. */
  log?: { id: string; jwk: JWK };
}
