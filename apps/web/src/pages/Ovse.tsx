import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import * as C from '@pratinidhi/core';
import { Hash, Shell } from '../ui/Shell';
import { useLang } from '../lib/i18n';
import { api } from '../lib/api';

const CHECK_LABEL: Record<string, [string, string]> = {
  issuer_signature: ['Issuer signature valid', 'जारीकर्ता हस्ताक्षर मान्य'],
  issuer_accredited: ['Issuer accredited in trust registry', 'जारीकर्ता ट्रस्ट रजिस्ट्री में मान्य'],
  claims_match_request: ['Only requested claims disclosed', 'केवल माँगी गई जानकारी'],
  holder_binding: ['Presented by the key the credential is bound to', 'क्रेडेंशियल से बंधी कुंजी द्वारा प्रस्तुत'],
  mandate_chain: ['Permission chain rooted in the holder key', 'अनुमति श्रृंखला धारक कुंजी से जुड़ी'],
  delegate_binding: ['Presenter is the named delegate', 'प्रस्तुतकर्ता नामित प्रतिनिधि है'],
  mandate_scope: ['Purpose, verifier type and state within scope', 'उद्देश्य, सत्यापनकर्ता और राज्य दायरे में'],
  mandate_status: ['Not revoked, uses remaining', 'रद्द नहीं, उपयोग शेष'],
  agent_registered: ['AI agent registered', 'AI एजेंट पंजीकृत'],
  composite_binding: ['Aadhaar + Ayushman bound to same person', 'आधार + आयुष्मान एक ही व्यक्ति के'],
  use_consumed: ['Use recorded (no replay)', 'उपयोग दर्ज (दोबारा नहीं)'],
  credential_status: ['Not suspended or revoked by the issuer', 'जारीकर्ता द्वारा निलंबित या रद्द नहीं'],
  assurance: ['Identity checked strongly enough for this purpose', 'इस उद्देश्य के लिए पहचान पर्याप्त रूप से जाँची गई'],
  principal_presence: ['The holder confirmed personally', 'धारक ने स्वयं पुष्टि की'],
  minimization: ['Extra claims discarded, not stored', 'अतिरिक्त जानकारी हटाई गई, सहेजी नहीं'],
  bearer_presentation: ['Issuer-signed, but not bound to the presenter (bearer)', 'जारीकर्ता-हस्ताक्षरित, पर प्रस्तुतकर्ता से बंधा नहीं'],
};

