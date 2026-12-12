import { useEffect, useState } from 'react';
import * as C from '@pratinidhi/core';
import { api, ApiError } from '../lib/api';
import { useLang } from '../lib/i18n';
import type { JourneyResponse } from '../lib/seva';
import { activityCheckTime, getActivity, markActivityUnavailable, observeActivity, sanitizeJourney, type ReceiptCheck } from '../lib/activity';
import { cachedRegistry, registry } from '../lib/trust';

const BADGE: Record<C.JourneyState, { cls: string; en: string; hi: string; icon: string }> = {
  'not-started': { cls: 'bg-[#f0eef5] text-[#4b4760]', en: 'Not yet', hi: 'अभी नहीं', icon: '○' },
  preview: { cls: 'border border-dashed border-violet bg-white text-violet', en: 'Preview only', hi: 'केवल पूर्वावलोकन', icon: '◌' },
  waiting: { cls: 'bg-haldi-soft text-ink', en: 'Waiting', hi: 'प्रतीक्षा', icon: '…' },
  done: { cls: 'bg-teal-soft text-teal', en: 'Done', hi: 'पूरा', icon: '✓' },
  failed: { cls: 'bg-sindoor-soft text-sindoor', en: 'Failed', hi: 'विफल', icon: '✕' },
  'not-applicable': { cls: 'bg-[#f0eef5]', en: 'Not needed', hi: 'आवश्यक नहीं', icon: '–' },
};
export const SOURCE: Record<C.EvidenceSource, { en: string; hi: string }> = {
  'device-preview': { en: 'this device (not verified)', hi: 'यह उपकरण (सत्यापित नहीं)' },
  'signed-request': { en: 'the verifier’s signed request', hi: 'सत्यापक का हस्ताक्षरित अनुरोध' },
  verifier: { en: 'the verifier’s checks', hi: 'सत्यापक की जाँच' },
  'consent-receipt': { en: 'the verifier-signed consent receipt', hi: 'सत्यापक-हस्ताक्षरित सहमति रसीद' },
  'service-adapter': { en: 'the service adapter', hi: 'सेवा एडेप्टर' },
};

/** A long id or digest: short by default, full value on demand, never wider than the screen. */
export function Ref({ label, v }: { label: string; v: string }) {
  return (
    <div className="min-w-0">
      <dt className="font-semibold">{label}</dt>
      <dd className="min-w-0"><details><summary className="cursor-pointer font-mono text-xs">{v.length > 18 ? `${v.slice(0, 8)}…${v.slice(-6)}` : v}</summary><code className="block break-all text-xs">{v}</code></details></dd>
    </div>
  );
}

/**
 * The same dimensions as a delivery-style progress rail: filled up to the last finished step, the next open step
 * highlighted, a failed step in red. Decorative summary of the list below it, which remains the accessible source.
 */
