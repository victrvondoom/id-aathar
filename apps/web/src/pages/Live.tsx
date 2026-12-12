import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import * as C from '@pratinidhi/core';
import { useLang } from '../lib/i18n';
import { answerSimAsk, useFlow, useSimulation } from '../lib/flow';
import { ago } from '../lib/pulse';
import { Shell } from '../ui/Shell';
import {
  AgentNode, AskDialog, AuditNode, DecisionTile, LedgerNode, LettersNode, NeedsYouNode, ReportsNode, SOURCE_ROW_H, SOURCE_ROW_TOP, SOURCE_TONE, SourcesNode, VerifierNode,
} from '../ui/FlowNodes';

// ---------------------------------------------------------------- layout (world coordinates)
const W = 2120, H = 1400;
type Box = { x: number; y: number; w: number; h: number };
const L = {
  audit: { x: 40, y: 40, w: 330, h: 170 },
  needs: { x: 760, y: 34, w: 380, h: 176 },
  letters: { x: 1300, y: 40, w: 320, h: 150 },
  agent: { x: 1680, y: 40, w: 400, h: 150 },
  sources: { x: 40, y: 300, w: 430, h: 700 },
  verifier: { x: 600, y: 330, w: 640, h: 520 },
  ledger: { x: 1340, y: 270, w: 740, h: 600 },
  reports: { x: 1340, y: 930, w: 740, h: 440 },
  tiles: { x: 560, y: 1010, w: 720, h: 290 },
} satisfies Record<string, Box>;
const TILE_W = 132, TILE_H = 84, TILE_COLS = 5;
const tilePos = (i: number) => ({ x: L.tiles.x + 6 + (i % TILE_COLS) * (TILE_W + 13), y: L.tiles.y + 70 + Math.floor(i / TILE_COLS) * (TILE_H + 40) });

