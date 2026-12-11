import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import * as C from '@pratinidhi/core';
import { ACTIVITY_EVENT, listActivities, migrateLegacyActivity, refreshActivity, removeActivity, type ServiceActivity } from '../lib/activity';
import { useLang } from '../lib/i18n';
import { getStoredWallet, type Wallet } from '../lib/store';
import { JourneyPanel } from '../ui/JourneyPanel';
import { Shell } from '../ui/Shell';

const PROFILES = {
  kamla: { name: 'Kamla Devi', hi: 'कमला देवी' },
  ravi: { name: 'Ravi Kumar', hi: 'रवि कुमार' },
  meena: { name: 'Meena Sharma', hi: 'मीना शर्मा' },
} as const;
type Profile = keyof typeof PROFILES;
type Filter = 'all' | 'attention' | 'waiting' | 'finished';
const FILTERS: Array<{ id: Filter; en: string; hi: string }> = [
  { id: 'all', en: 'All', hi: 'सभी' },
  { id: 'attention', en: 'Needs attention', hi: 'ध्यान चाहिए' },
  { id: 'waiting', en: 'Waiting', hi: 'प्रतीक्षा' },
  { id: 'finished', en: 'Finished', hi: 'पूर्ण' },
];

/** A saved observation is a past fact. An unavailable live status always needs attention. */
function bucket(record: ServiceActivity): Exclude<Filter, 'all'> {
  if (record.availability || ['invalid', 'unavailable'].includes(record.receiptCheck?.state ?? '')) return 'attention';
  const journey = record.observation?.data.journey;
  if (journey?.completed) return 'finished';
  if (journey?.stage === 'with-service' || journey?.stage === 'service-pending') return 'waiting';
  return 'attention';
}

function freshPath(profile: string, record: ServiceActivity): string {
  return `/services?${new URLSearchParams({ profile, service: record.serviceId, fresh: '1', previous: record.ref })}`;
}

function latestCheck(record: ServiceActivity): string | undefined {
  const observed = record.observation?.at;
  const unavailable = record.availability?.at;
  if (!observed) return unavailable;
  if (!unavailable) return observed;
  return new Date(unavailable).getTime() > new Date(observed).getTime() ? unavailable : observed;
}

