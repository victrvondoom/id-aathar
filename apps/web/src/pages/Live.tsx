import { useCallback, useEffect, useState } from 'react';
import * as C from '@pratinidhi/core';
import { useLang } from '../lib/i18n';
import { answerSimAsk, useFlow, useSimulation } from '../lib/flow';
import { ago } from '../lib/pulse';
import { Shell } from '../ui/Shell';
import { Activity, Integrity, Letters, Offices, Questions, Throughput } from '../ui/ControlRoom';

export function LivePage() {
  const { t } = useLang();
  const { state, refresh } = useFlow(1500);
  const { sim, start, stop, step } = useSimulation(refresh);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  const f = state.kind === 'live' || state.kind === 'stale' ? state.data : null;

  const answer = useCallback(async (id: string, d: 'approve' | 'decline') => {
    try {
      const r = await answerSimAsk(id, d);
      refresh();
      return d === 'decline' ? t('Declined. Ravi is told, and the withdrawal is not attempted.', 'अस्वीकार किया। रवि को बताया गया; निकासी का प्रयास नहीं होगा।')
        : r.verified ? t('Approved and signed. The bank checked both signatures and verified the withdrawal.', 'स्वीकृत और हस्ताक्षरित। बैंक ने दोनों हस्ताक्षर जाँचे और निकासी सत्यापित की।')
          : t(`Approved, but the bank refused: ${C.describeRefusal(r.code ?? null).en}.`, `स्वीकृत, पर बैंक ने अस्वीकार किया: ${C.describeRefusal(r.code ?? null).hi}।`);
    } catch (e) { refresh(); return (e as Error).message; }
  }, [refresh, t]);

  return (
    <Shell title={t('Control room', 'नियंत्रण कक्ष')} hero={
      <div className="mx-auto max-w-6xl px-4 pt-6 pb-2">
        <h1 className="text-3xl font-semibold tracking-tight text-ink md:text-4xl">{t('Control room', 'नियंत्रण कक्ष')}</h1>
        <p className="mt-1 max-w-[68ch] text-[17px] text-[#4b4760]">
          {t('Requests reaching the offices on this server, what the verifier decided and why, and anything waiting for a family member to approve.',
            'इस सर्वर के दफ़्तरों तक पहुँचे अनुरोध, सत्यापक ने क्या और क्यों तय किया, और परिवार सदस्य की स्वीकृति के लिए जो बाकी है।')}
        </p>
      </div>
    }>
      <div className="cr-bleed">
        <Toolbar state={state} now={now} sim={sim} simEnabled={!!f?.sim.enabled} rounds={f?.sim.rounds ?? 0} onStart={start} onStop={stop} onStep={() => void step()} />
        {!f ? (
          <div className="cr-panel mt-4 grid h-72 place-items-center text-[#5d5972]" data-testid="flow-loading">
            {state.kind === 'unavailable' ? t('The server cannot be reached. Retrying every few seconds.', 'सर्वर तक नहीं पहुँच पा रहे। कुछ सेकंड में फिर कोशिश।') : t('Loading…', 'लोड हो रहा है…')}
          </div>
        ) : (
          <div className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]" data-testid="flow-console">
            <div className="grid min-w-0 gap-4">
              <Throughput f={f} />
              <Activity f={f} now={now} />
            </div>
            <aside className="grid gap-4" aria-label={t('Status', 'स्थिति')}>
              <Questions f={f} now={now} onAnswer={answer} />
              <Offices f={f} now={now} />
              <Letters f={f} />
              <Integrity f={f} />
            </aside>
          </div>
        )}
      </div>
    </Shell>
  );
}

function Toolbar({ state, now, sim, simEnabled, rounds, onStart, onStop, onStep }: {
  state: ReturnType<typeof useFlow>['state']; now: number; sim: ReturnType<typeof useSimulation>['sim']; simEnabled: boolean; rounds: number;
  onStart: () => void; onStop: () => void; onStep: () => void;
}) {
  const { lang, t } = useLang();
  const live = state.kind === 'live';
  const when = live ? ago(new Date(state.at).toISOString(), now, lang) : '';
  return (
    <div className="cr-panel flex flex-wrap items-center gap-x-5 gap-y-3 px-5 py-3" data-testid="flow-toolbar">
      <span className="flex items-center gap-2 text-sm font-semibold" role="status" data-testid="flow-live" data-state={state.kind}>
        <span aria-hidden className={`size-2.5 rounded-full ${live ? 'bg-teal' : state.kind === 'stale' ? 'bg-haldi' : 'bg-[#c9c4d8]'}`} />
        {live ? t(`Live, updated ${when}`, `लाइव, ${when} अपडेट`)
          : state.kind === 'stale' ? t('Reconnecting. Showing the last update.', 'फिर जुड़ रहे हैं। पिछला अपडेट दिख रहा है।') : t('Connecting…', 'जुड़ रहे हैं…')}
      </span>
      {simEnabled ? (
        <>
          <p className="min-w-[16rem] flex-1 text-sm text-[#5d5972]">
            {t('Simulated residents Kamla, Ravi and Meena use the same API as a real wallet. Their rows are marked Simulated.', 'सिम्युलेटेड निवासी कमला, रवि और मीना असली वॉलेट जैसी ही API उपयोग करते हैं। उनकी पंक्तियों पर सिम्युलेटेड लिखा है।')}
            {' '}<span data-testid="sim-rounds" className="whitespace-nowrap font-semibold text-ink">{t(`${rounds} rounds run`, `${rounds} दौर चले`)}</span>
            {sim.running && <span className="whitespace-nowrap">{t(', stops after 120', ', 120 के बाद रुकेगा')}</span>}
          </p>
          <div className="flex gap-2">
            <button type="button" className="cr-btn" onClick={onStep} disabled={sim.running} data-testid="sim-step">{t('Run one round', 'एक दौर चलाएँ')}</button>
            {sim.running
              ? <button type="button" className="cr-btn" onClick={onStop} data-testid="sim-toggle" aria-pressed="true">{t('Pause', 'रोकें')}</button>
              : <button type="button" className="cr-btn cr-btn-primary" onClick={onStart} data-testid="sim-toggle" aria-pressed="false">{t('Run continuously', 'लगातार चलाएँ')}</button>}
          </div>
          {sim.error && <p role="alert" className="w-full text-sm font-semibold text-sindoor">{t('The simulation stopped: ', 'सिमुलेशन रुका: ')}{sim.error}</p>}
        </>
      ) : <p className="text-sm text-[#5d5972]">{t('Simulated residents are off on this server (PRATINIDHI_DEMO=0). Only real traffic is shown.', 'इस सर्वर पर सिम्युलेटेड निवासी बंद हैं। केवल असली गतिविधि दिखती है।')}</p>}
    </div>
  );
}
