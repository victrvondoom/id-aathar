import { createContext, useContext, useState, type ReactNode } from 'react';
import type { Lang } from '@pratinidhi/core';

const Ctx = createContext<{ lang: Lang; setLang: (l: Lang) => void }>({ lang: 'en', setLang: () => {} });
export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, set] = useState<Lang>((localStorage.getItem('lang') as Lang) ?? 'en');
  const setLang = (l: Lang) => { localStorage.setItem('lang', l); document.documentElement.lang = l; set(l); };
  return <Ctx.Provider value={{ lang, setLang }}>{children}</Ctx.Provider>;
}
export function useLang() {
  const { lang, setLang } = useContext(Ctx);
  const t = (en: string, hi: string) => (lang === 'hi' ? hi : en);
  return { lang, setLang, t };
}
export function speak(text: string, lang: Lang) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang === 'hi' ? 'hi-IN' : 'en-IN';
  u.rate = 0.9;
  speechSynthesis.speak(u);
}
