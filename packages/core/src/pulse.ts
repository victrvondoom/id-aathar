/**
 * Trust pulse: whole-system aggregate counters a verifier network can publish without revealing anyone.
 * Shared by the server (which counts) and the web app (which shows the numbers and labels the events).
 */
export const PULSE_COUNTERS = [
  'credentials_issued',
  'presentations_verified',
  'presentations_refused',
  'mandates_granted',
  'mandate_uses',
  'mandates_revoked',
  'recoveries_completed',
] as const;
export type PulseCounter = (typeof PULSE_COUNTERS)[number];

export interface PulseEvent { type: string; ts: string }
export interface PulseSnapshot {
  /** When counting began (first start, or the state file's own start). */
  since: string;
  counters: Record<PulseCounter, number>;
  /** Permission letters that are registered, unrevoked, unexpired and awake. */
  active_mandates: number;
  /** Size of the transparency log (RFC 6962 Merkle tree). */
  tree_size: number;
  /** Newest first; type and time only. */
  recent: PulseEvent[];
}

const EVENT_LABELS: Record<string, { en: string; hi: string; tone: 'grant' | 'use' | 'revoke' | 'guard' }> = {
  'mandate.registered': { en: 'Permission letter granted', hi: 'अनुमति पत्र दिया गया', tone: 'grant' },
  'mandate.used': { en: 'Permission letter used', hi: 'अनुमति पत्र उपयोग हुआ', tone: 'use' },
  'mandate.revoked': { en: 'Permission letter revoked', hi: 'अनुमति पत्र रद्द', tone: 'revoke' },
  'mandate.activated': { en: 'Sleeping letter woken', hi: 'सुप्त पत्र सक्रिय', tone: 'guard' },
  'guardians.set': { en: 'Guardians chosen', hi: 'संरक्षक चुने गए', tone: 'guard' },
  'guardians.pending': { en: 'Guardian change waiting', hi: 'संरक्षक बदलाव प्रतीक्षा में', tone: 'guard' },
  'recovery.completed': { en: 'Aadhaar moved to a new phone', hi: 'आधार नए फ़ोन पर', tone: 'guard' },
};

/** A readable label for a transparency-log event type; unknown types are shown as they are, never dropped. */
export function describePulseEvent(type: string): { en: string; hi: string; tone: 'grant' | 'use' | 'revoke' | 'guard' } {
  // Own keys only: 'constructor' or '__proto__' must fall back like any other unknown type.
  return Object.hasOwn(EVENT_LABELS, type) ? EVENT_LABELS[type]! : { en: type, hi: type, tone: 'guard' };
}

/** Narrows an untrusted JSON value to a PulseSnapshot, or returns null. */
export function parsePulse(v: unknown): PulseSnapshot | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const c = o.counters as Record<string, unknown> | undefined;
  if (typeof o.since !== 'string' || !c || typeof c !== 'object') return null;
  if (!PULSE_COUNTERS.every((k) => Number.isSafeInteger(c[k]) && (c[k] as number) >= 0)) return null;
  const count = (x: unknown) => Number.isSafeInteger(x) && (x as number) >= 0;
  if (!count(o.active_mandates) || !count(o.tree_size) || !Array.isArray(o.recent)) return null;
  const recent = o.recent.filter((e): e is PulseEvent => !!e && typeof e === 'object' && typeof (e as PulseEvent).type === 'string' && typeof (e as PulseEvent).ts === 'string').slice(0, 20);
  return { since: o.since, counters: Object.fromEntries(PULSE_COUNTERS.map((k) => [k, c[k] as number])) as Record<PulseCounter, number>, active_mandates: o.active_mandates as number, tree_size: o.tree_size as number, recent };
}
