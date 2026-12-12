import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import * as C from '@pratinidhi/core';
import { Hash, Shell } from '../ui/Shell';
import { speak, useLang } from '../lib/i18n';
import { contact, getStoredWallet, loadWallet, resetWallet, type Wallet as W, type WalletResetResult } from '../lib/store';
import * as ops from '../lib/ops';
import { clearDetour, loadDetour, safeReturn } from '../lib/seva';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { Scan } from './Shop';
import { ReceiptCard } from '../ui/ReceiptCard';

const PROFILES: Record<string, { name: string; resident: string; hi: string }> = {
  kamla: { name: 'Kamla Devi', resident: 'kamla', hi: 'कमला देवी' },
  ravi: { name: 'Ravi Kumar', resident: 'ravi', hi: 'रवि कुमार' },
  meena: { name: 'Meena Sharma', resident: 'meena', hi: 'मीना शर्मा' },
};
type Tab = 'home' | 'permissions' | 'history';

export function WalletPage() {
  const { profile = 'kamla' } = useParams();
  const p = PROFILES[profile] ?? PROFILES.kamla!;
  const { t, lang } = useLang();
  const [w, setW] = useState<W | null>(null);
  const [tab, setTab] = useState<Tab>('home');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<ops.LoadedRequest | null>(null);
  const [offline, setOffline] = useState<ops.OfflineLoaded | null>(null);
  const [opening, setOpening] = useState(true);
  const [resetting, setResetting] = useState(false);
  const [resetResult, setResetResult] = useState<WalletResetResult | null>(null);
  const resetGate = useRef(false);
  const walletGeneration = useRef(0);
  const currentProfile = useRef(profile);
  currentProfile.current = profile;
  const [params, setParams] = useSearchParams();
  // A Seva plan sent the resident here to get a card; remember where to go back (same-app path only).
  const [returnTo, setReturnTo] = useState(() => {
    const key = `pratinidhi.return.${profile}`;
    const v = safeReturn(params.get('return'));
    if (v) sessionStorage.setItem(key, v);
    return v ?? safeReturn(sessionStorage.getItem(key));
  });
  // Ordinary refreshes only read. A late refresh must never create keys after a reset.
  const refresh = useCallback(async () => {
    if (resetGate.current) return;
    const generation = walletGeneration.current;
    const stored = await getStoredWallet(profile);
    if (!resetGate.current && currentProfile.current === profile && walletGeneration.current === generation) setW(stored ? { ...stored } : null);
  }, [profile]);

  const openWallet = useCallback(async () => {
    const generation = ++walletGeneration.current;
    resetGate.current = false;
    setOpening(true); setError('');
    try {
      const loaded = await loadWallet(profile, p.name);
      if (!resetGate.current && currentProfile.current === profile && walletGeneration.current === generation) {
        setW({ ...loaded }); setResetResult(null);
      }
    } catch (e) {
      if (currentProfile.current === profile && walletGeneration.current === generation) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (currentProfile.current === profile && walletGeneration.current === generation) setOpening(false);
    }
  }, [profile, p.name]);

  const run = async (label: string, fn: () => Promise<unknown>) => {
    if (resetGate.current) return;
    const generation = walletGeneration.current;
    setBusy(label); setError('');
    try { await fn(); await refresh(); }
    catch (e) { if (currentProfile.current === profile && walletGeneration.current === generation) setError(e instanceof Error ? e.message : String(e)); }
    finally { if (currentProfile.current === profile && walletGeneration.current === generation) setBusy(''); }
  };

  useEffect(() => {
    setW(null); setPending(null); setOffline(null); setBusy(''); setNotice(''); setResetting(false); setResetResult(null);
    void openWallet();
    return () => { ++walletGeneration.current; };
  }, [openWallet]);

  const reset = async () => {
    if (!w || busy || opening || resetting || resetGate.current) return;
    if (!confirm(t('Delete this wallet, its keys, cards and local receipts from this device? Service activity will also be cleared where possible. This does not cancel a service or withdraw consent.', 'इस उपकरण से यह वॉलेट, कुंजियाँ, कार्ड और स्थानीय रसीदें मिटाएँ? सेवा गतिविधि भी जहाँ संभव हो हटेगी। इससे कोई सेवा रद्द नहीं होगी या सहमति वापस नहीं होगी।'))) return;
    const generation = ++walletGeneration.current;
    resetGate.current = true;
    setResetting(true); setError(''); setPending(null); setOffline(null);
    try {
      const result = await resetWallet(profile);
      if (currentProfile.current === profile && walletGeneration.current === generation) {
        setW(null); setReturnTo(null); setNotice(''); setTab('home'); setResetResult(result);
      }
    } catch (e) {
      if (currentProfile.current === profile && walletGeneration.current === generation) {
        resetGate.current = false;
        setError(`${t('Wallet deletion was not confirmed. Reset is incomplete; no replacement wallet was created. You can retry.', 'वॉलेट हटने की पुष्टि नहीं हुई। रीसेट अधूरा है; नया वॉलेट नहीं बनाया गया। आप फिर कोशिश कर सकते हैं।')} ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      if (currentProfile.current === profile && walletGeneration.current === generation) setResetting(false);
    }
  };
  // Every time the principal opens her wallet she checks in: incapacity mandates keep sleeping.
  useEffect(() => { if (w && w.credentials.length) ops.heartbeat(w); }, [w?.did, w?.credentials.length]); // eslint-disable-line react-hooks/exhaustive-deps
  // A second letter link differs only in its #fragment: same-document navigation, so listen for it.
  const [hash, setHash] = useState(location.hash);
  useEffect(() => { const f = () => setHash(location.hash); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  // Incoming verification request (?request_uri=) or permission letter (#drop=…&k=…)
  useEffect(() => {
    if (!w || resetGate.current) return;
    const uri = params.get('request_uri');
    if (uri) { setParams({}, { replace: true }); run(t('Reading request…', 'अनुरोध पढ़ रहे हैं…'), async () => setPending(await ops.loadRequest(w, uri))); }
    const h = new URLSearchParams(location.hash.slice(1));
    if (h.get('drop') && h.get('k')) {
      history.replaceState(null, '', location.pathname);
      run(t('Opening permission letter…', 'अनुमति पत्र खोल रहे हैं…'), async () => {
        const b = await ops.acceptDrop(w, h.get('drop')!, h.get('k')!);
        setNotice(t(`${b.from.name} gave you a permission letter for ${b.principalName}.`, `${b.from.name} ने आपको ${b.principalName} के लिए अनुमति पत्र दिया।`));
        setTab('permissions');
      });
    }
  }, [w?.profile, hash, params.get('request_uri')]); // eslint-disable-line react-hooks/exhaustive-deps

  const walletTitle = t(`${p.name}'s wallet`, `${p.hi} का वॉलेट`);
  if (resetting) return <Shell title={walletTitle}><p className="card border-violet bg-violet-soft" role="status" data-testid="wallet-reset-progress">{t('Removing this wallet from the device…', 'इस उपकरण से वॉलेट हटाया जा रहा है…')}</p></Shell>;
  if (resetResult) return <Shell title={walletTitle}>
    <section className={`card ${resetResult.cleanupIssues.length ? 'border-haldi bg-haldi-soft' : 'border-teal bg-teal-soft'}`} role="status" data-testid="wallet-reset-result" data-state={resetResult.cleanupIssues.length ? 'partial' : 'complete'}>
      <h2 className="text-xl font-bold">{t('Wallet removed from this device', 'इस उपकरण से वॉलेट हटा दिया गया')}</h2>
      <p className="mt-2">{t('Its keys, cards, permission letters and local receipts were deleted. No replacement wallet has been created.', 'इसकी कुंजियाँ, कार्ड, अनुमति पत्र और स्थानीय रसीदें मिटा दी गई हैं। नया वॉलेट नहीं बनाया गया है।')}</p>
      {resetResult.cleanupIssues.length > 0 ? <div className="mt-3" data-testid="wallet-reset-cleanup-warning">
        <h3 className="font-semibold">{t('Some local cleanup is incomplete', 'कुछ स्थानीय सफ़ाई अधूरी है')}</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          {resetResult.cleanupIssues.some((issue) => issue.area === 'activity') && <li>{t('Saved service activity could not be cleared. It may still appear in My services on this device.', 'सहेजी गई सेवा गतिविधि नहीं हट सकी। यह इस उपकरण की मेरी सेवाएँ में अब भी दिख सकती है।')}</li>}
          {resetResult.cleanupIssues.some((issue) => issue.area === 'contact') && <li>{t('The public contact card could not be removed from browser storage.', 'ब्राउज़र स्टोरेज से सार्वजनिक संपर्क कार्ड नहीं हट सका।')}</li>}
          {resetResult.cleanupIssues.some((issue) => issue.area === 'navigation') && <li>{t('Some saved navigation or inbox hints could not be cleared from browser storage.', 'ब्राउज़र स्टोरेज से कुछ सहेजे गए नेविगेशन या इनबॉक्स संकेत नहीं हट सके।')}</li>}
        </ul>
        <details className="mt-3 text-sm"><summary className="cursor-pointer">{t('Cleanup details', 'सफ़ाई का विवरण')}</summary><ul className="mt-1 list-disc break-words pl-5">{resetResult.cleanupIssues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul></details>
      </div> : <p className="mt-2">{t('This resident’s saved service activity and browser hints were also cleared.', 'इस निवासी की सहेजी गई सेवा गतिविधि और ब्राउज़र संकेत भी हटा दिए गए।')}</p>}
      <p className="mt-3 text-sm">{t('This device cleanup does not cancel a service or withdraw consent already given.', 'उपकरण की इस सफ़ाई से कोई सेवा रद्द नहीं होती या पहले दी गई सहमति वापस नहीं होती।')}</p>
    </section>
    {error && <p className="card mt-4 border-sindoor bg-sindoor-soft text-sindoor" role="alert" data-testid="wallet-error">{error}</p>}
    {opening && <p role="status" className="mt-4">{t('Opening a new demo wallet…', 'नया डेमो वॉलेट खुल रहा है…')}</p>}
    <div className="mt-5 flex flex-wrap gap-2">
      <button className="btn-primary" disabled={opening} onClick={() => void openWallet()}>{t('Set up a new demo wallet', 'नया डेमो वॉलेट बनाएँ')}</button>
      <Link className="btn-ghost" to={`/activity?profile=${encodeURIComponent(profile)}`}>{t('My services', 'मेरी सेवाएँ')}</Link>
      <Link className="btn-ghost" to="/">{t('Back to home', 'मुख्य पृष्ठ पर लौटें')}</Link>
    </div>
  </Shell>;
  if (!w) return <Shell title={walletTitle}>
    {opening && <p role="status" className="card">{t('Opening wallet…', 'वॉलेट खुल रहा है…')}</p>}
    {error && <p role="alert" className="card border-sindoor bg-sindoor-soft text-sindoor" data-testid="wallet-error">{error}</p>}
    {!opening && <div className="card mt-4"><p>{t('No wallet is open on this device.', 'इस उपकरण पर कोई वॉलेट खुला नहीं है।')}</p><button className="btn-primary mt-3" onClick={() => void openWallet()}>{t('Open demo wallet', 'डेमो वॉलेट खोलें')}</button></div>}
  </Shell>;
  const aadhaar = w.credentials.find((c) => c.vct === C.VCT.AADHAAR);
  const pmjay = w.credentials.find((c) => c.vct === C.VCT.PMJAY);

  return (
    <Shell title={t(`${p.name}'s wallet`, `${p.hi} का वॉलेट`)} subtitle={t('Your Aadhaar, your consent, your permission letters.', 'आपका आधार, आपकी सहमति, आपके अनुमति पत्र।')}>
      {busy && <p role="status" className="card mb-4 border-violet bg-violet-soft">{busy}</p>}
      {error && <p role="alert" className="card mb-4 border-sindoor bg-sindoor-soft text-sindoor" data-testid="wallet-error">{error}</p>}
      {notice && <p role="status" className="card mb-4 border-teal bg-teal-soft text-teal">{notice}</p>}
      {returnTo && <div className="card mb-4 border-violet bg-violet-soft" data-testid="wallet-return">
        <p className="font-semibold">{aadhaar ? t('Your Aadhaar card is in this wallet. You can go back to your service plan.', 'आपका आधार कार्ड इस वॉलेट में है। आप अपनी सेवा योजना पर लौट सकते हैं।') : t('You came here from a service plan to get your Aadhaar card.', 'आप आधार कार्ड लेने के लिए सेवा योजना से यहाँ आए हैं।')}</p>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <Link className={aadhaar ? 'btn-primary' : 'btn-ghost'} to={returnTo} onClick={() => sessionStorage.removeItem(`pratinidhi.return.${profile}`)}>{t('Back to the service plan', 'सेवा योजना पर लौटें')}</Link>
          <button className="btn-ghost" onClick={() => { sessionStorage.removeItem(`pratinidhi.return.${profile}`); setReturnTo(null); }}>{t('Stay in the wallet', 'वॉलेट में रहें')}</button>
        </div>
      </div>}
      {pending && <ConsentSheet w={w} r={pending} onClose={() => setPending(null)} run={run} onUpgrade={() => run(t('Face authentication…', 'चेहरा प्रमाणीकरण…'), async () => {
        await ops.getAadhaar(w, p.resident);
        setPending(await ops.loadRequest(w, pending.uidai?.link ?? `${new URL(pending.request.response_uri).origin}/api/ovse/requests/${pending.rid}/object`));
      })} />}
      {offline && <OfflineSheet w={w} o={offline} onClose={() => setOffline(null)} />}

      <nav className="glass mb-5 inline-flex flex-wrap gap-1 rounded-2xl p-1" aria-label={t('Wallet sections', 'वॉलेट भाग')}>
        {([['home', t('Cards', 'कार्ड')], ['permissions', t('Permission letters', 'अनुमति पत्र')], ['history', t('History', 'इतिहास')]] as const).map(([id, l]) => (
          <button key={id} onClick={() => setTab(id)} aria-current={tab === id}
            className={`min-h-11 rounded-xl px-4 font-semibold transition-all duration-300 ${tab === id ? 'bg-violet text-white shadow-[0_8px_18px_-10px_rgb(74_42_140/0.9)]' : 'text-[#4b4760] hover:bg-white'}`}>{l}</button>
        ))}
      </nav>

      {tab === 'home' && (
        <div className="grid gap-5 md:grid-cols-2">
          {aadhaar ? <AadhaarCard sdJwt={aadhaar.sdJwt} /> : w.recovery ? <RecoveryWait w={w} onDone={refresh} /> : (
            <div className="card">
              <h2 className="text-xl font-bold">{t('Get your Aadhaar Verifiable Credential', 'अपना आधार वेरिफ़िएबल क्रेडेंशियल लें')}</h2>
              <p className="my-3 text-[#4b4760]">{t('Face authentication (simulated) → the issuer binds the credential to a key that never leaves this phone.', 'चेहरा प्रमाणीकरण (सिम्युलेटेड) → जारीकर्ता क्रेडेंशियल को ऐसी कुंजी से बाँधता है जो इस फ़ोन से बाहर नहीं जाती।')}</p>
              <button className="btn-primary w-full" disabled={!!busy} onClick={() => run(t('Face authentication…', 'चेहरा प्रमाणीकरण…'), () => ops.getAadhaar(w, p.resident))}>
                {t('Verify face & download', 'चेहरा सत्यापित करें और डाउनलोड करें')}
              </button>
              <SecureQrImport w={w} resident={p.resident} run={run} busy={!!busy} />
              <button className="btn-ghost mt-2 w-full" disabled={!!busy} onClick={() => run(t('Asking your guardians…', 'अभिभावकों से पूछ रहे हैं…'), () => ops.startRecovery(w, p.resident))}>
                {t('Lost your old phone? Recover with family', 'पुराना फ़ोन खो गया? परिवार की मदद से वापस पाएँ')}
              </button>
            </div>
          )}
          {aadhaar && (pmjay ? <PmjayCard sdJwt={pmjay.sdJwt} /> : profile === 'kamla' && (
            <div className="card">
              <h2 className="text-xl font-bold">{t('Ayushman Vay Vandana card (70+)', 'आयुष्मान वय वंदना कार्ड (70+)')}</h2>
              <p className="my-3 text-[#4b4760]">{t('Prove you are above 75 with your Aadhaar VC — your date of birth is not shared.', 'आधार VC से साबित करें कि आपकी आयु 75+ है — जन्मतिथि साझा नहीं होती।')}</p>
              <button className="btn-ghost w-full" disabled={!!busy} onClick={() => run('…', async () => setPending(await ops.enrolPmjay(w)))}>{t('Check eligibility', 'पात्रता जाँचें')}</button>
            </div>
          ))}
          {aadhaar && profile === 'kamla' && <Guardians w={w} run={run} />}
          <Inbox w={w} run={run} />
          <PasteRequest onLoad={(uri) => run(t('Reading request…', 'अनुरोध पढ़ रहे हैं…'), async () => {
            if (uri.startsWith('PVR1:')) setOffline(await ops.loadOffline(w, uri)); else setPending(await ops.loadRequest(w, uri));
          })} />
        </div>
      )}
      {tab === 'permissions' && <Permissions w={w} profile={profile} run={run} busy={!!busy} />}
      {tab === 'history' && <History w={w} />}
      <button className="mt-8 text-sm text-[#6b6780] underline disabled:opacity-50" disabled={!!busy || opening || resetting} onClick={() => void reset()}>
        {t('Reset this demo wallet', 'यह डेमो वॉलेट रीसेट करें')}
      </button>
      <p className="mt-2 text-sm text-[#6b6780]">{t('Wallet ID', 'वॉलेट आईडी')}: <Hash v={w.did} n={28} /> · {lang === 'hi' ? 'कुंजी इस ब्राउज़र से निर्यात नहीं हो सकती' : 'private key is non-extractable'}</p>
    </Shell>
  );
}

function useClaims(sdJwt: string) {
  const [c, setC] = useState<Record<string, unknown> | null>(null);
  useEffect(() => { Promise.all(C.splitSdJwt(sdJwt).disclosures.map(C.decodeDisclosure)).then((ds) => setC(Object.fromEntries(ds.map((x) => [x.name, x.value])))); }, [sdJwt]);
  return c;
}

function AadhaarCard({ sdJwt }: { sdJwt: string }) {
  const c = useClaims(sdJwt);
  const { t } = useLang();
  if (!c) return null;
  const head = C.peekJwt<{ evidence?: Array<Record<string, unknown>>; assurance?: string }>(C.splitSdJwt(sdJwt).jwt, 'vc').payload;
  const ev = (head.evidence ?? []).find((e) => e.type === 'aadhaar_secure_qr');
  const asr = head.assurance;
  return (
    <article className="card vc-card rise overflow-hidden p-0" aria-label="Aadhaar Verifiable Credential">
      <div className="flex items-center justify-between bg-gradient-to-r from-[#f4a259] via-[#fff7ec] to-[#5aa469] px-5 py-2.5 text-sm font-semibold">
        <span>{t('Aadhaar Verifiable Credential', 'आधार वेरिफ़िएबल क्रेडेंशियल')}</span><span className="chip bg-white/80 text-xs">{t('simulated issuer', 'सिम्युलेटेड')}</span>
      </div>
      <div className="flex gap-4 p-5">
        <img src={String(c.ResidentImage)} alt="" className="h-28 w-24 rounded-2xl border border-line object-cover shadow-[0_10px_20px_-12px_rgb(30_27_46/0.6)]" />
        <div className="min-w-0">
          <p className="text-xl font-bold">{String(c.ResidentName)}</p>
          {c.LocalResidentName ? <p className="hi text-lg">{String(c.LocalResidentName)}</p> : null}
          <p className="mt-1">{t('DOB', 'जन्मतिथि')}: {String(c.Dob)} · {String(c.Gender)}</p>
          <p>{String(c.District)}, {String(c.State)}</p>
          <p className="font-mono text-sm">{String(c.MaskedUID)}</p>
          {asr && <p className={`chip mt-1 text-xs ${asr === 'high' ? 'bg-teal-soft text-teal' : 'bg-haldi-soft'}`} data-testid="vc-assurance">{asr === 'high' ? t('High assurance · face verified', 'उच्च आश्वासन · चेहरा सत्यापित') : t('Substantial assurance · Secure QR + mobile', 'मध्यम आश्वासन · सिक्योर QR + मोबाइल')}</p>}
        </div>
      </div>
      {ev && <p className="border-t border-line px-5 py-2 text-sm" data-testid="vc-source">▦ {t('Created from your Aadhaar Secure QR', 'आपके आधार सिक्योर QR से बना')} · {String(ev.signer)}</p>}
      <p className="border-t border-line px-5 py-2 text-sm text-teal">✓ {t(`${Object.keys(c).length} fields, each shareable separately`, `${Object.keys(c).length} जानकारियाँ, हर एक अलग से साझा की जा सकती है`)}</p>
    </article>
  );
}

function PmjayCard({ sdJwt }: { sdJwt: string }) {
  const c = useClaims(sdJwt);
  const { t } = useLang();
  if (!c) return null;
  return (
    <article className="card vc-card rise overflow-hidden border-0 bg-gradient-to-br from-[#0e8a7c] via-teal to-[#075c53] text-white shadow-[0_18px_40px_-18px_rgb(11_122_110/0.8)]" aria-label="Ayushman card">
      <p className="label !text-white/80">{t('Ayushman Bharat PM-JAY · simulated NHA issuer', 'आयुष्मान भारत PM-JAY · सिम्युलेटेड')}</p>
      <p className="mt-1 text-xl font-bold">{String(c.Scheme)}</p>
      <p>{String(c.BeneficiaryName)} · <span className="font-mono">{String(c.PmjayId)}</span></p>
      <p className="mt-2 inline-flex rounded-full bg-white/15 px-3 py-1 text-sm font-semibold">{String(c.Coverage)} · {t('valid till', 'मान्य')} {String(c.ValidUntil)}</p>
    </article>
  );
}

function PasteRequest({ onLoad }: { onLoad: (uri: string) => void }) {
  const { t } = useLang();
  const [v, setV] = useState('');
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); const m = C.isUidaiLink(v.trim()) ? null : v.match(/request_uri=([^&\s]+)/); onLoad(m ? decodeURIComponent(m[1]!) : v.trim()); }}>
      <h2 className="text-lg font-bold">{t('Someone asking for your details?', 'कोई आपकी जानकारी माँग रहा है?')}</h2>
      <p className="mb-2 text-[#4b4760]">{t('Paste the link or scan the QR. Kavach checks it before anything is shared.', 'लिंक चिपकाएँ या QR स्कैन करें। कुछ भी साझा होने से पहले कवच इसे जाँचता है।')}</p>
      <label className="sr-only" htmlFor="req">{t('Request link', 'अनुरोध लिंक')}</label>
      <input id="req" value={v} onChange={(e) => setV(e.target.value)} placeholder="openid4vp://?request_uri=… · https://maadhaar.com/openid?value=…" className="w-full rounded-xl border border-line px-3" />
      <button className="btn-ghost mt-2 w-full" disabled={!v}>{t('Check request', 'अनुरोध जाँचें')}</button>
    </form>
  );
}

const CAT: Record<string, [string, string]> = { 'hospital.pmjay': ['Ayushman-empanelled hospitals', 'आयुष्मान से जुड़े अस्पताल'], hospital: ['hospitals', 'अस्पताल'], bank: ['banks', 'बैंक'] };
const TONE = { safe: ['teal', '✓'], caution: ['haldi', '!'], danger: ['sindoor', '✕'] } as const;
const RECEIPT_CHECK_UNAVAILABLE = new Set(['receipt.trust_unavailable', 'receipt.issuer_unknown', 'receipt.registry_invalid', 'receipt.key_invalid']);

function ConsentSheet({ w, r, onClose, run, onUpgrade }: { w: W; r: ops.LoadedRequest; onClose: () => void; run: (l: string, f: () => Promise<unknown>) => Promise<void>; onUpgrade?: () => void }) {
  const { t, lang } = useLang();
  const [done, setDone] = useState<{ status: string; offer?: string; result?: C.VerificationResult; journey_ref?: string; receipt_warning?: string; storage_warning?: string } | null>(null);
  const [cardAdded, setCardAdded] = useState(false);
  const nav = useNavigate();
  const service = r.request.purpose.service;
  // A detour the resident chose on the Seva page, for this same person, that this request completes.
  const detour = loadDetour();
  const detourOrigin = service && detour && detour.profile === w.profile && detour.detourServiceId === service.id ? detour.originServiceId : null;
  const a = r.assessment;
  const [tone, icon] = TONE[a.verdict];
  const name = (lang === 'hi' ? r.registration?.name_hi : r.registration?.name) ?? r.request.client_metadata?.client_name ?? r.request.client_id;
  const headline = C.explainVerdict(a, lang, name);
  const reasons = a.findings.map((f) => C.explainFinding(f, lang));
  const ob = r.onBehalf;
  const cosign = ob?.bundle.chain.map((j) => C.decodeMandate(j)).find((m) => m.caveats.cosign)?.caveats.cosign;
  const needPresence = !!ob && !!r.request.purpose.presence_required;
  // Raksha asks: co-signatures from family, or the principal's own proof of life
  const [askId, setAskId] = useState<{ cosign?: string; presence?: string }>({});
  const [answers, setAnswers] = useState<{ cosign: string[]; presence: string[] }>({ cosign: [], presence: [] });
  useEffect(() => {
    if (!askId.cosign && !askId.presence) return;
    const tick = async () => {
      const c = askId.cosign ? (await ops.askStatus(askId.cosign)).answers : [];
      const p = askId.presence ? (await ops.askStatus(askId.presence)).answers : [];
      setAnswers({ cosign: c, presence: p });
    };
    tick(); const id = setInterval(tick, 2000);
    return () => clearInterval(id);
  }, [askId.cosign, askId.presence]);
  const cosignReady = !cosign || answers.cosign.length >= cosign.threshold - (cosign.signers.includes(w.did) ? 1 : 0);
  const presenceReady = !needPresence || answers.presence.length > 0;
  const pairwise = !ob && r.held.find((h) => a.plan.some((p) => p.credentialId === h.id))?.pairwise;
  useEffect(() => { speak([headline, ...reasons].join(' '), lang); return () => speechSynthesis?.cancel(); }, [headline]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="fade-in fixed inset-0 z-40 grid place-items-end bg-ink/50 backdrop-blur-sm sm:place-items-center" role="dialog" aria-modal="true" aria-labelledby="kavach-h">
      <div className={`sheet sheet-in max-h-[92dvh] w-full max-w-xl overflow-auto border-t-8 bg-white p-6 border-${tone}`} data-verdict={a.verdict}>
        <p className="label">Kavach · {t('consent check', 'सहमति जाँच')}</p>
        <h2 id="kavach-h" className={`mt-1 flex items-start gap-3 text-2xl font-bold text-${tone}`}>
          <span className={`grid size-10 shrink-0 place-items-center rounded-full bg-${tone} text-white`} aria-hidden>{icon}</span>{headline}
        </h2>
        <p className="mt-3 rounded-xl bg-[#f7f6fa] p-3"><span className="font-semibold">{name}</span> — {lang === 'hi' ? r.request.purpose?.text_hi : r.request.purpose?.text_en}</p>
        {r.request.purpose.service && <div className="mt-3 rounded-xl border border-violet bg-violet-soft p-3 text-sm" data-testid="service-consent">
          <p className="font-semibold">{t('Service request you reviewed', 'आपके द्वारा देखा गया सेवा अनुरोध')}</p>
          <p>{t('This signed request names the service policy. Your wallet approval applies to this request only.', 'इस हस्ताक्षरित अनुरोध में सेवा नीति दर्ज है। आपके वॉलेट की स्वीकृति केवल इसी अनुरोध के लिए है।')}</p>
          <p className="mt-1 break-all">{r.request.purpose.service.id} · {r.request.purpose.service.policy_version}</p>
          <details className="mt-1"><summary className="cursor-pointer">{t('Policy fingerprint', 'नीति फ़िंगरप्रिंट')}</summary><code className="break-all text-xs">{r.request.purpose.service.policy_digest}</code></details>
          <p className="mt-2 rounded-lg bg-white p-2" data-testid="consent-principal">{t(`Approving for: ${w.name}, yourself, in your own wallet. No helper or agent is involved in this request.`, `किसके लिए स्वीकृति: ${w.name}, स्वयं, अपने वॉलेट में। इस अनुरोध में कोई सहायक या एजेंट शामिल नहीं है।`)}</p>
        </div>}
        {ob && <p className="mt-3 rounded-xl bg-violet-soft p-3" data-testid="on-behalf">{t(`You are acting for ${ob.bundle.principalName} under "${ob.mandate.label}".`, `आप ${ob.bundle.principalName} की ओर से "${ob.mandate.label}" के तहत काम कर रहे हैं।`)}</p>}
        {pairwise && <p className="mt-3 rounded-xl bg-teal-soft p-3 text-sm text-teal">{t('Private copy: this verifier gets its own copy of your card, with a different key and ID. It cannot be matched with what other offices saw.', 'निजी प्रति: इस संस्था को आपके कार्ड की अलग प्रति मिलती है — अलग कुंजी और आईडी। इसे दूसरे कार्यालयों से मिलाया नहीं जा सकता।')}</p>}
        {reasons.length > 0 && <ul className="mt-3 space-y-2">{reasons.map((x, i) => <li key={i} className={`rounded-xl bg-${tone}-soft p-3`}>{x}</li>)}</ul>}
        {!ob && onUpgrade && a.findings.some((f) => f.code === 'credential.assurance_low') && (
          <button className="btn-primary mt-3 w-full" onClick={onUpgrade}>{t('Upgrade with face check', 'चेहरा सत्यापन से अपग्रेड करें')}</button>
        )}
        {a.canShare && !done && (
          <div className="mt-4">
            <p className="font-semibold">{t('Only this will be shared:', 'केवल यह साझा होगा:')}</p>
            <ul className="mt-2 flex flex-wrap gap-2">{a.plan.flatMap((p) => p.claims.map((cl) => <li key={p.vct + cl} className="chip bg-teal-soft text-teal">{C.claimLabel(p.vct, cl, lang)}</li>))}</ul>
            <p className="mt-2 text-sm text-[#6b6780]">{t('Everything else on the card stays hidden — not even a hash of it is revealed.', 'कार्ड की बाकी जानकारी छिपी रहती है।')}</p>
          </div>
        )}
        {a.canShare && !done && cosign && (
          <div className="mt-4 rounded-xl border-2 border-haldi bg-haldi-soft p-3" data-testid="cosign-box">
            <p className="font-semibold">{t(`Raksha: this needs ${cosign.threshold} of ${cosign.signers.length} family members to approve.`, `रक्षा: इसके लिए परिवार के ${cosign.signers.length} में से ${cosign.threshold} सदस्यों की स्वीकृति चाहिए।`)}</p>
            {!askId.cosign
              ? <button className="btn-primary mt-2 w-full" onClick={() => run('…', async () => { const q = await ops.ask(w, 'cosign', r); setAskId((x) => ({ ...x, cosign: q.id })); })}>{t('Ask family to co-sign', 'परिवार से सह-स्वीकृति माँगें')}</button>
              : <p className="mt-1" role="status">{cosignReady ? t('✓ Approved by family.', '✓ परिवार ने स्वीकृति दी।') : t('Waiting for approval… (they have been notified)', 'स्वीकृति की प्रतीक्षा… (उन्हें सूचना भेजी गई)')}</p>}
          </div>
        )}
        {a.canShare && !done && needPresence && (
          <div className="mt-4 rounded-xl border-2 border-haldi bg-haldi-soft p-3" data-testid="presence-box">
            <p className="font-semibold">{t(`Raksha: ${ob!.bundle.principalName} must confirm in person (proof of life). You can submit, but you cannot stand in for her.`, `रक्षा: ${ob!.bundle.principalName} को स्वयं पुष्टि करनी होगी (जीवन प्रमाण)। आप जमा कर सकते हैं, पर उनकी जगह नहीं ले सकते।`)}</p>
            {!askId.presence
              ? <button className="btn-primary mt-2 w-full" onClick={() => run('…', async () => { const q = await ops.ask(w, 'presence', r); setAskId((x) => ({ ...x, presence: q.id })); })}>{t(`Ask ${ob!.bundle.principalName} to confirm`, `${ob!.bundle.principalName} से पुष्टि माँगें`)}</button>
              : <p className="mt-1" role="status">{presenceReady ? t('✓ She confirmed on her phone.', '✓ उन्होंने अपने फ़ोन पर पुष्टि की।') : t('Waiting for her to confirm on her phone…', 'उनके फ़ोन पर पुष्टि की प्रतीक्षा…')}</p>}
          </div>
        )}
        {done && (
          <p className={`mt-4 rounded-xl p-3 font-semibold ${done.status === 'verified' ? done.storage_warning || done.receipt_warning ? 'bg-haldi-soft text-ink' : 'bg-teal-soft text-teal' : 'bg-sindoor-soft text-sindoor'}`} role="status" data-testid="share-result">
            {done.status === 'verified' ? done.storage_warning
              ? t('Shared and verified. Some evidence could not be saved on this device. Do not resend this request.', 'साझा और सत्यापित। कुछ प्रमाण इस उपकरण पर सहेजे नहीं जा सके। यह अनुरोध दोबारा न भेजें।')
              : done.receipt_warning ? RECEIPT_CHECK_UNAVAILABLE.has(done.receipt_warning)
                ? t('Shared and verified. The returned receipt is saved but its signature could not be checked. Recheck it in History when trusted verifier keys are available. Do not resend this request.', 'साझा और सत्यापित। मिली रसीद सहेजी गई है, लेकिन उसके हस्ताक्षर नहीं जाँचे जा सके। विश्वसनीय सत्यापक कुंजियाँ उपलब्ध होने पर इतिहास में फिर जाँचें। यह अनुरोध दोबारा न भेजें।')
                : done.receipt_warning === 'receipt.missing'
                  ? t('Shared and verified. The verifier returned no receipt. Do not resend this request.', 'साझा और सत्यापित। सत्यापक ने कोई रसीद नहीं दी। यह अनुरोध दोबारा न भेजें।')
                  : done.receipt_warning === 'receipt.malformed'
                    ? t('Shared and verified. The returned receipt was malformed and could not be saved as evidence. Do not resend this request.', 'साझा और सत्यापित। मिली रसीद का प्रारूप गलत था और उसे प्रमाण के रूप में नहीं सहेजा जा सका। यह अनुरोध दोबारा न भेजें।')
                    : t('Shared and verified, but the returned receipt did not pass verification. Any saved copy is untrusted. Do not resend this request.', 'साझा और सत्यापित, लेकिन मिली रसीद की जाँच सफल नहीं हुई। सहेजी गई प्रति विश्वसनीय नहीं है। यह अनुरोध दोबारा न भेजें।')
                : t('Shared and verified. A signed consent receipt is in the history.', 'साझा और सत्यापित। हस्ताक्षरित सहमति रसीद इतिहास में है।')
              : `${t('The verifier rejected it', 'सत्यापनकर्ता ने अस्वीकार किया')}: ${done.result?.error?.message ?? ''}`}
          </p>
        )}
        {done?.status === 'verified' && service && <p className="mt-2 rounded-xl bg-haldi-soft p-3 text-sm" data-testid="share-not-completed">{t('Verified is not the same as done: the service has not confirmed anything yet. Follow the status in Seva.', 'सत्यापित होना पूरा होना नहीं है: सेवा ने अभी कुछ पुष्टि नहीं की। सेवा में स्थिति देखें।')}</p>}
        {done?.offer && !cardAdded && <div className="mt-3 rounded-xl border-2 border-teal p-3" data-testid="offer-choice">
          <p className="font-semibold">{t('The NHA desk (simulated) offers you an Ayushman card. Add it to this wallet?', 'एनएचए डेस्क (सिम्युलेटेड) आपको आयुष्मान कार्ड दे रहा है। इसे इस वॉलेट में जोड़ें?')}</p>
          <p className="mt-1 text-sm">{t('It is added only if you choose. You can skip it; the offer expires after 15 minutes.', 'यह केवल आपके चुनने पर जुड़ेगा। आप छोड़ सकते हैं; प्रस्ताव 15 मिनट में समाप्त होता है।')}</p>
          <button className="btn-primary mt-2 w-full" onClick={() => run(t('Adding card…', 'कार्ड जोड़ रहे हैं…'), async () => { await ops.acceptOffer(w, done.offer!); setCardAdded(true); })}>{t('Add Ayushman card', 'आयुष्मान कार्ड जोड़ें')}</button>
        </div>}
        {cardAdded && <p className="mt-3 rounded-xl bg-teal-soft p-3 font-semibold text-teal" role="status">{t('Your Ayushman card has been issued and added.', 'आपका आयुष्मान कार्ड जारी होकर जुड़ गया।')}</p>}
        {done?.status === 'verified' && service && <div className="mt-3 flex flex-col gap-2">
          {detourOrigin && <button className={cardAdded ? 'btn-primary' : 'btn-ghost'} data-testid="return-to-origin" onClick={() => { nav(`/services?profile=${w.profile}&service=${encodeURIComponent(detourOrigin)}`); onClose(); }}>{t('Return to the service you started', 'जिस सेवा से शुरू किया था उस पर लौटें')} →</button>}
          <button className="btn-ghost" data-testid="see-journey" onClick={() => { if (detourOrigin && !cardAdded) clearDetour(); nav(`/services?profile=${w.profile}&service=${encodeURIComponent(service.id)}&journey=${encodeURIComponent(done.journey_ref ?? r.rid)}`); onClose(); }}>{t('See evidence and service status', 'प्रमाण और सेवा स्थिति देखें')} →</button>
        </div>}
        <div className="mt-5 flex gap-2">
          <button className="btn-ghost" onClick={() => speak([headline, ...reasons].join(' '), lang)} aria-label={t('Read aloud', 'सुनें')}>🔊 {t('Listen', 'सुनें')}</button>
          {a.canShare && !done && <button className="btn-primary flex-1" disabled={!cosignReady || !presenceReady}
            onClick={() => run(t('Sharing…', 'साझा कर रहे हैं…'), async () => setDone(await ops.share(w, r, { approvals: answers.cosign, presence: answers.presence[0] })))}>{t('Share these', 'साझा करें')}</button>}
          <button className={a.verdict === 'danger' ? 'btn-danger flex-1' : 'btn-ghost flex-1'} onClick={onClose}>{done ? t('Close', 'बंद करें') : a.verdict === 'danger' ? t('Block and close', 'ब्लॉक करें') : t('Decline', 'मना करें')}</button>
        </div>
      </div>
    </div>
  );
}

function FaceCheck({ onDone, label }: { onDone: () => Promise<void>; label: string }) {
  const { t } = useLang();
  const [phase, setPhase] = useState<'idle' | 'scan' | 'done'>('idle');
  if (phase === 'done') return <span className="chip bg-teal text-white">✓ {t('Confirmed', 'पुष्टि हुई')}</span>;
  return (
    <button className="btn-primary mt-2" disabled={phase === 'scan'} onClick={async () => {
      setPhase('scan');
      await new Promise((res) => setTimeout(res, 1200)); // simulated face liveness (UIDAI FaceRD in production)
      await onDone(); setPhase('done');
    }}>{phase === 'scan' ? t('Checking face…', 'चेहरा जाँच रहे हैं…') : label}</button>
  );
}

function Inbox({ w, run }: { w: W; run: (l: string, f: () => Promise<unknown>) => Promise<void> }) {
  const { t, lang } = useLang();
  const [items, setItems] = useState<Awaited<ReturnType<typeof ops.inbox>>>([]);
  const [handled, setHandled] = useState<string[]>(() => JSON.parse(localStorage.getItem(`handled:${w.profile}`) ?? '[]'));
  const mark = (id: string) => { const n = [...handled, id]; setHandled(n); localStorage.setItem(`handled:${w.profile}`, JSON.stringify(n)); };
  useEffect(() => {
    let live = true;
    const tick = () => ops.inbox(w).then((x) => live && setItems(x)).catch(() => {});
    tick(); const id = setInterval(tick, 2500);
    return () => { live = false; clearInterval(id); };
  }, [w.did]); // eslint-disable-line react-hooks/exhaustive-deps
  const vname = (d: Record<string, any>) => (lang === 'hi' ? d.verifier_hi : d.verifier) ?? d.verifier;
  const toneOf = (k: string) => (k === 'mandate.revoked' || k.endsWith('declined') ? 'bg-sindoor-soft' : k.endsWith('requested') ? 'bg-haldi-soft' : k === 'mandate.activated' ? 'bg-violet-soft' : 'bg-teal-soft');
  return (
    <section className="card md:col-span-2" aria-live="polite">
      <h2 className="text-lg font-bold">{t('Notifications', 'सूचनाएँ')}</h2>
      {items.length === 0 && <p className="text-[#6b6780]">{t('Nothing yet. You are told every time someone uses a permission you gave.', 'अभी कुछ नहीं। आपकी दी अनुमति के हर उपयोग पर आपको बताया जाएगा।')}</p>}
      <ul className="mt-2 space-y-2">
        {[...items].reverse().map((m, i) => {
          const d = m.data;
          const open = d.ask && !handled.includes(d.ask);
          return (
            <li key={i} className={`rounded-xl p-3 ${toneOf(m.kind)}`} data-kind={m.kind}>
              {m.kind === 'mandate.used' && <>{t(`${d.delegate} used your permission at`, `${d.delegate} ने आपकी अनुमति का उपयोग किया —`)} <b>{vname(d)}</b>{d.outcome?.booking && <> · {d.outcome.booking}</>}. <span className="text-sm">{t('Signed receipt attached.', 'हस्ताक्षरित रसीद संलग्न।')}</span></>}
              {m.kind === 'mandate.revoked' && <>{t(`Permission "${d.label}" was revoked by the ${d.by}.`, `अनुमति "${d.label}" रद्द कर दी गई।`)}</>}
              {m.kind === 'mandate.activated' && <>{t(`"${d.label}" is now ACTIVE — ${d.by}: ${d.basis}`, `"${d.label}" अब सक्रिय है — ${d.by}: ${d.basis}`)}</>}
              {m.kind === 'cosign.requested' && (<>
                <b>{t(`${d.from} wants to use "${d.label}" at ${vname(d)}`, `${d.from} "${d.label}" का उपयोग ${vname(d)} पर करना चाहते हैं`)}</b>
                <span className="block">{lang === 'hi' ? d.purpose?.text_hi : d.purpose?.text_en}</span>
                {!open && <span className="chip mt-2 bg-white">✓ {t('Answered', 'उत्तर दिया')}</span>}
                {open && <div className="mt-2 flex gap-2">
                  <button className="btn-primary" onClick={() => run(t('Signing approval…', 'स्वीकृति…'), async () => { await ops.approveCosign(w, d); mark(d.ask); })}>{t('Approve this one time', 'केवल इस बार स्वीकृति दें')}</button>
                  <button className="btn-ghost" onClick={() => run('…', async () => { await ops.declineAsk(w, d.ask); mark(d.ask); })}>{t('Decline', 'मना करें')}</button>
                </div>}
              </>)}
              {m.kind === 'presence.requested' && (<>
                <b>{t(`${d.from} is submitting your ${d.purpose?.text_en ?? 'certificate'} at ${vname(d)}.`, `${d.from} ${vname(d)} पर आपका ${d.purpose?.text_hi ?? 'प्रमाण'} जमा कर रहे हैं।`)}</b>
                <span className="block">{t('Only you can confirm you are alive and agree. Look at the camera.', 'केवल आप पुष्टि कर सकती हैं कि आप जीवित हैं और सहमत हैं। कैमरे की ओर देखें।')}</span>
                {open ? <FaceCheck label={t("It's me — confirm", 'मैं ही हूँ — पुष्टि करें')} onDone={async () => { await run('…', async () => { await ops.confirmPresence(w, d); mark(d.ask); }); }} />
                  : <span className="chip mt-2 bg-teal text-white">✓ {t('Confirmed', 'पुष्टि हुई')}</span>}
              </>)}
              {m.kind === 'cosign.declined' && <>{t(`A family member declined a co-sign request for "${d.label ?? ''}". If you did not expect this, revoke the permission.`, `परिवार के एक सदस्य ने "${d.label ?? ''}" की सह-स्वीकृति से मना किया। अगर आपको यह अपेक्षित नहीं था, तो अनुमति रद्द करें।`)}</>}
              {m.kind === 'guardian.added' && <>{t(`You are now a recovery guardian (${d.threshold} of ${d.of} must agree to move this Aadhaar to a new phone).`, `अब आप रिकवरी अभिभावक हैं (नए फ़ोन पर आधार ले जाने के लिए ${d.of} में से ${d.threshold} की सहमति चाहिए)।`)}</>}
              {m.kind === 'guardian.change_pending' && <b>{t(`Warning: someone using her old phone is replacing her guardians. It takes effect on ${new Date(d.effective_at).toLocaleDateString('en-IN')}. If she did not do this, start recovery now — you are still her guardian until then.`, `चेतावनी: उनके पुराने फ़ोन से कोई अभिभावक बदल रहा है। यह ${new Date(d.effective_at).toLocaleDateString('hi-IN')} से लागू होगा। अगर उन्होंने यह नहीं किया, अभी रिकवरी शुरू करें — तब तक आप ही अभिभावक हैं।`)}</b>}
              {m.kind === 'recovery.completed' && <>{t('This phone\'s Aadhaar was moved to a new phone by your guardians. Every copy and permission letter on this phone is now cancelled.', 'आपके अभिभावकों ने इस फ़ोन का आधार नए फ़ोन पर ले जाया। इस फ़ोन की हर प्रति और अनुमति पत्र अब रद्द है।')}</>}
              {m.kind === 'recovery.requested' && (<>
                <b>{t(`${d.name} says she lost her phone and wants her Aadhaar on a new phone (key ${d.new_key_short}).`, `${d.name} का कहना है कि उनका फ़ोन खो गया है; वे नए फ़ोन (कुंजी ${d.new_key_short}) पर आधार चाहती हैं।`)}</b>
                <span className="block">{t('Only approve if you spoke to her yourself and she reads you the same key. Approving cancels the old phone everywhere.', 'तभी स्वीकृति दें जब आपने ख़ुद उनसे बात की हो और वे यही कुंजी पढ़कर सुनाएँ। स्वीकृति से पुराना फ़ोन हर जगह रद्द हो जाएगा।')}</span>
                {handled.includes('rec:' + d.rid) ? <span className="chip mt-2 bg-white">✓ {t('Approved', 'स्वीकृत')}</span> : (
                  <button className="btn-primary mt-2" onClick={() => run(t('Signing recovery approval…', 'रिकवरी स्वीकृति…'), async () => { await ops.approveRecovery(w, d); mark('rec:' + d.rid); })}>{t('I spoke to her — approve', 'मैंने बात की — स्वीकृति दें')}</button>
                )}
              </>)}
              {m.kind.endsWith('.answered') && <>{t('Your request was answered.', 'आपके अनुरोध का उत्तर मिला।')}</>}
              <span className="block text-xs text-[#6b6780]">{new Date(m.ts).toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN')}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function MandateCard({ m, from, to, status, children }: { m: C.MandatePayload; from: string; to: string; status?: { revoked: boolean; uses: number; max_uses: number; dormant?: boolean } | null; children?: React.ReactNode }) {
  const { t, lang } = useLang();
  const revoked = status?.revoked;
  const tpl = m.template && ops.TEMPLATES[m.template as ops.TemplateId];
  return (
    <article className="stamp-paper" aria-label={t('Permission letter', 'अनुमति पत्र')}>
      <div className="flex items-start gap-4 pt-2">
        <div className="min-w-0 flex-1">
          <p className="label">{t('Permission letter', 'अनुमति पत्र')} · Pratinidhi Mandate</p>
          <h3 className="mt-1 text-xl font-bold">{tpl ? (lang === 'hi' ? tpl.hi : tpl.en) : m.label}</h3>
          <p className="mt-1">{t('From', 'देने वाले')} <b>{from}</b> → <b>{to}</b> {m.delegate.kind === 'ai_agent' && <span className="chip bg-violet-soft text-violet">AI</span>}</p>
          <ul className="mt-3 flex flex-wrap gap-1.5">
            {Object.entries(m.scope.claims).flatMap(([vct, cl]) => cl.map((c) => <li key={vct + c} className="chip bg-white/80 text-sm">{C.claimLabel(vct, c, lang)}</li>))}
          </ul>
          <p className="mt-3 text-sm">
            {t('Only at', 'केवल')} {m.scope.verifier_categories.map((c) => CAT[c]?.[lang === 'hi' ? 1 : 0] ?? c).join(', ')}{m.scope.states ? ` · ${m.scope.states.join(', ')}` : ''} · {t('until', 'तक')} {new Date(m.exp * 1000).toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN')}
            {' · '}{status ? `${status.uses}/${status.max_uses} ${t('uses', 'उपयोग')}` : `${m.caveats.max_uses} ${t('uses', 'उपयोग')}`}
            {' · '}{m.caveats.can_redelegate ? t('may pass on (narrower only)', 'आगे दे सकते हैं (सीमित)') : t('cannot pass on', 'आगे नहीं दे सकते')}
          </p>
          {(m.caveats.cosign || m.caveats.activation) && (
            <p className="mt-2 flex flex-wrap gap-1.5">
              {m.caveats.cosign && <span className="chip bg-haldi-soft">{t(`Raksha: ${m.caveats.cosign.threshold} of ${m.caveats.cosign.signers.length} family must approve each use`, `रक्षा: हर उपयोग पर परिवार के ${m.caveats.cosign.signers.length} में से ${m.caveats.cosign.threshold} की स्वीकृति`)}</span>}
              {m.caveats.activation && <span className={`chip ${status?.dormant === false ? 'bg-violet text-white' : 'bg-haldi-soft'}`} data-testid="dormancy">{status?.dormant === false ? t('Raksha: ACTIVE (incapacity confirmed)', 'रक्षा: सक्रिय (अक्षमता की पुष्टि)') : t('Raksha: sleeping — wakes only on a medical board certificate or 30 days without check-in', 'रक्षा: निष्क्रिय — केवल मेडिकल बोर्ड प्रमाण या 30 दिन तक हलचल न होने पर सक्रिय')}</span>}
            </p>
          )}
          <p className="mt-1 font-mono text-xs text-[#6b6780]" title={m.jti}>#{m.jti.slice(-12)}</p>
        </div>
        <div className={`seal stamp-in ${revoked ? 'text-sindoor' : 'text-violet'}`} aria-label={revoked ? 'revoked' : 'active'}>
          {revoked ? t('Revoked', 'रद्द') : t('Signed by holder key', 'धारक द्वारा हस्ताक्षरित')}
        </div>
      </div>
      {children && <div className="mt-4 flex flex-wrap gap-2">{children}</div>}
    </article>
  );
}

function useStatus(jtis: string[]) {
  const [s, setS] = useState<Record<string, Awaited<ReturnType<typeof ops.mandateStatus>> | null>>({});
  const key = jtis.join(',');
  useEffect(() => {
    let live = true;
    const tick = async () => {
      const out: typeof s = {};
      for (const j of jtis) out[j] = await ops.mandateStatus(j).catch(() => null);
      if (live) setS(out);
    };
    tick(); const id = setInterval(tick, 3000);
    return () => { live = false; clearInterval(id); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return s;
}

function Permissions({ w, profile, run, busy }: { w: W; profile: string; run: (l: string, f: () => Promise<unknown>) => Promise<void>; busy: boolean }) {
  const { t } = useLang();
  const status = useStatus([...w.given.map((g) => g.payload.jti), ...w.held.map((h) => h.jti)]);
  const [link, setLink] = useState('');
  const [tpl, setTpl] = useState<ops.TemplateId>('eye');
  const [uses, setUses] = useState(3);
  const [days, setDays] = useState(30);
  const [agentOk, setAgentOk] = useState(true);
  const son = contact('ravi');
  const hasAadhaar = w.credentials.some((c) => c.vct === C.VCT.AADHAAR);

  return (
    <div className="space-y-6">
      {profile === 'kamla' && (
        <section className="card">
          <h2 className="text-xl font-bold">{t('Give a permission letter', 'अनुमति पत्र दें')}</h2>
          <p className="text-[#4b4760]">{t('Like a stamp-paper authority letter — but it can only show what you tick, only where you allow, and you can tear it up any time.', 'स्टाम्प पेपर वाले अधिकार पत्र जैसा — पर यह केवल वही दिखाता है जो आप चुनें, केवल वहीं जहाँ आप अनुमति दें, और आप इसे कभी भी रद्द कर सकती हैं।')}</p>
          {!hasAadhaar && <p className="mt-2 text-haldi">{t('Download your Aadhaar VC first.', 'पहले अपना आधार VC डाउनलोड करें।')}</p>}
          {!son && <p className="mt-2 text-haldi">{t("Ravi's wallet has not been opened yet — open it once so his contact card is available.", 'रवि का वॉलेट अभी नहीं खुला — एक बार खोलें ताकि उनका संपर्क कार्ड मिले।')}</p>}
          <fieldset className="mt-4 grid gap-2">
            <legend className="font-semibold">{t('For what?', 'किसलिए?')}</legend>
            {(Object.keys(ops.TEMPLATES) as ops.TemplateId[]).map((id) => (
              <label key={id} className={`flex cursor-pointer items-center gap-3 rounded-xl border p-3 ${tpl === id ? 'border-violet bg-violet-soft' : 'border-line'}`}>
                <input type="radio" name="tpl" className="size-5 min-h-0" checked={tpl === id} onChange={() => setTpl(id)} />
                {t(ops.TEMPLATES[id].en, ops.TEMPLATES[id].hi)}
              </label>
            ))}
          </fieldset>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <label>{t('Times it can be used', 'कितनी बार')}<input type="number" min={1} max={10} value={uses} onChange={(e) => setUses(+e.target.value)} className="w-full rounded-xl border border-line px-3" /></label>
            <label>{t('Valid for (days)', 'कितने दिन')}<input type="number" min={1} max={365} value={days} onChange={(e) => setDays(+e.target.value)} className="w-full rounded-xl border border-line px-3" /></label>
            <label className="flex items-center gap-2 pt-6"><input type="checkbox" className="size-5 min-h-0" checked={agentOk} onChange={(e) => setAgentOk(e.target.checked)} />{t('Ravi may use an AI helper', 'रवि AI सहायक का उपयोग कर सकते हैं')}</label>
          </div>
          <button className="btn-primary mt-4 w-full" disabled={busy || !son || !hasAadhaar}
            onClick={() => run(t('Signing permission letter…', 'अनुमति पत्र पर हस्ताक्षर…'), async () => {
              const daughter = contact('meena');
              const r = await ops.grant(w, { ...son!, kind: 'human' }, tpl, { max_uses: uses, can_redelegate: agentOk, max_depth: 2, allow_agents: agentOk }, days, daughter ? [daughter.did] : []);
              setLink(r.link ?? '');
            })}>
            {t('Sign & send to Ravi', 'हस्ताक्षर करें और रवि को भेजें')}
          </button>
          {link && (
            <div className="mt-3 rounded-xl bg-teal-soft p-3">
              <p className="font-semibold text-teal">{t('Sealed and sent. Share this link with Ravi (end-to-end encrypted):', 'सील करके भेजा गया। यह लिंक रवि को भेजें (एंड-टू-एंड एन्क्रिप्टेड):')}</p>
              <a className="break-all text-violet underline" href={link} data-testid="drop-link">{t("Open in Ravi's wallet", 'रवि के वॉलेट में खोलें')}</a>
            </div>
          )}
        </section>
      )}

      {w.given.length > 0 && <h2 className="text-xl font-bold">{t('Permissions you gave', 'आपकी दी अनुमतियाँ')}</h2>}
      {w.given.map((g) => (
        <MandateCard key={g.payload.jti} m={g.payload} from={w.name} to={g.toName} status={status[g.payload.jti]}>
          {!status[g.payload.jti]?.revoked && (
            <button className="btn-danger" disabled={busy} onClick={() => run(t('Revoking…', 'रद्द कर रहे हैं…'), async () => {
              const r = await ops.revoke(w, g.payload.jti);
              alert(t(`Revoked. ${r.cascaded_to} permission(s) given onward were cancelled too.`, `रद्द किया। आगे दी गई ${r.cascaded_to} अनुमति भी रद्द हुई।`));
            })}>{t('Revoke now', 'अभी रद्द करें')}</button>
          )}
        </MandateCard>
      ))}

      {w.held.length > 0 && <h2 className="text-xl font-bold">{t('Permissions you hold', 'आपके पास अनुमतियाँ')}</h2>}
      {w.held.map((h) => {
        const m = C.decodeMandate(h.bundle.chain[h.bundle.chain.length - 1]!);
        const st = status[h.jti];
        const passedOn = w.given.some((g) => g.parentJti === h.jti);
        return (
          <MandateCard key={h.jti} m={m} from={h.bundle.from.name} to={w.name} status={st}>
            <span className="chip bg-white">{t('on behalf of', 'की ओर से')} {h.bundle.principalName}</span>
            {m.caveats.can_redelegate && m.caveats.allow_agents && !st?.revoked && !passedOn && (
              <button className="btn-primary" disabled={busy} onClick={() => run(t('Handing to Sahayak AI…', 'सहायक AI को दे रहे हैं…'), async () => {
                const agent = await fetch('/api/agent').then((r) => r.json());
                const narrowed = Object.fromEntries(Object.entries(m.scope.claims).map(([v, cl]) => [v, cl.filter((c) => c !== 'ResidentImage')]));
                await ops.redelegate(w, h, agent.did, narrowed, 1, 7);
              })}>{t('Let Sahayak AI book it (1 use, 7 days, no photo)', 'सहायक AI को बुक करने दें (1 बार, 7 दिन, फ़ोटो नहीं)')}</button>
            )}
            {passedOn && <span className="chip bg-violet-soft text-violet">{t('Handed to Sahayak AI', 'सहायक AI को दिया गया')}</span>}
          </MandateCard>
        );
      })}
      {w.given.length === 0 && w.held.length === 0 && profile !== 'kamla' && <p className="card text-[#6b6780]">{t('No permission letters yet. When Amma sends one, open her link here.', 'अभी कोई अनुमति पत्र नहीं। जब अम्मा भेजें, तो उनका लिंक यहाँ खोलें।')}</p>}
    </div>
  );
}

function History({ w }: { w: W }) {
  const { t } = useLang();
  const [ok, setOk] = useState<null | boolean>(null);
  useEffect(() => { C.verifyLedger(w.ledger).then((r) => setOk(r.ok)); }, [w.ledger]);
  return (
    <div className="space-y-4">
      <p className={`chip ${ok ? 'bg-teal-soft text-teal' : 'bg-haldi-soft'}`}>{ok ? t('History is intact (hash-chained, tamper-evident)', 'इतिहास सुरक्षित है (हैश-श्रृंखला)') : '…'}</p>
      <Link className="btn-ghost inline-flex" to={`/activity?profile=${encodeURIComponent(w.profile)}`}>{t('My services', 'मेरी सेवाएँ')} →</Link>
      {w.receipts.length > 0 && (
        <section className="card">
          <h2 className="text-lg font-bold">{t('Consent receipts (signed by the verifier)', 'सहमति रसीदें (सत्यापनकर्ता द्वारा हस्ताक्षरित)')}</h2>
          <ul className="mt-2 space-y-2">{w.receipts.map((r, index) => <ReceiptCard key={index} token={r} expectedByHash={w.receiptExpectations} />)}</ul>
        </section>
      )}
      <ol className="card space-y-2">
        {[...w.ledger].reverse().map((e) => (
          <li key={e.seq} className="flex flex-wrap items-baseline gap-2 border-b border-line pb-2 last:border-0">
            <span className="chip bg-violet-soft text-violet">{e.kind}</span>
            <span className="text-sm">{Object.entries(e.data).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`).join(' · ')}</span>
            <Hash v={e.hash} />
          </li>
        ))}
      </ol>
    </div>
  );
}

function Guardians({ w, run }: { w: W; run: (l: string, f: () => Promise<unknown>) => Promise<void> }) {
  const { t } = useLang();
  const people = (['ravi', 'meena'] as const).map((p) => contact(p)).filter((x): x is { name: string; did: string } => !!x);
  if (w.guardians) return (
    <section className="card border-teal" data-testid="guardians">
      <h2 className="text-lg font-bold">{t('Family guardians', 'पारिवारिक अभिभावक')} ✓</h2>
      <p className="text-[#4b4760]">{t(`If this phone is lost or stolen, ${w.guardians.threshold} of your ${w.guardians.dids.length} guardians together can move your Aadhaar to a new phone. One alone cannot.`, `यह फ़ोन खोने या चोरी होने पर आपके ${w.guardians.dids.length} में से ${w.guardians.threshold} अभिभावक मिलकर आपका आधार नए फ़ोन पर ले जा सकते हैं। अकेला कोई नहीं।`)}</p>
    </section>
  );
  return (
    <section className="card" data-testid="guardians">
      <h2 className="text-lg font-bold">{t('If your phone is lost or stolen', 'अगर फ़ोन खो जाए या चोरी हो जाए')}</h2>
      <p className="my-2 text-[#4b4760]">{t('Choose family who together can move your Aadhaar to a new phone and cancel the old one. No OTP to a stolen SIM.', 'ऐसे परिवारजन चुनें जो मिलकर आपका आधार नए फ़ोन पर ले जा सकें और पुराना रद्द कर सकें। चोरी हुए सिम पर OTP नहीं।')}</p>
      <p className="text-sm">{people.map((x) => x.name).join(' + ') || t('Open Ravi\'s and Meena\'s wallets once first.', 'पहले रवि और मीना के वॉलेट एक बार खोलें।')}</p>
      <button className="btn-primary mt-2 w-full" disabled={people.length < 2} onClick={() => run(t('Signing guardian list…', 'अभिभावक सूची…'), () => ops.setGuardians(w, people.map((x) => x.did), 2))}>
        {t('Make them my guardians (both must agree)', 'इन्हें अभिभावक बनाएँ (दोनों की सहमति ज़रूरी)')}
      </button>
    </section>
  );
}

function RecoveryWait({ w, onDone }: { w: W; onDone: () => Promise<void> }) {
  const { t } = useLang();
  const [st, setSt] = useState<{ approvals: number; threshold: number } | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let live = true;
    const tick = async () => {
      try { const r = await ops.pollRecovery(w); if (!live) return; if (r) setSt(r); if (!w.recovery) await onDone(); } catch (e) { if (live) setErr(e instanceof Error ? e.message : String(e)); }
    };
    tick(); const id = setInterval(tick, 2000);
    return () => { live = false; clearInterval(id); };
  }, [w.recovery?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <section className="card border-haldi bg-haldi-soft" data-testid="recovery-wait">
      <h2 className="text-xl font-bold">{t('Waiting for your guardians', 'अभिभावकों की प्रतीक्षा')}</h2>
      <p className="my-2">{t('Call them and read out this phone\'s key:', 'उन्हें फ़ोन करें और इस फ़ोन की कुंजी पढ़कर सुनाएँ:')} <Hash v={w.did} n={20} /></p>
      <p className="text-2xl font-bold" data-testid="recovery-count">{st ? `${st.approvals} / ${st.threshold}` : '…'} {t('approved', 'स्वीकृत')}</p>
      {err && <p className="text-sindoor">{err}</p>}
    </section>
  );
}

function OfflineSheet({ w, o, onClose }: { w: W; o: ops.OfflineLoaded; onClose: () => void }) {
  const { t, lang } = useLang();
  const [code, setCode] = useState('');
  const [img, setImg] = useState('');
  const claims = o.request.dcql_query.credentials[0]!.claims.map((c) => c.path[0]!);
  return (
    <div role="dialog" aria-label={t('Offline request', 'ऑफ़लाइन अनुरोध')} className="fade-in fixed inset-0 z-40 grid place-items-center bg-ink/50 p-4 backdrop-blur-sm">
      <div className="card sheet sheet-in max-h-[90vh] w-full max-w-lg overflow-auto bg-white">
        <p className="chip mb-2 bg-violet-soft">📵 {t('No network needed', 'नेटवर्क ज़रूरी नहीं')}</p>
        <h2 className="text-xl font-bold">{lang === 'hi' ? o.shop.name_hi : o.shop.name}</h2>
        <p className="text-teal">✓ {t('Shop device certified by a registered shop (checked on this phone)', 'दुकान का उपकरण पंजीकृत दुकान द्वारा प्रमाणित (इसी फ़ोन पर जाँचा गया)')}</p>
        <p className="my-2">{lang === 'hi' ? o.request.purpose.text_hi : o.request.purpose.text_en}</p>
        <p>{t('Shares only:', 'केवल साझा होगा:')} <b>{claims.map((c) => C.claimLabel(C.VCT.AADHAAR, c, lang)).join(', ')}</b>{o.held.pairwise && <> · {t('a private copy just for this shop', 'केवल इस दुकान के लिए निजी प्रति')}</>}</p>
        {!code ? (
          <div className="mt-4 flex gap-2">
            <button className="btn-primary flex-1" onClick={async () => { const c = await ops.shareOffline(w, o); setCode(c); setImg(await QRCode.toDataURL(c, { errorCorrectionLevel: 'L', margin: 1 }).catch(() => '')); }}>{t('Share these', 'यह साझा करें')}</button>
            <button className="btn-ghost" onClick={onClose}>{t('Cancel', 'रद्द करें')}</button>
          </div>
        ) : (
          <div className="mt-4">
            <p className="font-bold">{t('Show this QR to the shopkeeper', 'यह QR दुकानदार को दिखाएँ')}</p>
            {img && <img src={img} alt={t('Response QR code', 'उत्तर QR कोड')} className="mx-auto my-2 w-64" />}
            <textarea readOnly data-testid="offline-response" value={code} className="h-20 w-full rounded-xl border border-line p-2 font-mono text-xs" />
            <p className="text-sm text-[#6b6780]">{code.length} {t('characters — fits one QR code', 'अक्षर — एक QR कोड में')}</p>
            <button className="btn-ghost mt-2 w-full" onClick={onClose}>{t('Done', 'हो गया')}</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Aadhaar Secure QR → VC: decode and verify UIDAI's signature on this phone, then exchange it (with the registered mobile) for a VC. */
function SecureQrImport({ w, resident, run, busy }: { w: W; resident: string; run: (l: string, f: () => Promise<unknown>) => Promise<void>; busy: boolean }) {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const [qr, setQr] = useState('');
  const [img, setImg] = useState('');
  const [mobile, setMobile] = useState('');
  const [hint, setHint] = useState('');
  const [d, setD] = useState<C.SecureQrVerified | null>(null);
  const [err, setErr] = useState('');
  const [otp, setOtp] = useState<ops.SecureQrChallenge | null>(null);
  const [code, setCode] = useState('');
  const check = async (text: string) => {
    setQr(text); setD(null); setErr(''); setOtp(null); setCode('');
    try { setD(await ops.previewSecureQr(text)); } catch (e) { setErr(`${(e as C.ProtocolError).code ?? 'error'}: ${(e as Error).message}`); }
  };
  const fromImage = async (f: File) => {
    const bmp = await createImageBitmap(f);
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    const ctx = c.getContext('2d')!; ctx.drawImage(bmp, 0, 0);
    const r = jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
    if (r?.data) await check(r.data); else setErr(t('No QR found in that image', 'इस चित्र में QR नहीं मिला'));
  };
  if (!open) return <button className="btn-ghost mt-2 w-full" disabled={busy} onClick={() => setOpen(true)}>▦ {t('Import from your Aadhaar Secure QR', 'अपने आधार सिक्योर QR से जोड़ें')}</button>;
  const f = d?.fields ?? {};
  const showPhoto = d?.photo && d.photo.mime !== 'image/jp2' && d.photo.mime !== 'application/octet-stream';
  return (
    <section className="mt-3 rounded-xl border border-[#e4e0ef] p-3" data-testid="secure-qr">
      <h3 className="font-bold">{t('Aadhaar Secure QR', 'आधार सिक्योर QR')}</h3>
      <p className="text-sm text-[#4b4760]">{t('The signed QR on your e-Aadhaar, PVC card or Aadhaar letter. It is decoded and its UIDAI signature checked on this phone.', 'आपके ई-आधार, PVC कार्ड या आधार पत्र पर हस्ताक्षरित QR। इसे इसी फ़ोन पर पढ़ा और UIDAI हस्ताक्षर जाँचा जाता है।')}</p>
      <div className="my-2 flex flex-wrap gap-2">
        <Scan onText={check} />
        <label className="btn-ghost cursor-pointer">🖼 {t('From photo / PDF screenshot', 'फ़ोटो / स्क्रीनशॉट से')}<input type="file" accept="image/*" className="hidden" onChange={(e) => e.target.files?.[0] && fromImage(e.target.files[0])} /></label>
        <button type="button" className="btn-ghost" onClick={async () => {
          const s = await ops.demoSecureQr(resident);
          setImg(await QRCode.toDataURL(s.qr, { errorCorrectionLevel: 'L', margin: 1 })); setHint(s.mobile); await check(s.qr);
        }}>{t('Sample QR (demo signer)', 'नमूना QR (डेमो)')}</button>
      </div>
      {img && <img src={img} alt={t('Sample Secure QR', 'नमूना सिक्योर QR')} className="mx-auto my-2 w-48" />}
      <textarea aria-label={t('Secure QR digits', 'सिक्योर QR अंक')} className="w-full rounded-lg border p-2 font-mono text-xs" rows={2} placeholder={t('…or paste the QR’s long number', '…या QR की लंबी संख्या चिपकाएँ')} value={qr} onChange={(e) => check(e.target.value.trim())} />
      {err && <p role="alert" className="text-sm text-sindoor">{err}</p>}
      {d && (
        <div className="mt-2 rounded-lg bg-teal-soft p-3" data-testid="secure-qr-preview">
          <p className="font-semibold text-teal">✓ {t('Signature verified on this phone', 'हस्ताक्षर इसी फ़ोन पर सत्यापित')} — {d.signer.name}</p>
          {d.signer.simulated && <p className="text-xs text-[#6b6780]">{t('Simulated signer for the demo. Real cards verify against UIDAI’s certificate when the operator installs it.', 'डेमो के लिए सिम्युलेटेड हस्ताक्षरकर्ता। असली कार्ड UIDAI प्रमाणपत्र से सत्यापित होते हैं।')}</p>}
          <div className="mt-2 flex gap-3">
            {showPhoto && <img src={`data:${d.photo!.mime};base64,${btoa(String.fromCharCode(...d.photo!.bytes))}`} alt="" className="h-20 w-16 rounded object-cover" />}
            <dl className="text-sm">
              <div><b>{f.name}</b> · {f.gender} · {C.secureQrDob(f.dob ?? '')}</div>
              <div>xxxx-xxxx-{d.uidLast4}</div>
              <div>{[f.house, f.street, f.vtc, f.district, f.state, f.pincode].filter(Boolean).join(', ')}</div>
              {d.generatedAt && <div className="text-xs text-[#6b6780]">{t('QR generated', 'QR बना')} {d.generatedAt.slice(0, 10)}</div>}
            </dl>
          </div>
          {!otp ? (<>
            <label className="mt-3 block text-sm font-semibold">{t('Mobile number registered with this Aadhaar', 'इस आधार से जुड़ा मोबाइल नंबर')}
              <input inputMode="numeric" className="mt-1 w-full rounded-lg border p-2" value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder={hint ? `${t('demo', 'डेमो')}: ${hint}` : '98xxxxxxxx'} />
            </label>
            <p className="text-xs text-[#6b6780]">{t('A photocopy of someone’s card is not enough: the issuer checks this number against the hash inside the QR, then sends a one-time code to it. 5 wrong numbers lock the QR.', 'किसी के कार्ड की फ़ोटोकॉपी काफ़ी नहीं: जारीकर्ता यह नंबर QR के अंदर के हैश से मिलाता है, फिर उस पर एक बार का कोड भेजता है। 5 गलत नंबर पर QR लॉक।')}</p>
            <button className="btn-primary mt-2 w-full" disabled={busy || mobile.replace(/\D/g, '').length < 10} onClick={() => run(t('Sending a code to your mobile…', 'आपके मोबाइल पर कोड भेजा जा रहा है…'), async () => { setOtp(await ops.requestSecureQrOtp(qr, mobile)); })}>
              {t('Send code to my mobile', 'मेरे मोबाइल पर कोड भेजें')}
            </button>
          </>) : (<>
            <p className="mt-3 text-sm font-semibold" data-testid="otp-sent">{t('Code sent to', 'कोड भेजा गया')} {otp.sent_to} · {t('valid for', 'मान्य')} {Math.round(otp.expires_in / 60)} {t('min', 'मिनट')}</p>
            {otp.simulated_sms && (
              <div className="mt-2 rounded-lg border border-dashed border-[#c9c3dc] bg-white p-2 text-xs" data-testid="simulated-sms">
                <p className="font-semibold">📱 {t('Demo SMS (no SMS gateway configured)', 'डेमो SMS (कोई SMS गेटवे नहीं)')}</p>
                <p>{otp.simulated_sms.text}</p>
              </div>
            )}
            <label className="mt-2 block text-sm font-semibold">{t('6-digit code', '6 अंकों का कोड')}
              <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="mt-1 w-full rounded-lg border p-2 tracking-widest" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
            </label>
            <button className="btn-primary mt-2 w-full" disabled={busy || code.length !== 6} onClick={() => run(t('Creating your Aadhaar VC…', 'आपका आधार VC बन रहा है…'), () => ops.completeSecureQr(w, otp.challenge, code))}>
              {t('Verify code and create my Aadhaar VC', 'कोड जाँचें और मेरा आधार VC बनाएँ')}
            </button>
            <button type="button" className="btn-ghost mt-1 w-full text-sm" onClick={() => { setOtp(null); setCode(''); }}>{t('Change number', 'नंबर बदलें')}</button>
          </>)}
        </div>
      )}
    </section>
  );
}
