import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import * as C from '@pratinidhi/core';
import { api } from '../lib/api';
import { useLang } from '../lib/i18n';
import { loadWallet, type Wallet } from '../lib/store';
import { clearDetour, forgetLastRequest, loadDetour, loadLastRequest, saveDetour, saveLastRequest, type JourneyResponse } from '../lib/seva';
import { DimensionList, JourneyPanel } from '../ui/JourneyPanel';
import { Shell } from '../ui/Shell';
import { VoiceGuide } from '../ui/VoiceGuide';
import { getActivity, migrateLegacyActivity, recordActivity } from '../lib/activity';

const PROFILES = {
  kamla: { name: 'Kamla Devi', hi: 'कमला देवी' },
  ravi: { name: 'Ravi Kumar', hi: 'रवि कुमार' },
  meena: { name: 'Meena Sharma', hi: 'मीना शर्मा' },
} as const;
type Profile = keyof typeof PROFILES;
type PublishedPolicy = C.ServicePolicy & { digest: string };
interface ServiceCatalogue { demo: true; enabled: boolean; policies: PublishedPolicy[] }
interface ServiceRequest { id: string; request_uri: string; policy_digest: string; link: string }

const VERIFIERS: Record<string, C.ServiceText> = {
  'ovse:nha-enrolment': { en: 'NHA enrolment desk (simulated)', hi: 'एनएचए नामांकन डेस्क (सिम्युलेटेड)' },
  'ovse:drishti-eye-hospital': { en: 'Drishti Eye Hospital (demo)', hi: 'दृष्टि नेत्र अस्पताल (डेमो)' },
  'ovse:aravali-kisan-bank': { en: 'Aravali Kisan Bank (demo)', hi: 'अरावली किसान बैंक (डेमो)' },
  'ovse:rj-pension-office': { en: 'Rajasthan pension office (demo)', hi: 'राजस्थान पेंशन कार्यालय (डेमो)' },
  'ovse:fps-jhunjhunu-112': { en: 'Jhunjhunu ration shop 112 (demo)', hi: 'झुंझुनू राशन दुकान 112 (डेमो)' },
};

const STATUS: Record<C.ServicePlan['status'], { title: C.ServiceText; detail: C.ServiceText }> = {
  ready: {
    title: { en: 'Ready to review in your wallet', hi: 'वॉलेट में समीक्षा के लिए तैयार' },
    detail: {
      en: 'The required fields are on your cards. Your wallet will check the signed request before you choose whether to share.',
      hi: 'आवश्यक फ़ील्ड आपके कार्डों में हैं। साझा करने का निर्णय लेने से पहले आपका वॉलेट हस्ताक्षरित अनुरोध जाँचेगा।',
    },
  },
  'needs-credential': {
    title: { en: 'A card or field is still needed', hi: 'अभी एक कार्ड या फ़ील्ड चाहिए' },
    detail: {
      en: 'Complete the missing evidence first. Nothing has been submitted to the service.',
      hi: 'पहले आवश्यक प्रमाण पूरे करें। सेवा को अभी कुछ भी जमा नहीं हुआ है।',
    },
  },
  'needs-upgrade': {
    title: { en: 'A stronger identity check is needed', hi: 'मज़बूत पहचान जाँच चाहिए' },
    detail: {
      en: 'Review the request in your wallet to complete the required upgrade. The face check in this build is simulated.',
      hi: 'आवश्यक अपग्रेड पूरा करने के लिए वॉलेट में अनुरोध देखें। इस संस्करण में चेहरा जाँच सिम्युलेटेड है।',
    },
  },
  'needs-review': {
    title: { en: 'This demo path needs review', hi: 'इस डेमो मार्ग की समीक्षा चाहिए' },
    detail: {
      en: 'A required condition is not met by this card. This preview does not decide your entitlement to real services.',
      hi: 'इस कार्ड से एक आवश्यक शर्त पूरी नहीं होती। यह पूर्वावलोकन वास्तविक सेवाओं की पात्रता तय नहीं करता।',
    },
  },
};

