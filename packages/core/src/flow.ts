/**
 * Control room snapshot (GET /api/flow): one read of the whole network, for the live operations canvas.
 * Built from the server's own records each time it is asked: verifier sessions, open co-sign asks, the mandate
 * registry and the transparency log. It carries labels, states, codes and times only: no claim values, no tokens,
 * no keys, no DIDs.
 */
import { PULSE_COUNTERS, type PulseCounter } from './pulse';

export type FlowRequestStatus = 'waiting' | 'checking' | 'verified' | 'refused';
export type FlowLedgerStatus = 'granted' | 'used' | 'void' | 'woke' | 'info';

export interface FlowSource {
  id: string; name: string; name_hi: string; categories: string[];
  waiting: number; verified: number; refused: number;
  /** Newest request this verifier opened, or null. */
  last_at: string | null;
}
export interface FlowRequest {
  /** Short display reference (not the full request id). */
  ref: string; source: string; purpose: string; status: FlowRequestStatus;
  actor: 'self' | 'delegate' | 'agent' | null; error: string | null; at: string; sim: boolean;
}
export interface FlowMinute { minute: string; opened: number; verified: number; refused: number; waiting: number }
export interface FlowAsk {
  /** Present only for questions the simulated family can answer from the control room. */
  id: string | null;
  kind: 'cosign' | 'presence'; label: string; verifier: string; verifier_hi: string; from: string; purpose: string;
  answered: number; of: number; at: string; sim: boolean;
}
export interface FlowLedgerRow {
  index: number; type: string; at: string; status: FlowLedgerStatus;
  label: string | null; delegate: string | null; delegate_kind: 'human' | 'ai_agent' | null; uses: string | null;
}
export interface FlowSimEvent { at: string; kind: string; ok: boolean | null; source: string; detail: string }
export interface FlowSnapshot {
  at: string;
  sources: FlowSource[];
  requests: FlowRequest[];
  minutes: FlowMinute[];
  asks: FlowAsk[];
  ledger: FlowLedgerRow[];
  letters: { active: number; registered: number; revoked: number; dormant: number };
  agent: { letters: number; tasks: Array<{ instruction: string; ok: boolean; steps: number; passed: number; at: string | null }> };
  tree: { size: number; root: string };
  counters: Record<PulseCounter, number>;
  /** Simulated residents: present when the server runs in demo mode. */
  sim: { enabled: boolean; rounds: number; waiting: number; open_asks: number; blocked_on_phone: number; events: FlowSimEvent[] };
}

type J = Record<string, unknown>;
const isObj = (x: unknown): x is J => !!x && typeof x === 'object' && !Array.isArray(x);
const str = (x: unknown, max = 400): x is string => typeof x === 'string' && x.length <= max;
const count = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const strOrNull = (x: unknown) => x === null || str(x);
const list = <T>(x: unknown, max: number, ok: (v: J) => boolean): T[] | null => {
  if (!Array.isArray(x) || x.length > max) return null;
  return x.every((v) => isObj(v) && ok(v)) ? (x as T[]) : null;
};
const oneOf = <T extends string>(x: unknown, values: readonly T[]): x is T => values.includes(x as T);

