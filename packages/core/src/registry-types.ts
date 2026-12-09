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
}

export interface IssuerRegistration {
  id: string;
  name: string;
  vcts: string[];
  jwks: JWK[];
  simulated: boolean;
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
}
