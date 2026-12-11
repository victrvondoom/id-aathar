import { useEffect, useRef, useState } from 'react';
import * as C from '@pratinidhi/core';
import { speak, useLang } from '../lib/i18n';

type Recognition = { lang: string; interimResults: boolean; maxAlternatives: number; start(): void; abort(): void; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null };
const Recognizer = (): (new () => Recognition) | null => {
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};

/**
 * Voice guide: reads the journey aloud and answers spoken questions, in English or Hindi, using the
 * browser's own speech engines (no paid or remote model is called by this app). It is read-only: an
 * approval phrase is refused, because consent needs an explicit tap in the wallet.
 * Every answer is also shown as text, so the guide works without audio or a microphone.
 */
export function VoiceGuide({ answers }: { answers: Record<'status' | 'needed' | 'next', string> }) {
  const { t, lang } = useLang();
  const [heard, setHeard] = useState('');
  const [reply, setReply] = useState('');
  const [listening, setListening] = useState(false);
  const rec = useRef<Recognition | null>(null);
  const canListen = !!Recognizer();
  useEffect(() => () => { rec.current?.abort(); if ('speechSynthesis' in window) speechSynthesis.cancel(); }, []);

  const respond = (intent: C.VoiceIntent) => {
    const text = intent === 'approve-refused'
      ? t('I cannot approve or share anything by voice. Review the exact fields in your wallet and tap “Share these” yourself.', 'मैं आवाज़ से कुछ भी स्वीकृत या साझा नहीं कर सकता। अपने वॉलेट में सटीक फ़ील्ड देखें और स्वयं “साझा करें” दबाएँ।')
      : intent === 'help' || intent === 'unknown'
        ? t('You can ask: “status”, “what is needed”, or “what next”. Approval is only by tapping in your wallet.', 'आप पूछ सकते हैं: “स्थिति”, “क्या चाहिए”, या “आगे क्या”। स्वीकृति केवल वॉलेट में दबाकर होती है।')
        : answers[intent];
    setReply(text);
    speak(text, lang);
  };
  const listen = () => {
    const R = Recognizer();
    if (!R) return;
    const r = new R();
    r.lang = lang === 'hi' ? 'hi-IN' : 'en-IN';
    r.interimResults = false; r.maxAlternatives = 1;
    r.onresult = (e) => { const said = e.results[0]?.[0]?.transcript ?? ''; setHeard(said); respond(C.parseVoiceIntent(said)); };
    r.onerror = (e) => setReply(e.error === 'not-allowed' ? t('Microphone permission was refused. You can still use the buttons.', 'माइक्रोफ़ोन अनुमति नहीं मिली। आप बटन इस्तेमाल कर सकते हैं।') : t('I did not catch that. Try again or use the buttons.', 'समझ नहीं आया। फिर कोशिश करें या बटन इस्तेमाल करें।'));
    r.onend = () => setListening(false);
    rec.current = r; setListening(true); setHeard(''); r.start();
  };

  return (
    <section className="mt-4 rounded-xl border border-line p-3" aria-labelledby="voice-h" data-testid="voice-guide">
      <h3 id="voice-h" className="font-semibold">🔊 {t('Voice guide', 'आवाज़ सहायक')}</h3>
      <p className="text-xs text-[#6b6780]">{t('Uses your browser’s speech; read-only. It cannot approve or share.', 'आपके ब्राउज़र की आवाज़ का उपयोग; केवल पढ़ता है। यह स्वीकृति या साझा नहीं कर सकता।')}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="btn-ghost" onClick={() => respond('status')}>{t('Status', 'स्थिति')}</button>
        <button type="button" className="btn-ghost" onClick={() => respond('needed')}>{t('What is needed', 'क्या चाहिए')}</button>
        <button type="button" className="btn-ghost" onClick={() => respond('next')}>{t('What next', 'आगे क्या')}</button>
        {canListen && <button type="button" className="btn-ghost" disabled={listening} onClick={listen} aria-label={t('Ask by voice', 'बोलकर पूछें')}>🎙 {listening ? t('Listening…', 'सुन रहा है…') : t('Ask', 'पूछें')}</button>}
      </div>
      {heard && <p className="mt-2 text-sm"><span className="font-semibold">{t('You said', 'आपने कहा')}:</span> “{heard}”</p>}
      {reply && <p className="mt-2 rounded-xl bg-[#f7f6fa] p-2 text-sm" role="status" aria-live="polite" data-testid="voice-reply">{reply}</p>}
    </section>
  );
}