/** Narrows an untrusted JSON value to a FlowSnapshot, or returns null. Unknown fields are dropped by the type only. */
export function parseFlow(v: unknown): FlowSnapshot | null {
  if (!isObj(v) || !str(v.at, 40)) return null;
  const sources = list<FlowSource>(v.sources, 50, (s) => str(s.id, 100) && str(s.name) && str(s.name_hi) && Array.isArray(s.categories)
    && count(s.waiting) && count(s.verified) && count(s.refused) && strOrNull(s.last_at));
  const requests = list<FlowRequest>(v.requests, 200, (r) => str(r.ref, 20) && str(r.source, 100) && str(r.purpose, 100)
    && oneOf(r.status, ['waiting', 'checking', 'verified', 'refused'] as const) && (r.actor === null || oneOf(r.actor, ['self', 'delegate', 'agent'] as const))
    && strOrNull(r.error) && str(r.at, 40) && typeof r.sim === 'boolean');
  const minutes = list<FlowMinute>(v.minutes, 120, (m) => str(m.minute, 40) && count(m.opened) && count(m.verified) && count(m.refused) && count(m.waiting));
  const asks = list<FlowAsk>(v.asks, 100, (a) => strOrNull(a.id) && oneOf(a.kind, ['cosign', 'presence'] as const) && str(a.label) && str(a.verifier) && str(a.verifier_hi)
    && str(a.from) && str(a.purpose, 100) && count(a.answered) && count(a.of) && str(a.at, 40) && typeof a.sim === 'boolean');
  const ledger = list<FlowLedgerRow>(v.ledger, 500, (l) => count(l.index) && str(l.type, 100) && str(l.at, 40)
    && oneOf(l.status, ['granted', 'used', 'void', 'woke', 'info'] as const) && strOrNull(l.label) && strOrNull(l.delegate)
    && (l.delegate_kind === null || oneOf(l.delegate_kind, ['human', 'ai_agent'] as const)) && strOrNull(l.uses));
  const letters = isObj(v.letters) && count(v.letters.active) && count(v.letters.registered) && count(v.letters.revoked) && count(v.letters.dormant) ? v.letters : null;
  const agent = isObj(v.agent) && count(v.agent.letters) ? list<FlowSnapshot['agent']['tasks'][number]>(v.agent.tasks, 50, (t) => str(t.instruction, 600) && typeof t.ok === 'boolean' && count(t.steps) && count(t.passed) && strOrNull(t.at)) : null;
  const tree = isObj(v.tree) && count(v.tree.size) && str(v.tree.root, 100) ? v.tree : null;
  const c = v.counters;
  const counters = isObj(c) && PULSE_COUNTERS.every((k) => count(c[k])) ? c : null;
  const sim = isObj(v.sim) && typeof v.sim.enabled === 'boolean' && count(v.sim.rounds) && count(v.sim.waiting) && count(v.sim.open_asks) && count(v.sim.blocked_on_phone)
    ? list<FlowSimEvent>(v.sim.events, 60, (e) => str(e.at, 40) && str(e.kind, 60) && (e.ok === null || typeof e.ok === 'boolean') && str(e.source, 100) && str(e.detail, 400)) : null;
  if (!sources || !requests || !minutes || !asks || !ledger || !letters || !agent || !tree || !counters || !sim) return null;
  const s = v.sim as J;
  return {
    at: v.at, sources, requests, minutes, asks, ledger, letters: letters as FlowSnapshot['letters'],
    agent: { letters: (v.agent as J).letters as number, tasks: agent }, tree: tree as FlowSnapshot['tree'],
    counters: Object.fromEntries(PULSE_COUNTERS.map((k) => [k, (counters as J)[k] as number])) as Record<PulseCounter, number>,
    sim: { enabled: s.enabled as boolean, rounds: s.rounds as number, waiting: s.waiting as number, open_asks: s.open_asks as number, blocked_on_phone: s.blocked_on_phone as number, events: sim },
  };
}

/** Ledger state for a transparency-log event type. */
export function ledgerStatus(type: string): FlowLedgerStatus {
  return type === 'mandate.registered' ? 'granted' : type === 'mandate.used' ? 'used' : type === 'mandate.revoked' ? 'void' : type === 'mandate.activated' ? 'woke' : 'info';
}

/** Plain-language reason for a verifier refusal code (falls back to the code itself). */
const REASONS: Record<string, { en: string; hi: string }> = {
  'status.consume_failed': { en: 'Letter already used up', hi: 'पत्र का उपयोग पूरा हो चुका' },
  'status.exhausted': { en: 'Letter already used up', hi: 'पत्र का उपयोग पूरा हो चुका' },
  'status.revoked': { en: 'Letter was cancelled', hi: 'पत्र रद्द किया गया' },
  'mandate.revoked': { en: 'Letter was cancelled', hi: 'पत्र रद्द किया गया' },
  'scope.purpose': { en: 'Letter does not cover this purpose', hi: 'पत्र इस काम के लिए नहीं है' },
  'scope.verifier_category': { en: 'Letter does not cover this office', hi: 'पत्र इस दफ़्तर के लिए नहीं है' },
  'scope.verifier': { en: 'Letter does not cover this office', hi: 'पत्र इस दफ़्तर के लिए नहीं है' },
  'scope.claims': { en: 'Asked for more than the letter allows', hi: 'पत्र से ज़्यादा जानकारी माँगी' },
  'presence.missing': { en: 'Needs the person\'s own proof of life', hi: 'व्यक्ति का स्वयं का जीवन प्रमाण चाहिए' },
  'cosign.insufficient': { en: 'Family co-sign missing', hi: 'परिवार की सह-स्वीकृति नहीं' },
};
export function describeRefusal(code: string | null): { en: string; hi: string } {
  if (!code) return { en: 'Refused', hi: 'अस्वीकृत' };
  if (Object.hasOwn(REASONS, code)) return REASONS[code]!;
  if (code.startsWith('scope.')) return { en: 'Outside the letter\'s scope', hi: 'पत्र के दायरे से बाहर' };
  if (code.startsWith('presence.')) return REASONS['presence.missing']!;
  if (code.startsWith('cosign.')) return REASONS['cosign.insufficient']!;
  if (code.includes('revoked')) return REASONS['status.revoked']!;
  return { en: code, hi: code };
}
