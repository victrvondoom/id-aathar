import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as C from '@pratinidhi/core';
import { useLang } from '../lib/i18n';
import { checkConsistency, checkInclusion, ledgerCsv } from '../lib/flow';
import { ago } from '../lib/pulse';

// The control room is an operations console: every figure, row and state below comes from GET /api/flow.

type T = (en: string, hi: string) => string;
/** "Aravali Kisan Bank, Jhunjhunu (demo)" → "Aravali Kisan Bank". */
export const shortName = (name: string) => name.split(',')[0]!.replace(/\s*\((demo|simulated|डेमो)\)\s*/g, '').trim();
export const clock = (iso: string, lang: C.Lang, seconds = true) =>
  new Date(iso).toLocaleTimeString(lang === 'hi' ? 'hi-IN' : 'en-IN', { hour: 'numeric', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) });
const officeName = (f: C.FlowSnapshot, id: string, lang: C.Lang) => {
  const s = f.sources.find((x) => x.id === id);
  return s ? shortName(lang === 'hi' ? s.name_hi : s.name) : id;
};
/** The amount the bank desk's withdrawal policy is configured for (server catalogue, apps/server/src/app.ts). */
const AMOUNT: Record<string, string> = { 'banking.high_value_withdrawal': '₹80,000' };

const presentedBy = (r: C.FlowRequest, t: T) =>
  r.actor === 'self' ? t('The person', 'स्वयं व्यक्ति') : r.actor === 'delegate' ? t('Family member, with a letter', 'परिवार सदस्य, पत्र से')
    : r.actor === 'agent' ? t('AI agent, with a letter', 'AI एजेंट, पत्र से') : r.status === 'refused' ? t('Not accepted', 'स्वीकार नहीं') : '—';

export function Outcome({ r }: { r: Pick<C.FlowRequest, 'status' | 'source'> }) {
  const { t } = useLang();
  const blocked = r.source === 'scam';
  const m = blocked ? { cls: 'cr-badge-bad', icon: '⊘', label: t('Stopped on phone', 'फ़ोन पर रोका') }
    : r.status === 'verified' ? { cls: 'cr-badge-ok', icon: '✓', label: t('Verified', 'सत्यापित') }
      : r.status === 'refused' ? { cls: 'cr-badge-bad', icon: '✕', label: t('Refused', 'अस्वीकृत') }
        : r.status === 'checking' ? { cls: 'cr-badge-wait', icon: '…', label: t('Checking', 'जाँच जारी') }
          : { cls: 'cr-badge-wait', icon: '○', label: t('Waiting for wallet', 'वॉलेट की प्रतीक्षा') };
  return <span className={`cr-badge ${m.cls}`} data-status={blocked ? 'blocked' : r.status}><span aria-hidden>{m.icon}</span>{m.label}</span>;
}

