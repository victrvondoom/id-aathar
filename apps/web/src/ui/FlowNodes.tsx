import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as C from '@pratinidhi/core';
import { useLang } from '../lib/i18n';
import { checkConsistency, checkInclusion, ledgerCsv } from '../lib/flow';
import { AnimatedNumber } from './Motion';

// ---------------------------------------------------------------- shared bits
export const SOURCE_TONE: Record<string, { dot: string; chip: string; stroke: string }> = {
  'ovse:aravali-kisan-bank': { dot: 'bg-violet', chip: 'bg-violet-soft text-violet', stroke: '#6a43c2' },
  'ovse:drishti-eye-hospital': { dot: 'bg-teal', chip: 'bg-teal-soft text-teal', stroke: '#0b7a6e' },
  'ovse:rj-pension-office': { dot: 'bg-haldi', chip: 'bg-haldi-soft text-[#7a5400]', stroke: '#d99a0e' },
  'ovse:fps-jhunjhunu-112': { dot: 'bg-[#2f6fd6]', chip: 'bg-[#e3edfb] text-[#24529e]', stroke: '#2f6fd6' },
  scam: { dot: 'bg-sindoor', chip: 'bg-sindoor-soft text-sindoor', stroke: '#c0262d' },
};
const tone = (id: string) => SOURCE_TONE[id] ?? SOURCE_TONE.scam!;
/** "Aravali Kisan Bank, Jhunjhunu (demo)" → "Aravali Kisan Bank". */
export const shortName = (name: string) => name.split(',')[0]!.replace(/\s*\((demo|simulated|डेमो)\)\s*/g, '').trim();
export const clock = (iso: string, lang: C.Lang) => new Date(iso).toLocaleTimeString(lang === 'hi' ? 'hi-IN' : 'en-IN', { hour: 'numeric', minute: '2-digit', second: '2-digit' });

