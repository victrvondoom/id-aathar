import { Link, useLocation } from 'react-router-dom';
import { useEffect, useState, type ReactNode } from 'react';
import { useLang } from '../lib/i18n';

/** Primary destinations. Labels avoid "My services" so they never shadow the in-page links tests and people follow. */
const NAV: Array<{ to: string; match: (p: string) => boolean; en: string; hi: string; icon: string }> = [
  { to: '/', match: (p) => p === '/', en: 'Home', hi: 'होम', icon: '◎' },
  { to: '/services', match: (p) => p.startsWith('/services'), en: 'Seva', hi: 'सेवा', icon: '✦' },
  { to: '/activity', match: (p) => p.startsWith('/activity'), en: 'Requests', hi: 'अनुरोध', icon: '↻' },
  { to: '/live', match: (p) => p.startsWith('/live'), en: 'Control room', hi: 'नियंत्रण कक्ष', icon: '◈' },
  { to: '/wallet/kamla', match: (p) => p.startsWith('/wallet'), en: 'Wallet', hi: 'वॉलेट', icon: '▣' },
  { to: '/ovse', match: (p) => p.startsWith('/ovse'), en: 'Desk', hi: 'डेस्क', icon: '⌂' },
  { to: '/raksha', match: (p) => p.startsWith('/raksha'), en: 'Raksha', hi: 'रक्षा', icon: '⛨' },
  { to: '/shop', match: (p) => p.startsWith('/shop'), en: 'Offline shop', hi: 'ऑफ़लाइन दुकान', icon: '⌁' },
  { to: '/attacks', match: (p) => p.startsWith('/attacks'), en: 'Attacks', hi: 'हमले', icon: '⚡' },
];

export function Shell({ title, subtitle, children, tone = 'violet', hero }: {
  title: string; subtitle?: string; children: ReactNode; tone?: 'violet' | 'ink';
  /** Replaces the default title block (the home page draws its own). The page must still render one h1. */
  hero?: ReactNode;
}) {
  const { lang, setLang, t } = useLang();
  const { pathname } = useLocation();
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const f = () => setScrolled(scrollY > 8);
    f(); addEventListener('scroll', f, { passive: true });
    return () => removeEventListener('scroll', f);
  }, []);
  return (
    <div className="min-h-dvh">
      <div className="ambient" aria-hidden><i /><i /><i /><i /></div>
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-xl focus:bg-white focus:px-4 focus:py-3 focus:shadow-lg">{t('Skip to content', 'सामग्री पर जाएँ')}</a>
      <header className={`sticky top-0 z-30 transition-[background-color,box-shadow,border-color] duration-300 ${scrolled ? 'glass border-x-0 border-t-0' : 'border-b border-transparent'}`}>
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2.5">
          <Link to="/" className="flex shrink-0 items-center gap-2 font-bold" aria-label="Pratinidhi home">
            <span className="grid size-9 place-items-center rounded-2xl bg-gradient-to-br from-[#6a43c2] to-violet text-lg text-white shadow-[0_8px_18px_-8px_rgb(74_42_140/0.8)] hi">प्र</span>
            <span className="hidden sm:inline">Pratinidhi <span className="hi font-medium text-violet">प्रतिनिधि</span></span>
          </Link>
          <nav aria-label={t('Main', 'मुख्य')} className="nav-scroll -mx-1 flex min-w-0 flex-1 gap-1 overflow-x-auto px-1 py-1 lg:justify-center">
            {NAV.map((n) => (
              <Link key={n.to} to={n.to} className="nav-pill shrink-0" aria-current={n.match(pathname) ? 'page' : undefined}>
                <span aria-hidden className="text-xs opacity-70">{n.icon}</span>{t(n.en, n.hi)}
              </Link>
            ))}
          </nav>
          <div className="glass flex shrink-0 items-center gap-1 rounded-2xl p-1" role="group" aria-label={t('Language', 'भाषा')}>
            {(['en', 'hi'] as const).map((l) => (
              <button key={l} onClick={() => setLang(l)} aria-pressed={lang === l}
                className={`min-h-12 rounded-xl px-3 text-sm font-semibold transition-colors duration-200 ${lang === l ? 'bg-violet text-white shadow-[0_6px_14px_-8px_rgb(74_42_140/0.9)]' : 'text-[#4b4760] hover:bg-white'}`}>
                {l === 'en' ? 'English' : <span className="hi">हिन्दी</span>}
              </button>
            ))}
          </div>
        </div>
      </header>
      <div id="content" tabIndex={-1} className="outline-none">
      {hero ?? (
        <div className="mx-auto max-w-6xl px-4 pt-6 pb-2">
          <h1 className={`rise text-3xl font-bold tracking-tight md:text-4xl ${tone === 'ink' ? 'text-ink' : 'gradient-text'}`}>{title}</h1>
          {subtitle && <p className="rise mt-1 max-w-3xl text-lg text-[#4b4760]" style={{ animationDelay: '80ms' }}>{subtitle}</p>}
        </div>
      )}
      <OfflineBanner />
      <main id="main" className="page-enter mx-auto max-w-6xl px-4 py-6">{children}</main>
      </div>
      <footer className="mx-auto max-w-6xl px-4 pb-10 text-sm text-[#6b6780]">
        <div className="glass flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl px-4 py-3">
          <span className="chip bg-haldi-soft text-ink">{t('Demo build', 'डेमो संस्करण')}</span>
          <span>{t('UIDAI and NHA issuers here are simulated; residents, hospital and bank are fictional. Not affiliated with UIDAI or NHA.',
            'यहाँ UIDAI और NHA जारीकर्ता सिम्युलेटेड हैं; निवासी, अस्पताल और बैंक काल्पनिक हैं। UIDAI या NHA से संबद्ध नहीं।')}</span>
        </div>
      </footer>
    </div>
  );
}

/** Says plainly what still works with no signal: everything held on the phone, and QR-to-QR sharing. */
function OfflineBanner() {
  const { t } = useLang();
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const f = () => setOnline(navigator.onLine);
    addEventListener('online', f); addEventListener('offline', f);
    return () => { removeEventListener('online', f); removeEventListener('offline', f); };
  }, []);
  if (online) return null;
  return (
    <div role="status" data-testid="offline-banner" className="mx-auto mt-3 max-w-6xl px-4">
      <p className="fade-in rounded-2xl border border-haldi/40 bg-haldi-soft px-4 py-2 text-sm font-semibold text-[#5c4300]">
        {t('No signal. Your cards and QR sharing still work; anything that needs the internet works again when signal returns.',
          'सिग्नल नहीं है। आपके कार्ड और QR से साझा करना काम करते हैं; इंटरनेट वाले काम सिग्नल लौटने पर फिर चलेंगे।')}
      </p>
    </div>
  );
}

export function Hash({ v, n = 10 }: { v: string; n?: number }) {
  return <code className="font-mono text-xs text-[#6b6780]" title={v}>{v.slice(0, n)}…</code>;
}
