import { useEffect, useState } from 'react';
import * as C from '@pratinidhi/core';
import { Hash, Shell } from '../ui/Shell';
import { useLang } from '../lib/i18n';
import { api } from '../lib/api';

type Trace = { step: string; detail: string; ok: boolean };
type Task = { instruction: string; ok: boolean; trace: Trace[]; ts?: string };

export function AgentPage() {
  const { t, lang } = useLang();
  const [info, setInfo] = useState<any>(null);
  const [text, setText] = useState('Book a cataract check-up for Amma at a hospital near Jhunjhunu');
  const [task, setTask] = useState<Task | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api('/api/agent').then(setInfo);
  useEffect(() => { load(); const id = setInterval(load, 3000); return () => clearInterval(id); }, []);

  const go = async () => {
    setBusy(true); setTask(null);
    try { setTask(await api('/api/agent/tasks', { instruction: text })); } finally { setBusy(false); load(); }
  };
  return (
    <Shell tone="ink" title={t('Sahayak AI — agent console', 'सहायक AI — एजेंट कंसोल')} subtitle={t('An AI agent that can only act inside the permission letters it holds. Every step is checked by cryptography, not trust.', 'एक AI एजेंट जो केवल अपने अनुमति पत्रों के भीतर काम कर सकता है। हर कदम क्रिप्टोग्राफ़ी से जाँचा जाता है।')}>
      <div className="grid gap-5 md:grid-cols-[1fr_1.3fr]">
        <section className="space-y-4">
          <div className="card">
            <p className="label">{t('Agent identity (registered in trust registry)', 'एजेंट पहचान (ट्रस्ट रजिस्ट्री में पंजीकृत)')}</p>
            <p className="font-bold">Sahayak AI · agent:sahayak</p>
            {info && <p><Hash v={info.did} n={30} /></p>}
            {info && <p className="text-sm text-[#6b6780]">{t('Planner', 'योजनाकार')}: {info.llm} · {t('no personal data is sent to any language model', 'कोई व्यक्तिगत डेटा भाषा मॉडल को नहीं भेजा जाता')}</p>}
          </div>
          <div className="card">
            <h2 className="text-lg font-bold">{t('Permission letters held', 'अनुमति पत्र')}</h2>
            {!info?.mandates.length && <p className="text-[#6b6780]">{t('None yet. Ravi hands one over from his wallet.', 'अभी कोई नहीं। रवि अपने वॉलेट से देंगे।')}</p>}
            <ul className="mt-2 space-y-2">
              {info?.mandates.map((m: any) => (
                <li key={m.jti} className={`rounded-xl border p-3 ${m.status === 'revoked' ? 'border-sindoor bg-sindoor-soft' : 'border-line'}`} data-testid="agent-mandate">
                  <b>{m.label}</b>
                  <span className="block text-sm">{t('for', 'के लिए')} {m.principal} · {t('from', 'से')} {m.from} · <b>{m.status}</b></span>
                  <span className="block text-sm">{Object.entries(m.scope.claims as Record<string, string[]>).flatMap(([v, cl]) => cl.map((c) => C.claimLabel(v, c, lang))).join(', ')}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
        <section className="card">
          <label htmlFor="ins" className="text-lg font-bold">{t('Ask Sahayak', 'सहायक से कहें')}</label>
          <textarea id="ins" value={text} onChange={(e) => setText(e.target.value)} rows={3} className="mt-2 w-full rounded-xl border border-line p-3" />
          <div className="mt-2 flex flex-wrap gap-2">
            <button className="btn-primary" disabled={busy || text.length < 3} onClick={go}>{busy ? t('Working…', 'काम कर रहा है…') : t('Run task', 'काम शुरू करें')}</button>
            <button className="btn-ghost" onClick={() => setText('Get her bank passbook from the branch')}>{t('Try an out-of-scope task', 'दायरे से बाहर का काम आज़माएँ')}</button>
          </div>
          {task && (
            <ol className="mt-5 space-y-3" aria-live="polite" data-testid="trace">
              {task.trace.map((s, i) => (
                <li key={i} className="flex gap-3">
                  <span className={`grid size-8 shrink-0 place-items-center rounded-full text-white ${s.ok ? 'bg-teal' : 'bg-sindoor'}`} aria-hidden>{s.ok ? '✓' : '✕'}</span>
                  <div><p className="font-semibold">{s.step}</p><p className="text-[#4b4760]">{s.detail}</p></div>
                </li>
              ))}
              <li className={`rounded-xl p-3 font-semibold ${task.ok ? 'bg-teal-soft text-teal' : 'bg-sindoor-soft text-sindoor'}`} data-testid="task-result">
                {task.ok ? t('Done — appointment booked within the permission letter.', 'हो गया — अनुमति पत्र के भीतर अपॉइंटमेंट बुक।') : t('Stopped — the agent could not act outside its permission.', 'रुका — एजेंट अपनी अनुमति से बाहर काम नहीं कर सकता।')}
              </li>
            </ol>
          )}
        </section>
      </div>
    </Shell>
  );
}
