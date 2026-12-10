/**
 * Attack console: ten real attacks against the protocol, each run with real keys and real signatures in a
 * self-contained world (simulated UIDAI, verifiers, family). Every attack also runs its honest twin first,
 * so a "blocked" result proves the check discriminates instead of rejecting everything. The same suite runs
 * in the unit tests and live in the browser at /attacks.
 */
import { epochSeconds } from './encoding';
import { ProtocolError } from './errors';
import { signJwt } from './jwt';
import { didFromJwk, generateSigningKey, thumbprint, type SigningKey } from './keys';
import { issueMandate, type MandateCaveats, type MandateScope } from './mandate';
import { buildVpToken, claimsQuery, createRequestObject, REQUEST_TYP, type RequestObject, type RequestPurpose } from './oid4vp';
import { createOfflineRequest, inspectOfflineRequest, issueReaderCert, verifyOffline, type TrustBundle } from './offline';
import { createApproval, createPresence } from './raksha';
import { createGuardianSet, createRecoveryApproval, verifyGuardianSet, verifyRecoveryApprovals } from './recovery';
import { createDisclosure, decodeDisclosure, issueSdJwt, splitSdJwt, joinSdJwt } from './sdjwt';
import { newStatusBits, setStatus, signStatusList, statusListChecker, verifyStatusList } from './statuslist';
import { verifyPresentation, type VerifyEnv } from './verify';
import { SIM_ISSUERS, VCT } from './catalog';
import { encodeSecureQr, generateSecureQrSigner, verifySecureQr } from './aadhaarqr';
import type { RegistrySnapshot } from './registry-types';

export interface AttackOutcome { id: string; blocked: boolean; controlOk: boolean; code: string; detail: string }
export interface Attack { id: string; title: [string, string]; how: [string, string]; expect: string; run: () => Promise<AttackOutcome> }

const DAY = 86400_000;
const LIST_URI = 'https://sim.pratinidhi.local/api/issuers/status';

async function makeWorld(now: Date) {
  const k = async () => { const x = await generateSigningKey(true); return { privateKey: x.privateKey, publicJwk: x.publicJwk, kid: x.kid } as SigningKey; };
  const [uidai, hospitalKey, shopKey, kamla, ravi, meena, thief] = await Promise.all([k(), k(), k(), k(), k(), k(), k()]);
  const bits = newStatusBits();
  const IDX = 9173;
  const aadhaar = (await issueSdJwt({
    key: uidai.privateKey, kid: uidai.kid, now, ttlSeconds: 365 * 86400,
    payload: { iss: SIM_ISSUERS.UIDAI, vct: VCT.AADHAAR, id: 'urn:uuid:attack-lab', cnf: { jwk: kamla.publicJwk }, status: { status_list: { idx: IDX, uri: LIST_URI } } },
    sdClaims: { ResidentName: 'Kamla Devi', MaskedUID: 'xxxx-xxxx-4821', AgeAbove75: true, Dob: '1950-03-14', District: 'Jhunjhunu' },
  })).token;
  const hospital = { id: 'ovse:drishti-eye-hospital', categories: ['hospital', 'hospital.pmjay'], state: 'RJ' };
  const shop = { id: 'ovse:fps-jhunjhunu-112', categories: ['fps'], state: 'RJ' };
  const registry: RegistrySnapshot = {
    issuers: [{ id: SIM_ISSUERS.UIDAI, name: 'UIDAI (simulated)', vcts: [VCT.AADHAAR], jwks: [uidai.publicJwk], simulated: true }],
    ovses: [{ id: shop.id, name: 'Fair Price Shop 112 (demo)', name_hi: 'उचित मूल्य दुकान 112 (डेमो)', categories: shop.categories, state: 'RJ', district: 'Jhunjhunu', status: 'active', purposes: {}, retention_days: 30, grievance: 'x', jwk: shopKey.publicJwk }],
    agents: [],
  };
  const mandateDb = new Map<string, { revoked: boolean; uses: number; maxUses: number }>();
  const listJwt = async (at: Date) => signStatusList({ key: uidai.privateKey, kid: uidai.kid, uri: LIST_URI, bits, now: at, ttlSeconds: DAY / 1000 });
  const env = async (at = now): Promise<VerifyEnv> => ({
    now: at,
    resolveIssuerJwk: async (iss) => { if (iss !== SIM_ISSUERS.UIDAI) throw new ProtocolError('vp.issuer_unknown'); return uidai.publicJwk; },
    issuerAccreditedFor: async (iss, vct) => iss === SIM_ISSUERS.UIDAI && vct === VCT.AADHAAR,
    credentialActive: statusListChecker([await verifyStatusList(await listJwt(at), uidai.publicJwk, LIST_URI, at)]),
    mandateState: async (jti) => { const m = mandateDb.get(jti); return m ? { registered: true, ...m } : { registered: false, revoked: false, uses: 0, maxUses: 0 }; },
    agentRegistration: async () => ({ registered: false }),
  });
  const request = async (purpose: Partial<RequestPurpose> = {}, claims = ['ResidentName', 'AgeAbove75']) => (await createRequestObject({
    key: hospitalKey.privateKey, clientId: hospital.id, clientName: 'Drishti Eye Hospital (demo)', category: hospital.categories, state: 'RJ', responseUri: 'https://x/r',
    dcql: { credentials: [claimsQuery('aadhaar', VCT.AADHAAR, [claims])] }, purpose: { code: 'healthcare.appointment', text_en: 'Eye check', text_hi: 'नेत्र जाँच', ...purpose }, now,
  })).request;
  const present = (req: RequestObject, key: CryptoKey, extra: { chain?: string[]; approvals?: string[]; presence?: string; sdJwt?: string } = {}) =>
    buildVpToken({ request: req, key, now, chain: extra.chain, approvals: extra.approvals, presence: extra.presence, selections: [{ queryId: 'aadhaar', sdJwt: extra.sdJwt ?? aadhaar, claims: req.dcql_query.credentials[0]!.claims.map((c) => c.path[0]!) }] });
  const verify = async (vp: Awaited<ReturnType<typeof present>>, req: RequestObject) => verifyPresentation(vp, req, hospital, await env());
  const scope: MandateScope = { claims: { [VCT.AADHAAR]: ['ResidentName', 'AgeAbove75'] }, purposes: ['healthcare.appointment'], verifier_categories: ['hospital.pmjay'], states: ['RJ'] };
  const mandate = async (caveats: Partial<MandateCaveats> = {}, from = kamla) => {
    const m = await issueMandate({
      delegatorKey: from.privateKey, delegatorJwk: from.publicJwk, delegateJwk: ravi.publicJwk, delegate: { kind: 'human', name: 'Ravi Kumar' }, scope,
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
  return { uidai, kamla, ravi, meena, thief, aadhaar, bits, IDX, registry, request, present, verify, mandate, device, offlineRequest, bundle, shop, shopKey };
}

const outcome = (id: string, control: { ok: boolean }, attack: { ok: boolean; error?: { code: string; message: string } }): AttackOutcome =>
  ({ id, controlOk: control.ok, blocked: !attack.ok, code: attack.error?.code ?? 'accepted', detail: attack.error?.message ?? 'The attack was accepted' });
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
  ];
}

export async function runAttacks(now = new Date()): Promise<AttackOutcome[]> {
  const out: AttackOutcome[] = [];
  for (const a of attackSuite(now)) out.push(await a.run());
  return out;
}
