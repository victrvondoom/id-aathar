import { useEffect, useState } from 'react';
import * as C from '@pratinidhi/core';
import { Shell } from '../ui/Shell';
import { useLang } from '../lib/i18n';
import { api } from '../lib/api';

type Desk = { ovse: string; purpose: string; claims: string[]; who: 'ravi' | 'kamla' | 'meena'; en: string; hi: string; note: [string, string] };
const DESKS: Desk[] = [
  { ovse: 'ovse:aravali-kisan-bank', purpose: 'banking.high_value_withdrawal', claims: ['ResidentName', 'MaskedUID'], who: 'ravi', en: 'Bank: ₹80,000 withdrawal', hi: 'बैंक: ₹80,000 निकासी',
    note: ['Ravi alone is refused. Meena must approve on her own phone (2-of-2), like a Safe multisig. Stops one relative from draining an elder\'s account.', 'अकेले रवि को मना होगा। मीना को अपने फ़ोन पर स्वीकृति देनी होगी (2-में-से-2)। एक रिश्तेदार बुज़ुर्ग का खाता खाली नहीं कर सकता।'] },
  { ovse: 'ovse:rj-pension-office', purpose: 'pension.life_certificate', claims: ['ResidentName', 'MaskedUID'], who: 'ravi', en: 'Pension office: life certificate', hi: 'पेंशन कार्यालय: जीवन प्रमाण',
    note: ['Ravi submits as nominee, but Amma must sign a fresh proof of life on her own key. A nominee can never claim a dead person\'s pension.', 'रवि नामांकित के रूप में जमा करते हैं, पर अम्मा को अपनी कुंजी से ताज़ा जीवन प्रमाण देना होगा। नामांकित कभी मृत व्यक्ति की पेंशन नहीं ले सकता।'] },
  { ovse: 'ovse:fps-jhunjhunu-112', purpose: 'pds.ration_collection', claims: ['ResidentName', 'MaskedUID'], who: 'ravi', en: 'Ration shop: December ration (nominee)', hi: 'राशन दुकान: दिसंबर राशन (नामांकित)',
    note: ['PDS nominee collection, no presence needed. Stops instantly once a death is registered.', 'PDS नामांकित द्वारा राशन, उपस्थिति ज़रूरी नहीं। मृत्यु पंजीकरण होते ही तुरंत बंद।'] },
  { ovse: 'ovse:fps-jhunjhunu-112', purpose: 'pds.ration_collection', claims: ['ResidentName', 'MaskedUID'], who: 'kamla', en: 'Ration shop: Kamla herself', hi: 'राशन दुकान: स्वयं कमला',
    note: ['Kamla presents her own card. The shop gets a separate private copy from the one the hospital got.', 'कमला ख़ुद कार्ड दिखाती हैं। दुकान को अस्पताल से अलग निजी प्रति मिलती है।'] },
  { ovse: 'ovse:drishti-eye-hospital', purpose: 'healthcare.appointment', claims: ['ResidentName', 'AgeAbove75'], who: 'kamla', en: 'Hospital: Kamla herself', hi: 'अस्पताल: स्वयं कमला',
    note: ['A second verifier, so you can run the collusion test below.', 'दूसरी संस्था — नीचे मिलान परीक्षण के लिए।'] },
  { ovse: 'ovse:aravali-kisan-bank', purpose: 'banking.document_collection', claims: ['ResidentName', 'MaskedUID'], who: 'meena', en: 'Bank: open an account (KYC)', hi: 'बैंक: खाता खोलना (KYC)',
    note: ['Needs a face-verified Aadhaar (high assurance). If Meena made her card from a Secure QR, Kavach says so before sharing and offers a one-tap face-check upgrade.', 'चेहरा-सत्यापित आधार (उच्च आश्वासन) चाहिए। अगर मीना ने कार्ड सिक्योर QR से बनाया है, तो कवच साझा करने से पहले बताता है और चेहरा सत्यापन से अपग्रेड का विकल्प देता है।'] },
];

