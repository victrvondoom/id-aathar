import { useEffect, useState } from 'react';
import * as C from '@pratinidhi/core';

export type PulseState =
  | { kind: 'loading' }
  | { kind: 'live'; data: C.PulseSnapshot; at: number }
  /** The last good reading is kept when a refresh fails (offline, server restarting); it is labelled stale. */
  | { kind: 'stale'; data: C.PulseSnapshot; at: number }
  | { kind: 'unavailable' };

/**
 * Reads the server's trust pulse and refreshes it while the page is visible. One request in flight at a time,
 * aborted on unmount; a hidden tab stops polling and refreshes as soon as it is shown again.
 */
export function usePulse(intervalMs = 4000): PulseState {
  const [state, setState] = useState<PulseState>({ kind: 'loading' });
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
      // A reading that hangs (headers or body) is abandoned after 8 s and counted as a failure, so polling goes on.
      let timedOut = false;
      const deadline = setTimeout(() => { timedOut = true; ac.abort(); }, 8000);
      try {
        const r = await fetch('/api/pulse', { signal: ac.signal, cache: 'no-store' });
        const data = C.parsePulse(r.ok ? await r.json() : null);
        clearTimeout(deadline);
        if (!live) return;
        if (!data) throw new Error('pulse.invalid');
        setState({ kind: 'live', data, at: Date.now() });
      } catch (e) {
        clearTimeout(deadline);
        if (!live || (ac.signal.aborted && !timedOut)) return; // superseded or unmounted: a newer request owns the state
        setState((s) => (s.kind === 'live' || s.kind === 'stale' ? { ...s, kind: 'stale' } : { kind: 'unavailable' }));
      }
      if (live) timer = setTimeout(tick, intervalMs);
    };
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
  return state;
}

/** "12 s ago", "3 min ago": short relative time for the activity feed. */
export function ago(ts: string, now: number, lang: C.Lang): string {
  const s = Math.max(0, Math.round((now - Date.parse(ts)) / 1000));
  if (Number.isNaN(s)) return '';
  if (s < 60) return lang === 'hi' ? `${s} से. पहले` : `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return lang === 'hi' ? `${m} मिनट पहले` : `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return lang === 'hi' ? `${h} घंटे पहले` : `${h} h ago`;
  return lang === 'hi' ? `${Math.round(h / 24)} दिन पहले` : `${Math.round(h / 24)} d ago`;
}