export function Panel({ title, meta, children, testid, className = '' }: { title: string; meta?: ReactNode; children: ReactNode; testid?: string; className?: string }) {
  return (
    <section className={`cr-panel ${className}`} data-testid={testid} aria-label={title}>
      <header className="cr-panel-head"><h2>{title}</h2>{meta && <div className="cr-meta">{meta}</div>}</header>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------- last 10 minutes
const MIN = 60_000;
const SERIES = [
  { key: 'verified', color: '#0b7a6e', en: 'Verified', hi: 'सत्यापित' },
  { key: 'refused', color: '#c0262d', en: 'Refused', hi: 'अस्वीकृत' },
  { key: 'waiting', color: '#b8b3c7', en: 'Still open', hi: 'अभी खुले' },
] as const;

export function Throughput({ f }: { f: C.FlowSnapshot }) {
  const { lang, t } = useLang();
  // Ten one-minute slots ending at the snapshot's minute; minutes with no requests are real zeros.
  const slots = useMemo(() => {
    const end = Math.floor(Date.parse(f.at) / MIN) * MIN;
    const by = new Map(f.minutes.map((m) => [Date.parse(m.minute), m]));
    return Array.from({ length: 10 }, (_, i) => {
      const at = end - (9 - i) * MIN;
      return by.get(at) ?? { minute: new Date(at).toISOString(), opened: 0, verified: 0, refused: 0, waiting: 0 };
    });
  }, [f.at, f.minutes]);
  const sum = (k: 'opened' | 'verified' | 'refused' | 'waiting') => slots.reduce((n, m) => n + m[k], 0);
  const top = Math.max(4, ...slots.map((m) => m.opened));
  const [hover, setHover] = useState<number | null>(null);
  // Drawn at the container's real width, so axis text stays 11px on a phone instead of scaling down.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(520);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const r = new ResizeObserver(() => setW(Math.max(260, Math.round(el.clientWidth))));
    r.observe(el);
    return () => r.disconnect();
  }, []);
  const H = 150, PAD_T = 12, PAD_L = 26, PAD_B = 22, gap = W < 400 ? 6 : 10;
  const bw = (W - PAD_L - gap * 9) / 10;
  const y = (v: number) => ((H - PAD_B - PAD_T) * v) / top;
  const figures: Array<[string, number, string]> = [
    [t('Requests', 'अनुरोध'), sum('opened'), ''],
    [t('Verified', 'सत्यापित'), sum('verified'), 'text-teal'],
    [t('Refused', 'अस्वीकृत'), sum('refused'), 'text-sindoor'],
    [t('Still open', 'अभी खुले'), sum('waiting'), ''],
  ];
  const h = hover === null ? null : slots[hover]!;
  return (
    <Panel title={t('Last 10 minutes', 'पिछले 10 मिनट')} testid="cr-throughput"
      meta={<ul className="flex flex-wrap gap-x-4 gap-y-1">{SERIES.map((s) => <li key={s.key} className="flex items-center gap-1.5"><span aria-hidden className="size-2.5 rounded-sm" style={{ background: s.color }} />{lang === 'hi' ? s.hi : s.en}</li>)}</ul>}>
      <div className="grid grid-cols-1 gap-5 px-5 pb-5 md:grid-cols-[minmax(0,1fr)_15rem]">
        <div className="relative min-w-0" ref={box} style={{ height: H }}>
          <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 block" role="img" onMouseLeave={() => setHover(null)}
            aria-label={t(`Requests per minute for the last 10 minutes: ${sum('opened')} in all.`, `पिछले 10 मिनट में प्रति मिनट अनुरोध: कुल ${sum('opened')}।`)}>
            <line x1={PAD_L} x2={W} y1={H - PAD_B} y2={H - PAD_B} stroke="#d9d6e3" />
            <line x1={PAD_L} x2={W} y1={H - PAD_B - y(top)} y2={H - PAD_B - y(top)} stroke="#efedf4" />
            <text x={PAD_L - 6} y={H - PAD_B - y(top) + 4} textAnchor="end" className="cr-axis">{top}</text>
            <text x={PAD_L - 6} y={H - PAD_B + 4} textAnchor="end" className="cr-axis">0</text>
            {slots.map((m, i) => {
              const x = PAD_L + i * (bw + gap);
              let base = H - PAD_B;
              const segs = SERIES.map((s) => ({ s, v: m[s.key] })).filter((p) => p.v > 0);
              return (
                <g key={m.minute} opacity={hover === null || hover === i ? 1 : 0.45}>
                  {segs.map(({ s, v }, j) => {
                    const hgt = Math.max(2, y(v) - (j < segs.length - 1 ? 2 : 0));
                    base -= y(v);
                    return <rect key={s.key} x={x} y={base + (j < segs.length - 1 ? 2 : 0)} width={bw} height={hgt} rx={j === segs.length - 1 ? 3 : 0} fill={s.color} />;
                  })}
                  {(i % 3 === 0 || i === 9) && <text x={i === 9 ? x + bw : x + bw / 2} y={H - 6} textAnchor={i === 9 ? 'end' : 'middle'} className="cr-axis">{clock(m.minute, lang, false)}</text>}
                  <rect x={x - gap / 2} y={0} width={bw + gap} height={H - PAD_B} fill="transparent" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)} tabIndex={0}
                    aria-label={`${clock(m.minute, lang, false)}: ${m.opened} ${t('requests', 'अनुरोध')}, ${m.verified} ${t('verified', 'सत्यापित')}, ${m.refused} ${t('refused', 'अस्वीकृत')}, ${m.waiting} ${t('open', 'खुले')}`} />
                </g>
              );
            })}
          </svg>
          {h && hover !== null && (
            <div className="cr-tip" style={{ left: `${((PAD_L + hover * (bw + gap) + bw / 2) / W) * 100}%` }} role="presentation">
              <p className="font-semibold">{clock(h.minute, lang, false)} · {h.opened} {t('requests', 'अनुरोध')}</p>
              {SERIES.map((s) => <p key={s.key} className="flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-sm" style={{ background: s.color }} />{lang === 'hi' ? s.hi : s.en}: <b className="tabular-nums">{h[s.key]}</b></p>)}
            </div>
          )}
        </div>
        <dl className="grid grid-cols-2 content-start gap-x-4 gap-y-3 md:border-l md:border-[#efedf4] md:pl-5" data-testid="cr-figures">
          {figures.map(([k, v, cls]) => (
            <div key={k}><dt className="text-sm text-[#5d5972]">{k}</dt><dd className={`text-3xl font-semibold tabular-nums leading-tight ${cls}`}>{v}</dd></div>
          ))}
        </dl>
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- requests, refusal reasons, transparency log
type Tab = 'requests' | 'reasons' | 'log';
type Filter = 'all' | 'refused' | 'open';