export function NodeFrame({ icon, title, aside, children, className = '', testid, accent }: {
  icon: string; title: string; aside?: ReactNode; children: ReactNode; className?: string; testid?: string; accent?: 'orange' | 'green';
}) {
  return (
    <section className={`flow-node ${accent ? `flow-node-${accent}` : ''} ${className}`} data-testid={testid} aria-label={title}>
      <header className="flow-node-head">
        <span aria-hidden className="text-base opacity-80">{icon}</span>
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

export function StatusPill({ status }: { status: C.FlowRequestStatus | 'running' | 'idle' | 'blocked' }) {
  const { t } = useLang();
  const map = {
    waiting: { cls: 'bg-[#f1eff6] text-[#5b5770]', icon: '◷', label: t('Waiting', 'प्रतीक्षा') },
    checking: { cls: 'bg-[#f1eff6] text-[#5b5770]', icon: 'spin', label: t('Checking', 'जाँच') },
    running: { cls: 'bg-[#f1eff6] text-[#5b5770]', icon: 'spin', label: t('Running', 'चालू') },
    idle: { cls: 'bg-[#f6f5f9] text-[#8a8699]', icon: '·', label: t('Idle', 'शांत') },
    verified: { cls: 'bg-teal-soft text-teal', icon: '✓', label: t('Verified', 'सत्यापित') },
    refused: { cls: 'bg-sindoor-soft text-sindoor', icon: '✕', label: t('Refused', 'अस्वीकृत') },
    blocked: { cls: 'bg-sindoor-soft text-sindoor', icon: '⛔', label: t('Blocked on phone', 'फ़ोन पर रोका') },
  }[status];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-lg border border-black/5 px-2 py-0.5 text-xs font-semibold ${map.cls}`} data-status={status}>
      {map.icon === 'spin' ? <span aria-hidden className="flow-spin" /> : <span aria-hidden>{map.icon}</span>}{map.label}
    </span>
  );
}

const actorText = (a: C.FlowRequest['actor'], t: (en: string, hi: string) => string) =>
  a === 'self' ? t('Self', 'स्वयं') : a === 'delegate' ? t('Family, with a letter', 'परिवार, पत्र से') : a === 'agent' ? t('AI agent, with a letter', 'AI एजेंट, पत्र से') : null;

// ---------------------------------------------------------------- Sources
export const SOURCE_ROW_TOP = 50;
export const SOURCE_ROW_H = 58;

export function SourcesNode({ f, now }: { f: C.FlowSnapshot; now: number }) {
  const { lang, t } = useLang();
  const total = f.sources.reduce((n, s) => n + s.waiting + s.verified + s.refused, 0);
  return (
    <NodeFrame icon="⇣" title={t('Sources', 'स्रोत')} testid="node-sources" aside={<span className="text-xs text-[#6b6780]"><AnimatedNumber value={total} /> {t('requests', 'अनुरोध')}</span>}>
      <ul className="mx-3 mt-1 overflow-hidden rounded-2xl border-2 border-[#ece9f3] bg-white shadow-[0_1px_0_#fff_inset,0_10px_24px_-18px_rgb(74_42_140/0.5)]">
        {f.sources.map((s) => {
          const n = s.waiting + s.verified + s.refused;
          const busy = s.waiting > 0 || (!!s.last_at && now - Date.parse(s.last_at) < 8000);
          return (
            <li key={s.id} className="flex items-center gap-3 border-b border-[#f0eef5] px-3 last:border-0" style={{ height: SOURCE_ROW_H }} data-source={s.id}>
              <div className="min-w-0 flex-1">
                <span className={`chip px-2 py-0 text-xs ${tone(s.id).chip}`}><span aria-hidden className={`size-1.5 rounded-full ${tone(s.id).dot}`} />{shortName(lang === 'hi' ? s.name_hi : s.name)}</span>
                <p className="truncate text-xs text-[#6b6780]">{s.id === 'scam' ? t('Fake requests: never reach a verifier', 'नकली अनुरोध: सत्यापक तक नहीं पहुँचते') : `${s.verified} ${t('verified', 'सत्यापित')} · ${s.refused} ${t('refused', 'अस्वीकृत')}`}</p>
              </div>
              <div className="grid justify-items-end gap-0.5">
                <span className="text-sm font-bold tabular-nums">{n}</span>
                <StatusPill status={s.id === 'scam' ? (n ? 'blocked' : 'idle') : busy ? 'running' : 'idle'} />
              </div>
            </li>
          );
        })}
      </ul>
      <p className="label mx-4 mt-3 text-xs">{t('Latest', 'नवीनतम')}</p>
      <ul className="mx-1 min-h-0 flex-1 overflow-hidden px-2 pb-2" data-nopan>
        {f.requests.slice(0, 7).map((r) => {
          const src = f.sources.find((s) => s.id === r.source);
          return (
            <li key={`${r.ref}-${r.status}`} className="feed-in flex items-center gap-2 border-b border-[#f3f1f7] py-1.5 last:border-0">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{C.purposeLabel(r.purpose, lang)}</p>
                <p className="flex items-center gap-1.5 truncate text-xs text-[#6b6780]">
                  <span className={`chip px-1.5 py-0 text-[11px] ${tone(r.source).chip}`}>{src ? shortName(lang === 'hi' ? src.name_hi : src.name) : r.source}</span>
                  {clock(r.at, lang)}{r.sim && <span className="rounded bg-[#f1eff6] px-1 text-[10px] font-bold uppercase text-[#6b6780]">sim</span>}
                </p>
              </div>
              <StatusPill status={r.source === 'scam' && r.status === 'waiting' ? 'blocked' : r.status} />
            </li>
          );
        })}
        {!f.requests.length && <li className="py-6 text-center text-sm text-[#6b6780]">{t('No requests yet.', 'अभी कोई अनुरोध नहीं।')}</li>}
      </ul>
    </NodeFrame>
  );
}

// ---------------------------------------------------------------- Verifier
export function VerifierNode({ f }: { f: C.FlowSnapshot }) {
  const { lang, t } = useLang();
  const count = (s: C.FlowRequestStatus) => f.sources.reduce((n, x) => n + (s === 'verified' ? x.verified : s === 'refused' ? x.refused : 0), 0);
  const waiting = f.sources.filter((s) => s.id !== 'scam').reduce((n, s) => n + s.waiting, 0);
  const checking = f.requests.filter((r) => r.status === 'checking').length;
  const stats: Array<[string, number, string]> = [
    [t('Waiting', 'प्रतीक्षा'), waiting, ''],
    [t('Checking', 'जाँच'), checking, ''],
    [t('Verified', 'सत्यापित'), count('verified'), 'text-teal'],
    [t('Refused', 'अस्वीकृत'), count('refused'), 'text-sindoor'],
    [t('Asked you', 'आपसे पूछा'), f.asks.length, 'text-[#d9620e]'],
    [t('Stopped on phone', 'फ़ोन पर रोका'), f.sim.blocked_on_phone, ''],
  ];
  const decided = f.requests.filter((r) => r.status === 'verified' || r.status === 'refused').slice(0, 6);
  const working = waiting > 0 || checking > 0;
  return (
    <NodeFrame icon="⛨" title={t('Kavach verifier', 'कवच सत्यापक')} testid="node-verifier"
      aside={<span className={`chip px-2 py-0.5 text-xs ${working ? 'bg-[#f1eff6] text-[#5b5770]' : 'bg-teal-soft text-teal'}`}>{working ? <><span aria-hidden className="flow-spin" />{t('Working', 'काम जारी')}</> : <>✓ {t('Ready', 'तैयार')}</>}</span>}>
      <p className="px-4 text-sm text-[#6b6780]">{waiting ? t(`${waiting} requests wait for a wallet to answer.`, `${waiting} अनुरोध वॉलेट के उत्तर की प्रतीक्षा में।`) : t('Every open request has been answered.', 'हर खुले अनुरोध का उत्तर मिल गया।')}</p>
      <dl className="mx-4 mt-2 grid grid-cols-6 gap-1 rounded-2xl bg-[#f8f7fc] p-2 text-center">
        {stats.map(([k, v, cls]) => (
          <div key={k} className="min-w-0">
            <dt className="truncate text-[11px] text-[#6b6780]">{k}</dt>
            <dd className={`text-xl font-bold ${cls}`}><AnimatedNumber value={v} duration={600} /></dd>
          </div>
        ))}
      </dl>
      <div className="mx-4 mt-3 grid min-h-0 flex-1 grid-cols-[0.9fr_1.1fr] gap-3 pb-3">
        <div className="min-h-0 overflow-hidden">
          <p className="label mb-1 text-xs">{t('Runs, by minute', 'प्रति मिनट')}</p>
          <ul className="text-xs">
            {f.minutes.slice(0, 9).map((m) => (
              <li key={m.minute} className="flex items-center gap-2 border-b border-[#f3f1f7] py-1.5">
                <span className="w-16 shrink-0 tabular-nums text-[#6b6780]">{new Date(m.minute).toLocaleTimeString(lang === 'hi' ? 'hi-IN' : 'en-IN', { hour: 'numeric', minute: '2-digit' })}</span>
                <span className="min-w-0 flex-1 truncate">{m.verified} {t('verified', 'सत्यापित')} · {m.refused} {t('refused', 'अस्वीकृत')}{m.waiting ? ` · ${m.waiting} ${t('open', 'खुले')}` : ''}</span>
                <span className="tabular-nums font-semibold">{m.opened}</span>
              </li>
            ))}
            {!f.minutes.length && <li className="py-4 text-[#6b6780]">{t('Quiet for the last 10 minutes.', 'पिछले 10 मिनट शांत।')}</li>}
          </ul>
        </div>
        <div className="min-h-0 overflow-hidden rounded-2xl border border-[#ece9f3] bg-white p-2">
          <p className="label mb-1 px-1 text-xs">{t('Latest decisions', 'नवीनतम निर्णय')}</p>
          <ul>
            {decided.map((r) => {
              const why = r.status === 'refused' ? C.describeRefusal(r.error) : null;
              return (
                <li key={`${r.ref}-${r.status}`} className="feed-in flex items-start gap-2 border-b border-[#f3f1f7] px-1 py-1.5 last:border-0">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{C.purposeLabel(r.purpose, lang)}</p>
                    <p className="truncate text-xs text-[#6b6780]">{why ? (lang === 'hi' ? why.hi : why.en) : actorText(r.actor, t)}</p>
                  </div>
                  <StatusPill status={r.status} />
                </li>
              );
            })}
            {!decided.length && <li className="px-1 py-4 text-sm text-[#6b6780]">{t('No decisions yet.', 'अभी कोई निर्णय नहीं।')}</li>}
          </ul>
        </div>
      </div>
    </NodeFrame>
  );
}

// ---------------------------------------------------------------- Needs you
export function NeedsYouNode({ f, onOpen }: { f: C.FlowSnapshot; onOpen: () => void }) {
  const { lang, t } = useLang();
  const first = f.asks[0];
  return (
    <section className="flow-node flow-node-orange" data-testid="node-needs-you" aria-label={t('Needs you', 'आपकी ज़रूरत')}>
      <header className="flow-orange-head">
        <span aria-hidden>⌛</span><h2 className="text-[15px] font-semibold">{t('Needs you', 'आपकी ज़रूरत')}</h2>
      </header>
      <button type="button" onClick={onOpen} className="flex min-h-0 flex-1 flex-col items-start px-4 py-3 text-left hover:bg-[#fff8f1]" data-testid="open-needs-you">
        <span className="text-4xl font-bold tracking-tight"><AnimatedNumber value={f.asks.length} /> <span className="text-base font-semibold text-[#6b6780]">{t(f.asks.length === 1 ? 'question' : 'questions', 'प्रश्न')}</span></span>
        <span className="mt-1 line-clamp-2 text-sm text-[#4b4760]">{first ? `${first.from}: ${first.label || C.purposeLabel(first.purpose, lang)}` : t('Nothing waits on you.', 'आपके लिए कुछ बाकी नहीं।')}</span>
      </button>
    </section>
  );
}

export function AskDialog({ f, onClose, onAnswer }: { f: C.FlowSnapshot; onClose: () => void; onAnswer: (id: string, d: 'approve' | 'decline') => Promise<string> }) {
  const { lang, t } = useLang();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<number>(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [onClose]);
  const shown = f.asks.filter((a) => !q || `${a.from} ${a.label} ${a.verifier}`.toLowerCase().includes(q.toLowerCase()));
  const a = shown[Math.min(sel, shown.length - 1)];
  const amount = a?.purpose === 'banking.high_value_withdrawal' ? '₹80,000' : null;
  return (
    <div className="fixed inset-0 z-50 grid place-items-end bg-ink/30 p-0 backdrop-blur-sm sm:place-items-center sm:p-6" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="ask-title" className="sheet sheet-in flex max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden bg-white" onClick={(e) => e.stopPropagation()} data-testid="ask-dialog">
        <div className="flow-orange-head flex-wrap rounded-none px-5 py-4">
          <div className="min-w-0 flex-1">
            <p className="text-sm opacity-90">⌛ {t('Family asks', 'परिवार पूछ रहा है')}</p>
            <h2 id="ask-title" className="text-2xl font-semibold">{t(`${f.asks.length} ${f.asks.length === 1 ? 'question waits' : 'questions wait'} on you.`, `${f.asks.length} प्रश्न आपकी प्रतीक्षा में।`)}</h2>
          </div>
          <button ref={close} type="button" onClick={onClose} className="rounded-xl bg-white/20 px-4 font-semibold hover:bg-white/30">{t('Close', 'बंद करें')}</button>
        </div>
        <div className="grid min-h-0 flex-1 gap-4 overflow-auto p-4 md:grid-cols-[0.9fr_1.1fr]">
          <div className="min-h-0 rounded-2xl bg-[#f8f7fc] p-3">
            <label className="sr-only" htmlFor="ask-search">{t('Find a letter or office', 'पत्र या दफ़्तर खोजें')}</label>
            <input id="ask-search" value={q} onChange={(e) => { setQ(e.target.value); setSel(0); }} placeholder={t('⌕ Find a letter or office', '⌕ पत्र या दफ़्तर खोजें')}
              className="w-full rounded-xl border border-line bg-white px-3 text-sm" />
            <ul className="mt-2 grid gap-1">
              {shown.map((x, i) => (
                <li key={`${x.at}-${i}`}>
                  <button type="button" onClick={() => { setSel(i); setNote(null); }} aria-current={x === a ? 'true' : undefined}
                    className={`w-full rounded-xl border px-3 py-2 text-left ${x === a ? 'border-[#d9620e]/50 bg-white shadow-sm' : 'border-transparent hover:bg-white'}`}>
                    <span className="flex justify-between gap-2 font-semibold"><span className="min-w-0 truncate">{x.from}: {x.label || C.purposeLabel(x.purpose, lang)}</span>{x.purpose === 'banking.high_value_withdrawal' && <span className="shrink-0 tabular-nums">−₹80,000</span>}</span>
                    <span className="block text-xs text-[#6b6780]">{t('Suggests: check with the family', 'सुझाव: परिवार से पूछें')} · {clock(x.at, lang)}</span>
                  </button>
                </li>
              ))}
              {!shown.length && <li className="px-2 py-6 text-sm text-[#6b6780]">{t('Nothing waits on you.', 'आपके लिए कुछ बाकी नहीं।')}</li>}
            </ul>
          </div>
          {a ? (
            <div className="min-w-0" data-testid="ask-detail">
              <h3 className="text-xl font-semibold">{a.kind === 'cosign' ? t(`${a.from} asks you to co-sign`, `${a.from} सह-स्वीकृति माँग रहे हैं`) : t(`${a.from} needs proof you are present`, `${a.from} को आपकी उपस्थिति का प्रमाण चाहिए`)}</h3>
              <div className="mt-3 rounded-2xl border border-line p-4">
                <p className="text-sm text-[#6b6780]">{shortName(lang === 'hi' ? a.verifier_hi : a.verifier)} · {C.purposeLabel(a.purpose, lang)}</p>
                {amount && <p className="text-3xl font-semibold tabular-nums">−{amount}</p>}
                <p className="text-sm">{t('On behalf of Kamla Devi', 'कमला देवी की ओर से')}</p>
              </div>
              <p className="label mt-4 text-xs">{t('Evidence', 'साक्ष्य')}</p>
              <dl className="mt-1 divide-y divide-[#f0eef5] text-sm">
                <div className="flex justify-between gap-3 py-2"><dt className="text-[#6b6780]">{t('Permission letter', 'अनुमति पत्र')}</dt><dd className="text-right font-semibold">{a.label || '—'}</dd></div>
                <div className="flex justify-between gap-3 py-2"><dt className="text-[#6b6780]">{t('Approvals so far', 'अब तक स्वीकृतियाँ')}</dt><dd className="font-semibold tabular-nums">{a.answered} / {a.of}</dd></div>
                <div className="flex justify-between gap-3 py-2"><dt className="text-[#6b6780]">{t('Asked at', 'पूछा गया')}</dt><dd>{clock(a.at, lang)}</dd></div>
              </dl>
              <p className="mt-3 rounded-xl bg-[#f6f4ee] p-3 text-sm"><b>{t('Suggested:', 'सुझाव:')}</b> {t('approve only if you know about this and agree. Your approval is signed for this one request at this one office; it cannot be reused.', 'तभी स्वीकृति दें जब आपको इसकी जानकारी हो और आप सहमत हों। आपकी स्वीकृति इसी एक अनुरोध और इसी दफ़्तर के लिए हस्ताक्षरित होती है; दोबारा उपयोग नहीं हो सकती।')}</p>
              {a.id ? (
                <>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <button type="button" disabled={busy} className="btn bg-[#e8631a] text-white hover:bg-[#d4560f]" data-testid="ask-approve"
                      onClick={async () => { setBusy(true); setNote(null); try { setNote(await onAnswer(a.id!, 'approve')); } finally { setBusy(false); } }}>
                      {t('Approve as Meena', 'मीना के रूप में स्वीकृति')}
                    </button>
                    <button type="button" disabled={busy} className="btn-ghost" data-testid="ask-decline"
                      onClick={async () => { setBusy(true); setNote(null); try { setNote(await onAnswer(a.id!, 'decline')); } finally { setBusy(false); } }}>
                      {t('Decline', 'अस्वीकार')}
                    </button>
                    <button type="button" className="btn-ghost" onClick={onClose}>{t('Keep waiting', 'प्रतीक्षा करें')}</button>
                  </div>
                  <p className="mt-2 text-xs text-[#6b6780]">{t('Meena is a simulated resident: this signs a real approval with her simulated key, and the bank checks it.', 'मीना सिम्युलेटेड निवासी हैं: यह उनकी सिम्युलेटेड कुंजी से असली स्वीकृति पर हस्ताक्षर करता है, और बैंक उसकी जाँच करता है।')}</p>
                </>
              ) : (
                <p className="mt-4 text-sm text-[#4b4760]">{t('This question belongs to a real wallet: it is answered there, in the co-signer\'s own wallet.', 'यह प्रश्न असली वॉलेट का है: इसका उत्तर सह-हस्ताक्षरकर्ता के अपने वॉलेट में दिया जाता है।')}</p>
              )}
              {note && <p role="status" className="fade-in mt-3 rounded-xl bg-teal-soft p-3 text-sm font-semibold text-teal" data-testid="ask-note">{note}</p>}
            </div>
          ) : note ? <p role="status" className="fade-in self-start rounded-xl bg-teal-soft p-3 text-sm font-semibold text-teal" data-testid="ask-note">{note}</p> : null}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Ledger (spreadsheet)
type LedgerTab = 'ledger' | 'refusals' | 'summary';
const COLS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];

export function LedgerNode({ f, onFullScreen, full }: { f: C.FlowSnapshot; onFullScreen?: () => void; full?: boolean }) {
  const { lang, t } = useLang();
  const [tab, setTab] = useState<LedgerTab>('ledger');
  const [cell, setCell] = useState('A1');
  const [check, setCheck] = useState<{ index: number; text: string; ok: boolean | null } | null>(null);
  // Rows that arrived with the latest snapshot are highlighted for a few seconds, with a count.
  const top = f.ledger[0]?.index ?? -1;
  const lastTop = useRef<number | null>(null);
  const [since, setSince] = useState<number | null>(null);
  useEffect(() => {
    const before = lastTop.current;
    lastTop.current = top;
    if (before === null || top <= before) return;
    setSince(before);
    const id = setTimeout(() => setSince(null), 3000);
    return () => clearTimeout(id);
  }, [top]);
  const fresh = since === null ? 0 : Math.max(0, top - since);
  const refusals = f.requests.filter((r) => r.status === 'refused');
  const statusCell = (s: C.FlowLedgerStatus) => ({
    granted: t('✓ Granted', '✓ दिया'), used: t('✓ Used', '✓ उपयोग'), void: t('✕ Void', '✕ रद्द'), woke: t('! Woke', '! सक्रिय'), info: t('· Logged', '· दर्ज'),
  })[s];
  const verify = async (index: number) => {
    setCheck({ index, text: t(`Checking entry ${index} against the log…`, `प्रविष्टि ${index} की जाँच…`), ok: null });
    try {
      const r = await checkInclusion(index);
      setCheck({ index, ok: r.ok, text: r.ok ? t(`Entry ${index} is in the log: inclusion proof of ${r.hashes} hashes matches root ${r.root.slice(0, 10)}… (checked on this device).`, `प्रविष्टि ${index} लॉग में है: ${r.hashes} हैश का प्रमाण रूट ${r.root.slice(0, 10)}… से मेल खाता है (इसी उपकरण पर जाँचा)।`) : t(`Entry ${index}: the proof does not match the root.`, `प्रविष्टि ${index}: प्रमाण रूट से मेल नहीं खाता।`) });
    } catch (e) { setCheck({ index, ok: false, text: (e as Error).message }); }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([ledgerCsv(f.ledger)], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url; a.download = `transparency-ledger-${f.tree.size}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <NodeFrame icon="▦" title={t('Transparency ledger.csv', 'पारदर्शिता बही.csv')} testid="node-ledger"
      aside={<span className="flex items-center gap-1.5">
        <span className="hidden text-xs text-[#6b6780] xl:inline">{t('Updated', 'अपडेट')} {clock(f.at, lang)}</span>
        {onFullScreen && <button type="button" onClick={onFullScreen} className="flow-mini-btn" data-testid="ledger-full">⤢ {full ? t('Close', 'बंद') : t('Full screen', 'पूरी स्क्रीन')}</button>}
        <button type="button" onClick={download} className="flow-mini-btn">⤓ {t('Download', 'डाउनलोड')}</button>
      </span>}>
      <div className="mx-3 flex items-center gap-2 rounded-t-xl border border-b-0 border-[#e6e3ee] bg-[#fbfafd] px-2 py-1 font-mono text-xs">
        <span className="w-16 rounded border border-[#e6e3ee] bg-white px-1.5">{cell}</span><i className="text-[#8a8699]">fx</i><span className="truncate">#</span>
      </div>
      <div className="relative mx-3 min-h-0 flex-1 overflow-auto border border-[#e6e3ee] bg-white" data-nopan data-scroll>
        {tab === 'ledger' && (
          <table className="flow-sheet w-full" data-testid="ledger-table">
            <thead>
              <tr className="text-[#8a8699]"><th className="w-8" />{COLS.map((c) => <th key={c} className="font-normal">{c}</th>)}</tr>
              <tr><th className="text-[#8a8699] font-normal">1</th>{[t('#', '#'), t('Time', 'समय'), t('Event', 'घटना'), t('Letter', 'पत्र'), t('Delegate', 'प्रतिनिधि'), t('Uses', 'उपयोग'), t('Status', 'स्थिति')].map((h) => <th key={h}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {f.ledger.map((r, i) => (
                <tr key={r.index} tabIndex={0} data-status={r.status} className={`flow-row-${r.status} ${since !== null && r.index > since ? 'flow-row-new' : ''}`}
                  aria-label={`${t('Log entry', 'लॉग प्रविष्टि')} ${r.index}: ${C.describePulseEvent(r.type)[lang]}, ${r.label ?? ''}. ${t('Press Enter to check its proof.', 'प्रमाण जाँचने के लिए Enter दबाएँ।')}`}
                  onFocus={() => setCell(`A${i + 2}`)} onDoubleClick={() => void verify(r.index)} onKeyDown={(e) => { if (e.key === 'Enter') void verify(r.index); }}>
                  <th className="font-normal text-[#8a8699]">{i + 2}</th>
                  <td className="tabular-nums">{r.index}</td>
                  <td className="tabular-nums">{clock(r.at, lang)}</td>
                  <td>{C.describePulseEvent(r.type)[lang]}</td>
                  <td className="max-w-[12rem] truncate" title={r.label ?? ''}>{r.label ?? '—'}</td>
                  <td className="max-w-[8rem] truncate">{r.delegate ?? '—'}</td>
                  <td className="tabular-nums text-right">{r.uses ?? ''}</td>
                  <td className="font-semibold">{statusCell(r.status)}</td>
                </tr>
              ))}
              {!f.ledger.length && <tr><th /><td colSpan={7} className="py-6 text-center text-[#6b6780]">{t('The log is empty.', 'लॉग खाली है।')}</td></tr>}
            </tbody>
          </table>
        )}
        {tab === 'refusals' && (
          <table className="flow-sheet w-full" data-testid="refusals-table">
            <thead><tr><th>{t('Time', 'समय')}</th><th>{t('Office', 'दफ़्तर')}</th><th>{t('Purpose', 'उद्देश्य')}</th><th>{t('Reason', 'कारण')}</th><th>{t('Code', 'कोड')}</th></tr></thead>
            <tbody>
              {refusals.map((r) => {
                const src = f.sources.find((s) => s.id === r.source);
                const why = C.describeRefusal(r.error);
                return <tr key={r.ref} className="flow-row-void"><td className="tabular-nums">{clock(r.at, lang)}</td><td>{src ? shortName(lang === 'hi' ? src.name_hi : src.name) : r.source}</td><td>{C.purposeLabel(r.purpose, lang)}</td><td>{lang === 'hi' ? why.hi : why.en}</td><td className="font-mono">{r.error}</td></tr>;
              })}
              {!refusals.length && <tr><td colSpan={5} className="py-6 text-center text-[#6b6780]">{t('No refusals in the recent requests.', 'हाल के अनुरोधों में कोई अस्वीकृति नहीं।')}</td></tr>}
            </tbody>
          </table>
        )}
        {tab === 'summary' && (
          <dl className="grid grid-cols-2 gap-2 p-3 text-sm sm:grid-cols-3">
            {C.PULSE_COUNTERS.map((k) => (
              <div key={k} className="rounded-xl bg-[#f8f7fc] p-3"><dt className="text-xs text-[#6b6780]">{k.replace(/_/g, ' ')}</dt><dd className="text-xl font-bold"><AnimatedNumber value={f.counters[k]} /></dd></div>
            ))}
          </dl>
        )}
        {fresh > 0 && tab === 'ledger' && <span aria-hidden className="pop pointer-events-none sticky bottom-2 left-1/2 z-10 mx-auto block w-max -translate-x-0 rounded-full bg-teal px-3 py-1 text-xs font-semibold text-white shadow-lg">↑ {fresh} {t('new rows', 'नई पंक्तियाँ')}</span>}
      </div>
      <div className="mx-3 flex items-center gap-1 border-x border-[#e6e3ee] bg-[#fbfafd] px-2 py-1" role="tablist" aria-label={t('Sheets', 'शीट')}>
        {([['ledger', t('Ledger', 'बही')], ['refusals', `${t('Refusals', 'अस्वीकृतियाँ')} (${refusals.length})`], ['summary', t('Summary', 'सारांश')]] as Array<[LedgerTab, string]>).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
            className={`min-h-8 rounded-md px-3 text-xs font-semibold ${tab === id ? 'bg-white text-teal shadow-sm' : 'text-[#6b6780] hover:bg-white'}`}>{label}</button>
        ))}
      </div>
      <div className="mx-3 mb-3 flex items-center gap-3 rounded-b-xl bg-teal px-3 py-1.5 text-xs font-semibold text-white">
        <span className="min-w-0 flex-1 truncate" role="status" data-testid="ledger-status">{check ? check.text : t('Ready · double-click a row (or press Enter) to check its proof', 'तैयार · प्रमाण जाँचने के लिए पंक्ति पर डबल-क्लिक करें (या Enter)')}</span>
        <span className="shrink-0 tabular-nums">{t('Count', 'गिनती')}: {f.tree.size}</span>
        <span className="hidden shrink-0 font-mono sm:inline">{t('Root', 'रूट')}: {f.tree.root.slice(0, 8)}…</span>
      </div>
    </NodeFrame>
  );
}

// ---------------------------------------------------------------- Audit (consistency)
export function AuditNode({ f }: { f: C.FlowSnapshot }) {
  const { lang, t } = useLang();
  const first = useRef<{ size: number; root: string; at: string } | null>(null);
  if (!first.current && f.tree.size > 0) first.current = { size: f.tree.size, root: f.tree.root, at: f.at };
  const [res, setRes] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    const base = first.current;
    if (!base) return;
    setBusy(true);
    try {
      const r = await checkConsistency(base.size, base.root);
      setRes({ ok: r.ok, text: r.ok ? t(`Only grew: ${r.from} → ${r.to} entries since ${clock(base.at, lang)}`, `केवल बढ़ा: ${clock(base.at, lang)} से ${r.from} → ${r.to} प्रविष्टियाँ`) : t('History changed: proof failed', 'इतिहास बदला: प्रमाण विफल') });
    } catch (e) { setRes({ ok: false, text: (e as Error).message }); } finally { setBusy(false); }
  };
  return (
    <NodeFrame icon="⌗" title={t('Audit log', 'ऑडिट लॉग')} testid="node-audit">
      <p className="px-4 text-4xl font-bold tracking-tight"><AnimatedNumber value={f.tree.size} /> <span className="text-base font-semibold text-[#6b6780]">{t('entries', 'प्रविष्टियाँ')}</span></p>
      <p className="px-4 font-mono text-xs text-[#6b6780]" title={f.tree.root}>{t('root', 'रूट')} {f.tree.root.slice(0, 16)}…</p>
      <div className="mt-auto flex items-center gap-2 px-3 pb-3">
        <button type="button" className="flow-mini-btn" disabled={busy || !first.current} onClick={run} data-testid="audit-check">{t('Check history', 'इतिहास जाँचें')}</button>
        {res && <span role="status" className={`truncate text-xs font-semibold ${res.ok ? 'text-teal' : 'text-sindoor'}`} data-testid="audit-result">{res.ok ? '✓ ' : '✕ '}{res.text}</span>}
      </div>
    </NodeFrame>
  );
}

