/**
 * Attack console: twenty-one real attacks against the protocol, each run with real keys and real signatures in a
 * self-contained world (simulated UIDAI, verifiers, family). Every attack also runs its honest twin first,
 * so a "blocked" result proves the check discriminates instead of rejecting everything. The same suite runs
 * in the unit tests and live in the browser at /attacks.
 */
import { b64u, epochSeconds, utf8 } from './encoding';
import { ProtocolError } from './errors';
import { peekJwt, signJwt } from './jwt';
import { assessRequest, explainFinding, type KavachAssessment } from './kavach';
import { didFromJwk, generateSigningKey, thumbprint, type SigningKey } from './keys';
import { issueMandate, MANDATE_TYP, type MandateCaveats, type MandateDelegate, type MandatePayload, type MandateScope } from './mandate';
import { leafHash, MerkleLog, verifyConsistency } from './merkle';
import { buildVpToken, claimsQuery, createRequestObject, inspectRequestObject, REQUEST_TYP, type RequestObject, type RequestPurpose } from './oid4vp';
import { createOfflineRequest, inspectOfflineRequest, issueReaderCert, verifyOffline, type TrustBundle } from './offline';
import { createApproval, createPresence } from './raksha';
import { createGuardianSet, createRecoveryApproval, verifyGuardianSet, verifyRecoveryApprovals } from './recovery';
import { createDisclosure, decodeDisclosure, issueSdJwt, splitSdJwt, joinSdJwt } from './sdjwt';
import { newStatusBits, setStatus, signStatusList, statusListChecker, verifyStatusList } from './statuslist';
import { verifyPresentation, type VerifyEnv } from './verify';
import { SIM_ISSUERS, VCT } from './catalog';
import { encodeSecureQr, generateSecureQrSigner, verifySecureQr } from './aadhaarqr';
import type { OvseRegistration, RegistrySnapshot } from './registry-types';

export interface AttackOutcome { id: string; blocked: boolean; controlOk: boolean; code: string; detail: string }
export interface Attack { id: string; title: [string, string]; how: [string, string]; expect: string; run: () => Promise<AttackOutcome> }

const DAY = 86400_000;
const LIST_URI = 'https://sim.pratinidhi.local/api/issuers/status';

