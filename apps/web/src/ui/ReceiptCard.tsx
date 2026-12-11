import { useEffect, useState } from 'react';
import * as C from '@pratinidhi/core';
import { cachedRegistry, registry } from '../lib/trust';
import { useLang } from '../lib/i18n';

/** Render verified fields only. A malformed stored receipt must not break the rest of history. */
export function ReceiptCard({ token, expectedByHash }: { token: string; expectedByHash?: Record<string, C.ReceiptExpectation> }) {
  const { t, lang } = useLang();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ token: string; attempt: number; expectedByHash?: Record<string, C.ReceiptExpectation>; contextChecked?: boolean; receipt?: C.ConsentReceipt; state: 'checked' | 'invalid' | 'unavailable' } | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      let reg: C.RegistrySnapshot | null;
      try { reg = await registry(attempt > 0); } catch { reg = cachedRegistry(); }
      if (!reg) { if (live) setResult({ token, attempt, expectedByHash, state: 'unavailable' }); return; }
      if (typeof token !== 'string' || token.length > 65536) throw new C.ProtocolError('receipt.malformed', 'Receipt evidence is malformed or too large');
      const expected = expectedByHash?.[await C.sha256b64u(token)];
      const receipt = await C.verifyRegisteredReceipt(token, reg, new Date(), expected);
      if (live) setResult({ token, attempt, expectedByHash, contextChecked: !!expected, receipt, state: 'checked' });
    })().catch((e: unknown) => { if (live) setResult({ token, attempt, expectedByHash, state: e instanceof C.ProtocolError && ['receipt.issuer_unknown', 'receipt.registry_invalid', 'receipt.key_invalid'].includes(e.code) ? 'unavailable' : 'invalid' }); });
    return () => { live = false; };
  }, [token, attempt, expectedByHash]);
  const current = result?.token === token && result.attempt === attempt && result.expectedByHash === expectedByHash ? result : null;
  const p = current?.receipt;
  return <li className="min-w-0 rounded-xl border border-line p-3" data-testid="wallet-receipt" data-state={current?.state ?? 'checking'}>
    {!current && <p role="status">{t('Checking receipt signature…', 'रसीद के हस्ताक्षर जाँच रहे हैं…')}</p>}
    {current?.state === 'invalid' && <p className="text-sindoor" role="alert">{t('This receipt could not be verified. Its contents are not shown as trusted evidence.', 'यह रसीद सत्यापित नहीं हुई। इसकी सामग्री विश्वसनीय प्रमाण के रूप में नहीं दिखाई गई है।')}</p>}
    {current?.state === 'unavailable' && <>
      <p>{t('Receipt not checked: trusted verifier keys are unavailable. Reconnect to check it.', 'रसीद नहीं जाँची गई: विश्वसनीय सत्यापक कुंजियाँ उपलब्ध नहीं हैं। जाँच के लिए फिर कनेक्ट करें।')}</p>
      <button className="btn-ghost mt-2" onClick={() => setAttempt((value) => value + 1)}>{t('Recheck receipt', 'रसीद फिर जाँचें')}</button>
    </>}
    {p && <>
      <p className="mb-1 text-xs font-semibold text-teal">{t('Signature checked using a known registry key', 'ज्ञात रजिस्ट्री कुंजी से हस्ताक्षर जाँचे गए')}</p>
      <p className="mb-1 text-xs text-[#6b6780]">{current.contextChecked
        ? t('Matched to the request and presentation saved with this receipt.', 'इस रसीद के साथ सहेजे अनुरोध और प्रस्तुति से मिलान हुआ।')
        : t('Signature and structure checked. No saved request context is available for this older or imported receipt.', 'हस्ताक्षर और संरचना जाँची गई। इस पुरानी या आयातित रसीद के लिए सहेजे अनुरोध का संदर्भ उपलब्ध नहीं है।')}</p>
      <b>{p.verifier_name}</b> · {lang === 'hi' ? p.purpose.text_hi : p.purpose.text_en}
      {p.purpose.service && <span className="mt-1 block break-all text-xs" data-testid="receipt-service">{t('Service policy', 'सेवा नीति')}: {p.purpose.service.id} · {p.purpose.service.policy_version} · {t('evidence of consent and verification, not of service completion', 'सहमति और सत्यापन का प्रमाण, सेवा पूरी होने का नहीं')}</span>}
      <span className="block break-words text-sm">{t('Received', 'प्राप्त')}: {p.data.map((d) => d.claims.map((c) => C.claimLabel(d.vct, c, lang)).join(', ')).join(' + ')} · {t('kept for', 'रखा जाएगा')} {p.retention.days} {t('days', 'दिन')} · {t('grievance', 'शिकायत')}: {p.grievance}</span>
      <p className="mt-1 text-xs text-[#6b6780]">{t('Historical receipt evidence. This does not establish current service authorization or completion.', 'पुरानी रसीद का प्रमाण। यह वर्तमान सेवा अनुमति या पूर्ण होने की पुष्टि नहीं है।')}</p>
    </>}
  </li>;
}