// ---------------------------------------------------------------- Letters + agent
export function LettersNode({ f }: { f: C.FlowSnapshot }) {
  const { t } = useLang();
  return (
    <NodeFrame icon="✉" title={t('Permission letters', 'अनुमति पत्र')} testid="node-letters">
      <p className="px-4 text-4xl font-bold tracking-tight"><AnimatedNumber value={f.letters.active} /> <span className="text-base font-semibold text-[#6b6780]">{t('usable now', 'अभी उपयोग योग्य')}</span></p>
      <p className="px-4 pb-3 text-sm text-[#6b6780]">{f.letters.registered} {t('registered', 'पंजीकृत')} · <span className="text-sindoor">{f.letters.revoked} {t('cancelled', 'रद्द')}</span> · {f.letters.dormant} {t('sleeping', 'सुप्त')}</p>
    </NodeFrame>
  );
}

export function AgentNode({ f }: { f: C.FlowSnapshot }) {
  const { t } = useLang();
  const last = f.agent.tasks[0];
  return (
    <NodeFrame icon="◉" title="Sahayak AI" testid="node-agent" aside={<span className="chip bg-[#f1eff6] px-2 py-0 text-xs text-[#5b5770]">{f.agent.letters} {t('letters', 'पत्र')}</span>}>
      <p className="px-4 text-sm">{last ? <><b>{last.ok ? '✓' : '✕'}</b> “{last.instruction}”</> : t('No tasks yet. Give Sahayak a letter in a wallet to let it act.', 'अभी कोई काम नहीं। वॉलेट से सहायक को पत्र दें।')}</p>
      {last && <p className="px-4 pb-3 text-xs text-[#6b6780]">{last.passed}/{last.steps} {t('steps passed', 'चरण सफल')}</p>}
    </NodeFrame>
  );
}