function DateLabel({ value }: { value?: string }) {
  const { lang, t } = useLang();
  if (!value || !Number.isFinite(new Date(value).getTime())) return <>{t('Not checked yet', 'अभी जाँच नहीं हुई')}</>;
  return <time dateTime={value}>{new Date(value).toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</time>;
}

function ReceiptStatus({ record }: { record: ServiceActivity }) {
  const { t } = useLang();
  const state = record.receiptCheck?.state;
  const hasReceiptReference = !!(record.observation?.data.consent || record.receiptCheck?.receiptHash);
  const label = state === 'checked' ? t('Last receipt check: passed', 'पिछली रसीद जाँच: सफल')
    : state === 'invalid' ? t('Last receipt check: failed', 'पिछली रसीद जाँच: विफल')
      : state === 'unavailable' ? t('Last receipt check: unavailable', 'पिछली रसीद जाँच: उपलब्ध नहीं')
        : state === 'missing' ? hasReceiptReference ? t('Last receipt check: not on this device', 'पिछली रसीद जाँच: इस उपकरण पर नहीं मिली') : t('No receipt recorded', 'कोई रसीद दर्ज नहीं है')
          : record.observation?.data.consent ? t('Receipt not checked yet', 'रसीद अभी नहीं जाँची गई') : t('No receipt yet', 'अभी रसीद नहीं है');
  return <span data-testid="receipt-status" data-state={state ?? 'not-checked'}
    className={`chip text-xs ${state === 'checked' ? 'bg-teal-soft text-teal' : state === 'invalid' ? 'bg-sindoor-soft text-sindoor' : 'bg-[#f0eef5] text-[#4b4760]'}`}>{label}</span>;
}

export function ActivityPage() {
  const { t, lang } = useLang();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const requestedProfile = params.get('profile') ?? 'kamla';
  const profile: Profile = Object.hasOwn(PROFILES, requestedProfile) ? requestedProfile as Profile : 'kamla';
  const selectedRef = params.get('ref');
  const [snapshot, setSnapshot] = useState<{ profile: Profile; entries: ServiceActivity[] } | null>(null);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ profile: Profile; message: string } | null>(null);
  const [walletError, setWalletError] = useState<{ profile: Profile; message: string } | null>(null);
  const [refreshing, setRefreshing] = useState<string[]>([]);
  const [removal, setRemoval] = useState<ServiceActivity | null>(null);
  const [removing, setRemoving] = useState(false);
  const [detailVersion, setDetailVersion] = useState(0);
  const [now, setNow] = useState(Date.now);
  const mounted = useRef(true);
  const currentProfile = useRef(profile);
  const currentSelection = useRef(selectedRef);
  const listSequence = useRef(0);
  const inFlight = useRef(new Set<string>());
  const removalDialog = useRef<HTMLDialogElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  currentProfile.current = profile;
  currentSelection.current = selectedRef;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // The list is always a local read, independent of live service or wallet availability.
  const reloadList = useCallback(async (owner: Profile) => {
    if (!mounted.current || currentProfile.current !== owner) return;
    const sequence = ++listSequence.current;
    const entries = await listActivities(owner);
    if (mounted.current && currentProfile.current === owner && sequence === listSequence.current) {
      setSnapshot({ profile: owner, entries: entries.filter((entry) => entry.profile === owner).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.ref.localeCompare(a.ref)) });
    }
  }, []);

  useEffect(() => {
    let live = true;
    setLoading(true); setError(null); setWallet(null); setWalletError(null); setRemoval(null);
    const read = async () => {
      try { await migrateLegacyActivity(profile); }
      catch (e) { if (live) setError({ profile, message: e instanceof Error ? e.message : String(e) }); }
      if (!live) return;
      await reloadList(profile);
    };
    read().catch((e: unknown) => { if (live) setError({ profile, message: e instanceof Error ? e.message : String(e) }); })
      .finally(() => { if (live) setLoading(false); });
    getStoredWallet(profile).then((result) => { if (live) setWallet(result ?? null); })
      .catch((e: unknown) => { if (live) setWalletError({ profile, message: e instanceof Error ? e.message : String(e) }); });
    return () => { live = false; };
  }, [profile, reloadList]);

  useEffect(() => {
    const update = (event: Event) => {
      if ((event as CustomEvent<{ profile?: string }>).detail?.profile !== profile) return;
      reloadList(profile).catch((e: unknown) => {
        if (mounted.current && currentProfile.current === profile) setError({ profile, message: e instanceof Error ? e.message : String(e) });
      });
    };
    addEventListener(ACTIVITY_EVENT, update);
    return () => removeEventListener(ACTIVITY_EVENT, update);
  }, [profile, reloadList]);

  useEffect(() => {
    if (!removal || removal.profile !== profile) return;
    if (removalDialog.current && !removalDialog.current.open) removalDialog.current.showModal();
    keepButton.current?.focus();
  }, [removal, profile]);

  const records = snapshot?.profile === profile ? snapshot.entries : [];
  const visible = records.filter((record) => filter === 'all' || bucket(record) === filter);
  const selected = records.find((record) => record.ref === selectedRef);
  const pageError = error?.profile === profile ? error.message : '';
  const nextConsentExpiry = Math.min(...records
    .filter((record) => record.observation?.data.journey.stage === 'awaiting-consent' && record.requestExpiresAt)
    .map((record) => Date.parse(record.requestExpiresAt!))
    .filter((expiry) => Number.isFinite(expiry) && expiry > now));

  // Expiry is from the signed request. Update the notice locally even if no status is refreshed.
  useEffect(() => {
    if (!Number.isFinite(nextConsentExpiry)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(nextConsentExpiry - Date.now() + 10, 0), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [nextConsentExpiry, now]);

  const refresh = async (record: ServiceActivity) => {
    const owner = profile;
    const key = `${owner}|${record.ref}`;
    if (record.profile !== owner || inFlight.current.has(key)) return;
    inFlight.current.add(key); setRefreshing([...inFlight.current]); setError(null);
    try {
      await refreshActivity(owner, record.ref);
      await reloadList(owner);
      if (mounted.current && currentProfile.current === owner && currentSelection.current === record.ref) setDetailVersion((n) => n + 1);
    } catch (e) {
      if (mounted.current && currentProfile.current === owner) setError({ profile: owner, message: e instanceof Error ? e.message : String(e) });
    } finally {
      inFlight.current.delete(key);
      if (mounted.current) setRefreshing([...inFlight.current]);
    }
  };

  const remove = async () => {
    if (!removal || removal.profile !== profile || removing) return;
    const owner = profile;
    const ref = removal.ref;
    setRemoving(true); setError(null);
    // Unmount its reader first; deleting a saved row must not leave a polling view behind.
    if (selectedRef === ref) setParams({ profile: owner });
    try {
      await removeActivity(owner, ref);
      await reloadList(owner);
      if (mounted.current && currentProfile.current === owner) setRemoval(null);
    } catch (e) {
      if (mounted.current && currentProfile.current === owner) setError({ profile: owner, message: e instanceof Error ? e.message : String(e) });
    } finally { if (mounted.current) setRemoving(false); }
  };

  const onView = useCallback(() => {
    reloadList(profile).catch((e: unknown) => {
      if (mounted.current && currentProfile.current === profile) setError({ profile, message: e instanceof Error ? e.message : String(e) });
    });
  }, [profile, reloadList]);

  return (
    <Shell title={t('My services', 'मेरी सेवाएँ')}
      subtitle={t('Your saved requests, their last observed status and consent receipts.', 'आपके सहेजे गए अनुरोध, उनकी पिछली देखी गई स्थिति और सहमति रसीदें।')}>
      <div data-testid="activity-page">
        <section className="card mb-5 border-violet bg-violet-soft">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-xl">
              <p className="font-semibold text-violet">{t('Saved on this device', 'इस उपकरण पर सहेजा गया')}</p>
              <p className="mt-1 text-sm text-[#4b4760]">{t('Each request keeps its own record. Refresh reads the latest status; it does not submit, approve or retry a service request.', 'हर अनुरोध का अलग रिकॉर्ड रहता है। रीफ़्रेश नवीनतम स्थिति पढ़ता है; इससे सेवा अनुरोध जमा, स्वीकृत या दोबारा नहीं होता।')}</p>
            </div>
            <label className="block w-full text-sm font-semibold sm:w-auto">{t('Resident', 'निवासी')}
              <select data-testid="activity-profile" value={profile} disabled={removing} className="mt-1 block w-full rounded-xl border border-line bg-white px-3 sm:min-w-44"
                onChange={(event) => { setRemoval(null); setFilter('all'); setParams({ profile: event.target.value }); }}>
                {Object.entries(PROFILES).map(([id, person]) => <option key={id} value={id}>{t(person.name, person.hi)}</option>)}
              </select>
            </label>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Link to={`/services?profile=${profile}`} className="btn-primary">{t('Find a service', 'सेवा खोजें')}</Link>
            <Link to={`/wallet/${profile}`} className="btn-ghost">{t('Open this wallet', 'यह वॉलेट खोलें')}</Link>
          </div>
        </section>

        {pageError && <div role="alert" className="card mb-4 border-sindoor">
          <p className="font-semibold">{t('The saved activity could not be updated.', 'सहेजी गई गतिविधि अपडेट नहीं हुई।')}</p>
          <p className="mt-1 break-words text-sm">{pageError}</p>
          <button className="btn-ghost mt-3" onClick={() => { setError(null); reloadList(profile).catch((e: unknown) => { if (mounted.current && currentProfile.current === profile) setError({ profile, message: e instanceof Error ? e.message : String(e) }); }); }}>{t('Read saved records again', 'सहेजे गए रिकॉर्ड फिर पढ़ें')}</button>
        </div>}
        {walletError?.profile === profile && <p role="status" className="card mb-4 border-haldi text-sm">{t('Your wallet could not be opened. Saved service records are still shown, but receipt checks may be unavailable.', 'वॉलेट नहीं खुल सका। सहेजे गए सेवा रिकॉर्ड फिर भी दिखाए गए हैं, लेकिन रसीद जाँच उपलब्ध न हो सकती है।')}</p>}

        <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label={t('Activity filters', 'गतिविधि फ़िल्टर')}>
          {FILTERS.map((option) => <button key={option.id} type="button" aria-label={t(option.en, option.hi)} aria-pressed={filter === option.id}
            className={filter === option.id ? 'btn-primary' : 'btn-ghost'} onClick={() => { setFilter(option.id); if (selectedRef) setParams({ profile }); }}>
            {t(option.en, option.hi)} <span aria-hidden className="rounded-full bg-current/10 px-2 text-xs">{option.id === 'all' ? records.length : records.filter((record) => bucket(record) === option.id).length}</span>
          </button>)}
        </div>

        {loading && snapshot?.profile !== profile && <p role="status" className="card">{t('Opening saved requests…', 'सहेजे गए अनुरोध खुल रहे हैं…')}</p>}
        {!loading && visible.length === 0 && <section className="card" data-testid="activity-empty">
          <h2 className="text-xl font-bold">{records.length === 0 ? t('No saved services for this resident', 'इस निवासी की कोई सेवा सहेजी नहीं गई') : t('No requests in this filter', 'इस फ़िल्टर में कोई अनुरोध नहीं')}</h2>
          <p className="mt-2 text-sm">{records.length === 0
            ? t('Start a service from Seva. Its request will appear here on this device, so you can return to it later.', 'सेवा मार्गदर्शक से काम शुरू करें। उसका अनुरोध इसी उपकरण पर यहाँ दिखेगा, ताकि आप बाद में लौट सकें।')
            : t('Choose All to see this resident’s other saved requests.', 'इस निवासी के दूसरे सहेजे गए अनुरोध देखने के लिए सभी चुनें।')}</p>
        </section>}

        <div className="grid gap-4 md:grid-cols-2">
          {visible.map((record) => {
            const policy = C.DEMO_SERVICE_POLICIES.find((candidate) => candidate.id === record.serviceId);
            const observed = record.observation?.data;
            const status = observed?.journey.stage ?? 'unobserved';
            const consentExpired = status === 'awaiting-consent' && !!record.requestExpiresAt && Date.parse(record.requestExpiresAt) <= now;
            const refreshingThis = refreshing.includes(`${profile}|${record.ref}`);
            return <article key={record.ref} className={`card min-w-0 ${selectedRef === record.ref ? 'border-violet ring-1 ring-violet' : ''}`}
              data-testid="activity-item" data-ref={record.ref} data-status={status} data-availability={record.availability?.state ?? 'available'}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-bold">{policy?.title[lang] ?? record.serviceId}</h2>
                {(policy?.demo || observed?.journey.simulated || observed?.action?.simulated) && <span className="chip bg-haldi-soft text-xs" data-testid="activity-simulated">{t('Simulated service', 'सिम्युलेटेड सेवा')}</span>}
              </div>
              <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-[#6b6780]">{t('Last observed', 'पिछली देखी गई स्थिति')}</p>
              <p className="mt-1 font-semibold" data-testid="activity-summary">{observed?.journey.summary[lang] ?? t('No status saved yet', 'अभी कोई स्थिति सहेजी नहीं गई')}</p>
              {consentExpired && <p className="mt-2 rounded-xl bg-haldi-soft p-3 text-sm font-semibold" data-testid="activity-consent-expired">{t('Consent request expired; review a fresh request. A pending server record does not extend its validity.', 'सहमति अनुरोध की अवधि समाप्त हो गई है; नए अनुरोध की समीक्षा करें। सर्वर पर लंबित रिकॉर्ड से इसकी अवधि नहीं बढ़ती।')}</p>}
              {record.availability && <p className="mt-2 rounded-xl bg-haldi-soft p-3 text-sm" data-testid="activity-availability">
                {record.availability.state === 'expired'
                  ? t('The server no longer has this request. The saved observation is historical; current service status is unknown.', 'सर्वर पर यह अनुरोध अब नहीं है। सहेजी गई स्थिति पुरानी है; वर्तमान सेवा स्थिति अज्ञात है।')
                  : t('Live status is unavailable. This is the last saved observation, not a fresh confirmation.', 'वर्तमान स्थिति उपलब्ध नहीं है। यह पिछली सहेजी गई स्थिति है, नई पुष्टि नहीं।')}
              </p>}
              <dl className="mt-3 space-y-1 text-sm text-[#6b6780]">
                <div><dt className="inline font-semibold">{t('Created', 'बनाया गया')}: </dt><dd className="inline"><DateLabel value={record.createdAt} /></dd></div>
                <div><dt className="inline font-semibold">{record.availability ? t('Last check attempted', 'आख़िरी जाँच का प्रयास') : t('Last checked', 'आख़िरी जाँच')}: </dt><dd className="inline"><DateLabel value={latestCheck(record)} /></dd></div>
                {record.observation && record.availability && <div><dt className="inline font-semibold">{t('Observation saved', 'स्थिति सहेजी गई')}: </dt><dd className="inline"><DateLabel value={record.observation.at} /></dd></div>}
                {status === 'awaiting-consent' && record.requestExpiresAt && <div><dt className="inline font-semibold">{t('Consent request expiry', 'सहमति अनुरोध की अवधि')}: </dt><dd className="inline"><DateLabel value={record.requestExpiresAt} /></dd></div>}
              </dl>
              <div className="mt-3"><ReceiptStatus record={record} /></div>
              {record.receiptCheck?.at && <p className="mt-1 text-xs text-[#6b6780]" data-testid="receipt-check-recorded">{t('Check recorded', 'जाँच दर्ज हुई')}: <DateLabel value={record.receiptCheck.at} /></p>}
              {record.receiptCheck?.state === 'checked' && <p className="mt-1 text-xs text-[#6b6780]">{t('This records a past signature check using a known verifier key and saved receipt and policy references. It does not confirm current trust or service completion.', 'यह ज्ञात सत्यापक कुंजी और सहेजी गई रसीद व नीति के संदर्भों से हुई पिछली हस्ताक्षर जाँच का रिकॉर्ड है। इससे वर्तमान विश्वसनीयता या सेवा पूरी होने की पुष्टि नहीं होती।')}</p>}
              {record.previousRef && <p className="mt-3 text-sm">{t('This is a fresh attempt. The previous request remains separate.', 'यह नया प्रयास है। पिछला अनुरोध अलग रहता है।')}{records.some((entry) => entry.ref === record.previousRef) && <Link className="ml-1 inline-flex items-center font-semibold text-violet underline" to={`/activity?${new URLSearchParams({ profile, ref: record.previousRef })}`}>{t('View previous', 'पिछला देखें')}</Link>}</p>}
              <div className="mt-4 flex flex-wrap gap-2">
                <button className="btn-primary" data-testid="activity-open" aria-pressed={selectedRef === record.ref} onClick={() => setParams({ profile, ref: record.ref })}>{t('View details', 'विवरण देखें')}</button>
                <button className="btn-ghost" data-testid="activity-refresh" disabled={refreshingThis} onClick={() => refresh(record)}>{refreshingThis ? t('Checking…', 'जाँच हो रही है…') : t('Refresh status', 'स्थिति रीफ़्रेश करें')}</button>
                <Link className="btn-ghost" data-testid="activity-fresh" to={freshPath(profile, record)}>{t('Plan a fresh request', 'नया अनुरोध बनाएँ')}</Link>
                <button className="min-h-12 rounded-xl px-3 text-sm text-sindoor underline" data-testid="activity-remove" disabled={refreshingThis} onClick={() => setRemoval(record)}>{t('Remove local record', 'स्थानीय रिकॉर्ड हटाएँ')}</button>
              </div>
              <details className="mt-3 text-xs text-[#6b6780]"><summary className="cursor-pointer">{t('Request reference', 'अनुरोध संदर्भ')}</summary><code className="mt-1 block break-all">{record.ref}</code></details>
            </article>;
          })}
        </div>

        {selected && <div className="mt-6" data-testid="activity-detail">
          <JourneyPanel key={`${profile}:${selected.ref}:${detailVersion}`} profile={profile} rid={selected.ref}
            requestUri={selected.requestUri} principalName={t(PROFILES[profile].name, PROFILES[profile].hi)}
            walletReceipts={wallet?.profile === profile ? wallet.receipts : []}
            onOpenWallet={(uri) => nav(`/wallet/${profile}?request_uri=${encodeURIComponent(uri)}`)}
            onStartAgain={() => nav(freshPath(profile, selected))} onView={onView} />
        </div>}
        {!loading && selectedRef && !selected && <p role="status" className="card mt-5">{t('That request is not saved for this resident on this device.', 'यह अनुरोध इस उपकरण पर इस निवासी के लिए सहेजा नहीं गया है।')}</p>}

        {removal?.profile === profile && <dialog ref={removalDialog} className="m-auto w-[calc(100%_-_2rem)] max-w-lg rounded-2xl border border-line bg-white p-5 text-ink shadow-xl backdrop:bg-ink/50"
          aria-labelledby="activity-remove-title" aria-describedby="activity-remove-description" data-testid="activity-remove-dialog"
          onCancel={(event) => { event.preventDefault(); if (!removing) setRemoval(null); }}>
          <h2 id="activity-remove-title" className="text-xl font-bold">{t('Remove from this device only?', 'केवल इस उपकरण से हटाएँ?')}</h2>
          <p id="activity-remove-description" className="mt-3">{t('This removes the saved service activity record from this device. It does not withdraw consent, cancel the service request or delete signed receipts from your wallet.', 'इससे केवल इस उपकरण का सहेजा गया सेवा गतिविधि रिकॉर्ड हटेगा। सहमति वापस नहीं होगी, सेवा अनुरोध रद्द नहीं होगा और वॉलेट की हस्ताक्षरित रसीदें नहीं मिटेंगी।')}</p>
          {pageError && <p role="alert" className="mt-3 text-sm text-sindoor">{pageError}</p>}
          <div className="mt-5 flex flex-wrap gap-2">
            <button ref={keepButton} className="btn-ghost flex-1" disabled={removing} onClick={() => setRemoval(null)}>{t('Keep record', 'रिकॉर्ड रखें')}</button>
            <button className="btn-danger flex-1" disabled={removing} onClick={remove}>{removing ? t('Removing…', 'हटाया जा रहा है…') : t('Remove from this device', 'इस उपकरण से हटाएँ')}</button>
          </div>
        </dialog>}
      </div>
    </Shell>
  );
}
