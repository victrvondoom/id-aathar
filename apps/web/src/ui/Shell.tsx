import { Link } from 'react-router-dom';
import type { ReactNode } from 'react';
import { useLang } from '../lib/i18n';

export function Shell({ title, subtitle, children, tone = 'violet' }: { title: string; subtitle?: string; children: ReactNode; tone?: 'violet' | 'ink' }) {
  const { lang, setLang, t } = useLang();
  return (
    <div className="min-h-dvh">
      <header className={`${tone === 'violet' ? 'bg-violet' : 'bg-ink'} text-white`}>
        <div className="mx-auto flex max-w-5xl items-center gap-4 px-4 py-3">
          <Link to="/" className="flex items-center gap-2 font-bold" aria-label="Pratinidhi home">
            <span className="grid size-9 place-items-center rounded-full bg-white/15 text-lg hi">प्र</span>
            <span>Pratinidhi <span className="hi font-medium opacity-80">प्रतिनिधि</span></span>
          </Link>
          <div className="ml-auto flex items-center gap-1 rounded-xl bg-white/10 p-1" role="group" aria-label={t('Language', 'भाषा')}>
            {(['en', 'hi'] as const).map((l) => (
              <button key={l} onClick={() => setLang(l)} aria-pressed={lang === l} className={`min-h-10 rounded-lg px-3 text-sm font-semibold ${lang === l ? 'bg-white text-violet' : 'text-white'}`}>
                {l === 'en' ? 'English' : <span className="hi">हिन्दी</span>}
              </button>
            ))}
          </div>
        </div>
        <div className="mx-auto max-w-5xl px-4 pb-5">
          <h1 className="text-2xl font-bold">{title}</h1>
          {subtitle && <p className="opacity-85">{subtitle}</p>}
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
      <footer className="mx-auto max-w-5xl px-4 pb-8 text-sm text-[#6b6780]">
        {t('Demo build. UIDAI and NHA issuers here are simulated; residents, hospital and bank are fictional. Not affiliated with UIDAI or NHA.',
          'डेमो संस्करण। यहाँ UIDAI और NHA जारीकर्ता सिम्युलेटेड हैं; निवासी, अस्पताल और बैंक काल्पनिक हैं। UIDAI या NHA से संबद्ध नहीं।')}
      </footer>
    </div>
  );
}

export function Hash({ v, n = 10 }: { v: string; n?: number }) {
  return <code className="font-mono text-xs text-[#6b6780]" title={v}>{v.slice(0, n)}…</code>;
}