/** A smooth horizontal-tangent curve, as on node editors. */
const curve = (x1: number, y1: number, x2: number, y2: number) => {
  const dx = Math.max(40, Math.abs(x2 - x1) * 0.5);
  return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
};
const vcurve = (x1: number, y1: number, x2: number, y2: number) => {
  const dy = Math.max(30, Math.abs(y2 - y1) * 0.5);
  return `M${x1},${y1} C${x1},${y1 + (y2 > y1 ? dy : -dy)} ${x2},${y2 + (y2 > y1 ? -dy : dy)} ${x2},${y2}`;
};
/** Orthogonal elbow with rounded corners. */
const elbow = (pts: Array<[number, number]>, r = 14) => {
  let d = `M${pts[0]![0]},${pts[0]![1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1]!, [x, y] = pts[i]!, [nx, ny] = pts[i + 1]!;
    const a = [Math.sign(x - px), Math.sign(y - py)], b = [Math.sign(nx - x), Math.sign(ny - y)];
    d += ` L${x - a[0]! * r},${y - a[1]! * r} Q${x},${y} ${x + b[0]! * r},${y + b[1]! * r}`;
  }
  const last = pts[pts.length - 1]!;
  return `${d} L${last[0]},${last[1]}`;
};

type Edge = { id: string; d: string; color: string; label?: string; lx?: number; ly?: number; dashed?: boolean };
function edgesFor(f: C.FlowSnapshot, tiles: number, anchors: Record<string, number>): Edge[] {
  const v = L.verifier, s = L.sources;
  const out: Edge[] = f.sources.map((src, i) => {
    // Measured from the rendered row (see Canvas); the fallback is close to the usual header height.
    const y1 = anchors[src.id] ?? s.y + SOURCE_ROW_TOP + i * SOURCE_ROW_H + SOURCE_ROW_H / 2;
    return { id: `src:${src.id}`, d: curve(s.x + s.w, y1, v.x, v.y + 120 + i * 34), color: (SOURCE_TONE[src.id] ?? SOURCE_TONE.scam!).stroke, dashed: src.id === 'scam' };
  });
  out.push(
    { id: 'posts', d: curve(v.x + v.w, v.y + 150, L.ledger.x, L.ledger.y + 150), color: '#0b7a6e', label: 'Posts', lx: v.x + v.w + 50, ly: v.y + 140 },
    { id: 'unsure', d: vcurve(v.x + 330, v.y, L.needs.x + 190, L.needs.y + L.needs.h), color: '#e8631a', label: 'Unsure → asks', lx: v.x + 280, ly: v.y - 64 },
    { id: 'after-ok', d: elbow([[L.needs.x + L.needs.w, L.needs.y + 120], [L.ledger.x + 520, L.needs.y + 120], [L.ledger.x + 520, L.ledger.y]]), color: '#0b7a6e', label: 'After your OK', lx: L.ledger.x + 420, ly: L.needs.y + 108, dashed: true },
    { id: 'hashes', d: elbow([[L.audit.x + 165, L.audit.y + L.audit.h], [L.audit.x + 165, 250], [L.ledger.x - 50, 250], [L.ledger.x - 50, L.ledger.y + 60], [L.ledger.x, L.ledger.y + 60]]), color: '#8a8699', label: 'Every entry hashed', lx: L.audit.x + 360, ly: 238 },
    { id: 'status', d: vcurve(L.letters.x + 120, L.letters.y + L.letters.h, v.x + v.w - 80, v.y), color: '#6a43c2', label: 'Letter status', lx: L.letters.x - 30, ly: 268 },
    { id: 'agent', d: vcurve(L.agent.x + 60, L.agent.y + L.agent.h, v.x + v.w - 30, v.y), color: '#6a43c2', dashed: true },
    { id: 'report', d: vcurve(L.ledger.x + 370, L.ledger.y + L.ledger.h, L.reports.x + 370, L.reports.y), color: '#0b7a6e', label: 'Reports', lx: L.ledger.x + 380, ly: L.ledger.y + L.ledger.h + 34 },
  );
  // A tree from the verifier down to each decision tile.
  const trunkY = L.tiles.y + 30;
  for (let i = 0; i < tiles; i++) {
    const p = tilePos(i);
    const top = i < TILE_COLS ? trunkY : p.y - 22;
    const from: [number, number] = i < TILE_COLS ? [v.x + v.w / 2, v.y + v.h] : [p.x + TILE_W / 2, p.y - 40];
    out.push({ id: `tile:${i}`, d: i < TILE_COLS ? elbow([from, [from[0], top], [p.x + TILE_W / 2, top], [p.x + TILE_W / 2, p.y]]) : `M${from[0]},${from[1]} L${p.x + TILE_W / 2},${p.y}`, color: '#b8b3c7' });
  }
  return out;
}

// ---------------------------------------------------------------- packets: one dot per real change between snapshots
type Packet = { id: number; edge: string; color: string };
function diffPackets(prev: C.FlowSnapshot | null, next: C.FlowSnapshot): Array<Omit<Packet, 'id'>> {
  if (!prev) return [];
  const out: Array<Omit<Packet, 'id'>> = [];
  const before = new Map(prev.requests.map((r) => [r.ref, r.status]));
  for (const r of next.requests) {
    const was = before.get(r.ref);
    const stroke = (SOURCE_TONE[r.source] ?? SOURCE_TONE.scam!).stroke;
    if (was === undefined) out.push({ edge: `src:${r.source}`, color: stroke });
    else if (was !== r.status && r.status === 'verified') out.push({ edge: 'tile:0', color: '#0b7a6e' });
    else if (was !== r.status && r.status === 'refused') out.push({ edge: 'tile:0', color: '#c0262d' });
  }
  const top = prev.ledger[0]?.index ?? -1;
  const fresh = next.ledger.filter((l) => l.index > top);
  for (const l of fresh.slice(0, 4)) out.push({ edge: 'posts', color: l.status === 'void' ? '#c0262d' : '#0b7a6e' });
  if (fresh.length) out.push({ edge: 'hashes', color: '#8a8699' }, { edge: 'report', color: '#0b7a6e' });
  if (next.asks.length > prev.asks.length) out.push({ edge: 'unsure', color: '#e8631a' });
  if (next.asks.length < prev.asks.length) out.push({ edge: 'after-ok', color: '#0b7a6e' });
  return out.slice(0, 16);
}

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
function useWide() {
  const q = '(min-width: 1024px)';
  const [wide, setWide] = useState(() => typeof matchMedia === 'function' && matchMedia(q).matches);
  useEffect(() => { const m = matchMedia(q); const f = () => setWide(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return wide;
}

// ---------------------------------------------------------------- page
export function LivePage() {
  const { lang, t } = useLang();
  const { state, refresh } = useFlow(1500);
  const { sim, start, stop, step } = useSimulation(refresh);
  const [asking, setAsking] = useState(false);
  const [ledgerFull, setLedgerFull] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  const wide = useWide();
  const closeAsk = useCallback(() => setAsking(false), []);
  const closeLedger = useCallback(() => setLedgerFull(false), []);
  const f = state.kind === 'live' || state.kind === 'stale' ? state.data : null;

  const answer = useCallback(async (id: string, d: 'approve' | 'decline') => {
    try {
      const r = await answerSimAsk(id, d);
      refresh();
      return d === 'decline' ? t('Declined. Ravi is told, and the withdrawal is never attempted.', 'अस्वीकार किया। रवि को बताया गया; निकासी का प्रयास नहीं होगा।')
        : r.verified ? t('Approved and signed. The bank checked both signatures and verified the withdrawal.', 'स्वीकृत और हस्ताक्षरित। बैंक ने दोनों हस्ताक्षर जाँचे और निकासी सत्यापित की।')
          : t(`Approved, but the bank refused: ${C.describeRefusal(r.code ?? null).en}.`, `स्वीकृत, पर बैंक ने अस्वीकार किया: ${C.describeRefusal(r.code ?? null).hi}।`);
    } catch (e) { refresh(); return (e as Error).message; }
  }, [refresh, t]);

  return (
    <Shell title={t('Control room', 'नियंत्रण कक्ष')} hero={
      <div className="mx-auto max-w-6xl px-4 pt-6 pb-1">
        <h1 className="rise text-3xl font-bold tracking-tight md:text-4xl gradient-text">{t('Control room', 'नियंत्रण कक्ष')}</h1>
        <p className="rise mt-1 max-w-3xl text-lg text-[#4b4760]" style={{ animationDelay: '80ms' }}>
          {t('Every request, decision and permission letter on this server, live. Simulated residents (marked sim) use the same public API as real wallets: the verifier decides every outcome.',
            'इस सर्वर का हर अनुरोध, निर्णय और अनुमति पत्र, लाइव। सिम्युलेटेड निवासी (sim) असली वॉलेट जैसी ही सार्वजनिक API उपयोग करते हैं: हर परिणाम सत्यापक तय करता है।')}
        </p>
      </div>
    }>
      <div className="flow-bleed">
        <Toolbar state={state} now={now} sim={sim} simEnabled={!!f?.sim.enabled} rounds={f?.sim.rounds ?? 0} onStart={start} onStop={stop} onStep={() => void step()} />
        {!f ? (
          <div className="card mt-3 grid h-72 place-items-center text-[#6b6780]" data-testid="flow-loading">
            {state.kind === 'unavailable' ? t('The server cannot be reached. Retrying…', 'सर्वर तक नहीं पहुँच पा रहे। फिर कोशिश…') : <span className="shimmer h-6 w-56 rounded-full" />}
          </div>
        ) : wide ? (
          <Canvas f={f} now={now} onAsk={() => setAsking(true)} onLedgerFull={() => setLedgerFull(true)} />
        ) : (
          <Stacked f={f} now={now} onAsk={() => setAsking(true)} />
        )}
        {f && <p className="mt-2 px-1 text-xs text-[#6b6780]">{t('Drag to move around, scroll or use − / + to zoom. Snapshot', 'घुमाने के लिए खींचें, ज़ूम के लिए स्क्रॉल या − / +। स्नैपशॉट')} {new Date(f.at).toLocaleTimeString(lang === 'hi' ? 'hi-IN' : 'en-IN')} · {t('sim events', 'sim घटनाएँ')}: {f.sim.events.length}</p>}
      </div>
      {/* Dialogs live on <body>: inside the page they would inherit its entrance animation and filters. */}
      {f && asking && createPortal(<AskDialog f={f} onClose={closeAsk} onAnswer={answer} />, document.body)}
      {f && ledgerFull && createPortal(<LedgerDialog f={f} onClose={closeLedger} />, document.body)}
    </Shell>
  );
}

function LedgerDialog({ f, onClose }: { f: C.FlowSnapshot; onClose: () => void }) {
  const { t } = useLang();
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex bg-ink/30 p-4 backdrop-blur-sm" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t('Transparency ledger', 'पारदर्शिता बही')} className="sheet-in flex w-full flex-col" onClick={(e) => e.stopPropagation()} data-testid="ledger-dialog">
        <LedgerNode f={f} full onFullScreen={onClose} />
      </div>
    </div>
  );
}

function Toolbar({ state, now, sim, simEnabled, rounds, onStart, onStop, onStep }: {
  state: ReturnType<typeof useFlow>['state']; now: number; sim: ReturnType<typeof useSimulation>['sim']; simEnabled: boolean; rounds: number;
  onStart: () => void; onStop: () => void; onStep: () => void;
}) {
  const { lang, t } = useLang();
  const live = state.kind === 'live';
  return (
    <div className="glass flex flex-wrap items-center gap-2 rounded-2xl px-3 py-2" data-testid="flow-toolbar">
      <span className="flex items-center gap-2 text-sm font-semibold" role="status" data-testid="flow-live" data-state={state.kind}>
        <span aria-hidden className={`size-2.5 rounded-full ${live ? 'pulse-dot bg-teal text-teal' : state.kind === 'stale' ? 'bg-haldi' : 'bg-[#c9c4d8]'}`} />
        {live ? `${t('Live', 'लाइव')} · ${ago(new Date(state.at).toISOString(), now, lang)}` : state.kind === 'stale' ? t('Reconnecting: showing the last snapshot', 'फिर जुड़ रहे हैं: पिछला स्नैपशॉट') : t('Connecting…', 'जुड़ रहे हैं…')}
      </span>
      <span className="mx-1 hidden h-6 w-px bg-line sm:block" aria-hidden />
      {simEnabled ? (
        <>
          {sim.running
            ? <button type="button" className="btn-ghost min-h-10 px-4 text-sm" onClick={onStop} data-testid="sim-toggle" aria-pressed="true">❚❚ {t('Pause residents', 'निवासी रोकें')}</button>
            : <button type="button" className="btn-primary min-h-10 px-4 text-sm" onClick={onStart} data-testid="sim-toggle" aria-pressed="false">▶ {t('Simulate residents', 'निवासी चलाएँ')}</button>}
          <button type="button" className="btn-ghost min-h-10 px-3 text-sm" onClick={onStep} disabled={sim.running} data-testid="sim-step">{t('One step', 'एक कदम')}</button>
          <span className="text-xs text-[#6b6780]" data-testid="sim-rounds">{rounds} {t('rounds', 'दौर')}{sim.running ? ` · ${t('stops by itself after 120 steps', '120 कदम बाद अपने आप रुकेगा')}` : ''}</span>
          {sim.error && <span role="alert" className="text-xs font-semibold text-sindoor">{sim.error}</span>}
        </>
      ) : <span className="text-xs text-[#6b6780]">{t('Simulation is off on this server (PRATINIDHI_DEMO=0): showing real traffic only.', 'इस सर्वर पर सिमुलेशन बंद है: केवल असली गतिविधि।')}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- canvas
function Canvas({ f, now, onAsk, onLedgerFull }: { f: C.FlowSnapshot; now: number; onAsk: () => void; onLedgerFull: () => void }) {
  const { t } = useLang();
  const vp = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ x: 0, y: 0, k: 0.5 });
  const fitted = useRef(false);
  const fit = useCallback(() => {
    const el = vp.current;
    if (!el) return;
    const k = Math.min(el.clientWidth / W, el.clientHeight / H) * 0.98;
    setView({ k, x: (el.clientWidth - W * k) / 2, y: (el.clientHeight - H * k) / 2 });
  }, []);
  useLayoutEffect(() => { if (!fitted.current) { fitted.current = true; fit(); } }, [fit]);
  useEffect(() => { const r = new ResizeObserver(() => fit()); if (vp.current) r.observe(vp.current); return () => r.disconnect(); }, [fit]);

  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => setView((v) => {
    const el = vp.current!;
    const px = cx ?? el.clientWidth / 2, py = cy ?? el.clientHeight / 2;
    const k = Math.min(1.6, Math.max(0.25, v.k * factor));
    return { k, x: px - ((px - v.x) / v.k) * k, y: py - ((py - v.y) / v.k) * k };
  }), []);
  useEffect(() => {
    const el = vp.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('[data-scroll]') && !e.ctrlKey) return; // let the sheet scroll
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoomAt]);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const onDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button, a, input, [data-nopan], tr')) return;
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => { const d = drag.current; if (d) setView((v) => ({ ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y })); };
  const onUp = () => { drag.current = null; };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    const step = 60;
    const m: Record<string, () => void> = {
      ArrowLeft: () => setView((v) => ({ ...v, x: v.x + step })), ArrowRight: () => setView((v) => ({ ...v, x: v.x - step })),
      ArrowUp: () => setView((v) => ({ ...v, y: v.y + step })), ArrowDown: () => setView((v) => ({ ...v, y: v.y - step })),
      '+': () => zoomAt(1.2), '=': () => zoomAt(1.2), '-': () => zoomAt(1 / 1.2), '0': fit,
    };
    if (m[e.key]) { e.preventDefault(); m[e.key]!(); }
  };

  // Packets: every real change between two snapshots sends one dot along its edge.
  const tiles = f.requests.slice(0, 10);
  const world = useRef<HTMLDivElement>(null);
  const [anchors, setAnchors] = useState<Record<string, number>>({});
  useLayoutEffect(() => {
    const w = world.current;
    if (!w) return;
    const wr = w.getBoundingClientRect();
    const next: Record<string, number> = {};
    for (const el of w.querySelectorAll<HTMLElement>('[data-source]')) {
      const r = el.getBoundingClientRect();
      next[el.dataset.source!] = Math.round((r.top - wr.top + r.height / 2) / view.k);
    }
    setAnchors((a) => (Object.keys(next).every((k) => Math.abs((a[k] ?? -1) - next[k]!) < 2) && Object.keys(a).length === Object.keys(next).length ? a : next));
  }, [f.sources.length, view.k]);
  const edges = useMemo(() => edgesFor(f, tiles.length, anchors), [f, tiles.length, anchors]);
  const [packets, setPackets] = useState<Packet[]>([]);
  const [hot, setHot] = useState<Record<string, number>>({});
  const prev = useRef<C.FlowSnapshot | null>(null);
  const seq = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => () => { for (const id of timers.current) clearTimeout(id); }, []);
  useEffect(() => {
    const fresh = diffPackets(prev.current, f);
    prev.current = f;
    if (!fresh.length) return;
    const t0 = Date.now();
    setHot((h) => ({ ...h, ...Object.fromEntries(fresh.map((p) => [p.edge, t0])) }));
    if (reduced()) return;
    const add = fresh.map((p) => ({ ...p, id: ++seq.current }));
    setPackets((ps) => [...ps, ...add].slice(-40));
    // Not cleared when the next snapshot arrives (every 1.5 s): each batch removes itself once its dots have landed.
    timers.current.add(setTimeout(() => setPackets((ps) => ps.filter((p) => !add.includes(p))), 1400));
  }, [f]);

  const node = (b: Box, child: ReactNode, extra?: CSSProperties) => <div className="absolute flex" style={{ left: b.x, top: b.y, width: b.w, height: b.h, ...extra }}>{child}</div>;
  return (
    <div className="relative mt-3">
      <div ref={vp} tabIndex={0} role="region" aria-label={t('Live operations canvas. Arrow keys move, + and − zoom, 0 fits.', 'लाइव कैनवास। तीर कुंजियाँ घुमाती हैं, + और − ज़ूम, 0 फ़िट।')}
        className="flow-viewport" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onKeyDown={onKey} data-testid="flow-canvas">
        <div ref={world} className="absolute left-0 top-0 origin-top-left" style={{ width: W, height: H, transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
          <svg className="pointer-events-none absolute inset-0" width={W} height={H} aria-hidden>
            {edges.map((e) => (
              <g key={e.id}>
                <path d={e.d} fill="none" stroke={e.color} strokeOpacity={0.55} strokeWidth={1.6} strokeDasharray={e.dashed ? '5 5' : undefined}
                  className={now - (hot[e.id] ?? 0) < 4000 ? 'flow-edge-hot' : undefined} id={`edge-${e.id.replace(/[^a-z0-9-]/gi, '_')}`} />
                {e.label && <text x={e.lx} y={e.ly} className="flow-edge-label">{e.label}</text>}
              </g>
            ))}
            {packets.map((p) => {
              const e = edges.find((x) => x.id === p.edge);
              return e ? (
                <circle key={p.id} r={6} fill={p.color} className="flow-packet">
                  <animateMotion dur="1.2s" repeatCount="1" fill="freeze" path={e.d} keyPoints="0;1" keyTimes="0;1" calcMode="spline" keySplines="0.4 0 0.2 1" />
                </circle>
              ) : null;
            })}
          </svg>
          {node(L.audit, <AuditNode f={f} />)}
          {node(L.needs, <NeedsYouNode f={f} onOpen={onAsk} />)}
          {node(L.letters, <LettersNode f={f} />)}
          {node(L.agent, <AgentNode f={f} />)}
          {node(L.sources, <SourcesNode f={f} now={now} />)}
          {node(L.verifier, <VerifierNode f={f} />)}
          {node(L.ledger, <LedgerNode f={f} onFullScreen={onLedgerFull} />)}
          {node(L.reports, <ReportsNode f={f} />)}
          <p className="label absolute text-xs" style={{ left: L.tiles.x + 6, top: L.tiles.y }}>{t('Latest requests, as decided', 'नवीनतम अनुरोध, निर्णय सहित')}</p>
          <div data-testid="decision-tiles">
            {tiles.map((r, i) => { const p = tilePos(i); return <div key={`${r.ref}-${r.status}`} className="absolute" style={{ left: p.x, top: p.y, width: TILE_W, height: TILE_H }}><DecisionTile r={r} f={f} /></div>; })}
          </div>
        </div>
        <div className="absolute bottom-3 left-3 flex items-center gap-1 rounded-xl border border-line bg-white/90 p-1 shadow-sm" data-nopan>
          <button type="button" className="flow-zoom" onClick={() => zoomAt(1 / 1.2)} aria-label={t('Zoom out', 'छोटा करें')}>−</button>
          <span className="w-12 text-center text-xs tabular-nums text-[#6b6780]" aria-live="off">{Math.round(view.k * 100)}%</span>
          <button type="button" className="flow-zoom" onClick={() => zoomAt(1.2)} aria-label={t('Zoom in', 'बड़ा करें')}>+</button>
          <button type="button" className="flow-zoom px-2 text-xs font-semibold" onClick={fit}>{t('Fit', 'फ़िट')}</button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- phones and tablets: the same nodes, stacked
function Stacked({ f, now, onAsk }: { f: C.FlowSnapshot; now: number; onAsk: () => void }) {
  const { t } = useLang();
  const Arrow = ({ label }: { label: string }) => <div className="flow-stack-arrow" aria-hidden><span>{label}</span></div>;
  return (
    <div className="mt-3 grid gap-0" data-testid="flow-stacked">
      <div className="flex min-h-48"><NeedsYouNode f={f} onOpen={onAsk} /></div>
      <Arrow label={t('requests arrive', 'अनुरोध आते हैं')} />
      <div className="flex h-[640px]"><SourcesNode f={f} now={now} /></div>
      <Arrow label={t('checked', 'जाँच')} />
      <div className="flex min-h-[440px]"><VerifierNode f={f} /></div>
      <div className="grid grid-cols-2 gap-2 py-3 sm:grid-cols-3">{f.requests.slice(0, 6).map((r) => <DecisionTile key={`${r.ref}-${r.status}`} r={r} f={f} />)}</div>
      <Arrow label={t('posts', 'दर्ज')} />
      <div className="flex h-[560px]"><LedgerNode f={f} /></div>
      <Arrow label={t('reports', 'रिपोर्ट')} />
      <div className="flex min-h-[520px]"><ReportsNode f={f} /></div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="flex min-h-40"><LettersNode f={f} /></div>
        <div className="flex min-h-40"><AuditNode f={f} /></div>
        <div className="flex min-h-36 sm:col-span-2"><AgentNode f={f} /></div>
      </div>
    </div>
  );
}