/** Planning stays on the device. Only the chosen public policy's version and digest leave here. */
export function ServicesPage() {
  const { t, lang } = useLang();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const requestedProfile = params.get('profile') ?? 'kamla';
  const profile: Profile = Object.hasOwn(PROFILES, requestedProfile) ? requestedProfile as Profile : 'kamla';
  const selectedId = params.get('service') ?? 'eye-appointment';
  const [catalogue, setCatalogue] = useState<ServiceCatalogue | null>(null);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [plan, setPlan] = useState<C.ServicePlan | null>(null);
  const [loadError, setLoadError] = useState('');
  const [planError, setPlanError] = useState('');
  const [requestError, setRequestError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [simulate, setSimulate] = useState<C.SimulatedScenario>('confirm');
  const [detourAsk, setDetourAsk] = useState<{ serviceId: string; label: C.ServiceText } | null>(null);
  const [detour, setDetour] = useState(loadDetour);
  const [journeyView, setJourneyView] = useState<JourneyResponse | null>(null);
  const detourHeading = useRef<HTMLHeadingElement>(null);
  const published = catalogue?.policies.find((p) => p.id === selectedId);
  // A request reference from the URL (after consent, or from the agent) or the last one made on this device.
  const fresh = params.get('fresh') === '1';
  const last = fresh ? null : loadLastRequest(profile, selectedId);
  const journeyRef = fresh ? null : params.get('journey') ?? last?.ref ?? null;
  const resume = catalogue ? C.resumeSevaJourney(detour, profile, selectedId, catalogue.policies) : { kind: 'none' as const };
  const origin = detour && catalogue?.policies.find((p) => p.id === detour.originServiceId);
  useEffect(() => { if (detourAsk) detourHeading.current?.focus(); }, [detourAsk]);
  useEffect(() => { void migrateLegacyActivity(profile).catch(() => {}); }, [profile]);

  useEffect(() => {
    let live = true;
    setCatalogue(null); setLoadError('');
    api<ServiceCatalogue>('/api/services').then((result) => {
      if (!live) return;
      if (result.demo !== true || !Array.isArray(result.policies)) throw new Error('Invalid service catalogue');
      setCatalogue(result);
    }).catch((e: unknown) => { if (live) setLoadError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [reload]);

  useEffect(() => {
    let live = true;
    setWallet(null); setPlan(null); setPlanError(''); setRequestError('');
    loadWallet(profile, PROFILES[profile].name).then((result) => {
      if (live) setWallet(result);
    }).catch((e: unknown) => { if (live) setPlanError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [profile, reload]);

  useEffect(() => {
    let live = true;
    setPlan(null); setPlanError(''); setRequestError('');
    if (published && wallet?.profile === profile) {
      const { digest, ...policy } = published;
      C.buildServicePlan(policy, wallet.credentials).then((result) => {
        if (result.policyDigest !== digest) throw new Error('The service policy has changed. Reload the catalogue before continuing.');
        if (live) setPlan(result);
      }).catch((e: unknown) => { if (live) setPlanError(e instanceof Error ? e.message : String(e)); });
    }
    return () => { live = false; };
  }, [published, wallet, profile]);

  const choose = (service: string, resident: Profile = profile) => {
    setPlan(null); setRequestError(''); setDetourAsk(null); setJourneyView(null);
    setParams({ profile: resident, service });
  };
  /** The resident explicitly chose to get a prerequisite first; remember where to come back to. */
  const startDetour = (serviceId: string) => {
    if (!published || !plan) return;
    const saved: C.SavedSevaJourney = { v: 1, profile, originServiceId: published.id, originPolicyVersion: published.version, originPolicyDigest: published.digest, detourServiceId: serviceId, startedAt: new Date().toISOString() };
    saveDetour(saved); setDetour(saved); choose(serviceId);
  };
  const cancelDetour = () => {
    const back = detour?.originServiceId;
    clearDetour(); setDetour(null);
    if (back) choose(back);
  };
  const startAgain = () => {
    forgetLastRequest(profile, selectedId); setJourneyView(null);
    setParams({ profile, service: selectedId, fresh: '1', ...(journeyRef ? { previous: journeyRef } : {}) });
  };

  const review = async () => {
    if (!published || !plan || !catalogue?.enabled || busy || !['ready', 'needs-upgrade'].includes(plan.status)) return;
    setBusy(true); setRequestError('');
    try {
      // Import the old navigation pointer before a new request replaces it.
      await migrateLegacyActivity(profile).catch(() => {});
      const result = await api<ServiceRequest>(`/api/services/${encodeURIComponent(published.id)}/requests`, {
        policyVersion: published.version,
        policyDigest: plan.policyDigest,
        ...(simulate !== 'confirm' ? { simulate } : {}),
      });
      if (result.policy_digest !== plan.policyDigest) throw new Error(t('The request does not match the policy you reviewed. Reload and try again.', 'अनुरोध आपकी देखी गई नीति से मेल नहीं खाता। दोबारा लोड करके प्रयास करें।'));
      // Remember the reference (not the token or any identity data) so a reload can resume this request.
      saveLastRequest({ profile, serviceId: published.id, ref: result.id, requestUri: result.request_uri, at: new Date().toISOString() });
      const previous = params.get('previous');
      const earlier = previous ? await getActivity(profile, previous).catch(() => undefined) : undefined;
      await recordActivity({ profile, serviceId: published.id, ref: result.id, requestUri: result.request_uri,
        policyVersion: published.version, policyDigest: result.policy_digest, verifierId: published.verifierId,
        ...(earlier?.serviceId === published.id ? { previousRef: earlier.ref } : {}),
      }).catch(() => {});
      if (detour?.profile === profile && detour.originServiceId === published.id) { clearDetour(); setDetour(null); }
      nav(`/wallet/${profile}?request_uri=${encodeURIComponent(result.request_uri)}`);
    } catch (e) { setRequestError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  return (
    <Shell title={t('Seva · service navigator', 'सेवा · सेवा मार्गदर्शक')}
      subtitle={t('Choose a task. See the evidence it needs. Decide what to share in your wallet.', 'काम चुनें। आवश्यक प्रमाण देखें। वॉलेट में तय करें कि क्या साझा करना है।')}>
      <section className="card mb-5 border-violet bg-violet-soft">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-xl">
            <p className="font-semibold text-violet">{t('Plan privately on this device', 'इसी उपकरण पर निजी योजना बनाएँ')}</p>
            <p className="mt-1 text-sm font-semibold">{t('Prepare a request using the selected resident’s own cards.', 'चुने हुए निवासी के अपने कार्डों से अनुरोध तैयार करें।')}</p>
            <p className="mt-1 text-sm text-[#4b4760]">{t('Your cards stay in this browser while you explore. Planning sends no identity fields, card inventory or credential tokens to a server.', 'सेवाएँ देखने के दौरान आपके कार्ड इसी ब्राउज़र में रहते हैं। योजना बनाते समय पहचान फ़ील्ड, कार्डों की सूची या क्रेडेंशियल टोकन सर्वर को नहीं भेजे जाते।')}</p>
          </div>
          <label className="block w-full text-sm font-semibold sm:w-auto">
            {t('Whose wallet?', 'किसका वॉलेट?')}
            <select aria-label={t('Whose wallet?', 'किसका वॉलेट?')} value={profile} disabled={busy}
              onChange={(e) => choose(selectedId, e.target.value as Profile)} className="mt-1 block w-full rounded-xl border border-line bg-white px-3 sm:min-w-44">
              {Object.entries(PROFILES).map(([id, person]) => <option key={id} value={id}>{t(person.name, person.hi)}</option>)}
            </select>
          </label>
        </div>
        <Link className="btn-ghost mt-3 inline-flex" to={`/activity?profile=${profile}`}>{t('My services', 'मेरी सेवाएँ')} →</Link>
      </section>

      {fresh && <p className="card mb-4 border-violet text-sm" role="status" data-testid="service-fresh-review">{t('This is a fresh plan. Earlier requests stay in My services. You will review and approve again before anything is shared.', 'यह नई योजना है। पुराने अनुरोध मेरी सेवाएँ में रहते हैं। कुछ साझा होने से पहले आप दोबारा समीक्षा और स्वीकृति देंगे।')}</p>}

      {loadError && <div role="alert" className="card mb-4 border-sindoor">
        <p className="font-semibold">{t('The service catalogue could not be loaded.', 'सेवाओं की सूची लोड नहीं हुई।')}</p>
        <p className="mt-1 text-sm">{loadError}</p>
        <button className="btn-ghost mt-3" onClick={() => setReload((n) => n + 1)}>{t('Try again', 'फिर कोशिश करें')}</button>
      </div>}
      {!catalogue && !loadError && <p role="status" className="card">{t('Loading services…', 'सेवाएँ लोड हो रही हैं…')}</p>}
      {catalogue && !catalogue.enabled && <p role="status" className="card mb-4 border-haldi bg-haldi-soft">{t('You can explore policies, but demo request creation is disabled on this server.', 'आप नीतियाँ देख सकते हैं, लेकिन इस सर्वर पर डेमो अनुरोध बनाना बंद है।')}</p>}

      {resume.kind === 'in-detour' && origin && <section className="card mb-5 border-2 border-violet" role="region" aria-labelledby="detour-h" data-testid="seva-detour">
        <h2 id="detour-h" className="text-lg font-bold">{t(`Getting a card needed for: ${origin.title.en}`, `इसके लिए आवश्यक कार्ड ले रहे हैं: ${origin.title.hi}`)}</h2>
        <p className="mt-1 text-sm">{t(`For ${PROFILES[profile].name}. After the card is in this wallet, come back and the plan will be rebuilt from the current cards. Nothing is issued or shared without your approval.`, `${PROFILES[profile].hi} के लिए। कार्ड इस वॉलेट में आने के बाद लौटें; योजना वर्तमान कार्डों से दोबारा बनेगी। आपकी स्वीकृति के बिना कुछ जारी या साझा नहीं होता।`)}</p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <button className="btn-ghost" onClick={() => choose(origin.id)}>{t(`Back to ${origin.title.en}`, `${origin.title.hi} पर लौटें`)}</button>
          <button className="btn-ghost" onClick={cancelDetour}>{t('Cancel this detour', 'यह बीच का चरण रद्द करें')}</button>
        </div>
      </section>}
      {resume.kind === 'return' && detour?.detourServiceId && origin && selectedId === origin.id && <section className={`card mb-5 border-2 ${resume.policyChanged ? 'border-sindoor' : 'border-teal'}`} role="status" data-testid="seva-returned">
        <p className="font-semibold">{t(`Back to ${origin.title.en}. The plan below was rebuilt from the cards in this wallet now.`, `${origin.title.hi} पर वापस। नीचे की योजना इस वॉलेट के वर्तमान कार्डों से दोबारा बनी है।`)}</p>
        {resume.policyChanged && <p className="mt-1 font-semibold text-sindoor" data-testid="seva-policy-changed">{t('This service changed its policy since you started. Review the evidence again before continuing.', 'शुरू करने के बाद इस सेवा की नीति बदल गई। आगे बढ़ने से पहले प्रमाण फिर से देखें।')}</p>}
        <button className="btn-ghost mt-2" onClick={() => { clearDetour(); setDetour(null); }}>{t('Dismiss', 'हटाएँ')}</button>
      </section>}
      {resume.kind === 'other-profile' && detour && <p className="card mb-5 text-sm" data-testid="seva-other-profile">{t(`A paused journey belongs to ${PROFILES[detour.profile as Profile]?.name ?? 'another resident'}. It is not used for ${PROFILES[profile].name}.`, `एक रुका हुआ काम ${PROFILES[detour.profile as Profile]?.hi ?? 'दूसरे निवासी'} का है। ${PROFILES[profile].hi} के लिए इसका उपयोग नहीं होता।`)}</p>}

      {catalogue && journeyRef && <JourneyPanel key={`${profile}:${journeyRef}`} profile={profile} rid={journeyRef} principalName={t(PROFILES[profile].name, PROFILES[profile].hi)}
        walletReceipts={wallet?.receipts ?? []} requestUri={last?.ref === journeyRef ? last.requestUri : undefined}
        onOpenWallet={(uri) => nav(`/wallet/${profile}?request_uri=${encodeURIComponent(uri)}`)} onStartAgain={startAgain} onView={setJourneyView} />}

      {catalogue && <div className="grid items-start gap-5 md:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
        <section aria-labelledby="service-choice">
          <h2 id="service-choice" className="mb-3 text-xl font-bold">{t('1. What would you like to do?', '1. आप क्या करना चाहते हैं?')}</h2>
          <div className="space-y-3">
            {catalogue.policies.map((policy) => <button key={policy.id} type="button" disabled={busy}
              aria-pressed={policy.id === selectedId} data-testid={`service-${policy.id}`} onClick={() => choose(policy.id)}
              className={`card block w-full text-left transition disabled:opacity-60 ${policy.id === selectedId ? 'border-violet bg-violet-soft ring-1 ring-violet' : 'hover:border-violet'}`}>
              <span className="block text-lg font-bold">{policy.title[lang]}</span>
              <span className="mt-1 block text-sm text-[#4b4760]">{policy.description[lang]}</span>
            </button>)}
          </div>
          <p className="mt-3 text-sm text-[#6b6780]">{t('These are demonstration service policies, not decisions about government benefits, banking compliance or credit.', 'ये प्रदर्शन के लिए सेवा नीतियाँ हैं; सरकारी लाभ, बैंकिंग अनुपालन या ऋण के निर्णय नहीं।')}</p>
        </section>

        <section className="card min-w-0" aria-labelledby="service-plan-title" data-testid="service-plan">
          <h2 id="service-plan-title" className="text-xl font-bold">{t('2. Review the evidence needed', '2. आवश्यक प्रमाण देखें')}</h2>
          <p className="mt-2 inline-block rounded-full border border-dashed border-violet px-3 py-1 text-xs font-semibold text-violet" data-testid="preview-badge">{t('Preview on this device · not verified', 'इस उपकरण पर पूर्वावलोकन · सत्यापित नहीं')}</p>
          {!published && <p role="alert" className="mt-3">{t('That service is not in this catalogue. Choose one from the list.', 'यह सेवा सूची में नहीं है। सूची में से कोई सेवा चुनें।')}</p>}
          {published && !plan && !planError && <p role="status" className="mt-3">{t('Checking the cards stored on this device…', 'इस उपकरण में रखे कार्ड जाँच रहे हैं…')}</p>}
          {planError && <div role="alert" className="mt-3 rounded-xl bg-sindoor-soft p-3 text-sindoor">
            <p>{t('The local preview is unavailable.', 'स्थानीय पूर्वावलोकन उपलब्ध नहीं है।')}</p>
            <p className="mt-1 text-sm">{planError}</p>
            <button className="btn-ghost mt-3" onClick={() => setReload((n) => n + 1)}>{t('Reload cards and policies', 'कार्ड और नीतियाँ फिर लोड करें')}</button>
          </div>}

          {published && plan && <>
            <div role="status" aria-live="polite" data-testid="service-plan-status" data-status={plan.status}
              className={`mt-3 rounded-xl p-3 ${plan.status === 'ready' ? 'bg-teal-soft text-teal' : 'bg-haldi-soft text-ink'}`}>
              <p className="font-bold">{STATUS[plan.status].title[lang]}</p>
              <p className="mt-1 text-sm">{STATUS[plan.status].detail[lang]}</p>
            </div>
            <p className="mt-3 text-sm text-[#6b6780]">{t('Preview only: card signatures, current status and permission checks happen when you share with the verifier.', 'केवल पूर्वावलोकन: सत्यापक से साझा करते समय कार्ड के हस्ताक्षर, वर्तमान स्थिति और अनुमति जाँची जाती है।')}</p>

            {plan.availableClaimCount > 0 && <div className="mt-4 rounded-xl border border-line p-3" data-testid="service-disclosure-counts">
              <p className="font-semibold">{t(`${plan.sharedClaimCount} of ${plan.availableClaimCount} available fields would be shared`, `${plan.availableClaimCount} उपलब्ध फ़ील्ड में से ${plan.sharedClaimCount} साझा होंगी`)}</p>
              <p className="mt-1 text-sm">{t(`${plan.withheldClaimCount} fields stay undisclosed. Counts refer to the selected cards only.`, `${plan.withheldClaimCount} फ़ील्ड साझा नहीं होंगी। यह गिनती केवल चुने हुए कार्डों की है।`)}</p>
              {plan.sharedClaimCount < plan.requiredClaimCount && <p className="mt-1 text-sm font-semibold">{t(`${plan.requiredClaimCount - plan.sharedClaimCount} required fields are still missing.`, `${plan.requiredClaimCount - plan.sharedClaimCount} आवश्यक फ़ील्ड अभी उपलब्ध नहीं हैं।`)}</p>}
            </div>}

            <div className="mt-4 space-y-4">
              {published.requirements.map((requirement) => {
                const selection = plan.selections.find((s) => s.queryId === requirement.queryId);
                return <div key={requirement.queryId}>
                  <h3 className="font-semibold">{C.CREDENTIAL_NAMES[requirement.vct]?.[lang] ?? requirement.vct}</h3>
                  <ul className="mt-2 flex flex-wrap gap-2">
                    {requirement.claims.map((claim) => <li key={claim} className={`chip ${selection?.missingClaims.includes(claim) ? 'bg-haldi-soft' : 'bg-violet-soft'}`}>
                      {C.claimLabel(requirement.vct, claim, lang)}
                      {selection?.missingClaims.includes(claim) && <span className="text-xs">· {t('needed', 'चाहिए')}</span>}
                    </li>)}
                  </ul>
                  <p className="mt-2 text-sm text-[#4b4760]">{requirement.reason[lang]}</p>
                </div>;
              })}
            </div>

            <dl className="mt-5 space-y-3 border-t border-line pt-4 text-sm">
              <div><dt className="font-semibold">{t('Recipient', 'प्राप्तकर्ता')}</dt><dd>{VERIFIERS[published.verifierId]?.[lang] ?? published.verifierId}</dd></div>
              <div><dt className="font-semibold">{t('Identity check required', 'आवश्यक पहचान जाँच')}</dt><dd>{published.minAssurance === 'high'
                ? t('High assurance · face authentication in this demo', 'उच्च आश्वासन · इस डेमो में चेहरा प्रमाणीकरण')
                : t('Substantial assurance · Secure QR with registered mobile, or stronger', 'पर्याप्त आश्वासन · सिक्योर QR और पंजीकृत मोबाइल, या अधिक मज़बूत जाँच')}</dd></div>
              <div><dt className="font-semibold">{t('Retention requested by the service', 'सेवा द्वारा माँगी गई संग्रह अवधि')}</dt><dd>{t(`${published.retentionDays} days`, `${published.retentionDays} दिन`)}</dd></div>
              {plan.requiresPresence && <div className="rounded-xl bg-haldi-soft p-3" data-testid="service-presence"><dt className="font-semibold">{t('The resident’s presence is required', 'निवासी की उपस्थिति आवश्यक है')}</dt><dd>{t('The selected resident must complete this check in their own wallet. A helper cannot stand in for them.', 'चुने हुए निवासी को अपने वॉलेट में यह जाँच पूरी करनी होगी। सहायक उनकी जगह नहीं ले सकता।')}</dd></div>}
            </dl>

            {plan.issues.length > 0 && <ul className="mt-4 space-y-2 text-sm">{plan.issues.map((issue) => <li key={`${issue.queryId}:${issue.code}`} className="rounded-xl bg-haldi-soft p-3">{issue.message[lang]}</li>)}</ul>}
            <p className="mt-4 rounded-xl bg-[#f7f6fa] p-3 text-sm">{published.notice[lang]}</p>

            {plan.missingCredentials.includes(C.VCT.AADHAAR) && <div className="mt-4 rounded-xl border-2 border-haldi p-3" data-testid="service-missing-aadhaar">
              <h3 className="font-semibold">{t(`${PROFILES[profile].name}’s Aadhaar card is not in this wallet yet`, `${PROFILES[profile].hi} का आधार कार्ड अभी इस वॉलेट में नहीं है`)}</h3>
              <p className="mt-1 text-sm">{t('Every service here starts from the Aadhaar card. Download it in the wallet (face check, simulated in this demo), then come back to this plan.', 'यहाँ हर सेवा आधार कार्ड से शुरू होती है। वॉलेट में इसे डाउनलोड करें (चेहरा जाँच, इस डेमो में सिम्युलेटेड), फिर इस योजना पर लौटें।')}</p>
              <Link className="btn-primary mt-2 block w-full text-center" to={`/wallet/${profile}?return=${encodeURIComponent(`/services?profile=${profile}&service=${selectedId}`)}`}>{t('Get the Aadhaar card in the wallet', 'वॉलेट में आधार कार्ड लें')}</Link>
            </div>}
            {plan.nextSteps.length > 0 && !plan.missingCredentials.includes(C.VCT.AADHAAR) && <div className="mt-4" data-testid="service-next-steps">
              <h3 className="font-semibold">{t('Get the missing card first', 'पहले आवश्यक कार्ड लें')}</h3>
              <p className="mt-1 text-sm">{t('This service also needs an Ayushman (PM-JAY) card, which is not in this wallet.', 'इस सेवा के लिए आयुष्मान (PM-JAY) कार्ड भी चाहिए, जो इस वॉलेट में नहीं है।')}</p>
              {!detourAsk && plan.nextSteps.map((step) => <button key={step.serviceId} className="btn-ghost mt-2 w-full" disabled={busy} onClick={() => setDetourAsk(step)}>{step.label[lang]} →</button>)}
              {detourAsk && <div className="mt-2 rounded-xl border-2 border-violet p-3" data-testid="detour-confirm">
                <h4 ref={detourHeading} tabIndex={-1} className="font-semibold">{t(`Get “${detourAsk.label.en}” first?`, `पहले “${detourAsk.label.hi}” लें?`)}</h4>
                <p className="mt-1 text-sm">{t(`You will review that request separately in ${PROFILES[profile].name}’s wallet. Afterwards you come back here to ${published.title.en}, and the plan is checked again. No card is issued automatically.`, `आप वह अनुरोध ${PROFILES[profile].hi} के वॉलेट में अलग से देखेंगे। उसके बाद आप यहाँ ${published.title.hi} पर लौटेंगे और योजना फिर जाँची जाएगी। कोई कार्ड अपने-आप जारी नहीं होता।`)}</p>
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <button className="btn-primary" onClick={() => startDetour(detourAsk.serviceId)}>{t('Yes, get this card first', 'हाँ, पहले यह कार्ड लें')}</button>
                  <button className="btn-ghost" onClick={() => setDetourAsk(null)}>{t('Not now', 'अभी नहीं')}</button>
                </div>
              </div>}
            </div>}
            <details className="mt-4 rounded-xl border border-line p-3 text-sm">
              <summary className="cursor-pointer font-semibold">{t('Demo setting: simulated service outcome', 'डेमो सेटिंग: सिम्युलेटेड सेवा परिणाम')}</summary>
              <p className="mt-1">{t('There is no real service connection. Choose how the simulated service desk answers after verification.', 'कोई वास्तविक सेवा कनेक्शन नहीं है। चुनें कि सत्यापन के बाद सिम्युलेटेड सेवा डेस्क कैसे उत्तर दे।')}</p>
              <select aria-label={t('Simulated service outcome', 'सिम्युलेटेड सेवा परिणाम')} className="mt-2 w-full rounded-xl border border-line bg-white px-3 py-2" value={simulate} onChange={(e) => setSimulate(e.target.value as C.SimulatedScenario)}>
                <option value="confirm">{t('Confirms after a short wait', 'थोड़ी देर बाद पुष्टि')}</option>
                <option value="pending">{t('Acknowledges but never confirms', 'प्राप्ति स्वीकारता है, पुष्टि नहीं करता')}</option>
                <option value="fail">{t('Fails (e.g. slot no longer available)', 'विफल (जैसे स्लॉट उपलब्ध नहीं)')}</option>
              </select>
            </details>
            <DimensionList view={C.deriveJourney({ preview: { status: plan.status } })} testid="preview-dimensions" />
            {requestError && <p role="alert" className="mt-3 rounded-xl bg-sindoor-soft p-3 text-sm text-sindoor">{requestError}</p>}
            <div className="mt-5 flex flex-col gap-2">
              {(plan.status === 'ready' || plan.status === 'needs-upgrade') && <button className="btn-primary w-full" disabled={busy || !catalogue.enabled} onClick={review}>
                {busy ? t('Preparing the signed request…', 'हस्ताक्षरित अनुरोध तैयार हो रहा है…') : plan.status === 'needs-upgrade'
                  ? t('Review required upgrade', 'आवश्यक अपग्रेड देखें') : t('Review in wallet', 'वॉलेट में समीक्षा करें')}
              </button>}
              {!busy && <Link className="btn-ghost w-full" to={`/wallet/${profile}`}>{t('Open this wallet', 'यह वॉलेट खोलें')}</Link>}
            </div>
            <p className="mt-3 text-xs text-[#6b6780]">{t('Continuing sends only the public policy version and fingerprint. Your wallet asks for consent before sharing identity evidence.', 'आगे बढ़ने पर केवल सार्वजनिक नीति का संस्करण और फ़िंगरप्रिंट भेजा जाता है। पहचान प्रमाण साझा करने से पहले वॉलेट सहमति माँगता है।')}</p>
            <VoiceGuide answers={{
              status: journeyView
                ? `${journeyView.journey.summary[lang]}. ${journeyView.journey.dimensions.map((d) => `${d.label[lang]}: ${d.detail[lang]}`).join(' ')}`
                : `${STATUS[plan.status].title[lang]}. ${t('This is a preview on this device; nothing has been verified.', 'यह इस उपकरण पर पूर्वावलोकन है; कुछ भी सत्यापित नहीं हुआ।')}`,
              needed: `${published.title[lang]}: ${published.requirements.map((r) => `${C.CREDENTIAL_NAMES[r.vct]?.[lang] ?? r.vct} — ${r.claims.map((c) => C.claimLabel(r.vct, c, lang)).join(', ')}`).join('. ')}.${plan.missingCredentials.length ? ' ' + t(`Missing: ${plan.missingCredentials.map((v) => C.CREDENTIAL_NAMES[v]?.en ?? v).join(', ')}.`, `नहीं है: ${plan.missingCredentials.map((v) => C.CREDENTIAL_NAMES[v]?.hi ?? v).join(', ')}।`) : ''}`,
              next: journeyView ? journeyView.journey.next[lang] : plan.missingCredentials.length
                ? t('First get the missing card. Then come back here and review the request in the wallet.', 'पहले आवश्यक कार्ड लें। फिर यहाँ लौटकर वॉलेट में अनुरोध देखें।')
                : C.STAGE.planning.next[lang],
            }} />
          </>}
        </section>
      </div>}
    </Shell>
  );
}
