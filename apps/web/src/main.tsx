import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import './styles.css';
import { LangProvider } from './lib/i18n';
import { HomePage } from './pages/Home';
import { WalletPage } from './pages/Wallet';
import { AgentPage } from './pages/Agent';
import { OvsePage } from './pages/Ovse';
import { RakshaPage } from './pages/Raksha';
import { ShopPage } from './pages/Shop';
import { AttacksPage } from './pages/Attacks';
import { ServicesPage } from './pages/Services';
import { ActivityPage } from './pages/Activity';
import { LivePage } from './pages/Live';

// Offline shell (production builds only): wallets and the shop reader open with no signal after one visit.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('[pratinidhi] offline mode unavailable', e)));
}

// Automated browsers (the e2e suite's documentation screenshots) take full-page captures: there a sticky header and a
// viewport-sized backdrop would be drawn mid-page. Real browsers never set navigator.webdriver, so users are unaffected.
if (navigator.webdriver) document.documentElement.dataset.capture = '';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LangProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/services" element={<ServicesPage />} />
          <Route path="/activity" element={<ActivityPage />} />
          <Route path="/live" element={<LivePage />} />
          <Route path="/wallet/:profile" element={<WalletPage />} />
          <Route path="/agent" element={<AgentPage />} />
          <Route path="/ovse" element={<OvsePage />} />
          <Route path="/raksha" element={<RakshaPage />} />
          <Route path="/shop" element={<ShopPage />} />
          <Route path="/attacks" element={<AttacksPage />} />
        </Routes>
      </BrowserRouter>
    </LangProvider>
  </StrictMode>,
);