export function Activity({ f, now }: { f: C.FlowSnapshot; now: number }) {
  const { t } = useLang();
  const [tab, setTab] = useState<Tab>('requests');
  const refused = f.requests.filter((r) => r.status === 'refused').length;
  const tabs: Array<[Tab, string, number]> = [
    ['requests', t('Requests', 'अनुरोध'), f.requests.length],
    ['reasons', t('Refusal reasons', 'अस्वीकृति के कारण'), refused],
    ['log', t('Transparency log', 'पारदर्शिता लॉग'), f.tree.size],
  ];
  return (
    <section className="cr-panel min-w-0" aria-label={t('Activity', 'गतिविधि')} data-testid="cr-activity">
      <div className="cr-tabs" role="tablist" aria-label={t('Activity', 'गतिविधि')}>
        {tabs.map(([id, label, n]) => (
          <button key={id} type="button" role="tab" id={`cr-tab-${id}`} aria-selected={tab === id} aria-controls={`cr-pane-${id}`} onClick={() => setTab(id)} data-testid={`tab-${id}`}>
            {label} <span className="cr-count">{n}</span>
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`cr-pane-${tab}`} aria-labelledby={`cr-tab-${tab}`}>
        {tab === 'requests' && <Requests f={f} now={now} />}
        {tab === 'reasons' && <Reasons f={f} now={now} />}
        {tab === 'log' && <Log f={f} />}
      </div>
    </section>
  );
}

/** Keys seen in an earlier snapshot; anything new is highlighted once. Nothing is highlighted on first load. */
function useFresh(keys: string[]) {
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const sig = keys.join('|');
  useEffect(() => {
    const prev = seen.current;
    seen.current = new Set(keys);
    if (!prev) return;
    const n = new Set(keys.filter((k) => !prev.has(k)));
    if (!n.size) return;
    setFresh(n);
    const id = setTimeout(() => setFresh(new Set()), 2500);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
  return fresh;
}

function Requests({ f, now }: { f: C.FlowSnapshot; now: number }) {
  const { lang, t } = useLang();
  const [filter, setFilter] = useState<Filter>('all');
  const [office, setOffice] = useState('all');
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const matching = f.requests.filter((r) => (filter === 'all' || (filter === 'refused' ? r.status === 'refused' : r.status === 'waiting' || r.status === 'checking'))
    && (office === 'all' || r.source === office));
  const rows = all ? matching : matching.slice(0, 12);
  const fresh = useFresh(f.requests.map((r) => r.ref));
  const filters: Array<[Filter, string]> = [['all', t('All', 'सभी')], ['refused', t('Refused', 'अस्वीकृत')], ['open', t('Still open', 'अभी खुले')]];
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 px-5 py-3">
        <div className="cr-seg" role="group" aria-label={t('Show', 'दिखाएँ')}>
          {filters.map(([id, label]) => <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)} data-testid={`filter-${id}`}>{label}</button>)}
        </div>
        <label className="flex items-center gap-2 text-sm text-[#5d5972]">
          {t('Office', 'दफ़्तर')}
          <select value={office} onChange={(e) => setOffice(e.target.value)} className="cr-select" data-testid="filter-office">
            <option value="all">{t('All offices', 'सभी दफ़्तर')}</option>
            {f.sources.map((s) => <option key={s.id} value={s.id}>{shortName(lang === 'hi' ? s.name_hi : s.name)}</option>)}
          </select>
        </label>
        <span className="ml-auto text-sm text-[#5d5972]">{t(`Newest ${f.requests.length} requests`, `नवीनतम ${f.requests.length} अनुरोध`)}</span>
      </div>
      <div className="cr-scroll">
        <table className="cr-table" data-testid="requests-table">
          <thead><tr><th>{t('Time', 'समय')}</th><th>{t('Office', 'दफ़्तर')}</th><th>{t('Purpose', 'उद्देश्य')}</th><th>{t('Presented by', 'किसने दिखाया')}</th><th>{t('Result', 'परिणाम')}</th></tr></thead>
          <tbody>
            {rows.map((r) => {
              const why = r.status === 'refused' ? C.describeRefusal(r.error) : null;
              const key = `${r.ref}`;
              const expanded = open === key;
              const toggle = () => setOpen(expanded ? null : key);
              return (
                <Fragment key={key}>
                  <tr className={`cr-row ${fresh.has(r.ref) ? 'cr-new' : ''}`} tabIndex={0} aria-expanded={expanded} data-status={r.status}
                    onClick={toggle} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}>
                    <td data-label={t('Time', 'समय')} className="tabular-nums whitespace-nowrap">{clock(r.at, lang)}</td>
                    <td data-label={t('Office', 'दफ़्तर')}>{officeName(f, r.source, lang)}</td>
                    <td data-label={t('Purpose', 'उद्देश्य')}>{C.purposeLabel(r.purpose, lang)}</td>
                    <td data-label={t('Presented by', 'किसने दिखाया')}><div>{r.source === 'scam' ? '—' : presentedBy(r, t)}{r.sim && <span className="cr-sim">{t('Simulated', 'सिम्युलेटेड')}</span>}</div></td>
                    <td data-label={t('Result', 'परिणाम')}><div><Outcome r={r} />{why && <span className="block pt-0.5 text-[13px] text-[#5d5972]">{why[lang]}</span>}</div></td>
                  </tr>
                  {expanded && (
                    <tr className="cr-detail"><td colSpan={5}>
                      <dl className="grid gap-x-8 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
                        <div><dt>{t('Reference', 'संदर्भ')}</dt><dd className="font-mono">{r.ref}</dd></div>
                        <div><dt>{t('Opened', 'खुला')}</dt><dd>{new Date(r.at).toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN')} ({ago(r.at, now, lang)})</dd></div>
                        <div><dt>{t('Verifier code', 'सत्यापक कोड')}</dt><dd className="font-mono">{r.error ?? (r.status === 'verified' ? 'ok' : t('none yet', 'अभी नहीं'))}</dd></div>
                        <div><dt>{t('Came from', 'कहाँ से')}</dt><dd>{r.sim ? t('Simulated resident, through the public API', 'सिम्युलेटेड निवासी, सार्वजनिक API से') : t('A real wallet', 'असली वॉलेट')}</dd></div>
                      </dl>
                      <p className="mt-2 text-sm">{r.source === 'scam' ? t('The requester is not in the registry, so Kavach in the wallet refused to answer. Nothing was shared.', 'अनुरोधकर्ता रजिस्ट्री में नहीं है, इसलिए वॉलेट में कवच ने उत्तर नहीं दिया। कुछ साझा नहीं हुआ।')
                        : r.status === 'verified' ? t('Signature, letter status, scope and presence all checked out. The office received only the fields it asked for.', 'हस्ताक्षर, पत्र की स्थिति, दायरा और उपस्थिति सब सही। दफ़्तर को केवल माँगे गए विवरण मिले।')
                          : r.status === 'refused' ? t(`The verifier stopped at: ${why?.en ?? ''}. Nothing was accepted.`, `सत्यापक यहाँ रुका: ${why?.hi ?? ''}। कुछ स्वीकार नहीं हुआ।`)
                            : t('The office is waiting for a wallet to answer. Requests expire if nobody answers.', 'दफ़्तर वॉलेट के उत्तर की प्रतीक्षा में है। उत्तर न मिलने पर अनुरोध समाप्त हो जाता है।')}</p>
                    </td></tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {matching.length > rows.length && (
          <p className="px-5 py-3"><button type="button" className="cr-link" onClick={() => setAll(true)} data-testid="requests-more">{t(`Show all ${matching.length} requests`, `सभी ${matching.length} अनुरोध दिखाएँ`)}</button></p>
        )}
        {!rows.length && <p className="px-5 py-10 text-center text-[#5d5972]">{f.requests.length ? t('No requests match these filters.', 'इन फ़िल्टर से कोई अनुरोध मेल नहीं खाता।') : t('No requests yet. Run a round of simulated residents, or answer a request from a wallet.', 'अभी कोई अनुरोध नहीं। सिम्युलेटेड निवासियों का एक दौर चलाएँ, या किसी वॉलेट से उत्तर दें।')}</p>}
      </div>
    </>
  );
}

function Reasons({ f, now }: { f: C.FlowSnapshot; now: number }) {
  const { lang, t } = useLang();
  const groups = useMemo(() => {
    const m = new Map<string, { code: string; n: number; last: string; offices: Set<string> }>();
    for (const r of f.requests) {
      if (r.status !== 'refused') continue;
      const code = r.error ?? 'verify.failed';
      const g = m.get(code) ?? { code, n: 0, last: r.at, offices: new Set<string>() };
      g.n += 1; if (r.at > g.last) g.last = r.at; g.offices.add(r.source);
      m.set(code, g);
    }
    return [...m.values()].sort((a, b) => b.n - a.n);
  }, [f.requests]);
  return (
    <div className="cr-scroll">
      <table className="cr-table" data-testid="reasons-table">
        <thead><tr><th>{t('Reason', 'कारण')}</th><th>{t('Verifier code', 'सत्यापक कोड')}</th><th>{t('Offices', 'दफ़्तर')}</th><th className="text-right">{t('Requests', 'अनुरोध')}</th><th>{t('Last seen', 'अंतिम बार')}</th></tr></thead>
        <tbody>
          {groups.map((g) => (
            <tr key={g.code}>
              <td data-label={t('Reason', 'कारण')} className="font-semibold">{C.describeRefusal(g.code)[lang]}</td>
              <td data-label={t('Verifier code', 'सत्यापक कोड')} className="font-mono text-[13px]">{g.code}</td>
              <td data-label={t('Offices', 'दफ़्तर')}>{[...g.offices].map((o) => officeName(f, o, lang)).join(', ')}</td>
              <td data-label={t('Requests', 'अनुरोध')} className="text-right tabular-nums">{g.n}</td>
              <td data-label={t('Last seen', 'अंतिम बार')} className="whitespace-nowrap">{ago(g.last, now, lang)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!groups.length && <p className="px-5 py-10 text-center text-[#5d5972]">{t('No refusals among the newest requests.', 'नवीनतम अनुरोधों में कोई अस्वीकृति नहीं।')}</p>}
    </div>
  );
}

function Log({ f }: { f: C.FlowSnapshot }) {
  const { lang, t } = useLang();
  const [checks, setChecks] = useState<Record<number, { ok: boolean | null; text: string }>>({});
  const [last, setLast] = useState<string | null>(null);
  const fresh = useFresh(f.ledger.map((r) => String(r.index)));
  const state = (s: C.FlowLedgerStatus) => ({
    granted: { cls: 'cr-badge-plain', label: t('Granted', 'दिया गया') }, used: { cls: 'cr-badge-ok', label: t('Used', 'उपयोग हुआ') },
    void: { cls: 'cr-badge-bad', label: t('Cancelled', 'रद्द') }, woke: { cls: 'cr-badge-wait', label: t('Activated', 'सक्रिय हुआ') }, info: { cls: 'cr-badge-plain', label: t('Recorded', 'दर्ज') },
  })[s];
  const verify = async (index: number) => {
    setChecks((c) => ({ ...c, [index]: { ok: null, text: t('Checking…', 'जाँच…') } }));
    try {
      const r = await checkInclusion(index);
      const text = r.ok ? t(`Entry ${index} is in the log: its proof of ${r.hashes} hashes matches root ${r.root.slice(0, 10)}…, checked in this browser.`, `प्रविष्टि ${index} लॉग में है: ${r.hashes} हैश का प्रमाण रूट ${r.root.slice(0, 10)}… से मेल खाता है, इसी ब्राउज़र में जाँचा।`)
        : t(`Entry ${index}: the proof does not match the root.`, `प्रविष्टि ${index}: प्रमाण रूट से मेल नहीं खाता।`);
      setChecks((c) => ({ ...c, [index]: { ok: r.ok, text: r.ok ? t('In the log', 'लॉग में है') : t('Proof failed', 'प्रमाण विफल') } }));
      setLast(text);
    } catch (e) { setChecks((c) => ({ ...c, [index]: { ok: false, text: t('Check failed', 'जाँच विफल') } })); setLast((e as Error).message); }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([ledgerCsv(f.ledger)], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url; a.download = `transparency-log-${f.tree.size}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div data-testid="node-ledger">
      <div className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm text-[#5d5972]">
        <span>{t(`Every permission letter granted, used or cancelled is appended here. Newest ${f.ledger.length} of ${f.tree.size} entries.`, `हर अनुमति पत्र का देना, उपयोग या रद्द होना यहाँ जुड़ता है। ${f.tree.size} में से नवीनतम ${f.ledger.length} प्रविष्टियाँ।`)}</span>
        <button type="button" className="cr-btn ml-auto" onClick={download} data-testid="ledger-download">{t('Download CSV', 'CSV डाउनलोड करें')}</button>
      </div>
      <div className="cr-scroll">
        <table className="cr-table" data-testid="ledger-table">
          <thead><tr><th className="text-right">#</th><th>{t('Time', 'समय')}</th><th>{t('Event', 'घटना')}</th><th>{t('Letter', 'पत्र')}</th><th>{t('Held by', 'धारक')}</th><th className="text-right">{t('Uses so far', 'अब तक उपयोग')}</th><th>{t('Proof', 'प्रमाण')}</th></tr></thead>
          <tbody>
            {f.ledger.map((r) => {
              const s = state(r.status);
              const c = checks[r.index];
              return (
                <tr key={r.index} data-status={r.status} className={fresh.has(String(r.index)) ? 'cr-new' : ''}>
                  <td data-label="#" className="text-right tabular-nums text-[#5d5972]">{r.index}</td>
                  <td data-label={t('Time', 'समय')} className="tabular-nums whitespace-nowrap">{clock(r.at, lang)}</td>
                  <td data-label={t('Event', 'घटना')}><div><span className={`cr-badge ${s.cls}`} title={C.describePulseEvent(r.type)[lang]}>{r.status === 'info' ? C.describePulseEvent(r.type)[lang] : s.label}</span></div></td>
                  <td data-label={t('Letter', 'पत्र')} className={r.status === 'void' ? 'line-through decoration-sindoor/60' : ''}>{r.label ?? '—'}</td>
                  <td data-label={t('Held by', 'धारक')}><div>{r.delegate ?? '—'}{r.delegate_kind === 'ai_agent' && <span className="cr-sim">AI</span>}</div></td>
                  <td data-label={t('Uses', 'उपयोग')} className="text-right tabular-nums">{r.uses ?? '—'}</td>
                  <td data-label={t('Proof', 'प्रमाण')} className="whitespace-nowrap">
                    {c && c.ok !== null ? <span className={`text-sm font-semibold ${c.ok ? 'text-teal' : 'text-sindoor'}`}>{c.ok ? '✓ ' : '✕ '}{c.text}</span>
                      : <button type="button" className="cr-link" disabled={c?.ok === null} onClick={() => void verify(r.index)} data-testid="ledger-check"
                        aria-label={t(`Check that entry ${r.index} is in the log`, `जाँचें कि प्रविष्टि ${r.index} लॉग में है`)}>{c ? c.text : t('Check', 'जाँचें')}</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!f.ledger.length && <p className="px-5 py-10 text-center text-[#5d5972]">{t('The log is empty. Granting a permission letter adds the first entry.', 'लॉग खाली है। अनुमति पत्र देने पर पहली प्रविष्टि जुड़ेगी।')}</p>}
      </div>
      <p className="cr-foot" role="status" data-testid="ledger-status">{last ?? t(`${f.tree.size} entries. Root ${f.tree.root.slice(0, 16)}…`, `${f.tree.size} प्रविष्टियाँ। रूट ${f.tree.root.slice(0, 16)}…`)}</p>
    </div>
  );
}

// ---------------------------------------------------------------- side column
export function Questions({ f, now, onAnswer }: { f: C.FlowSnapshot; now: number; onAnswer: (id: string, d: 'approve' | 'decline') => Promise<string> }) {
  const { lang, t } = useLang();
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const act = async (id: string, d: 'approve' | 'decline') => {
    setBusy(id); setNote(null);
    try { setNote(await onAnswer(id, d)); } finally { setBusy(null); }
  };
  return (
    <Panel title={t('Waiting for a family member', 'परिवार सदस्य की प्रतीक्षा')} testid="node-needs-you" className={f.asks.length ? 'cr-attn' : ''}
      meta={<span data-testid="asks-count">{t(`${f.asks.length} ${f.asks.length === 1 ? 'question' : 'questions'}`, `${f.asks.length} प्रश्न`)}</span>}>
      <ul className="divide-y divide-[#efedf4]">
        {f.asks.map((a, i) => (
          <li key={`${a.at}-${i}`} className="px-5 py-4" data-testid="ask">
            <p className="font-semibold">{a.kind === 'cosign' ? t(`${a.from} asks Meena to co-sign`, `${a.from} मीना से सह-स्वीकृति माँग रहे हैं`) : t(`${a.from} needs proof the person is present`, `${a.from} को व्यक्ति की उपस्थिति का प्रमाण चाहिए`)}</p>
            <p className="text-sm text-[#5d5972]">{shortName(lang === 'hi' ? a.verifier_hi : a.verifier)}: {C.purposeLabel(a.purpose, lang)}</p>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" data-testid="ask-detail">
              {AMOUNT[a.purpose] && <><dt className="text-[#5d5972]">{t('Amount', 'राशि')}</dt><dd className="font-semibold tabular-nums">{AMOUNT[a.purpose]}</dd></>}
              <dt className="text-[#5d5972]">{t('Letter', 'पत्र')}</dt><dd>{a.label || '—'}</dd>
              <dt className="text-[#5d5972]">{t('Approvals', 'स्वीकृतियाँ')}</dt><dd className="tabular-nums">{a.answered} {t('of', 'में से')} {a.of}</dd>
              <dt className="text-[#5d5972]">{t('Asked', 'पूछा')}</dt><dd>{ago(a.at, now, lang)}</dd>
            </dl>
            {a.id ? (
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className="cr-btn cr-btn-primary" disabled={busy !== null} onClick={() => void act(a.id!, 'approve')} data-testid="ask-approve">{busy === a.id ? t('Signing…', 'हस्ताक्षर…') : t('Approve as Meena', 'मीना के रूप में स्वीकार करें')}</button>
                <button type="button" className="cr-btn" disabled={busy !== null} onClick={() => void act(a.id!, 'decline')} data-testid="ask-decline">{t('Decline', 'अस्वीकार करें')}</button>
              </div>
            ) : <p className="mt-2 text-sm text-[#5d5972]">{t('Answered in the co-signer\'s own wallet.', 'सह-हस्ताक्षरकर्ता के अपने वॉलेट में उत्तर दिया जाता है।')}</p>}
          </li>
        ))}
      </ul>
      {!f.asks.length && <p className="px-5 pb-5 text-sm text-[#5d5972]">{t('Nothing is waiting. Large withdrawals ask a second family member to co-sign; they appear here.', 'कुछ बाकी नहीं। बड़ी निकासी के लिए दूसरे परिवार सदस्य की सह-स्वीकृति चाहिए; वे यहाँ दिखेंगी।')}</p>}
      {note && <p role="status" className="mx-5 mb-5 rounded-lg bg-teal-soft px-3 py-2 text-sm font-semibold text-teal" data-testid="ask-note">{note}</p>}
      {f.asks.some((a) => a.id) && <p className="px-5 pb-4 text-xs text-[#5d5972]">{t('Meena is simulated: approving signs a real approval with her simulated key, and the bank checks it.', 'मीना सिम्युलेटेड हैं: स्वीकृति उनकी सिम्युलेटेड कुंजी से असली हस्ताक्षर करती है, और बैंक उसकी जाँच करता है।')}</p>}
    </Panel>
  );
}

export function Offices({ f, now }: { f: C.FlowSnapshot; now: number }) {
  const { lang, t } = useLang();
  return (
    <Panel title={t('Offices', 'दफ़्तर')} testid="node-sources">
      <ul className="divide-y divide-[#efedf4]">
        {f.sources.map((s) => {
          const scam = s.id === 'scam';
          const n = s.waiting + s.verified + s.refused;
          return (
            <li key={s.id} className="grid grid-cols-[1fr_auto] gap-x-3 px-5 py-3" data-source={s.id}>
              <span className="font-semibold">{shortName(lang === 'hi' ? s.name_hi : s.name)}</span>
              <span className="text-right tabular-nums font-semibold">{n}</span>
              <span className="text-sm text-[#5d5972]">{scam ? t(`${n} stopped on the resident's phone`, `${n} निवासी के फ़ोन पर रोके गए`)
                : `${s.verified} ${t('verified', 'सत्यापित')}, ${s.refused} ${t('refused', 'अस्वीकृत')}, ${s.waiting} ${t('open', 'खुले')}`}</span>
              <span className="text-right text-sm text-[#5d5972]">{s.last_at ? ago(s.last_at, now, lang) : t('no requests', 'कोई अनुरोध नहीं')}</span>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

export function Letters({ f }: { f: C.FlowSnapshot }) {
  const { t } = useLang();
  const last = f.agent.tasks[0];
  const rows: Array<[string, number, string]> = [
    [t('Usable now', 'अभी उपयोग योग्य'), f.letters.active, ''],
    [t('Cancelled', 'रद्द'), f.letters.revoked, 'text-sindoor'],
    [t('Dormant until activated', 'सक्रिय होने तक निष्क्रिय'), f.letters.dormant, ''],
    [t('Ever registered', 'कुल पंजीकृत'), f.letters.registered, 'text-[#5d5972]'],
  ];
  return (
    <Panel title={t('Permission letters', 'अनुमति पत्र')} testid="node-letters">
      <dl className="px-5 pb-3">
        {rows.map(([k, v, cls]) => <div key={k} className="flex justify-between border-b border-[#efedf4] py-2 last:border-0"><dt className="text-sm">{k}</dt><dd className={`font-semibold tabular-nums ${cls}`}>{v}</dd></div>)}
      </dl>
      <p className="border-t border-[#efedf4] px-5 py-3 text-sm text-[#5d5972]" data-testid="node-agent">
        {last ? t(`Sahayak AI holds ${f.agent.letters} letters. Last task: “${last.instruction}”, ${last.passed} of ${last.steps} steps passed.`, `सहायक AI के पास ${f.agent.letters} पत्र। पिछला काम: “${last.instruction}”, ${last.steps} में से ${last.passed} चरण सफल।`)
          : t(`Sahayak AI holds ${f.agent.letters} letters and has run no tasks.`, `सहायक AI के पास ${f.agent.letters} पत्र; अभी कोई काम नहीं।`)}
      </p>
    </Panel>
  );
}

export function Integrity({ f }: { f: C.FlowSnapshot }) {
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
      setRes({ ok: r.ok, text: r.ok ? t(`Only grew: ${r.from} → ${r.to} entries since ${clock(base.at, lang)}. Nothing was rewritten.`, `केवल बढ़ा: ${clock(base.at, lang)} से ${r.from} → ${r.to} प्रविष्टियाँ। कुछ बदला नहीं गया।`)
        : t('History changed: the consistency proof failed.', 'इतिहास बदला: संगति प्रमाण विफल।') });
    } catch (e) { setRes({ ok: false, text: (e as Error).message }); } finally { setBusy(false); }
  };
  return (
    <Panel title={t('Log integrity', 'लॉग की अखंडता')} testid="node-audit">
      <div className="px-5 pb-4">
        <p className="text-sm text-[#5d5972]">{first.current ? t(`When you opened this page the log had ${first.current.size} ${first.current.size === 1 ? 'entry' : 'entries'}. Check that every one of them is still there, unchanged.`, `जब आपने यह पेज खोला तब लॉग में ${first.current.size} प्रविष्टियाँ थीं। जाँचें कि वे सब अब भी बिना बदले मौजूद हैं।`)
          : t('The log is empty.', 'लॉग खाली है।')}</p>
        <button type="button" className="cr-btn mt-3" disabled={busy || !first.current} onClick={run} data-testid="audit-check">{busy ? t('Checking…', 'जाँच…') : t('Check the history', 'इतिहास जाँचें')}</button>
        {res && <p role="status" className={`mt-2 text-sm font-semibold ${res.ok ? 'text-teal' : 'text-sindoor'}`} data-testid="audit-result">{res.ok ? '✓ ' : '✕ '}{res.text}</p>}
      </div>
    </Panel>
  );
}
