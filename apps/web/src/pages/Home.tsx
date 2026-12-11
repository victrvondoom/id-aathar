import { Link, useNavigate } from 'react-router-dom';
import { Shell } from '../ui/Shell';
import { useLang } from '../lib/i18n';
import { api } from '../lib/api';

export function HomePage() {
  const { t } = useLang();
  const nav = useNavigate();
  const scam = async () => {
    const s = await api('/api/scam/request', {});
    nav(`/wallet/kamla?request_uri=${encodeURIComponent(s.request_uri)}`);
  };
  const steps: Array<[string, string, string, string]> = [
    ['/wallet/kamla', 'Kamla Devi, 76, Jhunjhunu', 'Downloads her Aadhaar VC, gets her Ayushman Vay Vandana card by proving "above 75" — not her birth date.', 'कमला देवी, 76, झुंझुनू — आधार VC लेती हैं; जन्मतिथि बताए बिना "75+" साबित करके आयुष्मान वय वंदना कार्ड पाती हैं।'],
    ['/wallet/ravi', 'Ravi, her son in Bengaluru', 'Receives a permission letter: eye care only, PM-JAY hospitals in Rajasthan, 3 uses, 30 days. Hands a narrower one to an AI agent.', 'बेंगलुरु में बेटा रवि — अनुमति पत्र पाते हैं: केवल आँखों का इलाज, राजस्थान के PM-JAY अस्पताल, 3 बार, 30 दिन। AI एजेंट को और सीमित पत्र देते हैं।'],
    ['/agent', 'Sahayak AI', 'Books the cataract appointment, presenting only name + "above 75" + Ayushman ID. Cannot do anything else.', 'सहायक AI — केवल नाम + "75+" + आयुष्मान आईडी दिखाकर मोतियाबिंद अपॉइंटमेंट बुक करता है। और कुछ नहीं कर सकता।'],
    ['/ovse', 'Drishti Eye Hospital', 'Sees the whole chain of trust: UIDAI → Kamla → Ravi → Sahayak. Kamla gets a signed receipt and can revoke everything with one tap.', 'दृष्टि नेत्र अस्पताल — पूरी विश्वास-श्रृंखला देखता है। कमला को हस्ताक्षरित रसीद मिलती है और एक टैप में सब रद्द कर सकती हैं।'],
  ];
  return (
    <Shell title={t('Consent you can hand over — and take back.', 'सहमति जो आप सौंप सकें — और वापस ले सकें।')}
      subtitle={t('Pratinidhi turns the Aadhaar Verifiable Credential into scoped, time-boxed, revocable permission letters for family members and AI agents.', 'प्रतिनिधि आधार वेरिफ़िएबल क्रेडेंशियल को परिवार और AI एजेंटों के लिए सीमित, समयबद्ध, रद्द करने योग्य अनुमति पत्रों में बदलता है।')}>
      <section className="card mb-5 border-violet bg-violet-soft">
        <p className="label text-violet">Seva · {t('service navigator', 'सेवा मार्गदर्शक')}</p>
        <h2 className="mt-1 text-xl font-bold">{t('Start with the task you need help with', 'उस काम से शुरू करें जिसमें मदद चाहिए')}</h2>
        <p className="mt-2 text-[#4b4760]">{t('Choose an appointment, bank passbook, pension certificate or ration collection. See the minimum fields, missing cards and identity checks before reviewing consent in your wallet. Planning stays on your device.', 'अपॉइंटमेंट, बैंक पासबुक, पेंशन प्रमाण पत्र या राशन चुनें। वॉलेट में सहमति देने से पहले न्यूनतम फ़ील्ड, आवश्यक कार्ड और पहचान जाँच देखें। योजना इसी उपकरण पर बनती है।')}</p>
        <Link to="/services" className="btn-primary mt-3">{t('Find a service', 'सेवा खोजें')}</Link>
        <Link to="/activity" className="btn-ghost mt-3 ml-2">{t('My services', 'मेरी सेवाएँ')}</Link>
        <p className="mt-2 text-sm text-[#6b6780]">{t('Return to requests saved on this device, check their progress and keep each attempt separate.', 'इस उपकरण पर सहेजे गए अनुरोधों पर लौटें, उनकी प्रगति देखें और हर प्रयास अलग रखें।')}</p>
      </section>
      <section className="grid gap-4 md:grid-cols-2">
        {steps.map(([to, who, en, hi], i) => (
          <Link key={to} to={to} className="card block transition hover:border-violet hover:shadow-md">
            <span className="chip bg-violet-soft text-violet">{t('Step', 'चरण')} {i + 1}</span>
            <h2 className="mt-2 text-xl font-bold">{t(who, hi.split(' — ')[0]!)}</h2>
            <p className="mt-1 text-[#4b4760]">{t(en, hi.split(' — ')[1] ?? hi)}</p>
          </Link>
        ))}
      </section>
      <section className="card mt-5 border-sindoor">
        <h2 className="text-xl font-bold text-sindoor">{t('Kavach: the fraud guard', 'कवच: धोखाधड़ी से रक्षा')}</h2>
        <p className="mt-1 text-[#4b4760]">{t('A fake "Aadhaar KYC Update Kendra" threatens suspension and asks for everything. See what Kamla’s wallet does — in Hindi, out loud.', 'एक नकली "आधार KYC अपडेट केंद्र" निलंबन की धमकी देकर सब कुछ माँगता है। देखें कमला का वॉलेट क्या करता है — हिंदी में, बोलकर।')}</p>
        <button className="btn-danger mt-3" onClick={scam}>{t('Simulate scam request', 'धोखाधड़ी अनुरोध आज़माएँ')}</button>
      </section>
      <section className="card mt-5 border-violet">
        <h2 className="text-xl font-bold text-violet">{t('Raksha: protections for the most vulnerable', 'रक्षा: सबसे कमज़ोर लोगों की सुरक्षा')}</h2>
        <ul className="mt-2 grid gap-2 md:grid-cols-2">
          {([
            ['Family co-sign (Safe multisig)', 'A ₹80,000 withdrawal needs Ravi and Meena, so one relative can\'t drain Amma\'s account.', 'परिवार की सह-स्वीकृति', '₹80,000 निकासी के लिए रवि और मीना दोनों चाहिए।'],
            ['Proof of life (nominee ≠ stand-in)', 'Ravi files the pension life certificate, but only Amma\'s own key can sign "I am alive".', 'जीवन प्रमाण', 'रवि जमा करते हैं, पर "मैं जीवित हूँ" केवल अम्मा की कुंजी से।'],
            ["Incapacity switch (dead-man's switch)", 'A sleeping mandate that wakes only on a medical board certificate (MHCA 2017) or 30 days of silence.', 'अक्षमता स्विच', 'मेडिकल बोर्ड प्रमाण या 30 दिन की चुप्पी पर ही सक्रिय।'],
            ['Unlinkable copies (stealth addresses)', 'Each office sees a different copy of her card, so the hospital and ration shop can\'t correlate her.', 'अलग-अलग प्रतियाँ', 'हर कार्यालय को कार्ड की अलग प्रति — आपस में मिलान नहीं।'],
          ] as const).map(([a, b, c, d]) => <li key={a} className="rounded-xl bg-violet-soft p-3"><b>{t(a, c)}</b><span className="block text-sm">{t(b, d)}</span></li>)}
        </ul>
        <Link to="/raksha" className="btn-primary mt-3">{t('Open the Raksha desk', 'रक्षा डेस्क खोलें')}</Link>
        <Link to="/wallet/meena" className="btn-ghost mt-3 ml-2">{t("Meena's wallet (daughter, Pune)", 'मीना का वॉलेट (बेटी, पुणे)')}</Link>
      </section>
      <section className="card mt-5 border-ink">
        <h2 className="text-xl font-bold">{t('Stolen phone, no signal', 'फ़ोन चोरी, नेटवर्क नहीं')}</h2>
        <p className="mt-1 text-[#4b4760]">{t("Kamla's phone is stolen. Ravi and Meena together move her Aadhaar to a new phone (social recovery); UIDAI flips one bit in its signed status list; the ration shop, offline in a 2G village, refuses the thief and serves Kamla, verifying QR-to-QR with no network.", 'कमला का फ़ोन चोरी हो गया। रवि और मीना मिलकर उनका आधार नए फ़ोन पर ले जाते हैं; UIDAI अपनी हस्ताक्षरित सूची में एक बिट बदलता है; 2G गाँव की ऑफ़लाइन राशन दुकान चोर को मना करती है और कमला को राशन देती है — QR से QR, बिना नेटवर्क।')}</p>
        <a href="/shop" className="btn-primary mt-3">{t('Open the offline ration shop', 'ऑफ़लाइन राशन दुकान खोलें')}</a>
        <a href="/attacks" className="btn-danger mt-3 ml-2">{t('Attack console: try to break it', 'हमला कंसोल: तोड़कर देखें')}</a>
      </section>
      <section className="mt-5 grid gap-3 text-sm md:grid-cols-3">
        {[
          ['SD-JWT VC · OID4VCI · OID4VP + DCQL', 'Open standards, Aadhaar claim names'],
          ['ERC-7710 / UCAN-style attenuation', 'Redelegation can only narrow, never widen'],
          ['RFC 6962 log · DPDP consent receipts', 'Every grant, use and revoke is auditable'],
        ].map(([a, b]) => <div key={a} className="card"><p className="font-semibold">{a}</p><p className="text-[#6b6780]">{b}</p></div>)}
      </section>
    </Shell>
  );
}
