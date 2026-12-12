import { useCallback, useEffect, useRef, useState } from 'react';
import * as C from '@pratinidhi/core';
import { api } from './api';

export type FlowState =
  | { kind: 'loading' }
  | { kind: 'live'; data: C.FlowSnapshot; at: number }
  /** A failed refresh keeps the last good snapshot on screen, labelled stale. */
  | { kind: 'stale'; data: C.FlowSnapshot; at: number }
  | { kind: 'unavailable' };

/**
 * Polls the control-room snapshot while the page is visible. One request in flight; a hung read is abandoned after
 * 8 s and counts as a failure. `refresh()` asks for a fresh read now (after the person acts on something).
 */
export function useFlow(intervalMs = 1500): { state: FlowState; refresh: () => void } {
  const [state, setState] = useState<FlowState>({ kind: 'loading' });
  const kick = useRef<() => void>(() => {});
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | undefined;
    const tick = async () => {
      clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      ctrl?.abort();
      const ac = new AbortController();
      ctrl = ac;
      let timedOut = false;
      const deadline = setTimeout(() => { timedOut = true; ac.abort(); }, 8000);
      try {
        const r = await fetch('/api/flow', { signal: ac.signal, cache: 'no-store' });
        const data = C.parseFlow(r.ok ? await r.json() : null);
        clearTimeout(deadline);
        if (!live) return;
        if (!data) throw new Error('flow.invalid');
        setState({ kind: 'live', data, at: Date.now() });
      } catch {
        clearTimeout(deadline);
        if (!live || (ac.signal.aborted && !timedOut)) return;
        setState((s) => (s.kind === 'live' || s.kind === 'stale' ? { ...s, kind: 'stale' } : { kind: 'unavailable' }));
      }
      if (live) timer = setTimeout(tick, intervalMs);
    };
    kick.current = () => void tick();
    const onVisible = () => { if (document.visibilityState === 'visible') void tick(); };
    void tick();
    document.addEventListener('visibilitychange', onVisible);
    addEventListener('online', onVisible);
    return () => {
      live = false; clearTimeout(timer); ctrl?.abort();
      document.removeEventListener('visibilitychange', onVisible);
      removeEventListener('online', onVisible);
    };
  }, [intervalMs]);
  const refresh = useCallback(() => kick.current(), []);
  return { state, refresh };
}

export type SimState = { running: boolean; error: string | null; steps: number };

/**
 * Drives the simulated residents: one server tick every `everyMs` while running and the tab is visible. Stops by
 * itself after `maxSteps` (so a forgotten tab does not run all day) or on an error, and says which.
 */
export function useSimulation(onStep: () => void, everyMs = 2200, maxSteps = 120) {
  const [sim, setSim] = useState<SimState>({ running: false, error: null, steps: 0 });
  const running = useRef(false);
  const steps = useRef(0);
  const step = useCallback(async () => {
    try {
      await api('/api/demo/traffic', {});
      steps.current += 1;
      setSim((s) => ({ ...s, steps: steps.current, error: null }));
      onStep();
      return true;
    } catch (e) {
      running.current = false;
      setSim((s) => ({ ...s, running: false, error: (e as Error).message }));
      return false;
    }
  }, [onStep]);
  useEffect(() => {
    if (!sim.running) return;
    let timer: ReturnType<typeof setTimeout>;
    let alive = true;
    const loop = async () => {
      if (!alive || !running.current) return;
      if (document.visibilityState === 'visible') {
        if (!(await step())) return;
        if (steps.current >= maxSteps) { running.current = false; setSim((s) => ({ ...s, running: false })); return; }
      }
      if (alive) timer = setTimeout(loop, everyMs);
    };
    void loop();
    return () => { alive = false; clearTimeout(timer); };
  }, [sim.running, step, everyMs, maxSteps]);
  const start = useCallback(() => { running.current = true; steps.current = 0; setSim({ running: true, error: null, steps: 0 }); }, []);
  const stop = useCallback(() => { running.current = false; setSim((s) => ({ ...s, running: false })); }, []);
  return { sim, start, stop, step };
}

export async function answerSimAsk(id: string, decision: 'approve' | 'decline') {
  return api<{ decision: string; verified: boolean; code?: string | null }>(`/api/demo/traffic/asks/${encodeURIComponent(id)}`, { decision });
}

/** Checks a ledger row's inclusion proof against the log's current root, on this device. */
export async function checkInclusion(index: number) {
  const p = await api<{ index: number; tree_size: number; leaf: string; inclusion_proof: string[]; root_hash: string }>(`/api/status/log/proof?index=${index}`);
  return { ok: await C.verifyInclusion(p.leaf, p.index, p.tree_size, p.inclusion_proof, p.root_hash), size: p.tree_size, hashes: p.inclusion_proof.length, root: p.root_hash };
}

/** Checks that the log only grew between two sizes (nothing rewritten or dropped), on this device. */
export async function checkConsistency(from: number, fromRoot: string) {
  const p = await api<{ from: number; to: number; consistency_proof: string[]; from_root: string; to_root: string }>(`/api/status/log/consistency?from=${from}`);
  // The old root is the one this page saw earlier, not the one the server sends now.
  const ok = p.from_root === fromRoot && await C.verifyConsistency(p.from, p.to, fromRoot, p.to_root, p.consistency_proof);
  return { ok, from: p.from, to: p.to, hashes: p.consistency_proof.length, root: p.to_root };
}

/** The ledger as CSV (the same rows as the sheet), built on this device. */
export function ledgerCsv(rows: C.FlowLedgerRow[]): string {
  const esc = (v: string | number | null) => { const s = v === null ? '' : String(v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"` : s; };
  const head = ['#', 'Time', 'Event', 'Letter', 'Delegate', 'Uses', 'Status'];
  return [head, ...rows.map((r) => [r.index, r.at, r.type, r.label, r.delegate, r.uses, r.status])].map((r) => r.map(esc).join(',')).join('\n') + '\n';
}
