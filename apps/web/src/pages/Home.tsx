import { Link, useNavigate } from 'react-router-dom';
import { useEffect, useState } from 'react';
import * as C from '@pratinidhi/core';
import { Shell } from '../ui/Shell';
import { useLang } from '../lib/i18n';
import { api } from '../lib/api';
import { ago, usePulse } from '../lib/pulse';
import { AnimatedNumber, KineticText } from '../ui/Motion';

export function HomePage() {
  const { t } = useLang();
  const nav = useNavigate();
  const [scamBusy, setScamBusy] = useState(false);
  const scam = async () => {
    setScamBusy(true);
    try {
      const s = await api('/api/scam/request', {});
      nav(`/wallet/kamla?request_uri=${encodeURIComponent(s.request_uri)}`);
    } finally { setScamBusy(false); }
  };
  const steps: Array<[string, string, string, string, string]> = [
    ['/wallet/kamla', 'K', 'Kamla Devi, 76, Jhunjhunu', 'Downloads her Aadhaar VC, gets her Ayushman Vay Vandana card by proving "above 75" — not her birth date.', 'कमला देवी, 76, झुंझुनू — आधार VC लेती हैं; जन्मतिथि बताए बिना "75+" साबित करके आयुष्मान वय वंदना कार्ड पाती हैं।'],
    ['/wallet/ravi', 'R', 'Ravi, her son in Bengaluru', 'Receives a permission letter: eye care only, PM-JAY hospitals in Rajasthan, 3 uses, 30 days. Hands a narrower one to an AI agent.', 'बेंगलुरु में बेटा रवि — अनुमति पत्र पाते हैं: केवल आँखों का इलाज, राजस्थान के PM-JAY अस्पताल, 3 बार, 30 दिन। AI एजेंट को और सीमित पत्र देते हैं।'],
    ['/agent', 'AI', 'Sahayak AI', 'Books the cataract appointment, presenting only name + "above 75" + Ayushman ID. Cannot do anything else.', 'सहायक AI — केवल नाम + "75+" + आयुष्मान आईडी दिखाकर मोतियाबिंद अपॉइंटमेंट बुक करता है। और कुछ नहीं कर सकता।'],
    ['/ovse', 'H', 'Drishti Eye Hospital', 'Sees the whole chain of trust: UIDAI → Kamla → Ravi → Sahayak. Kamla gets a signed receipt and can revoke everything with one tap.', 'दृष्टि नेत्र अस्पताल — पूरी विश्वास-श्रृंखला देखता है। कमला को हस्ताक्षरित रसीद मिलती है और एक टैप में सब रद्द कर सकती हैं।'],
  ];
  return (
    <Shell title={t('Consent you can hand over — and take back.', 'सहमति जो आप सौंप सकें — और वापस ले सकें।')} hero={<Hero />}>
      <section aria-labelledby="journey-h" className="mb-8">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="label text-violet">{t('One errand, four hands', 'एक काम, चार हाथ')}</p>
            <h2 id="journey-h" className="text-2xl font-bold tracking-tight">{t('How a permission letter travels', 'अनुमति पत्र कैसे आगे बढ़ता है')}</h2>
          </div>
          <p className="max-w-md text-sm text-[#6b6780]">{t('Each hand can only narrow what it received. Kamla can cancel the whole chain from her phone.', 'हर हाथ जो मिला उसे केवल सीमित कर सकता है। कमला अपने फ़ोन से पूरी श्रृंखला रद्द कर सकती हैं।')}</p>
        </div>
        <ol className="relative grid gap-4 md:grid-cols-4">
          <span aria-hidden className="absolute left-[12%] right-[12%] top-[2.1rem] hidden h-1 rounded-full bg-gradient-to-r from-violet via-[#6a43c2] to-teal opacity-25 md:block" />
          {steps.map(([to, mark, who, en, hi], i) => (
            <li key={to} className="pop" style={{ ['--d' as string]: `${120 + i * 90}ms` }}>
              <Link to={to} className="card group flex h-full flex-col gap-2 pt-4">
                <span className="flex items-center gap-3">
                  <span className="grid size-11 place-items-center rounded-2xl bg-gradient-to-br from-[#6a43c2] to-violet font-bold text-white shadow-[0_10px_20px_-10px_rgb(74_42_140/0.9)] transition-transform duration-300 group-hover:scale-110">{mark}</span>
                  <span className="chip bg-violet-soft text-violet">{t('Step', 'चरण')} {i + 1}</span>
                </span>
                <h3 className="text-lg font-bold leading-snug">{t(who, hi.split(' — ')[0]!)}</h3>
                <p className="text-sm text-[#4b4760]">{t(en, hi.split(' — ')[1] ?? hi)}</p>
                <span className="mt-auto text-sm font-semibold text-violet transition-transform duration-300 group-hover:translate-x-1">{t('Open', 'खोलें')} →</span>
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <section className="card mb-5 overflow-hidden border-violet/30 bg-gradient-to-br from-white/90 via-violet-soft/70 to-teal-soft/60">
        <div className="grid items-center gap-5 md:grid-cols-[1.4fr_1fr]">
          <div>
            <p className="label text-violet">Seva · {t('service navigator', 'सेवा मार्गदर्शक')}</p>
            <h2 className="mt-1 text-2xl font-bold tracking-tight">{t('Start with the task you need help with', 'उस काम से शुरू करें जिसमें मदद चाहिए')}</h2>
            <p className="mt-2 text-[#4b4760]">{t('Choose an appointment, bank passbook, pension certificate or ration collection. See the minimum fields, missing cards and identity checks before reviewing consent in your wallet. Planning stays on your device.', 'अपॉइंटमेंट, बैंक पासबुक, पेंशन प्रमाण पत्र या राशन चुनें। वॉलेट में सहमति देने से पहले न्यूनतम फ़ील्ड, आवश्यक कार्ड और पहचान जाँच देखें। योजना इसी उपकरण पर बनती है।')}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link to="/services" className="btn-primary">{t('Find a service', 'सेवा खोजें')}</Link>
              <Link to="/activity" className="btn-ghost">{t('My services', 'मेरी सेवाएँ')}</Link>
            </div>
            <p className="mt-2 text-sm text-[#6b6780]">{t('Return to requests saved on this device, check their progress and keep each attempt separate.', 'इस उपकरण पर सहेजे गए अनुरोधों पर लौटें, उनकी प्रगति देखें और हर प्रयास अलग रखें।')}</p>
          </div>
          <ul aria-label={t('Example services', 'उदाहरण सेवाएँ')} className="grid gap-2">
            {([['Eye appointment', 'आँखों का अपॉइंटमेंट', 'Name · Age above 75 · Ayushman ID', 'नाम · 75+ · आयुष्मान आईडी'], ['Bank passbook', 'बैंक पासबुक', 'Name · masked Aadhaar · high assurance', 'नाम · छिपा आधार · उच्च आश्वासन'], ['Ration collection', 'राशन', 'Name · masked Aadhaar', 'नाम · छिपा आधार']] as const).map(([a, ah, b, bh], i) => (
              <li key={a} className="glass float flex items-center gap-3 rounded-2xl px-4 py-3" style={{ ['--d' as string]: `${i * 0.8}s` }}>
                <span aria-hidden className="grid size-8 place-items-center rounded-xl bg-teal-soft text-teal">✓</span>
                <span><b className="block">{t(a, ah)}</b><span className="text-sm text-[#6b6780]">{t(b, bh)}</span></span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <div className="grid gap-5 md:grid-cols-2">
        <section className="card border-sindoor/40 bg-gradient-to-br from-white/90 to-sindoor-soft/70">
          <p className="label text-sindoor">Kavach</p>
          <h2 className="text-xl font-bold text-sindoor">{t('Kavach: the fraud guard', 'कवच: धोखाधड़ी से रक्षा')}</h2>
          <p className="mt-1 text-[#4b4760]">{t('A fake "Aadhaar KYC Update Kendra" threatens suspension and asks for everything. See what Kamla’s wallet does — in Hindi, out loud.', 'एक नकली "आधार KYC अपडेट केंद्र" निलंबन की धमकी देकर सब कुछ माँगता है। देखें कमला का वॉलेट क्या करता है — हिंदी में, बोलकर।')}</p>
          <button className="btn-danger mt-4" onClick={scam} disabled={scamBusy} aria-busy={scamBusy}>{t('Simulate scam request', 'धोखाधड़ी अनुरोध आज़माएँ')}</button>
        </section>
        <section className="card border-ink/20">
          <p className="label">{t('No signal', 'नेटवर्क नहीं')}</p>
          <h2 className="text-xl font-bold">{t('Stolen phone, no signal', 'फ़ोन चोरी, नेटवर्क नहीं')}</h2>
          <p className="mt-1 text-[#4b4760]">{t("Kamla's phone is stolen. Ravi and Meena together move her Aadhaar to a new phone (social recovery); UIDAI flips one bit in its signed status list; the ration shop, offline in a 2G village, refuses the thief and serves Kamla, verifying QR-to-QR with no network.", 'कमला का फ़ोन चोरी हो गया। रवि और मीना मिलकर उनका आधार नए फ़ोन पर ले जाते हैं; UIDAI अपनी हस्ताक्षरित सूची में एक बिट बदलता है; 2G गाँव की ऑफ़लाइन राशन दुकान चोर को मना करती है और कमला को राशन देती है — QR से QR, बिना नेटवर्क।')}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <a href="/shop" className="btn-primary">{t('Open the offline ration shop', 'ऑफ़लाइन राशन दुकान खोलें')}</a>
            <a href="/attacks" className="btn-danger">{t('Attack console: try to break it', 'हमला कंसोल: तोड़कर देखें')}</a>
          </div>
        </section>
      </div>

      <section className="card mt-5">
        <p className="label text-violet">Raksha</p>
        <h2 className="text-xl font-bold text-violet">{t('Raksha: protections for the most vulnerable', 'रक्षा: सबसे कमज़ोर लोगों की सुरक्षा')}</h2>
        <ul className="mt-3 grid gap-3 md:grid-cols-2">
          {([
            ['⛨', 'Family co-sign (Safe multisig)', 'A ₹80,000 withdrawal needs Ravi and Meena, so one relative can\'t drain Amma\'s account.', 'परिवार की सह-स्वीकृति', '₹80,000 निकासी के लिए रवि और मीना दोनों चाहिए।'],
            ['♥', 'Proof of life (nominee ≠ stand-in)', 'Ravi files the pension life certificate, but only Amma\'s own key can sign "I am alive".', 'जीवन प्रमाण', 'रवि जमा करते हैं, पर "मैं जीवित हूँ" केवल अम्मा की कुंजी से।'],
            ['◐', "Incapacity switch (dead-man's switch)", 'A sleeping mandate that wakes only on a medical board certificate (MHCA 2017) or 30 days of silence.', 'अक्षमता स्विच', 'मेडिकल बोर्ड प्रमाण या 30 दिन की चुप्पी पर ही सक्रिय।'],
            ['◇', 'Unlinkable copies (stealth addresses)', 'Each office sees a different copy of her card, so the hospital and ration shop can\'t correlate her.', 'अलग-अलग प्रतियाँ', 'हर कार्यालय को कार्ड की अलग प्रति — आपस में मिलान नहीं।'],
          ] as const).map(([icon, a, b, c, d]) => (
            <li key={a} className="flex gap-3 rounded-2xl bg-violet-soft/70 p-3 transition-colors duration-200 hover:bg-violet-soft">
              <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-xl bg-white text-violet shadow-sm">{icon}</span>
              <span><b>{t(a, c)}</b><span className="block text-sm">{t(b, d)}</span></span>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap gap-2">
          <Link to="/raksha" className="btn-primary">{t('Open the Raksha desk', 'रक्षा डेस्क खोलें')}</Link>
          <Link to="/wallet/meena" className="btn-ghost">{t("Meena's wallet (daughter, Pune)", 'मीना का वॉलेट (बेटी, पुणे)')}</Link>
        </div>
      </section>

      <section className="mt-5 grid gap-3 text-sm md:grid-cols-3">
        {[
          ['SD-JWT VC · OID4VCI · OID4VP + DCQL', 'Open standards, Aadhaar claim names'],
          ['ERC-7710 / UCAN-style attenuation', 'Redelegation can only narrow, never widen'],
          ['RFC 6962 log · DPDP consent receipts', 'Every grant, use and revoke is auditable'],
        ].map(([a, b]) => <div key={a} className="card lift"><p className="font-semibold">{a}</p><p className="text-[#6b6780]">{b}</p></div>)}
      </section>
    </Shell>
  );
}

function Hero() {
  const { t } = useLang();
  return (
    <section className="mx-auto grid max-w-6xl items-center gap-10 px-4 pt-8 pb-6 md:grid-cols-[1.15fr_1fr] md:pt-14">
      <div>
        <p className="rise glass inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-semibold text-violet">
          <span aria-hidden className="pulse-dot inline-block size-2 rounded-full bg-teal text-teal" />
          {t("UIDAI ID'athon 2.0 · Aadhaar Verifiable Credentials", "UIDAI आईडीएथॉन 2.0 · आधार वेरिफ़िएबल क्रेडेंशियल")}
        </p>
        <h1 className="mt-4 text-4xl font-bold leading-[1.05] tracking-tight md:text-6xl">
          <KineticText text={t('Consent you can hand over —', 'सहमति जो आप सौंप सकें —')} />{' '}
          <KineticText className="text-violet" start={5} text={t('and take back.', 'और वापस ले सकें।')} />
        </h1>
        <p className="rise mt-4 max-w-xl text-lg text-[#4b4760]" style={{ animationDelay: '450ms' }}>
          {t('Pratinidhi turns the Aadhaar Verifiable Credential into scoped, time-boxed, revocable permission letters for family members and AI agents.', 'प्रतिनिधि आधार वेरिफ़िएबल क्रेडेंशियल को परिवार और AI एजेंटों के लिए सीमित, समयबद्ध, रद्द करने योग्य अनुमति पत्रों में बदलता है।')}
        </p>
        <div className="rise mt-6 flex flex-wrap gap-3" style={{ animationDelay: '550ms' }}>
          <Link to="/services" className="btn-primary px-6 text-lg">{t('Start an errand', 'काम शुरू करें')} →</Link>
          <Link to="/wallet/kamla" className="btn-ghost px-6 text-lg">{t("Open Kamla's wallet", 'कमला का वॉलेट खोलें')}</Link>
        </div>
        <ul className="rise mt-6 flex flex-wrap gap-2 text-sm" style={{ animationDelay: '650ms' }} aria-label={t('What makes it safe', 'यह सुरक्षित क्यों है')}>
          {([['Only the fields you tick', 'केवल चुनी जानकारी'], ['Limited uses and days', 'सीमित बार और दिन'], ['Revoke with one tap', 'एक टैप में रद्द'], ['Works offline, QR to QR', 'ऑफ़लाइन, QR से QR']] as const).map(([en, hi]) => (
            <li key={en} className="chip glass text-ink"><span aria-hidden className="text-teal">✓</span>{t(en, hi)}</li>
          ))}
        </ul>
      </div>
      <PulsePhone />
    </section>
  );
}

/** The server's own trust pulse, drawn as a phone screen. Every number comes from GET /api/pulse. */
function PulsePhone() {
  const { t, lang } = useLang();
  const pulse = usePulse();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 5000); return () => clearInterval(id); }, []);
  const data = pulse.kind === 'live' || pulse.kind === 'stale' ? pulse.data : null;
  const stats: Array<[string, string, number | undefined, string]> = [
    ['Cards issued', 'कार्ड जारी', data?.counters.credentials_issued, 'text-violet'],
    ['Shares verified', 'सत्यापित साझा', data?.counters.presentations_verified, 'text-teal'],
    ['Requests refused', 'अनुरोध अस्वीकृत', data?.counters.presentations_refused, 'text-sindoor'],
    ['Letters active', 'सक्रिय पत्र', data?.active_mandates, 'text-ink'],
  ];
  return (
    <div className="relative pop" style={{ ['--d' as string]: '250ms' }}>
      <div aria-hidden className="pointer-events-none absolute inset-0 hidden md:block">
        <span className="pop absolute -left-10 top-16 z-20" style={{ ['--d' as string]: '0.9s' }}><span className="glass float block rounded-2xl px-3 py-2 text-sm font-semibold"><span className="text-teal">✓</span> {t('Age above 75', 'आयु 75 से अधिक')}</span></span>
        <span className="pop absolute -right-6 top-40 z-20" style={{ ['--d' as string]: '1.3s' }}><span className="glass float block rounded-2xl px-3 py-2 text-sm font-semibold"><span className="text-violet">◌</span> {t('Birth date hidden', 'जन्मतिथि छिपी')}</span></span>
        <span className="pop absolute -left-6 bottom-20 z-20" style={{ ['--d' as string]: '1.7s' }}><span className="glass float block rounded-2xl px-3 py-2 text-sm font-semibold"><span className="text-sindoor">✕</span> {t('Revoked in one tap', 'एक टैप में रद्द')}</span></span>
      </div>
      <figure className="phone" aria-labelledby="pulse-h" data-testid="trust-pulse" data-state={pulse.kind}>
        <div className="phone-screen">
          <span aria-hidden className="phone-notch" />
          <div className="bg-gradient-to-br from-[#5b35ad] via-violet to-[#2f1a63] px-5 pt-10 pb-5 text-white">
            <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider opacity-90">
              <span aria-hidden className={`inline-block size-2 rounded-full ${pulse.kind === 'live' ? 'pulse-dot bg-[#7ef0d8] text-[#7ef0d8]' : 'bg-white/50'}`} />
              {pulse.kind === 'live' ? t('Live from this server', 'इस सर्वर से लाइव') : pulse.kind === 'stale' ? t('Last reading · reconnecting', 'पिछली जानकारी · फिर जुड़ रहे हैं') : pulse.kind === 'loading' ? t('Connecting…', 'जुड़ रहे हैं…') : t('Live numbers unavailable', 'लाइव आँकड़े उपलब्ध नहीं')}
            </p>
            <figcaption id="pulse-h" className="mt-1 text-xl font-bold">{t('Trust pulse', 'विश्वास नब्ज़')}</figcaption>
            <p className="text-sm opacity-80">{t('Every number is counted by the server, not drawn by the page.', 'हर आँकड़ा सर्वर गिनता है, पेज नहीं बनाता।')}</p>
          </div>
          <dl className="grid grid-cols-2 gap-2 p-3">
            {stats.map(([en, hi, v, cls]) => (
              <div key={en} className="rounded-2xl bg-white p-3 shadow-[0_6px_16px_-12px_rgb(30_27_46/0.5)]">
                <dt className="text-xs font-medium text-[#6b6780]">{t(en, hi)}</dt>
                <dd className={`text-2xl font-bold ${cls}`}>{v === undefined ? <span className="shimmer inline-block h-7 w-12 rounded-lg align-middle" /> : <AnimatedNumber value={v} />}</dd>
              </div>
            ))}
          </dl>
          <div className="px-3 pb-4">
            <p className="px-1 pb-1 text-xs font-semibold uppercase tracking-wide text-[#6b6780]">{t('Transparency log', 'पारदर्शिता लॉग')}{data ? <> · <AnimatedNumber value={data.tree_size} /> {t('entries', 'प्रविष्टियाँ')}</> : null}</p>
            <ol className="min-h-[9.5rem] space-y-1.5" aria-live="polite">
              {data && data.recent.length === 0 && <li className="rounded-xl bg-white px-3 py-2 text-sm text-[#6b6780]">{t('Nothing yet. Grant a permission letter and watch it arrive here.', 'अभी कुछ नहीं। अनुमति पत्र दें और यहाँ आते देखें।')}</li>}
              {data && keyed(data.recent.slice(0, 4)).map(([key, e]) => {
                const d = C.describePulseEvent(e.type);
                const dot = d.tone === 'grant' ? 'bg-violet' : d.tone === 'use' ? 'bg-teal' : d.tone === 'revoke' ? 'bg-sindoor' : 'bg-haldi';
                return (
                  <li key={key} className="feed-in flex items-center gap-2 rounded-xl bg-white px-3 py-2 text-sm">
                    <span aria-hidden className={`size-2 shrink-0 rounded-full ${dot}`} />
                    <span className="min-w-0 flex-1 truncate font-medium">{d[lang]}</span>
                    <span className="shrink-0 text-xs text-[#6b6780]">{ago(e.ts, now, lang)}</span>
                  </li>
                );
              })}
              {!data && pulse.kind !== 'unavailable' && [0, 1, 2].map((i) => <li key={i} className="shimmer h-9 rounded-xl" />)}
              {pulse.kind === 'unavailable' && <li className="rounded-xl bg-white px-3 py-2 text-sm text-[#6b6780]">{t('The server could not be reached. Cards on your phone still work offline.', 'सर्वर तक नहीं पहुँच सके। फ़ोन के कार्ड ऑफ़लाइन भी काम करते हैं।')}</li>}
            </ol>
          </div>
        </div>
      </figure>
    </div>
  );
}

/** Stable keys for log events: two events of one type can share a millisecond, so repeats get an occurrence suffix. */
function keyed(events: C.PulseEvent[]): Array<[string, C.PulseEvent]> {
  const seen = new Map<string, number>();
  return events.map((e) => {
    const base = `${e.type}|${e.ts}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return [`${base}|${n}`, e];
  });
}