async function makeWorld(now: Date) {
  const k = async () => { const x = await generateSigningKey(true); return { privateKey: x.privateKey, publicJwk: x.publicJwk, kid: x.kid } as SigningKey; };
  const [uidai, hospitalKey, shopKey, kamla, ravi, meena, thief, agent, rogueAgent] = await Promise.all([k(), k(), k(), k(), k(), k(), k(), k(), k()]);
  const bits = newStatusBits();
  const IDX = 9173;
  const aadhaar = (await issueSdJwt({
    key: uidai.privateKey, kid: uidai.kid, now, ttlSeconds: 365 * 86400,
    payload: { iss: SIM_ISSUERS.UIDAI, vct: VCT.AADHAAR, id: 'urn:uuid:attack-lab', cnf: { jwk: kamla.publicJwk }, status: { status_list: { idx: IDX, uri: LIST_URI } } },
    sdClaims: { ResidentName: 'Kamla Devi', MaskedUID: 'xxxx-xxxx-4821', AgeAbove75: true, Dob: '1950-03-14', District: 'Jhunjhunu' },
  })).token;
  const hospital = { id: 'ovse:drishti-eye-hospital', categories: ['hospital', 'hospital.pmjay'], state: 'RJ' };
  const shop = { id: 'ovse:fps-jhunjhunu-112', categories: ['fps'], state: 'RJ' };
  const HOSPITAL_ORIGIN = 'https://drishti.example';
  const hospitalReg: OvseRegistration = {
    id: hospital.id, name: 'Drishti Eye Hospital, Jhunjhunu (demo)', name_hi: 'दृष्टि नेत्र अस्पताल, झुंझुनू (डेमो)', categories: hospital.categories, state: 'RJ', district: 'Jhunjhunu',
    status: 'active', purposes: { 'healthcare.appointment': { [VCT.AADHAAR]: ['ResidentName', 'AgeAbove75'] } }, retention_days: 180, grievance: 'x', jwk: hospitalKey.publicJwk, response_origins: [HOSPITAL_ORIGIN],
  };
  const registry: RegistrySnapshot = {
    issuers: [{ id: SIM_ISSUERS.UIDAI, name: 'UIDAI (simulated)', vcts: [VCT.AADHAAR], jwks: [uidai.publicJwk], simulated: true }],
    ovses: [{ id: shop.id, name: 'Fair Price Shop 112 (demo)', name_hi: 'उचित मूल्य दुकान 112 (डेमो)', categories: shop.categories, state: 'RJ', district: 'Jhunjhunu', status: 'active', purposes: {}, retention_days: 30, grievance: 'x', jwk: shopKey.publicJwk }, hospitalReg],
    agents: [{ id: 'agent:sahayak', did: didFromJwk(agent.publicJwk), name: 'Sahayak AI', provider: 'Pratinidhi Labs (demo)', capabilities: ['healthcare.appointment'], status: 'active', human_in_loop: 'Principal notified on every use' }],
  };
  const mandateDb = new Map<string, { revoked: boolean; uses: number; maxUses: number }>();
  const listJwt = async (at: Date) => signStatusList({ key: uidai.privateKey, kid: uidai.kid, uri: LIST_URI, bits, now: at, ttlSeconds: DAY / 1000 });
  const env = async (at = now): Promise<VerifyEnv> => ({
    now: at,
    resolveIssuerJwk: async (iss) => { if (iss !== SIM_ISSUERS.UIDAI) throw new ProtocolError('vp.issuer_unknown'); return uidai.publicJwk; },
    issuerAccreditedFor: async (iss, vct) => iss === SIM_ISSUERS.UIDAI && vct === VCT.AADHAAR,
    credentialActive: statusListChecker([await verifyStatusList(await listJwt(at), uidai.publicJwk, LIST_URI, at)]),
    mandateState: async (jti) => { const m = mandateDb.get(jti); return m ? { registered: true, ...m } : { registered: false, revoked: false, uses: 0, maxUses: 0 }; },
    agentRegistration: async (did) => {
      const a = registry.agents.find((x) => x.did === did && x.status === 'active');
      return a ? { registered: true, name: a.name, provider: a.provider } : { registered: false };
    },
  });
  const requestJwt = async (purpose: Partial<RequestPurpose> = {}, claims = ['ResidentName', 'AgeAbove75'], responseUri = `${HOSPITAL_ORIGIN}/api/ovse/requests/r1/response`) => createRequestObject({
    key: hospitalKey.privateKey, clientId: hospital.id, clientName: 'Drishti Eye Hospital (demo)', category: hospital.categories, state: 'RJ', responseUri,
    dcql: { credentials: [claimsQuery('aadhaar', VCT.AADHAAR, [claims])] }, purpose: { code: 'healthcare.appointment', text_en: 'Eye check', text_hi: 'नेत्र जाँच', ...purpose }, now,
  });
  const request = async (purpose: Partial<RequestPurpose> = {}, claims = ['ResidentName', 'AgeAbove75']) => (await requestJwt(purpose, claims)).request;
  /** What Kamla's wallet does before sharing: check the signature against the registry, then run Kavach. */
  const kavach = async (jwt: string): Promise<KavachAssessment> => {
    const { request: req, trust } = await inspectRequestObject(jwt, async (id) => registry.ovses.find((o) => o.id === id)?.jwk ?? null, now);
    return assessRequest({ request: req, trust, registration: registry.ovses.find((o) => o.id === req.client_id) ?? null, held: [{ id: '0', vct: VCT.AADHAAR, sdJwt: aadhaar }], registry, now });
  };
  const present = (req: RequestObject, key: CryptoKey, extra: { chain?: string[]; approvals?: string[]; presence?: string; sdJwt?: string } = {}) =>
    buildVpToken({ request: req, key, now, chain: extra.chain, approvals: extra.approvals, presence: extra.presence, selections: [{ queryId: 'aadhaar', sdJwt: extra.sdJwt ?? aadhaar, claims: req.dcql_query.credentials[0]!.claims.map((c) => c.path[0]!) }] });
  const verify = async (vp: Awaited<ReturnType<typeof present>>, req: RequestObject) => verifyPresentation(vp, req, hospital, await env());
  const scope: MandateScope = { claims: { [VCT.AADHAAR]: ['ResidentName', 'AgeAbove75'] }, purposes: ['healthcare.appointment'], verifier_categories: ['hospital.pmjay'], states: ['RJ'] };
  const mandate = async (caveats: Partial<MandateCaveats> = {}, from = kamla, to = ravi, delegate: MandateDelegate = { kind: 'human', name: 'Ravi Kumar' }, parent?: MandatePayload) => {
    const m = await issueMandate({
      delegatorKey: from.privateKey, delegatorJwk: from.publicJwk, delegateJwk: to.publicJwk, delegate, scope, parent,
      caveats: { max_uses: 3, can_redelegate: false, max_depth: 1, allow_agents: false, ...caveats }, label: 'Amma', validFrom: now, validUntil: new Date(now.getTime() + 30 * DAY), statusBaseUri: 'https://x/s', now,
    });
    mandateDb.set(m.payload.jti, { revoked: false, uses: 0, maxUses: 3 });
    return m;
  };
  // Offline shop device with a reader certificate from the shop's registered key.
  const device = await k();
  const readerCert = await issueReaderCert({ ovseKey: shopKey.privateKey, ovseId: shop.id, deviceJwk: device.publicJwk, now });
  const offlineRequest = async (deviceKey = device.privateKey, cert = readerCert) => createOfflineRequest({
    deviceKey, readerCert: cert, clientId: shop.id, clientName: 'Fair Price Shop 112 (demo)', category: shop.categories, state: 'RJ', now,
    dcql: { credentials: [claimsQuery('aadhaar', VCT.AADHAAR, [['ResidentName', 'MaskedUID']])] }, purpose: { code: 'pds.ration_collection', text_en: 'December ration', text_hi: 'दिसंबर का राशन' },
  });
  const bundle = async (at = now): Promise<TrustBundle> => ({ syncedAt: at.toISOString(), registry, statusLists: [{ iss: SIM_ISSUERS.UIDAI, uri: LIST_URI, jwt: await listJwt(at) }] });
  return { uidai, kamla, ravi, meena, thief, agent, rogueAgent, aadhaar, bits, IDX, registry, request, requestJwt, present, verify, mandate, mandateDb, device, offlineRequest, bundle, shop, shopKey, hospitalKey, kavach, HOSPITAL_ORIGIN };
}