// ---------------------------------------------------------------- Reports
export function ReportsNode({ f }: { f: C.FlowSnapshot }) {
  const { lang, t } = useLang();
  const totals = useMemo(() => {
    const v = f.sources.reduce((n, s) => n + s.verified, 0), r = f.sources.reduce((n, s) => n + s.refused, 0);
    const offices = f.sources.filter((s) => s.id !== 'scam').map((s) => ({ s, n: s.verified + s.refused + s.waiting })).sort((a, b) => b.n - a.n);
    const reasons = new Map<string, number>();
    for (const q of f.requests) if (q.status === 'refused') { const k = C.describeRefusal(q.error)[lang]; reasons.set(k, (reasons.get(k) ?? 0) + 1); }
    const recentVerified = f.requests.filter((q) => q.status === 'verified');
    const delegated = recentVerified.filter((q) => q.actor === 'delegate' || q.actor === 'agent').length;
    return { v, r, offices, reasons: [...reasons].sort((a, b) => b[1] - a[1]), delegated, recentVerified: recentVerified.length };
  }, [f, lang]);
  const max = Math.max(1, ...totals.offices.map((o) => o.n));
  const maxR = Math.max(1, ...totals.reasons.map(([, n]) => n));
  const rate = totals.v + totals.r ? Math.round((totals.v / (totals.v + totals.r)) * 100) : null;
  return (
    <NodeFrame icon="▤" title={t('Reports', 'रिपोर्ट')} testid="node-reports" accent="green"
      aside={<span className="chip bg-white/20 px-2 py-0 text-xs text-white">✓ {t('Ready', 'तैयार')} · {clock(f.at, lang)}</span>}>
      <p className="px-4 pt-1 text-sm font-semibold" data-testid="report-headline">
        {rate === null ? t('No decisions yet: start the simulation or use a wallet.', 'अभी कोई निर्णय नहीं: सिमुलेशन चलाएँ या वॉलेट उपयोग करें।')
          : t(`${totals.v} verified and ${totals.r} refused: ${rate}% of answered requests passed every check.`, `${totals.v} सत्यापित, ${totals.r} अस्वीकृत: उत्तर दिए गए ${rate}% अनुरोध हर जाँच में सफल।`)}
      </p>
      <div className="mx-4 mt-2 grid min-h-0 flex-1 grid-cols-2 gap-3 pb-3">
        <div className="rounded-xl bg-[#f6f5f9] p-3 text-sm">
          <p className="label mb-1 text-xs">{t('Summary', 'सारांश')}</p>
          <ul className="list-disc space-y-0.5 pl-4">
            <li>{t(`${totals.delegated} of the last ${totals.recentVerified} verified uses were by family or an agent, with a letter.`, `पिछले ${totals.recentVerified} सत्यापित उपयोगों में ${totals.delegated} परिवार या एजेंट ने पत्र से किए।`)}</li>
            <li>{t(`${f.letters.active} letters usable now; ${f.letters.revoked} cancelled.`, `${f.letters.active} पत्र अभी उपयोग योग्य; ${f.letters.revoked} रद्द।`)}</li>
            <li>{t(`Fake requests stopped on the phone: ${f.sim.blocked_on_phone}.`, `फ़ोन पर रोके गए नकली अनुरोध: ${f.sim.blocked_on_phone}।`)}</li>
            <li>{t(`${f.tree.size} entries in the transparency log.`, `पारदर्शिता लॉग में ${f.tree.size} प्रविष्टियाँ।`)}</li>
          </ul>
        </div>
        <div className="rounded-xl bg-[#fff1e8] p-3 text-sm">
          <p className="mb-1 flex items-center gap-1 text-xs font-bold uppercase tracking-wide text-[#b4500f]"><span aria-hidden className="size-1.5 rounded-full bg-[#e8631a]" />{t('Worth a look', 'ध्यान दें')}</p>
          <ul className="space-y-1">
            {totals.reasons.slice(0, 4).map(([k, n]) => (
              <li key={k} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{k}</span>
                <span className="h-1.5 rounded-full bg-[#e8631a] transition-[width] duration-700" style={{ width: `${(n / maxR) * 56}px` }} aria-hidden /><span className="w-5 text-right tabular-nums">{n}</span>
              </li>
            ))}
            {!totals.reasons.length && <li className="text-[#6b6780]">{t('No refusals in recent requests.', 'हाल में कोई अस्वीकृति नहीं।')}</li>}
            {f.asks.length > 0 && <li className="font-semibold text-[#b4500f]">{t(`${f.asks.length} co-sign question(s) wait for you.`, `${f.asks.length} सह-स्वीकृति प्रश्न आपकी प्रतीक्षा में।`)}</li>}
          </ul>
        </div>
        <div className="col-span-2 rounded-xl border border-[#ece9f3] bg-white p-3">
          <p className="label mb-1 text-xs">{t('Requests by office', 'दफ़्तर के अनुसार अनुरोध')}</p>
          <ul className="space-y-1" data-testid="report-bars">
            {totals.offices.map(({ s, n }) => (
              <li key={s.id} className="grid grid-cols-[9rem_1fr_2rem] items-center gap-2 text-sm">
                <span className="truncate text-right text-[#4b4760]">{shortName(lang === 'hi' ? s.name_hi : s.name)}</span>
                <span className="flex h-3 overflow-hidden rounded-full bg-[#f1eff6]" aria-hidden>
                  <span className="bg-teal transition-[width] duration-700" style={{ width: `${(s.verified / max) * 100}%` }} />
                  <span className="bg-sindoor transition-[width] duration-700" style={{ width: `${(s.refused / max) * 100}%` }} />
                  <span className="bg-[#c9c4d8] transition-[width] duration-700" style={{ width: `${(s.waiting / max) * 100}%` }} />
                </span>
                <span className="tabular-nums font-semibold">{n}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </NodeFrame>
  );
}

// ---------------------------------------------------------------- Decision tiles
export function DecisionTile({ r, f }: { r: C.FlowRequest; f: C.FlowSnapshot }) {
  const { lang, t } = useLang();
  const src = f.sources.find((s) => s.id === r.source);
  const blocked = r.source === 'scam' && r.status === 'waiting';
  const cls = r.status === 'verified' ? 'flow-tile-ok' : r.status === 'refused' || blocked ? 'flow-tile-bad' : 'flow-tile-wait';
  return (
    <div className={`flow-tile pop ${cls}`} data-status={r.status}>
      <p className="truncate text-xs font-semibold opacity-90">{src ? shortName(lang === 'hi' ? src.name_hi : src.name) : r.source}</p>
      <p className="truncate text-[13px] font-bold">{C.purposeLabel(r.purpose, lang)}</p>
      <p className="text-[11px] opacity-80">{r.status === 'verified' ? t('Verified', 'सत्यापित') : r.status === 'refused' ? C.describeRefusal(r.error)[lang] : blocked ? t('Blocked on phone', 'फ़ोन पर रोका') : t('Waiting', 'प्रतीक्षा')}</p>
    </div>
  );
}
