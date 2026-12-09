import { useState } from 'react';
import * as C from '@pratinidhi/core';
import { Shell } from '../ui/Shell';
import { useLang } from '../lib/i18n';

/** Live attack console: every attack runs real crypto in this browser, next to its honest twin. */
export function AttacksPage() {
  const { t, lang } = useLang();
  const [suite] = useState(() => C.attackSuite());
  const [res, setRes] = useState<Record<string, C.AttackOutcome | 'running'>>({});
  const runOne = async (a: C.Attack) => {
    setRes((r) => ({ ...r, [a.id]: 'running' }));
    const o = await a.run().catch((e) => ({ id: a.id, blocked: false, controlOk: false, code: 'harness.error', detail: String(e) }));
    setRes((r) => ({ ...r, [a.id]: o }));
  };
  const runAll = async () => { for (const a of suite) await runOne(a); };
  const done = Object.values(res).filter((x): x is C.AttackOutcome => x !== 'running');
  const held = done.filter((x) => x.blocked && x.controlOk).length;
  return (
    <Shell title={t('Attack console', 'हमला कंसोल')} subtitle={t('Try to break it. Each attack uses real keys and signatures; each runs its honest twin first so "blocked" means the check discriminates.', 'इसे तोड़ने की कोशिश करें। हर हमला असली कुंजियों और हस्ताक्षरों से; पहले उसका ईमानदार जोड़ा चलता है ताकि "रोका" का मतलब सही भेद हो।')} tone="ink">
      <div className="mb-4 flex items-center gap-3">
        <button className="btn-danger" onClick={runAll}>{t(`Run all ${suite.length} attacks`, `सभी ${suite.length} हमले चलाएँ`)}</button>
        {done.length > 0 && <p data-testid="attack-score" className="text-xl font-bold">{held} / {suite.length} {t('blocked', 'रोके गए')}</p>}
      </div>
      <ul className="grid gap-3 md:grid-cols-2">
        {suite.map((a) => {
          const r = res[a.id];
          return (
            <li key={a.id} data-testid={`attack-${a.id}`} className={`card ${r && r !== 'running' ? (r.blocked && r.controlOk ? 'border-teal' : 'border-sindoor') : ''}`}>
              <h2 className="text-lg font-bold">{lang === 'hi' ? a.title[1] : a.title[0]}</h2>
              <p className="text-[#4b4760]">{lang === 'hi' ? a.how[1] : a.how[0]}</p>
              {!r && <button className="btn-ghost mt-2" onClick={() => runOne(a)}>{t('Run', 'चलाएँ')}</button>}
              {r === 'running' && <p className="mt-2">…</p>}
              {r && r !== 'running' && (
                <div className="mt-2">
                  <p className={`chip ${r.blocked ? 'bg-teal text-white' : 'bg-sindoor text-white'}`}>{r.blocked ? t('🛡 Blocked', '🛡 रोका गया') : t('✕ Accepted', '✕ स्वीकार हुआ')}</p>
                  <span className="chip ml-2 bg-teal-soft">{r.controlOk ? t('✓ honest twin passed', '✓ ईमानदार जोड़ा पास') : t('✕ honest twin failed', '✕ ईमानदार जोड़ा फ़ेल')}</span>
                  <p className="mt-1 text-sm"><code>{r.code}</code> — {r.detail}</p>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Shell>
  );
}