const outcome = (id: string, control: { ok: boolean }, attack: { ok: boolean; error?: { code: string; message: string } }): AttackOutcome =>
  ({ id, controlOk: control.ok, blocked: !attack.ok, code: attack.error?.code ?? 'accepted', detail: attack.error?.message ?? 'The attack was accepted' });
/** Kavach attacks: blocked means the wallet refuses to share and names the expected danger. */
const shield = (id: string, code: string, control: KavachAssessment, attack: KavachAssessment): AttackOutcome => {
  const hit = attack.findings.find((f) => f.code === code && f.severity === 'danger');
  return { id, controlOk: control.canShare, blocked: !attack.canShare && !!hit, code: hit ? code : attack.canShare ? 'accepted' : attack.findings[0]?.code ?? 'blocked', detail: hit ? explainFinding(hit, 'en') : 'Kavach did not name this danger' };
};
const caught = async (id: string, controlOk: boolean, f: () => Promise<unknown>): Promise<AttackOutcome> => {
  try { await f(); return { id, controlOk, blocked: false, code: 'accepted', detail: 'The attack was accepted' }; } catch (e) {
    return { id, controlOk, blocked: true, code: (e as { code?: string }).code ?? 'error', detail: (e as Error).message };
  }
};

export function attackSuite(now = new Date()): Attack[] {
  let w: Promise<Awaited<ReturnType<typeof makeWorld>>> | null = null;
  const world = () => (w ??= makeWorld(now));
  return [
    {
      id: 'replay', expect: 'kb.nonce_mismatch',
      title: ['Replay a captured presentation', 'पकड़ी गई प्रस्तुति दोबारा चलाना'],
      how: ['Record Kamla\'s answer to one hospital request and submit it to the next one.', 'कमला का एक अनुरोध का जवाब रिकॉर्ड करके अगले अनुरोध में भेजना।'],
      run: async () => {
        const x = await world(); const a = await x.request(); const b = await x.request();
        const vp = await x.present(a, x.kamla.privateKey);
        return outcome('replay', await x.verify(vp, a), await x.verify(vp, b));
      },
    },
    {
      id: 'tamper', expect: 'sdjwt.disclosure_unreferenced',
      title: ['Edit a disclosed claim', 'खुलासा किया गया दावा बदलना'],
      how: ['Swap the name disclosure for one that says "Kamla Devi Sharma".', 'नाम के खुलासे को "कमला देवी शर्मा" से बदलना।'],
      run: async () => {
        const x = await world(); const r = await x.request();
        const vp = await x.present(r, x.kamla.privateKey);
        const parts = splitSdJwt(vp.aadhaar![0]!);
        const fake = await createDisclosure('ResidentName', 'Kamla Devi Sharma');
        const names = await Promise.all(parts.disclosures.map(async (d) => (await decodeDisclosure(d)).name));
        const forged = joinSdJwt(parts.jwt, parts.disclosures.map((d, i) => (names[i] === 'ResidentName' ? fake.encoded : d)), parts.kbJwt ?? undefined);
        return outcome('tamper', await x.verify(vp, r), await x.verify({ aadhaar: [forged] }, r));
      },
    },
    {
      id: 'stolen_vc', expect: 'kb.signature_invalid',
      title: ['Use a copied credential without the phone', 'फ़ोन के बिना कॉपी किया क्रेडेंशियल इस्तेमाल करना'],
      how: ['A fraudster copies Kamla\'s credential file and signs with their own key.', 'ठग कमला की क्रेडेंशियल फ़ाइल कॉपी करके अपनी कुंजी से हस्ताक्षर करता है।'],
      run: async () => {
        const x = await world(); const r = await x.request();
        return outcome('stolen_vc', await x.verify(await x.present(r, x.kamla.privateKey), r), await x.verify(await x.present(r, x.thief.privateKey), r));
      },
    },
    {
      id: 'forged_letter', expect: 'chain.root_not_principal',
      title: ['Forge a permission letter', 'नकली अनुमति पत्र बनाना'],
      how: ['Ravi writes himself a letter "from Kamla", signed with his own key.', 'रवि अपनी कुंजी से "कमला की ओर से" खुद को पत्र लिखता है।'],
      run: async () => {
        const x = await world(); const r = await x.request();
        const real = await x.mandate(); const fake = await x.mandate({}, x.ravi);
        return outcome('forged_letter', await x.verify(await x.present(r, x.ravi.privateKey, { chain: [real.jwt] }), r), await x.verify(await x.present(r, x.ravi.privateKey, { chain: [fake.jwt] }), r));
      },
    },
    {
      id: 'forged_cosign', expect: 'cosign.insufficient',
      title: ['Fake the family co-sign', 'परिवार की सह-स्वीकृति नकली बनाना'],
      how: ['For a 2-of-3 letter, Ravi brings his own approval twice and one from a stranger.', '2-में-से-3 पत्र के लिए रवि अपनी स्वीकृति दो बार और एक अजनबी की लाता है।'],
      run: async () => {
        const x = await world(); const r = await x.request();
        const m = await x.mandate({ cosign: { threshold: 2, signers: [didFromJwk(x.ravi.publicJwk), didFromJwk(x.meena.publicJwk), didFromJwk(x.kamla.publicJwk)] } });
        const ap = (s: SigningKey) => createApproval({ key: s.privateKey, jwk: s.publicJwk, mandate: m.payload.jti, clientId: r.client_id, nonce: r.nonce, purpose: r.purpose.code, now });
        const self = await ap(x.ravi);
        return outcome('forged_cosign',
          await x.verify(await x.present(r, x.ravi.privateKey, { chain: [m.jwt], approvals: [await ap(x.meena)] }), r),
          await x.verify(await x.present(r, x.ravi.privateKey, { chain: [m.jwt], approvals: [self, self, await ap(x.thief)] }), r));
      },
    },
    {
      id: 'fake_life', expect: 'presence.signature_invalid',
      title: ['Fake a life certificate', 'नकली जीवन प्रमाण'],
      how: ['The nominee signs "Kamla is alive" with his own key to keep the pension flowing.', 'पेंशन चालू रखने के लिए नॉमिनी अपनी कुंजी से "कमला जीवित हैं" लिखता है।'],
      run: async () => {
        const x = await world(); const r = await x.request({ presence_required: true });
        const m = await x.mandate();
        const p = (s: SigningKey) => createPresence({ key: s.privateKey, clientId: r.client_id, nonce: r.nonce, now });
        return outcome('fake_life',
          await x.verify(await x.present(r, x.ravi.privateKey, { chain: [m.jwt], presence: await p(x.kamla) }), r),
          await x.verify(await x.present(r, x.ravi.privateKey, { chain: [m.jwt], presence: await p(x.ravi) }), r));
      },
    },
    {
      id: 'stolen_phone_offline', expect: 'vp.credential_inactive',
      title: ['Stolen phone at an offline ration shop', 'ऑफ़लाइन राशन दुकान पर चोरी का फ़ोन'],
      how: ['After family recovery revoked the old copy, the thief shows it to a shop with no signal that synced this morning.', 'परिवार ने पुरानी कॉपी रद्द की; चोर उसे बिना नेटवर्क वाली दुकान पर दिखाता है जिसने सुबह सिंक किया था।'],
      run: async () => {
        const x = await world();
        const reqA = (await x.offlineRequest()).request; const reqB = (await x.offlineRequest()).request;
        const control = await verifyOffline({ vp: await x.present(reqA, x.kamla.privateKey), request: reqA, verifier: x.shop, bundle: await x.bundle(), now, usedNonces: new Set() });
        setStatus(x.bits, x.IDX, 1);
        try {
          return outcome('stolen_phone_offline', control, await verifyOffline({ vp: await x.present(reqB, x.kamla.privateKey), request: reqB, verifier: x.shop, bundle: await x.bundle(), now, usedNonces: new Set() }));
        } finally { setStatus(x.bits, x.IDX, 0); }
      },
    },
    {
      id: 'stale_list', expect: 'status.list_stale',
      title: ['Exploit an old revocation list', 'पुरानी रद्द-सूची का फ़ायदा उठाना'],
      how: ['Keep the shop offline for 3 days so it never learns about the revocation.', 'दुकान को 3 दिन ऑफ़लाइन रखना ताकि उसे रद्द होने का पता न चले।'],
      run: async () => {
        const x = await world(); const later = new Date(now.getTime() + 3 * DAY);
        const reqA = (await x.offlineRequest()).request;
        const control = await verifyOffline({ vp: await x.present(reqA, x.kamla.privateKey), request: reqA, verifier: x.shop, bundle: await x.bundle(), now, usedNonces: new Set() });
        const req = { ...(await x.offlineRequest()).request, exp: epochSeconds(later) + 60 };
        return outcome('stale_list', control, await verifyOffline({ vp: await x.present(req, x.kamla.privateKey), request: req, verifier: x.shop, bundle: await x.bundle(), now: later, usedNonces: new Set() }));
      },
    },
    {
      id: 'fake_shop', expect: 'offline.reader_cert.signature_invalid',
      title: ['Pose as the ration shop', 'राशन दुकान बनकर ठगना'],
      how: ['A fraudster\'s phone shows a QR claiming to be Fair Price Shop 112.', 'ठग का फ़ोन "उचित मूल्य दुकान 112" होने का QR दिखाता है।'],
      run: async () => {
        const x = await world();
        const good = await x.offlineRequest();
        const control = await inspectOfflineRequest(good.jwt, x.registry, now).then(() => ({ ok: true }), () => ({ ok: false }));
        const selfCert = await issueReaderCert({ ovseKey: x.thief.privateKey, ovseId: x.shop.id, deviceJwk: x.thief.publicJwk, now });
        const bad = await x.offlineRequest(x.thief.privateKey, selfCert);
        return caught('fake_shop', control.ok, () => inspectOfflineRequest(bad.jwt, x.registry, now));
      },
    },
    {
      id: 'thief_recovery', expect: 'recovery.insufficient',
      title: ['Hijack recovery to the thief\'s phone', 'रिकवरी चोर के फ़ोन पर मोड़ना'],
      how: ['The thief starts a recovery to his key and gets one guardian to click Approve.', 'चोर अपनी कुंजी पर रिकवरी शुरू करता है और एक अभिभावक से मंज़ूरी ले लेता है।'],
      run: async () => {
        const x = await world();
        const set = await verifyGuardianSet(await createGuardianSet({ key: x.kamla.privateKey, jwk: x.kamla.publicJwk, guardians: [didFromJwk(x.ravi.publicJwk), didFromJwk(x.meena.publicJwk)], threshold: 2, now }), now);
        const newPhone = await generateSigningKey(); const tpNew = await thumbprint(newPhone.publicJwk); const tpThief = await thumbprint(x.thief.publicJwk);
        const ap = (g: SigningKey, rid: string, tp: string) => createRecoveryApproval({ key: g.privateKey, jwk: g.publicJwk, recoveryId: rid, newKeyThumbprint: tp, holder: set.iss, now });
        const control = await verifyRecoveryApprovals({ set, approvals: [await ap(x.ravi, 'r1', tpNew), await ap(x.meena, 'r1', tpNew)], recoveryId: 'r1', newKeyThumbprint: tpNew, now }).then(() => true, () => false);
        // Meena's approval is for Kamla's real recovery, not this one; the thief's own "guardian" signature does not count.
        const selfSigned = await signJwt({ iss: didFromJwk(x.thief.publicJwk), aud: 'recovery', sub: set.iss, rid: 'r2', new_key: tpThief }, { key: x.thief.privateKey, typ: REQUEST_TYP });
        return caught('thief_recovery', control, async () => verifyRecoveryApprovals({ set, approvals: [await ap(x.ravi, 'r2', tpThief), await ap(x.meena, 'r1', tpNew), selfSigned], recoveryId: 'r2', newKeyThumbprint: tpThief, now }));
      },
    },
    {
      id: 'forged_secure_qr', expect: 'secureqr.signature_invalid',
      title: ['Edited Aadhaar Secure QR', 'बदला हुआ आधार सिक्योर QR'],
      how: ['A fraudster re-prints a card QR with the birth year changed to 1945 (to pass a 75+ check) and signs it with his own key.', 'जालसाज़ कार्ड का QR जन्म वर्ष 1945 करके दोबारा छापता है और अपनी कुंजी से हस्ताक्षर करता है।'],
      run: async () => {
        const uidai = await generateSecureQrSigner(); const crook = await generateSecureQrSigner();
        const anchors = [{ name: 'UIDAI (test)', spki: uidai.spki, simulated: true }];
        const fields = { referenceid: '64022026120810150012', name: 'Meena Sharma', dob: '02-11-1979', gender: 'F', state: 'Maharashtra' };
        const control = await verifySecureQr(await encodeSecureQr({ privateKey: uidai.privateKey, fields }), anchors).then(() => true, () => false);
        const forged = await encodeSecureQr({ privateKey: crook.privateKey, fields: { ...fields, dob: '02-11-1945' } });
        return caught('forged_secure_qr', control, () => verifySecureQr(forged, anchors));
      },
    },
    {
      id: 'widening_redelegation', expect: 'chain.attenuation_violated',
      title: ['Widen a letter while passing it on', 'आगे देते समय अनुमति बढ़ा लेना'],
      how: ['Ravi may pass his eye-care letter to Meena, but he hand-signs hers to also reveal Kamla\'s full date of birth.', 'रवि अपना पत्र मीना को दे सकते हैं, पर वे उसमें कमला की पूरी जन्मतिथि भी जोड़कर खुद हस्ताक्षर करते हैं।'],
      run: async () => {
        const x = await world();
        const root = await x.mandate({ can_redelegate: true, max_depth: 2 });
        const child = await x.mandate({ max_depth: 2 }, x.ravi, x.meena, { kind: 'human', name: 'Meena' }, root.payload);
        const r0 = await x.request();
        const control = await x.verify(await x.present(r0, x.meena.privateKey, { chain: [root.jwt, child.jwt] }), r0);
        const wide = { ...child.payload, jti: `${child.payload.jti}-wide`, scope: { ...child.payload.scope, claims: { [VCT.AADHAAR]: ['ResidentName', 'AgeAbove75', 'Dob'] } } };
        x.mandateDb.set(wide.jti, { revoked: false, uses: 0, maxUses: 3 });
        const forged = await signJwt(wide as unknown as Record<string, unknown>, { key: x.ravi.privateKey, typ: MANDATE_TYP });
        const r = await x.request({}, ['ResidentName', 'Dob']);
        return outcome('widening_redelegation', control, await x.verify(await x.present(r, x.meena.privateKey, { chain: [root.jwt, forged] }), r));
      },
    },
    {
      id: 'revoked_letter', expect: 'status.revoked',
      title: ['Use a letter after it was revoked', 'रद्द होने के बाद पत्र इस्तेमाल करना'],
      how: ['Kamla revoked Ravi\'s letter after a family quarrel; he still holds the signed file and tries it.', 'झगड़े के बाद कमला ने रवि का पत्र रद्द किया; उनके पास हस्ताक्षरित फ़ाइल अब भी है।'],
      run: async () => {
        const x = await world(); const m = await x.mandate(); const r0 = await x.request();
        const control = await x.verify(await x.present(r0, x.ravi.privateKey, { chain: [m.jwt] }), r0);
        x.mandateDb.set(m.payload.jti, { ...x.mandateDb.get(m.payload.jti)!, revoked: true });
        const r = await x.request();
        return outcome('revoked_letter', control, await x.verify(await x.present(r, x.ravi.privateKey, { chain: [m.jwt] }), r));
      },
    },
    {
      id: 'overused_letter', expect: 'status.exhausted',
      title: ['Use a letter more times than allowed', 'तय सीमा से ज़्यादा बार पत्र चलाना'],
      how: ['The letter allows 3 uses. All 3 are spent; Ravi tries a fourth time at another hospital counter.', 'पत्र 3 बार के लिए है। तीनों हो चुके; रवि चौथी बार कोशिश करते हैं।'],
      run: async () => {
        const x = await world(); const m = await x.mandate(); const r0 = await x.request();
        const control = await x.verify(await x.present(r0, x.ravi.privateKey, { chain: [m.jwt] }), r0);
        x.mandateDb.set(m.payload.jti, { revoked: false, uses: 3, maxUses: 3 });
        const r = await x.request();
        return outcome('overused_letter', control, await x.verify(await x.present(r, x.ravi.privateKey, { chain: [m.jwt] }), r));
      },
    },
    {
      id: 'rogue_agent', expect: 'agent.unregistered',
      title: ['An unregistered AI agent acts for Kamla', 'अपंजीकृत AI एजेंट कमला की ओर से'],
      how: ['A letter that allows AI agents is handed to an unknown "assistant" app instead of the registered Sahayak.', 'AI एजेंट वाला पत्र पंजीकृत सहायक की जगह किसी अनजान "असिस्टेंट" ऐप को दिया जाता है।'],
      run: async () => {
        const x = await world(); const r = await x.request();
        const good = await x.mandate({ allow_agents: true }, x.kamla, x.agent, { kind: 'ai_agent', name: 'Sahayak AI', agent_id: 'agent:sahayak' });
        const bad = await x.mandate({ allow_agents: true }, x.kamla, x.rogueAgent, { kind: 'ai_agent', name: 'Sahayak AI', agent_id: 'agent:sahayak' });
        const r2 = await x.request();
        return outcome('rogue_agent', await x.verify(await x.present(r, x.agent.privateKey, { chain: [good.jwt] }), r), await x.verify(await x.present(r2, x.rogueAgent.privateKey, { chain: [bad.jwt] }), r2));
      },
    },
    {
      id: 'claim_smuggling', expect: 'vp.claims_unrequested',
      title: ['Push extra data on a verifier', 'सत्यापक पर बिना माँगा डेटा थोपना'],
      how: ['A tampered wallet app adds Kamla\'s full birth date to an answer that only asked "over 75?". The hospital must not take what it did not ask for.', 'एक बदला हुआ ऐप "75+?" के जवाब में पूरी जन्मतिथि जोड़ देता है। अस्पताल बिना माँगा डेटा नहीं लेता।'],
      run: async () => {
        const x = await world(); const r = await x.request();
        const extra = await buildVpToken({ request: r, key: x.kamla.privateKey, now, selections: [{ queryId: 'aadhaar', sdJwt: x.aadhaar, claims: ['ResidentName', 'AgeAbove75', 'Dob'] }] });
        return outcome('claim_smuggling', await x.verify(await x.present(r, x.kamla.privateKey), r), await x.verify(extra, r));
      },
    },
    {
      id: 'alg_none', expect: 'sdjwt.issuer',
      title: ['Mint an Aadhaar card with no signature', 'बिना हस्ताक्षर का आधार कार्ड बनाना'],
      how: ['The classic JWT attack: set the issuer header to alg "none", put the fraudster\'s key in cnf, keep the real disclosures.', 'पुराना JWT हमला: हेडर में alg "none", cnf में ठग की कुंजी, खुलासे वही।'],
      run: async () => {
        const x = await world(); const r = await x.request();
        const parts = splitSdJwt(x.aadhaar);
        const { payload, header } = peekJwt(parts.jwt, 'x');
        const unsigned = `${b64u.encode(utf8(JSON.stringify({ ...header, alg: 'none' })))}.${b64u.encode(utf8(JSON.stringify({ ...payload, cnf: { jwk: x.thief.publicJwk } })))}.`;
        const forged = joinSdJwt(unsigned, parts.disclosures);
        return outcome('alg_none', await x.verify(await x.present(r, x.kamla.privateKey), r), await x.verify(await x.present(r, x.thief.privateKey, { sdJwt: forged }), r));
      },
    },
    {
      id: 'lookalike_verifier', expect: 'verifier.lookalike',
      title: ['Impersonate the hospital with a lookalike name', 'मिलते-जुलते नाम से अस्पताल बनना'],
      how: ['A QR from "Drishti Eye HospitaI" (capital I, not l) with id ovse:drishti-eye-hospitaI asks Kamla to verify her age.', '"Drishti Eye HospitaI" (l की जगह बड़ा I) वाला QR कमला से उम्र सत्यापित करने को कहता है।'],
      run: async () => {
        const x = await world();
        const fake = await createRequestObject({
          key: x.thief.privateKey, embedJwk: x.thief.publicJwk, clientId: 'ovse:drishti-eye-hospitaI', clientName: 'Drishti Eye HospitaI, Jhunjhunu', category: ['hospital'], state: 'RJ',
          responseUri: 'https://drishti-eye-hospitaI.example/r', dcql: { credentials: [claimsQuery('aadhaar', VCT.AADHAAR, [['ResidentName', 'AgeAbove75']])] },
          purpose: { code: 'healthcare.appointment', text_en: 'Eye check', text_hi: 'नेत्र जाँच' }, now,
        });
        return shield('lookalike_verifier', 'verifier.lookalike', await x.kavach((await x.requestJwt()).jwt), await x.kavach(fake.jwt));
      },
    },
    {
      id: 'homoglyph_scam', expect: 'purpose.pressure_language',
      title: ['Hide a threat from the scam filter', 'धमकी को स्कैम फ़िल्टर से छिपाना'],
      how: ['"Yоur Аadhaar will be ѕuspended — verify іmmediately" written with Cyrillic letters and zero-width spaces, which a plain word filter misses.', 'सिरिलिक अक्षरों और अदृश्य स्पेस से लिखा "आधार निलंबित होगा, तुरंत सत्यापित करें", जिसे सादा शब्द-फ़िल्टर नहीं पकड़ता।'],
      run: async () => {
        const x = await world();
        const scare = 'Y\u043Eur \u0410adhaar will be \u0455us\u200Bpended \u2014 verify \u0456mmediately';
        return shield('homoglyph_scam', 'purpose.pressure_language', await x.kavach((await x.requestJwt()).jwt), await x.kavach((await x.requestJwt({ text_en: scare })).jwt));
      },
    },
    {
      id: 'response_uri_hijack', expect: 'request.response_uri_unregistered',
      title: ['Divert the answer to another server', 'जवाब किसी और सर्वर पर मोड़ना'],
      how: ['A genuine, hospital-signed request whose response address points to evil.example (a forged Host header on the hospital\'s own server produced exactly this).', 'अस्पताल का असली हस्ताक्षरित अनुरोध, पर जवाब का पता evil.example (अस्पताल के सर्वर पर नकली Host हेडर से ठीक यही बनता था)।'],
      run: async () => {
        const x = await world();
        return shield('response_uri_hijack', 'request.response_uri_unregistered', await x.kavach((await x.requestJwt()).jwt), await x.kavach((await x.requestJwt({}, undefined, 'https://evil.example/api/ovse/requests/r1/response')).jwt));
      },
    },
    {
      id: 'log_rewrite', expect: 'log.inconsistent',
      title: ['Rewrite the transparency log', 'पारदर्शिता लॉग का इतिहास बदलना'],
      how: ['The registry quietly replaces the 4th logged event (a revocation) and publishes a new tree head. Kamla\'s wallet remembers yesterday\'s head and asks for a consistency proof.', 'रजिस्ट्री चुपचाप चौथी घटना (एक रद्दीकरण) बदल देती है। कमला का वॉलेट कल का हेड याद रखता है और संगति-प्रमाण माँगता है।'],
      run: async () => {
        const events = await Promise.all(Array.from({ length: 10 }, (_, i) => leafHash(utf8(`event ${i}`))));
        const honest = await MerkleLog.from(events.slice(0, 8));
        const seen = await honest.root(); // signed head the wallet saw yesterday (size 8)
        for (const e of events.slice(8)) await honest.append(e);
        const controlOk = await verifyConsistency(8, 10, seen, await honest.root(), await honest.consistencyProof(8));
        const rewritten = await MerkleLog.from([...events.slice(0, 3), await leafHash(utf8('event 3 (rewritten)')), ...events.slice(4)]);
        const ok = await verifyConsistency(8, 10, seen, await rewritten.root(), await rewritten.consistencyProof(8));
        return { id: 'log_rewrite', controlOk, blocked: !ok, code: ok ? 'accepted' : 'log.inconsistent', detail: ok ? 'The rewritten log passed' : 'The new tree head does not extend the one the wallet saw: history was changed' };
      },
    },
  ];
}

export async function runAttacks(now = new Date()): Promise<AttackOutcome[]> {
  const out: AttackOutcome[] = [];
  for (const a of attackSuite(now)) out.push(await a.run());
  return out;
}
