import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import * as C from '@pratinidhi/core';
import { Shell } from '../ui/Shell';
import { useLang } from '../lib/i18n';
import { api } from '../lib/api';
import { loadWallet, type Wallet } from '../lib/store';

const ID = 'ovse:fps-jhunjhunu-112';
const K = { bundle: 'shop:bundle', cert: 'shop:cert', nonces: 'shop:nonces', log: 'shop:log' };
const jget = <T,>(k: string, d: T): T => JSON.parse(localStorage.getItem(k) ?? 'null') ?? d;

/** Camera QR scanner (jsQR). Falls back to the paste box when there is no camera. */
export function Scan({ onText }: { onText: (s: string) => void }) {
  const { t } = useLang();
  const v = useRef<HTMLVideoElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!on) return;
    let stream: MediaStream | null = null, raf = 0;
    const c = document.createElement('canvas');
    navigator.mediaDevices?.getUserMedia({ video: { facingMode: 'environment' } }).then((s) => {
      stream = s; v.current!.srcObject = s; v.current!.play();
      const loop = () => {
        const el = v.current;
        if (el && el.videoWidth) {
          c.width = el.videoWidth; c.height = el.videoHeight;
          const ctx = c.getContext('2d')!; ctx.drawImage(el, 0, 0);
          const r = jsQR(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
          if (r?.data) { onText(r.data); setOn(false); return; }
        }
        raf = requestAnimationFrame(loop);
      };
      loop();
    }).catch(() => setOn(false));
    return () => { cancelAnimationFrame(raf); stream?.getTracks().forEach((x) => x.stop()); };
  }, [on]); // eslint-disable-line react-hooks/exhaustive-deps
  return on ? <video ref={v} className="w-full rounded-xl" muted playsInline /> : <button type="button" className="btn-ghost" onClick={() => setOn(true)}>📷 {t('Scan QR', 'QR स्कैन करें')}</button>;
}