export function RakshaPage() {
  const { t, lang } = useLang();
  const [links, setLinks] = useState<Record<number, string>>({});
  const [sessions, setSessions] = useState<Record<string, any[]>>({});
  const [dormant, setDormant] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const load = async () => {
    const ids = [...new Set(DESKS.map((d) => d.ovse))];
    const all = await Promise.all(ids.map((id) => api<any[]>(`/api/ovse/${id}/sessions`)));
    setSessions(Object.fromEntries(ids.map((id, i) => [id, all[i]!])));
    setDormant(await api('/api/status/dormant'));
  };
  useEffect(() => { load(); const id = setInterval(load, 2500); return () => clearInterval(id); }, []);
  const open = async (i: number) => {
    const d = DESKS[i]!;
    const s = await api(`/api/ovse/${d.ovse}/requests`, { purpose: d.purpose, claimSets: [d.claims] });
    setLinks((l) => ({ ...l, [i]: `/wallet/${d.who}?request_uri=${encodeURIComponent(s.request_uri)}` }));
  };
  // Collusion test: what self-presentations did the hospital and the ration shop each receive?
  const selfSeen = (ovse: string) => (sessions[ovse] ?? []).filter((s) => s.result?.ok && s.result.actor?.kind === 'self').map((s) => s.result.principalKeyThumbprint as string);
  const hosp = selfSeen('ovse:drishti-eye-hospital');
  const shop = selfSeen('ovse:fps-jhunjhunu-112');
  const overlap = hosp.filter((h) => shop.includes(h));

  return (
    <Shell tone="ink" title={t('Raksha desk — protections for those most at risk', 'रक्षा डेस्क — सबसे ज़्यादा जोखिम वालों की सुरक्षा')}
      subtitle={t('Family co-sign · proof of life · incapacity switch · unlinkable copies · death registration. All demo offices are fictional.', 'परिवार की सह-स्वीकृति · जीवन प्रमाण · अक्षमता स्विच · अलग-अलग प्रतियाँ · मृत्यु पंजीकरण। सभी कार्यालय काल्पनिक हैं।')}>
      {msg && <p role="status" className="card mb-4 border-teal bg-teal-soft text-teal">{msg}</p>}
      <div className="grid gap-4 md:grid-cols-2">
        {DESKS.map((d, i) => {
          const last = (sessions[d.ovse] ?? []).find((s) => s.result && s.purpose?.code === d.purpose && (d.who === 'ravi' ? s.result.actor?.kind === 'delegate' : s.result.actor?.kind === 'self'));
          return (
            <section key={i} className="card" data-testid={`desk-${i}`}>
              <h2 className="text-lg font-bold">{t(d.en, d.hi)}</h2>
              <p className="text-[#4b4760]">{t(...d.note)}</p>
              <button className="btn-ghost mt-2" onClick={() => open(i)}>{t('Create request', 'अनुरोध बनाएँ')}</button>
              {links[i] && <a className="ml-3 text-violet underline" href={links[i]} data-testid={`desk-link-${i}`}>{t(`Open in ${{ ravi: "Ravi's", kamla: "Kamla's", meena: "Meena's" }[d.who]} wallet`, `${{ ravi: 'रवि', kamla: 'कमला', meena: 'मीना' }[d.who]} के वॉलेट में खोलें`)}</a>}
              {last && (
                <div className={`mt-3 rounded-xl p-3 ${last.result.ok ? 'bg-teal-soft' : 'bg-sindoor-soft'}`}>
                  <p className="font-semibold">{last.result.ok ? t('Verified', 'सत्यापित') : t('Refused', 'अस्वीकृत')}</p>
                  <ul className="text-sm">{(last.result.checks as C.Check[]).filter((c) => ['family_cosign', 'principal_presence', 'mandate_status', 'credential_status', 'holder_binding'].includes(c.id) || !c.ok).map((c, j) => <li key={j}>{c.ok ? '✓' : '✕'} {c.detail ?? c.id}</li>)}</ul>
                </div>
              )}
            </section>
          );
        })}

        <section className="card border-violet">
          <h2 className="text-lg font-bold">{t('District Medical Board: incapacity switch', 'ज़िला मेडिकल बोर्ड: अक्षमता स्विच')}</h2>
          <p className="text-[#4b4760]">{t('Sleeping mandates (like a crypto dead-man\'s switch) wake only on a registered board\'s signed certificate (Mental Healthcare Act 2017, nominated representative), or after 30 days without the principal checking in.', 'निष्क्रिय अनुमतियाँ केवल पंजीकृत बोर्ड के हस्ताक्षरित प्रमाण (मानसिक स्वास्थ्य देखभाल अधिनियम 2017) या 30 दिन तक हलचल न होने पर सक्रिय होती हैं।')}</p>
          {dormant.length === 0 && <p className="mt-2 text-[#6b6780]">{t('No sleeping mandates registered yet.', 'अभी कोई निष्क्रिय अनुमति नहीं।')}</p>}
          <ul className="mt-2 space-y-2">{dormant.map((m) => (
            <li key={m.jti} className="rounded-xl border border-line p-3" data-testid="dormant-item">
              <b>{m.label}</b> → {m.to} · <span className={m.dormant ? 'text-haldi' : 'text-violet'}>{m.dormant ? t('sleeping', 'निष्क्रिय') : t('ACTIVE', 'सक्रिय')}</span>
              {m.dormant && <button className="btn-primary mt-2 w-full" onClick={async () => { await api('/api/ovse/ovse:jhunjhunu-medical-board/attest', { mandate: m.jti, basis: 'Board assessment under MHCA 2017: unable to make financial decisions (demo)' }); setMsg(t('Board certificate signed — mandate activated, family notified.', 'बोर्ड प्रमाण हस्ताक्षरित — अनुमति सक्रिय, परिवार को सूचना।')); load(); }}>{t('Sign incapacity certificate', 'अक्षमता प्रमाण पर हस्ताक्षर करें')}</button>}
            </li>
          ))}</ul>
        </section>

        <section className="card">
          <h2 className="text-lg font-bold">{t('Collusion test: hospital × ration shop', 'मिलान परीक्षण: अस्पताल × राशन दुकान')}</h2>
          <p className="text-[#4b4760]">{t('Both offices pool what they received. Same key = same person, linkable.', 'दोनों कार्यालय अपनी जानकारी मिलाते हैं। एक ही कुंजी = एक ही व्यक्ति।')}</p>
          <p className="mt-2 text-sm">{t('Hospital saw keys', 'अस्पताल ने देखीं')}: <code className="font-mono">{hosp.map((h) => h.slice(0, 8)).join(', ') || '—'}</code></p>
          <p className="text-sm">{t('Ration shop saw keys', 'राशन दुकान ने देखीं')}: <code className="font-mono">{shop.map((h) => h.slice(0, 8)).join(', ') || '—'}</code></p>
          {hosp.length > 0 && shop.length > 0 && (
            <p className={`mt-2 rounded-xl p-3 font-semibold ${overlap.length ? 'bg-sindoor-soft text-sindoor' : 'bg-teal-soft text-teal'}`} data-testid="collusion">
              {overlap.length ? t('Linked: they share a key.', 'जुड़े हुए: एक ही कुंजी।') : t('Unlinkable: no common key, ID, signature or salt (pairwise copies).', 'अलग: कोई साझा कुंजी, आईडी, हस्ताक्षर या नमक नहीं।')}
            </p>
          )}
        </section>

        <section className="card border-sindoor">
          <h2 className="text-lg font-bold">{t('Civil Registration → UIDAI (simulated)', 'नागरिक पंजीकरण → UIDAI (सिम्युलेटेड)')}</h2>
          <p className="text-[#4b4760]">{t('Registering a death deactivates every copy of the Aadhaar VC. Every mandate rooted in it stops: pension, ration, bank.', 'मृत्यु पंजीकरण से आधार VC की हर प्रति निष्क्रिय होती है। उससे जुड़ी हर अनुमति रुकती है: पेंशन, राशन, बैंक।')}</p>
          <button className="btn-danger mt-2" onClick={async () => { if (!confirm(t('Register Kamla Devi as deceased (demo)?', 'कमला देवी की मृत्यु दर्ज करें (डेमो)?'))) return; const r = await api('/api/issuers/uidai/death-registration', { residentId: 'kamla' }); setMsg(t(`${r.deactivated} credential copies deactivated.`, `${r.deactivated} प्रतियाँ निष्क्रिय।`)); }}>{t('Register death of Kamla Devi (demo)', 'कमला देवी की मृत्यु दर्ज करें (डेमो)')}</button>
        </section>
      </div>
      <p className="mt-4 text-sm text-[#6b6780]">{lang === 'hi' ? 'सभी जाँचें सर्वर पर क्रिप्टोग्राफ़ी से होती हैं; यह पेज केवल दिखाता है।' : 'Every check is enforced cryptographically by the verifier; this page only displays results.'}</p>
    </Shell>
  );
}
