import type * as C from '@pratinidhi/core';

/**
 * Device-only Seva state. Holds ids, policy versions/digests and a request reference: no identity
 * values, no credential or presentation tokens. Survives reloads and interrupted steps.
 */
const DETOUR = 'pratinidhi.seva.detour';
const LAST = 'pratinidhi.seva.last';

export interface LastSevaRequest { profile: string; serviceId: string; ref: string; requestUri: string; at: string }

const read = <T,>(k: string): T | null => { try { return JSON.parse(localStorage.getItem(k) ?? 'null') as T | null; } catch { return null; } };

export const loadDetour = () => read<C.SavedSevaJourney>(DETOUR);
export const saveDetour = (j: C.SavedSevaJourney) => localStorage.setItem(DETOUR, JSON.stringify(j));
export const clearDetour = () => localStorage.removeItem(DETOUR);

export function loadLastRequest(profile: string, serviceId: string): LastSevaRequest | null {
  const all = read<Record<string, LastSevaRequest>>(LAST) ?? {};
  const r = all[`${profile}|${serviceId}`];
  return r && r.profile === profile && r.serviceId === serviceId ? r : null;
}
export function saveLastRequest(r: LastSevaRequest) {
  const all = read<Record<string, LastSevaRequest>>(LAST) ?? {};
  all[`${r.profile}|${r.serviceId}`] = r;
  localStorage.setItem(LAST, JSON.stringify(all));
}
export function forgetLastRequest(profile: string, serviceId: string) {
  const all = read<Record<string, LastSevaRequest>>(LAST) ?? {};
  delete all[`${profile}|${serviceId}`];
  localStorage.setItem(LAST, JSON.stringify(all));
}

/** Only same-app Seva paths are accepted as a return target (no open redirect). */
export function safeReturn(v: string | null): string | null {
  if (!v || !v.startsWith('/services?') || v.includes('//') || v.length > 200) return null;
  return v;
}

/** What the server says about a journey (`GET /api/services/journeys/:rid`). */
export interface JourneyResponse {
  request_ref: string;
  service: { id: string; policy_version: string; policy_digest: string };
  current_policy: { version: string; digest: string } | null;
  verifier: { id: string; name?: string; name_hi?: string };
  verification: { status: 'pending' | 'verified' | 'rejected'; errorCode?: string; checks: Array<{ id: string; ok: boolean }> };
  consent: null | {
    receipt_jti: string; receipt_sha256: string; retention_days: number;
    actor: { kind: 'self' | 'delegate'; delegates: Array<{ name: string; kind: string }> };
    disclosed: Array<{ vct: string; claims: string[] }>;
  };
  action: C.ServiceActionRecord | null;
  action_error: string | null;
  journey: C.JourneyView;
}