export function ShopPage() {
  const { t, lang } = useLang();
  const [dev, setDev] = useState<Wallet | null>(null);
  const [bundle, setBundle] = useState<C.TrustBundle | null>(() => jget(K.bundle, null));
  const [online, setOnline] = useState(navigator.onLine);
  const [req, setReq] = useState<{ request: C.RequestObject; code: string; img: string } | null>(null);
  const [resp, setResp] = useState('');
  const [result, setResult] = useState<C.VerificationResult | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { loadWallet('device:fps-112', 'FPS 112 shop device').then(setDev); }, []);
  useEffect(() => {
    const f = () => setOnline(navigator.onLine);
    addEventListener('online', f); addEventListener('offline', f);
    return () => { removeEventListener('online', f); removeEventListener('offline', f); };
  }, []);
  const guard = async (f: () => Promise<void>) => { setErr(''); try { await f(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } };

  // Online: the shop's OVSE certifies this device's key, and the device caches registry + revocation list.
  const sync = () => guard(async () => {
    const auth = await C.createDidAuth({ key: dev!.key.privateKey, jwk: dev!.key.publicJwk, aud: `pratinidhi:reader:${ID}`, now: new Date() });
    const { cert } = await api(`/api/ovse/${ID}/reader-cert`, { auth });
    const registry = await api<C.RegistrySnapshot>('/api/registry');
    const r = await fetch('/api/issuers/status', { cache: 'no-store' });
    if (!r.ok) throw new Error('Could not download the revocation list');
    const b: C.TrustBundle = { syncedAt: new Date().toISOString(), registry, statusLists: [{ iss: C.SIM_ISSUERS.UIDAI, uri: `${location.origin}/api/issuers/status`, jwt: await r.text() }] };
    localStorage.setItem(K.cert, JSON.stringify(cert)); localStorage.setItem(K.bundle, JSON.stringify(b)); setBundle(b);
  });
  const listExp = bundle ? C.peekJwt<{ exp: number }>(bundle.statusLists[0]!.jwt, 'status').payload.exp * 1000 : 0;
  const me = bundle?.registry.ovses.find((o) => o.id === ID);

  const newCustomer = () => guard(async () => {
    const { jwt, request } = await C.createOfflineRequest({
      deviceKey: dev!.key.privateKey, readerCert: jget<string>(K.cert, ''), clientId: ID, clientName: me!.name, category: me!.categories, state: me!.state, now: new Date(),
      dcql: { credentials: [C.claimsQuery('aadhaar', C.VCT.AADHAAR, [['ResidentName', 'MaskedUID']])] },
      purpose: { code: 'pds.ration_collection', text_en: 'December ration: 35 kg rice/wheat (AAY)', text_hi: 'दिसंबर का राशन: 35 किलो चावल/गेहूँ (AAY)' },
    });
    const code = await C.packQr('PVR1', { jwt });
    setReq({ request, code, img: await QRCode.toDataURL(code, { errorCorrectionLevel: 'L', margin: 1 }) }); setResp(''); setResult(null);
  });
  const check = () => guard(async () => {
    const vp = await C.unpackQr<C.VpToken>('PVP1', resp);
    const used = new Set(jget<string[]>(K.nonces, []));
    const r = await C.verifyOffline({ vp, request: req!.request, verifier: { id: ID, categories: me!.categories, state: me!.state }, bundle: bundle!, now: new Date(), usedNonces: used });
    localStorage.setItem(K.nonces, JSON.stringify([...used].slice(-500)));
    setResult(r);
  });

  return (
    <Shell title={t('Fair Price Shop 112 — offline counter', 'उचित मूल्य दुकान 112 — ऑफ़लाइन काउंटर')} subtitle={t('Verifies Aadhaar VCs with no network: QR in, QR out (demo).', 'बिना नेटवर्क आधार VC जाँच: QR अंदर, QR बाहर (डेमो)।')} tone="ink">
      <div className="grid gap-5 md:grid-cols-2">
        <section className="card">
          <p data-testid="net" className={`chip ${online ? 'bg-teal-soft text-teal' : 'bg-sindoor-soft text-sindoor'}`}>{online ? t('● Online', '● ऑनलाइन') : t('📵 Offline', '📵 ऑफ़लाइन')}</p>
          <h2 className="mt-2 text-lg font-bold">{t('Morning sync', 'सुबह का सिंक')}</h2>
          {bundle ? (
            <p data-testid="sync-info" className="text-[#4b4760]">{t('Synced', 'सिंक')}: {new Date(bundle.syncedAt).toLocaleTimeString()} · {t('revocation list valid until', 'रद्द-सूची मान्य')} {new Date(listExp).toLocaleString(lang === 'hi' ? 'hi-IN' : 'en-IN')}</p>
          ) : <p className="text-haldi">{t('Never synced. Sync once with network.', 'कभी सिंक नहीं हुआ। एक बार नेटवर्क पर सिंक करें।')}</p>}
          <button className="btn-ghost mt-2 w-full" disabled={!online || !dev} onClick={sync}>{t('Sync now (certificate + revocation list)', 'अभी सिंक करें (प्रमाणपत्र + रद्द-सूची)')}</button>
          <p className="mt-2 text-xs text-[#6b6780]">{t('Revocation is checked from a signed IETF Token Status List: one bit per credential, so UIDAI never learns who came to the shop. When the list expires the counter refuses everyone until it syncs (fail closed).', 'रद्द होने की जाँच हस्ताक्षरित IETF टोकन स्टेटस सूची से: हर क्रेडेंशियल का एक बिट, ताकि UIDAI को पता न चले कौन दुकान आया। सूची की अवधि ख़त्म होने पर सिंक तक कोई स्वीकार नहीं (fail closed)।')}</p>
        </section>
        <section className="card">
          <h2 className="text-lg font-bold">{t('Next customer', 'अगला ग्राहक')}</h2>
          <button className="btn-primary mt-2 w-full" disabled={!bundle || !dev} onClick={newCustomer}>{t('Show request QR', 'अनुरोध QR दिखाएँ')}</button>
          {req && <>
            <img src={req.img} alt={t('Request QR code', 'अनुरोध QR कोड')} className="mx-auto my-2 w-56" />
            <textarea readOnly data-testid="shop-request" value={req.code} className="h-16 w-full rounded-xl border border-line p-2 font-mono text-xs" />
            <label className="mt-3 block font-semibold" htmlFor="resp">{t("Customer's answer QR", 'ग्राहक का उत्तर QR')}</label>
            <textarea id="resp" data-testid="shop-response-input" value={resp} onChange={(e) => setResp(e.target.value)} className="h-16 w-full rounded-xl border border-line p-2 font-mono text-xs" />
            <div className="mt-2 flex gap-2"><Scan onText={setResp} /><button className="btn-primary flex-1" disabled={!resp} onClick={check}>{t('Verify', 'जाँचें')}</button></div>
          </>}
        </section>
      </div>
      {err && <p role="alert" className="card mt-4 border-sindoor bg-sindoor-soft text-sindoor">{err}</p>}
      {result && (
        <section data-testid="shop-result" className={`card mt-4 ${result.ok ? 'border-teal bg-teal-soft' : 'border-sindoor bg-sindoor-soft'}`}>
          <h2 className="text-2xl font-bold">{result.ok ? t('✓ Give ration', '✓ राशन दें') : t('✕ Do not give ration', '✕ राशन न दें')}</h2>
          {result.ok && <p className="text-lg">{String(result.credentials[0]?.disclosed.ResidentName)} · {String(result.credentials[0]?.disclosed.MaskedUID)}</p>}
          {!result.ok && <p className="text-lg">{result.error?.code === 'vp.credential_inactive' ? t('This Aadhaar copy was cancelled (lost/stolen phone or deceased). Ask for the new phone.', 'यह आधार प्रति रद्द है (खोया/चोरी फ़ोन या मृत्यु)। नया फ़ोन माँगें।') : result.error?.message}</p>}
          <ul className="mt-2 text-sm">{result.checks.map((c, i) => <li key={i}>{c.ok ? '✓' : '✕'} {c.detail ?? c.id}</li>)}</ul>
          <p className="mt-1 text-xs text-[#6b6780]">{t('Verified on this device with no network call.', 'इसी उपकरण पर, बिना नेटवर्क के जाँचा गया।')} <code>{result.error?.code}</code></p>
        </section>
      )}
    </Shell>
  );
}