export function JourneyTracker({ view }: { view: C.JourneyView }) {
  const { lang } = useLang();
  const steps = view.dimensions.filter((d) => d.state !== 'not-applicable');
  if (steps.length < 2) return null;
  let lastDone = -1;
  steps.forEach((d, i) => { if (d.state === 'done') lastDone = i; });
  const failed = steps.findIndex((d) => d.state === 'failed');
  const current = failed >= 0 ? failed : steps.findIndex((d, i) => i > lastDone && d.state !== 'done');
  const reach = failed >= 0 ? failed : current >= 0 ? current : steps.length - 1;
  const pct = (reach / (steps.length - 1)) * 100;
  return (
    <div aria-hidden className="mt-4 rounded-2xl bg-white/70 px-3 pt-4 pb-3" data-testid="journey-tracker" data-reach={reach} data-failed={failed >= 0}>
      <div className="relative" style={{ marginInline: `calc(50% / ${steps.length})` }}>
        <span className="rail-track inset-x-0 top-[1.05rem]" />
        <span className={`rail-fill left-0 top-[1.05rem] ${failed >= 0 ? '!bg-sindoor' : ''}`} style={{ width: `${pct}%` }} />
      </div>
      <ol className="relative grid" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((d, i) => {
          const isCurrent = i === current;
          const cls = d.state === 'done' ? 'border-teal bg-teal text-white'
            : d.state === 'failed' ? 'border-sindoor bg-sindoor text-white'
            : isCurrent ? 'border-violet text-violet' : 'border-[#d9d6e3] text-[#9b97ad]';
          return (
            <li key={d.id} className="flex flex-col items-center gap-1.5 text-center">
              <span className={`rail-node ${cls} ${isCurrent && d.state !== 'failed' ? 'pulse-dot' : ''}`} data-current={isCurrent}>
                {d.state === 'done' ? '✓' : d.state === 'failed' ? '✕' : i + 1}
              </span>
              <span className={`line-clamp-2 px-0.5 text-[11px] leading-tight sm:text-xs ${isCurrent ? 'font-bold text-ink' : 'text-[#6b6780]'}`}>{d.label[lang]}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function DimensionList({ view, testid }: { view: C.JourneyView; testid: string }) {
  const { t, lang } = useLang();
  return (
    <>
    <JourneyTracker view={view} />
    <ol className="mt-3 space-y-2" data-testid={testid}>
      {view.dimensions.map((d) => {
        const b = BADGE[d.state];
        return (
          <li key={d.id} className="rounded-2xl border border-line/80 bg-white/70 p-3 transition-colors duration-300" data-dimension={d.id} data-state={d.state} data-source={d.source ?? 'none'}>
            <div className="flex flex-wrap items-center gap-2">
              <span className={`chip ${b.cls}`}><span aria-hidden>{b.icon}</span> {lang === 'hi' ? b.hi : b.en}</span>
              <span className="font-semibold">{d.label[lang]}</span>
              {d.simulated && <span className="chip bg-haldi text-ink" data-testid="simulated-label">{t('Simulated', 'सिम्युलेटेड')}</span>}
            </div>
            <p className="mt-1 break-words text-sm">{d.detail[lang]}</p>
            {d.source && <p className="mt-1 text-xs text-[#6b6780]">{t('Source', 'स्रोत')}: {SOURCE[d.source][lang]}</p>}
          </li>
        );
      })}
    </ol>
    </>
  );
}

/**
 * Evidence and outcome for one service request, read from the server. Polls only while the service
 * has not answered terminally. Shows references, never claim values or tokens.
 */
export function JourneyPanel({ rid, profile, principalName, walletReceipts, requestUri, onOpenWallet, onStartAgain, onView }: {
  rid: string; profile?: string; principalName: string; walletReceipts: string[]; requestUri?: string;
  onOpenWallet?: (requestUri: string) => void; onStartAgain: () => void; onView?: (j: JourneyResponse | null) => void;
}) {
  const { t, lang } = useLang();
  const [j, setJ] = useState<JourneyResponse | null>(null);
  const [err, setErr] = useState<{ code: string; message: string } | null>(null);
  const [proof, setProof] = useState<ReceiptCheck['state'] | null>(null);
  const [tick, setTick] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState(false);
  const [observedAt, setObservedAt] = useState<string | null>(null);
  const [requestExpired, setRequestExpired] = useState(false);

  useEffect(() => {
    let live = true;
    const startedAt = activityCheckTime();
    setLoading(true);
    const retained = profile ? getActivity(profile, rid).catch(() => undefined) : Promise.resolve(undefined);
    retained.then((record) => {
      if (live) setRequestExpired(!!record?.requestExpiresAt && Date.parse(record.requestExpiresAt) <= Date.now());
      if (live && record?.observation) {
        setJ((current) => current ?? record.observation!.data);
        setObservedAt((current) => current ?? record.observation!.at);
        setSaved(true);
      }
    });
    void (async () => {
      try {
        const r = sanitizeJourney(await api<JourneyResponse>(`/api/services/journeys/${encodeURIComponent(rid)}`), rid, true);
        // Finish the cache read first so it cannot relabel a later live response as saved.
        await retained;
        if (profile) await observeActivity(profile, rid, r, startedAt).catch(() => undefined);
        if (live) { setJ(r); setSaved(false); setObservedAt(new Date().toISOString()); setErr(null); onView?.(r); }
      } catch (e) {
        const code = e instanceof ApiError ? e.code : 'network';
        const record = profile ? await markActivityUnavailable(profile, rid, code === 'journey.unknown' ? 'expired' : 'offline', startedAt).catch(() => undefined) : undefined;
        if (live) {
          if (record?.observation) { setJ(record.observation.data); setObservedAt(record.observation.at); }
          setSaved(true); setErr({ code, message: e instanceof Error ? e.message : String(e) }); onView?.(null);
        }
      } finally { if (live) setLoading(false); }
    })();
    return () => { live = false; };
  }, [rid, profile, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const settled = !!j && (C.SERVICE_ACTION_TERMINAL.has(j.action?.status ?? 'submitted') || ['verification-failed', 'policy-not-met', 'policy-changed'].includes(j.journey.stage));
  useEffect(() => {
    if (settled || err || loading) return;
    const id = setTimeout(() => setTick((n) => n + 1), 1500);
    return () => clearTimeout(id);
  }, [tick, settled, err, loading]);
  useEffect(() => {
    let live = true;
    setProof(null);
    if (!j?.consent) return;
    const current = j;
    void (async () => {
      const consent = current.consent!;
      const hashes = await Promise.all(walletReceipts.map((r) => typeof r === 'string' && r.length <= 65536 ? C.sha256b64u(r) : Promise.resolve('')));
      const token = walletReceipts[hashes.indexOf(consent.receipt_sha256)];
      if (!token) { if (live) setProof('missing'); return; }
      let reg: C.RegistrySnapshot | null;
      try { reg = await registry(); } catch { reg = cachedRegistry(); }
      if (!reg) { if (live) setProof('unavailable'); return; }
      const record = profile ? await getActivity(profile, rid).catch(() => undefined) : undefined;
      await C.verifyRegisteredReceipt(token, reg, new Date(), { verifierId: current.verifier.id, service: current.service,
        receiptJti: consent.receipt_jti, receiptSha256: consent.receipt_sha256, presentationDigest: record?.presentationDigest });
      if (live) setProof('checked');
    })().catch((e: unknown) => { if (live) setProof(e instanceof C.ProtocolError && ['receipt.issuer_unknown', 'receipt.registry_invalid', 'receipt.key_invalid'].includes(e.code) ? 'unavailable' : 'invalid'); });
    return () => { live = false; };
  }, [j?.consent?.receipt_sha256, walletReceipts, profile, rid]); // eslint-disable-line react-hooks/exhaustive-deps

  if (err && !j) return (
    <section className="card mb-5 border-haldi" role="alert" data-testid="journey-panel" data-stage="unavailable">
      <h2 className="text-xl font-bold">{t('Evidence and service status', 'प्रमाण और सेवा स्थिति')}</h2>
      <p className="mt-2">{err.code === 'journey.unknown'
        ? t('The demo server no longer holds this request (requests expire, and a restart clears them). Any signed consent receipt in your wallet remains your evidence of what was shared.', 'डेमो सर्वर पर यह अनुरोध अब नहीं है (अनुरोध समाप्त होते हैं, और रीस्टार्ट से मिट जाते हैं)। आपके वॉलेट की हस्ताक्षरित सहमति रसीद साझा की गई जानकारी का प्रमाण बनी रहती है।')
        : t('The status could not be loaded right now.', 'स्थिति अभी लोड नहीं हो सकी।')}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {err.code !== 'journey.unknown' && <button className="btn-ghost" onClick={() => setTick((n) => n + 1)}>{t('Try again', 'फिर कोशिश करें')}</button>}
        <button className="btn-ghost" onClick={onStartAgain}>{t('Start a fresh request', 'नया अनुरोध शुरू करें')}</button>
      </div>
    </section>
  );
  if (!j) return <p role="status" className="card mb-5" data-testid="journey-panel" data-stage="loading">{t('Loading evidence and service status…', 'प्रमाण और सेवा स्थिति लोड हो रही है…')}</p>;

  const v = j.journey;
  const tone = v.completed ? 'border-teal' : ['verification-failed', 'service-failed', 'policy-changed', 'policy-not-met'].includes(v.stage) ? 'border-sindoor' : 'border-violet';
  const actor = j.consent?.actor;
  return (
    <section className={`card mb-5 min-w-0 border-2 ${tone}`} aria-labelledby="journey-h" data-testid="journey-panel" data-stage={v.stage} data-completed={String(v.completed)} data-freshness={saved ? 'saved' : 'live'}>
      <p className="label">{saved ? t('Saved observation from this device', 'इस उपकरण पर सहेजी गई स्थिति') : t('Checked by the server', 'सर्वर द्वारा जाँचा गया')}</p>
      <h2 id="journey-h" className="text-xl font-bold">{t('Evidence and service status', 'प्रमाण और सेवा स्थिति')}</h2>
      {observedAt && <p className="mt-1 text-sm" data-testid="journey-last-checked">{saved ? t('Last observed', 'पिछली देखी गई स्थिति') : t('Last checked', 'पिछली जाँच')}: {new Date(observedAt).toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN')}</p>}
      {saved && <div className="mt-3 rounded-xl border border-haldi bg-haldi-soft p-3 text-sm" role="status" data-testid="journey-saved-status">
        <p className="font-semibold">{t('Saved status only. The current service status is unavailable until a live check succeeds.', 'केवल सहेजी गई स्थिति। लाइव जाँच सफल होने तक वर्तमान सेवा स्थिति उपलब्ध नहीं है।')}</p>
        {err?.code === 'journey.unknown' && <p>{t('The demo server no longer holds this request. Its last observed status and your local receipt remain available.', 'डेमो सर्वर पर यह अनुरोध अब नहीं है। पिछली देखी गई स्थिति और स्थानीय रसीद उपलब्ध हैं।')}</p>}
        <button className="btn-ghost mt-2" disabled={loading} onClick={() => setTick((n) => n + 1)}>{t('Check live status', 'लाइव स्थिति जाँचें')}</button>
      </div>}
      <p className="mt-2 text-lg font-semibold" role="status" aria-live="polite" data-testid="journey-summary">{v.summary[lang]}</p>
      {v.simulated && <p className="mt-2 rounded-xl bg-haldi-soft p-2 text-sm font-semibold" data-testid="journey-simulated">{t('Simulated service: no real hospital, NHA, bank or pension office was contacted. The service responses below come from a demo adapter.', 'सिम्युलेटेड सेवा: किसी वास्तविक अस्पताल, एनएचए, बैंक या पेंशन कार्यालय से संपर्क नहीं हुआ। नीचे के सेवा उत्तर डेमो एडेप्टर से हैं।')}</p>}

      <div className="mt-3 rounded-xl bg-[#f7f6fa] p-3 text-sm" data-testid="journey-principal">
        <p className="font-semibold">{t('Who approved', 'किसने स्वीकृति दी')}</p>
        {!actor && <p>{t(`Not yet approved. Only ${principalName}, in their own wallet, can approve this request.`, `अभी स्वीकृति नहीं। केवल ${principalName} अपने वॉलेट में यह अनुरोध स्वीकृत कर सकते हैं।`)}</p>}
        {actor?.kind === 'self' && <p>{t(`${principalName}, in their own wallet (no helper or agent).`, `${principalName}, अपने वॉलेट में (कोई सहायक या एजेंट नहीं)।`)}</p>}
        {actor?.kind === 'delegate' && <p>{t(`On behalf of ${principalName}, by ${actor.delegates.map((d) => `${d.name} (${d.kind === 'ai_agent' ? 'AI agent' : 'helper'})`).join(' → ')} under a permission letter.`, `${principalName} की ओर से, अनुमति पत्र के तहत ${actor.delegates.map((d) => `${d.name} (${d.kind === 'ai_agent' ? 'एआई एजेंट' : 'सहायक'})`).join(' → ')} द्वारा।`)}</p>}
      </div>

      <DimensionList view={v} testid="journey-dimensions" />

      <div className={`mt-3 rounded-xl p-3 text-sm ${v.completed ? 'bg-teal-soft' : 'bg-violet-soft'}`} data-testid="journey-next">
        <p className="font-semibold">{t('What to do next', 'आगे क्या करें')}</p>
        <p>{v.stage === 'awaiting-consent' && (saved || requestExpired)
          ? t('Check live status when connected, or review a fresh request. Saved status does not extend the earlier request’s consent window.', 'कनेक्ट होने पर लाइव स्थिति जाँचें या नए अनुरोध की समीक्षा करें। सहेजी गई स्थिति पुराने अनुरोध का सहमति समय नहीं बढ़ाती।')
          : v.next[lang]}</p>
        {requestExpired && v.stage === 'awaiting-consent' && <p className="mt-2 font-semibold" data-testid="journey-consent-expired">{t('This consent request has expired. Review a fresh request before sharing; a pending server record does not extend its expiry.', 'यह सहमति अनुरोध समाप्त हो गया है। साझा करने से पहले नए अनुरोध की समीक्षा करें; सर्वर पर लंबित रिकॉर्ड से समय नहीं बढ़ता।')}</p>}
        {j.action_error && <p className="mt-1">{t('The service adapter did not answer. Your verification stands, but nothing is confirmed.', 'सेवा एडेप्टर ने उत्तर नहीं दिया। आपका सत्यापन मान्य है, पर कुछ भी पुष्ट नहीं है।')}</p>}
        <div className="mt-2 flex flex-wrap gap-2">
          {!saved && !requestExpired && v.stage === 'awaiting-consent' && requestUri && onOpenWallet && <button className="btn-primary" onClick={() => onOpenWallet(requestUri)}>{t('Open the request in the wallet', 'वॉलेट में अनुरोध खोलें')}</button>}
          {['verification-failed', 'service-failed', 'policy-changed', 'policy-not-met', 'completed'].includes(v.stage) && <button className="btn-ghost" onClick={onStartAgain}>{v.stage === 'completed' ? t('Plan another request', 'दूसरा अनुरोध बनाएँ') : t('Start a fresh request', 'नया अनुरोध शुरू करें')}</button>}
          {(saved || requestExpired) && !['verification-failed', 'service-failed', 'policy-changed', 'policy-not-met', 'completed'].includes(v.stage) && <button className="btn-ghost" onClick={onStartAgain}>{t('Review a fresh request', 'नए अनुरोध की समीक्षा करें')}</button>}
          {!saved && !settled && <span className="text-xs text-[#6b6780]" aria-hidden>{t('Updating…', 'अपडेट हो रहा है…')}</span>}
        </div>
      </div>

      {j.action && j.action.events.length > 0 && <ol className="mt-3 space-y-1 text-sm" data-testid="journey-events">
        {j.action.events.map((e) => <li key={e.status}><span className="font-mono text-xs">{new Date(e.at).toLocaleTimeString(lang === 'hi' ? 'hi-IN' : 'en-IN')}</span> · {e.note[lang]}</li>)}
      </ol>}

      <details className="mt-4 text-sm" data-testid="journey-technical">
        <summary className="cursor-pointer font-semibold">{t('Technical details (for inspection)', 'तकनीकी विवरण (जाँच के लिए)')}</summary>
        <dl className="mt-2 grid gap-2 sm:grid-cols-2">
          <div><dt className="font-semibold">{t('Service', 'सेवा')}</dt><dd className="break-all">{j.service.id}</dd></div>
          <div><dt className="font-semibold">{t('Policy version', 'नीति संस्करण')}</dt><dd className="break-all">{j.service.policy_version}{j.current_policy && j.current_policy.digest !== j.service.policy_digest ? ` · ${t('changed since', 'तब से बदली')}` : ''}</dd></div>
          <Ref label={t('Policy fingerprint', 'नीति फ़िंगरप्रिंट')} v={j.service.policy_digest} />
          <Ref label={t('Request reference', 'अनुरोध संदर्भ')} v={j.request_ref} />
          {j.consent && <Ref label={t('Consent receipt', 'सहमति रसीद')} v={j.consent.receipt_jti} />}
          {j.consent && <Ref label={t('Receipt hash (SHA-256)', 'रसीद हैश (SHA-256)')} v={j.consent.receipt_sha256} />}
          {j.consent && <div><dt className="font-semibold">{t('Receipt in this wallet', 'इस वॉलेट में रसीद')}</dt><dd data-testid="receipt-match" data-state={proof ?? 'checking'}>{proof === null ? '…' : proof === 'checked' ? t('✓ Matches the signed receipt held here · signature and context checked', '✓ यहाँ रखी हस्ताक्षरित रसीद से मेल खाती है · हस्ताक्षर और संदर्भ जाँचे गए') : proof === 'invalid' ? t('Receipt could not be verified. Do not rely on this copy.', 'रसीद सत्यापित नहीं हुई। इस प्रति पर भरोसा न करें।') : proof === 'unavailable' ? t('Signature not checked: trusted verifier keys are unavailable.', 'हस्ताक्षर नहीं जाँचे गए: विश्वसनीय सत्यापक कुंजियाँ उपलब्ध नहीं हैं।') : t('Not held in this wallet (it may belong to the helper’s or agent’s device)', 'इस वॉलेट में नहीं (यह सहायक या एजेंट के उपकरण पर हो सकती है)')}</dd>
            {proof === 'checked' && <p className="mt-1 text-xs">{t('Checked using a known registry key. This confirms the receipt signature, not current authorization or service completion.', 'ज्ञात रजिस्ट्री कुंजी से जाँच हुई। यह रसीद के हस्ताक्षर की पुष्टि है, वर्तमान अनुमति या सेवा पूर्ण होने की नहीं।')}</p>}
          </div>}
          {j.consent && <div><dt className="font-semibold">{t('Fields shared (names only)', 'साझा फ़ील्ड (केवल नाम)')}</dt><dd>{j.consent.disclosed.map((d) => d.claims.map((c) => C.claimLabel(d.vct, c, lang)).join(', ')).join(' + ')}</dd></div>}
          {j.action && <Ref label={t('Service reference', 'सेवा संदर्भ')} v={j.action.reference} />}
          {j.action && <div><dt className="font-semibold">{t('Adapter', 'एडेप्टर')}</dt><dd>{j.action.adapter}{j.action.simulated ? ` · ${t('simulated', 'सिम्युलेटेड')}` : ''}</dd></div>}
          <div><dt className="font-semibold">{t('Verifier', 'सत्यापक')}</dt><dd className="break-words">{(lang === 'hi' ? j.verifier.name_hi : j.verifier.name) ?? j.verifier.id}</dd></div>
          {j.verification.checks.length > 0 && <div className="sm:col-span-2"><dt className="font-semibold">{t('Verifier checks', 'सत्यापक की जाँच')}</dt><dd className="flex flex-wrap gap-1">{j.verification.checks.map((c) => <span key={c.id} className={`chip text-xs ${c.ok ? 'bg-teal-soft text-teal' : 'bg-sindoor-soft text-sindoor'}`}>{c.ok ? '✓' : '✕'} {c.id}</span>)}</dd></div>}
        </dl>
      </details>
    </section>
  );
}