export function OvsePage() {
  const { t, lang } = useLang();
  const [qr, setQr] = useState('');
  const [link, setLink] = useState('');
  const [uidaiLink, setUidaiLink] = useState('');
  const [sessions, setSessions] = useState<any[]>([]);
  const [log, setLog] = useState<any>(null);
  const load = () => { api('/api/ovse/ovse:drishti-eye-hospital/sessions').then(setSessions); api('/api/status/log').then(setLog); };
  useEffect(() => { load(); const id = setInterval(load, 2500); return () => clearInterval(id); }, []);
  const create = async () => {
    const s = await api('/api/ovse/ovse:drishti-eye-hospital/requests', { purpose: 'healthcare.appointment', claimSets: [['ResidentName', 'Dob'], ['ResidentName', 'AgeAbove75']], withPmjay: true });
    const url = `${location.origin}/wallet/kamla?request_uri=${encodeURIComponent(s.request_uri)}`;
    setLink(url); setUidaiLink(''); setQr(await QRCode.toDataURL(url, { margin: 1, width: 240, color: { dark: '#1E1B2E' } }));
  };
  // UIDAI's cross-device format: the QR the Aadhaar App scans (maadhaar.com link, RS256 JWT), answered at our callback.
  const createUidai = async () => {
    const s = await api('/api/ovse/ovse:drishti-eye-hospital/uidai-requests', { purpose: 'healthcare.appointment', claims: ['ResidentName', 'AgeAbove75'] });
    setUidaiLink(s.link); setLink(`${location.origin}/wallet/kamla?request_uri=${encodeURIComponent(s.link)}`);
    setQr(await QRCode.toDataURL(s.link, { margin: 1, width: 300, errorCorrectionLevel: 'L', color: { dark: '#1E1B2E' } }));
  };
  return (
    <Shell tone="ink" title={t('Drishti Eye Hospital — verifier desk (demo OVSE)', 'दृष्टि नेत्र अस्पताल — सत्यापन डेस्क (डेमो)')} subtitle={t('Registered OVSE · Jhunjhunu, Rajasthan · PM-JAY empanelled (fictional)', 'पंजीकृत OVSE · झुंझुनू, राजस्थान · PM-JAY (काल्पनिक)')}>
      <div className="grid gap-5 md:grid-cols-[1fr_1.4fr]">
        <section className="card">
          <h2 className="text-lg font-bold">{t('Walk-in patient', 'आने वाला मरीज़')}</h2>
          <p className="text-[#4b4760]">{t('Asks for name + age band (≥75) + Ayushman ID. Never the full DOB if age band suffices.', 'नाम + आयु वर्ग (75+) + आयुष्मान आईडी। आयु वर्ग से काम चले तो पूरी जन्मतिथि नहीं।')}</p>
          <button className="btn-primary mt-3 w-full" onClick={create}>{t('Show QR to patient', 'मरीज़ को QR दिखाएँ')}</button>
          <button className="btn-ghost mt-2 w-full" onClick={createUidai} data-testid="ovse-uidai">{t('Aadhaar App QR (UIDAI format)', 'आधार ऐप QR (UIDAI प्रारूप)')}</button>
          {uidaiLink && <p className="mt-2 text-sm text-[#4b4760]">{t('Name + age band (≥75) only, in the request format the Aadhaar App scans. Pratinidhi answers it too.', 'केवल नाम + आयु वर्ग (75+), उस प्रारूप में जिसे आधार ऐप स्कैन करता है। प्रतिनिधि भी इसका उत्तर देता है।')}</p>}
          {qr && <img src={qr} alt={t('Verification request QR code', 'सत्यापन अनुरोध QR कोड')} className="mx-auto mt-4 rounded-xl border border-line" />}
          {link && <a href={link} target="_blank" rel="noreferrer" className="mt-2 block text-center text-violet underline" data-testid="ovse-link">{t("Open in Kamla's wallet", 'कमला के वॉलेट में खोलें')}</a>}
        </section>
        <section className="space-y-3">
          <h2 className="text-lg font-bold">{t('Verified presentations', 'सत्यापित प्रस्तुतियाँ')}</h2>
          {sessions.filter((s) => s.result).length === 0 && <p className="card text-[#6b6780]">{t('Waiting…', 'प्रतीक्षा…')}</p>}
          {sessions.filter((s) => s.result).map((s) => {
            const r = s.result as C.VerificationResult;
            return (
              <article key={s.id} className={`card ${r.ok ? 'border-teal' : 'border-sindoor'}`} data-testid="ovse-session">
                <p className={`text-lg font-bold ${r.ok ? 'text-teal' : 'text-sindoor'}`}>{r.ok ? t('Verified', 'सत्यापित') : t('Rejected', 'अस्वीकृत')}{s.meta?.booking && ` · ${s.meta.booking}`}{s.meta?.mode === 'aadhaar-app' && <span className="chip ml-2 align-middle text-sm" data-testid="ovse-uidai-chip">{t('Aadhaar App format', 'आधार ऐप प्रारूप')}</span>}</p>
                {r.actor?.kind === 'delegate' && (
                  <p className="mt-1">{t('Presented by', 'प्रस्तुतकर्ता')} <b>{r.actor.final.name}</b> {t('on behalf of the holder, via', 'धारक की ओर से, द्वारा')}: {r.actor.chain.map((l) => l.delegate.name).join(' → ')}</p>
                )}
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3">
                  {r.credentials.flatMap((c) => Object.entries(c.disclosed).map(([k, v]) => [<dt key={k + 'k'} className="text-[#6b6780]">{C.claimLabel(c.vct, k, lang)}</dt>, <dd key={k + 'v'} className="font-semibold">{String(v)}</dd>]))}
                </dl>
                <ul className="mt-3 space-y-1 text-sm">
                  {r.checks.map((c, i) => <li key={i} className={c.ok ? 'text-teal' : 'text-sindoor'}>{c.ok ? '✓' : '✕'} {(CHECK_LABEL[c.id] ?? [c.id, c.id])[lang === 'hi' ? 1 : 0]}{c.detail && !c.ok ? ` — ${c.detail}` : ''}</li>)}
                </ul>
              </article>
            );
          })}
          {log && (
            <div className="card">
              <p className="label">{t('Mandate transparency log (RFC 6962 Merkle tree)', 'अनुमति पारदर्शिता लॉग (मर्कल ट्री)')}</p>
              <p>{t('Tree size', 'आकार')}: <b>{log.tree_size}</b> · root <Hash v={log.root_hash} n={16} /></p>
              <ul className="mt-1 text-sm">{log.events.slice(0, 6).map((e: any) => <li key={e.index}>#{e.index} {e.type} <Hash v={e.jti} n={8} /></li>)}</ul>
            </div>
          )}
        </section>
      </div>
    </Shell>
  );
}
