/**
 * Hardening of the protocol core: the incremental Merkle log (checked against a straightforward RFC 6962
 * implementation), decompression caps, strict mandate shapes and guardian sets, and Kavach's resistance to
 * obfuscated scam text and lookalike verifiers.
 */
import { describe, expect, it } from 'vitest';
import * as C from '../src';

// ---- Reference RFC 6962 implementation (the recursive definitions, verbatim) ----
const H = async (...parts: Uint8Array[]) => C.sha256(C.concatBytes(...parts));
const k = (n: number) => { let x = 1; while (x * 2 < n) x *= 2; return x; };
async function mth(d: Uint8Array[]): Promise<Uint8Array> {
  if (d.length === 0) return C.sha256(new Uint8Array());
  if (d.length === 1) return d[0]!;
  return H(new Uint8Array([1]), await mth(d.slice(0, k(d.length))), await mth(d.slice(k(d.length))));
}
async function path(m: number, d: Uint8Array[]): Promise<Uint8Array[]> {
  if (d.length <= 1) return [];
  const s = k(d.length);
  return m < s ? [...(await path(m, d.slice(0, s))), await mth(d.slice(s))] : [...(await path(m - s, d.slice(s))), await mth(d.slice(0, s))];
}
async function subproof(m: number, d: Uint8Array[], b: boolean): Promise<Uint8Array[]> {
  if (m === d.length) return b ? [] : [await mth(d)];
  const s = k(d.length);
  return m <= s ? [...(await subproof(m, d.slice(0, s), b)), await mth(d.slice(s))] : [...(await subproof(m - s, d.slice(s), false)), await mth(d.slice(0, s))];
}
const enc = (xs: Uint8Array[]) => xs.map((x) => C.b64u.encode(x));

describe('incremental Merkle log matches RFC 6962', async () => {
  const leaves = await Promise.all(Array.from({ length: 70 }, (_, i) => C.leafHash(C.utf8(`entry ${i}`))));
  const log = new C.MerkleLog();
  const roots: string[] = [C.b64u.encode(await mth([]))];
  for (const l of leaves) { await log.append(l); roots.push(await log.root()); }

  it('roots for every size, including the empty tree', async () => {
    expect(await new C.MerkleLog().root()).toBe(C.b64u.encode(await mth([])));
    for (let n = 1; n <= 70; n++) {
      expect(roots[n]).toBe(C.b64u.encode(await mth(leaves.slice(0, n))));
      expect(await log.root(n)).toBe(roots[n]); // historical roots from the same structure
    }
  });

  it('inclusion proofs equal the reference audit paths and verify', async () => {
    for (const n of [1, 2, 3, 7, 8, 9, 31, 32, 33, 64, 70]) for (let m = 0; m < n; m++) {
      const p = await log.inclusionProof(m, n);
      expect(p).toEqual(enc(await path(m, leaves.slice(0, n))));
      expect(await C.verifyInclusion(C.b64u.encode(leaves[m]!), m, n, p, roots[n]!)).toBe(true);
      expect(await C.verifyInclusion(C.b64u.encode(leaves[(m + 1) % n]!), m, n, p, roots[n]!)).toBe(n === 1);
    }
  });

  it('consistency proofs equal the reference and verify for every pair up to 40', async () => {
    for (let n = 1; n <= 40; n++) for (let m = 1; m <= n; m++) {
      const p = await log.consistencyProof(m, n);
      expect(p).toEqual(enc(await subproof(m, leaves.slice(0, n), true)));
      expect(await C.verifyConsistency(m, n, roots[m]!, roots[n]!, p), `${m}→${n}`).toBe(true);
    }
  });

  it('a rewritten or truncated history fails consistency', async () => {
    const forged = await C.MerkleLog.from([...leaves.slice(0, 5), await C.leafHash(C.utf8('rewritten')), ...leaves.slice(6, 20)]);
    for (const m of [6, 8, 13, 16]) expect(await C.verifyConsistency(m, 20, roots[m]!, await forged.root(), await forged.consistencyProof(m))).toBe(false);
    // Claiming a smaller old tree, a wrong old root, or a proof for other sizes also fails.
    const p = await log.consistencyProof(10, 20);
    expect(await C.verifyConsistency(10, 20, roots[11]!, roots[20]!, p)).toBe(false);
    expect(await C.verifyConsistency(9, 20, roots[9]!, roots[20]!, p)).toBe(false);
    expect(await C.verifyConsistency(10, 21, roots[10]!, roots[21]!, p)).toBe(false);
    expect(await C.verifyConsistency(10, 20, roots[10]!, roots[20]!, p.slice(1))).toBe(false);
    expect(await C.verifyConsistency(10, 20, roots[10]!, roots[20]!, [...p, p[0]!])).toBe(false);
    expect(await C.verifyConsistency(0, 20, roots[0]!, roots[20]!, [])).toBe(false);
    expect(await C.verifyConsistency(20, 10, roots[20]!, roots[10]!, [])).toBe(false);
  });

  it('the old array helpers still agree', async () => {
    expect(await C.merkleRoot(leaves.slice(0, 13))).toBe(roots[13]);
    expect(await C.inclusionProof(4, leaves.slice(0, 13))).toEqual(await log.inclusionProof(4, 13));
    expect(await C.consistencyProof(5, leaves.slice(0, 13))).toEqual(await log.consistencyProof(5, 13));
  });
});

describe('decompression bombs are stopped at a cap', () => {
  const zeros = new Uint8Array(4 * 1024 * 1024);

  it('generic inflate stops past the cap', async () => {
    const bomb = await C.compress(zeros, 'deflate');
    expect(bomb.length).toBeLessThan(10_000);
    await expect(C.decompress(bomb, 'deflate', 1024 * 1024)).rejects.toMatchObject({ code: 'compression.too_large' });
    expect((await C.decompress(await C.compress(C.utf8('hello'), 'gzip'), 'gzip', 10)).length).toBe(5);
  });

  it('an offline QR that inflates to megabytes is refused', async () => {
    const qr = `PVP1:${C.b64u.encode(await C.compress(C.utf8(JSON.stringify({ pad: 'a'.repeat(2_000_000) })), 'deflate'))}`;
    await expect(C.unpackQr('PVP1', qr)).rejects.toMatchObject({ code: 'offline.qr_too_large' });
    await expect(C.unpackQr('PVP1', `PVP1:${'A'.repeat(20_000)}`)).rejects.toMatchObject({ code: 'offline.qr_too_large' });
  });

  it('a "Secure QR" that gunzips to megabytes is refused before parsing', async () => {
    const gz = await C.compress(zeros.subarray(0, 1024 * 1024), 'gzip');
    const digits = BigInt('0x' + C.toHex(gz)).toString(10);
    expect(digits.length).toBeLessThan(8000); // fits the QR size limit, inflates to 1 MiB
    await expect(C.decodeSecureQr(digits)).rejects.toMatchObject({ code: 'secureqr.too_large' });
  });

  it('a status list that inflates past 1 MiB is refused', async () => {
    const key = await C.generateSigningKey();
    const jwt = await C.signJwt({ sub: 'https://x/s', iat: 1, exp: 4_000_000_000, ttl: 60, status_list: { bits: 1, lst: C.b64u.encode(await C.compress(new Uint8Array(2 * 1024 * 1024), 'deflate')) } }, { key: key.privateKey, typ: C.STATUS_LIST_TYP });
    await expect(C.verifyStatusList(jwt, key.publicJwk, 'https://x/s', new Date(2_000_000_000))).rejects.toMatchObject({ code: 'status.list_too_large' });
  });
});

describe('strict shapes for hand-signed tokens', async () => {
  const now = new Date('2026-12-10T10:00:00Z');
  const kamla = await C.generateSigningKey();
  const ravi = await C.generateSigningKey();
  const base = await C.issueMandate({
    delegatorKey: kamla.privateKey, delegatorJwk: kamla.publicJwk, delegateJwk: ravi.publicJwk, delegate: { kind: 'human', name: 'Ravi' },
    scope: { claims: { [C.VCT.AADHAAR]: ['ResidentName'] }, purposes: ['healthcare.appointment'], verifier_categories: ['hospital'] },
    caveats: { max_uses: 1, can_redelegate: false, max_depth: 1, allow_agents: false }, label: 'x', validFrom: now, validUntil: new Date(now.getTime() + 86400_000), statusBaseUri: 'https://x/s', now,
  });
  const resign = (patch: (p: any) => void) => { const p = structuredClone(base.payload) as any; patch(p); return C.signJwt(p, { key: kamla.privateKey, typ: C.MANDATE_TYP }); };

  it('a mandate whose scope fields have the wrong types is refused (a string would make includes() a substring test)', async () => {
    for (const [patch, code] of [
      [(p: any) => { p.scope.claims[C.VCT.AADHAAR] = 'ResidentName,Dob,Address'; }, 'mandate.scope_invalid'],
      [(p: any) => { p.scope.purposes = 'healthcare.appointment banking.high_value_withdrawal'; }, 'mandate.scope_invalid'],
      [(p: any) => { p.scope.verifiers = 'ovse:aravali-kisan-bank'; }, 'mandate.scope_invalid'],
      [(p: any) => { p.scope.states = [7]; }, 'mandate.scope_invalid'],
      [(p: any) => { p.scope.claims = ['ResidentName']; }, 'mandate.scope_invalid'],
      [(p: any) => { p.delegate = { kind: 'robot', name: 'x' }; }, 'mandate.delegate_invalid'],
      [(p: any) => { delete p.nbf; }, 'mandate.window_invalid'],
      [(p: any) => { p.label = 'x'.repeat(500); }, 'mandate.label_invalid'],
    ] as const) await expect(C.verifyMandateJwt(await resign(patch), now)).rejects.toMatchObject({ code });
    expect((await C.verifyMandateJwt(base.jwt, now)).jti).toBe(base.payload.jti);
  });

  it('a guardian set dated in the future is refused (it would outrank every honest change)', async () => {
    const g = [C.didFromJwk(ravi.publicJwk), C.didFromJwk((await C.generateSigningKey()).publicJwk)];
    const future = await C.createGuardianSet({ key: kamla.privateKey, jwk: kamla.publicJwk, guardians: g, threshold: 2, now: new Date('2099-01-01T00:00:00Z') });
    await expect(C.verifyGuardianSet(future, now)).rejects.toMatchObject({ code: 'recovery.guardians_iat_invalid' });
    const ok = await C.createGuardianSet({ key: kamla.privateKey, jwk: kamla.publicJwk, guardians: g, threshold: 2, now });
    expect((await C.verifyGuardianSet(ok, now)).threshold).toBe(2);
  });

  it('a DID sign-in token must carry a short life and a unique id', async () => {
    const did = C.didFromJwk(kamla.publicJwk);
    const t = C.epochSeconds(now);
    const tok = (p: Record<string, unknown>) => C.signJwt({ iss: did, aud: 'a', jti: 'abcdefgh12', ...p }, { key: kamla.privateKey, typ: C.DIDAUTH_TYP });
    await expect(C.verifyDidAuth(await tok({ iat: t }), 'a', now)).rejects.toMatchObject({ code: 'didauth.lifetime_invalid' });
    await expect(C.verifyDidAuth(await tok({ iat: t, exp: t + 3600 }), 'a', now)).rejects.toMatchObject({ code: 'didauth.lifetime_invalid' });
    await expect(C.verifyDidAuth(await tok({ iat: t + 600, exp: t + 700 }), 'a', now)).rejects.toMatchObject({ code: 'didauth.iat_future' });
    await expect(C.verifyDidAuth(await tok({ iat: t, exp: t + 60, jti: undefined }), 'a', now)).rejects.toMatchObject({ code: 'didauth.no_jti' });
    expect(await C.verifyDidAuth(await C.createDidAuth({ key: kamla.privateKey, jwk: kamla.publicJwk, aud: 'a', now }), 'a', now)).toBe(did);
  });
});

describe('Kavach sees through obfuscated scam text', () => {
  const scams = [
    'URGENT: your Aadhaar will be suspended',
    'Yоur Аadhaar will be ѕuspended', // Cyrillic о, А, ѕ
    'Your Aadhaar will be sus​pended', // zero-width space
    'Your Aadhaar will be sus­pended', // soft hyphen
    '𝐔𝐫𝐠𝐞𝐧𝐭: verify KYC', // 𝐔𝐫𝐠𝐞𝐧𝐭 (mathematical bold)
    'ＵＲＧＥＮＴ verify KYC', // fullwidth
    'u r g e n t: verify KYC',
    'u.r.g.e.n.t verify KYC',
    'p0l1ce case filed against you',
    '$u$pended account',
    'आपका आधार २४ घंटे में बंद हो जाएगा', // Devanagari digits
    'गिरफ़्तारी का वारंट', // nukta spelling
    'Aadhaar band ho jayega, turant verify karein',
  ];
  const honest = [
    'Book a cataract consultation (Ayushman Vay Vandana)', 'मोतियाबिंद जाँच अपॉइंटमेंट (आयुष्मान वय वंदना)',
    'Hand over pension passbook to an authorised person', 'पेंशन पासबुक अधिकृत व्यक्ति को सौंपना',
    'Check eligibility for Ayushman Vay Vandana card (70+)', 'आयुष्मान वय वंदना कार्ड (70+) की पात्रता जाँच',
    'Withdraw ₹80,000 from savings (needs family co-sign)', 'बचत खाते से ₹80,000 निकालना (परिवार की सह-स्वीकृति ज़रूरी)',
    'Annual life certificate (Jeevan Pramaan) for pension', 'पेंशन के लिए वार्षिक जीवन प्रमाण पत्र',
    'December ration: 35 kg rice/wheat (AAY)', 'दिसंबर का राशन: 35 किलो चावल/गेहूँ (AAY)',
    'Eye check', 'नेत्र जाँच', 'Public bike sharing registration', 'Insurance premium receipt for 2026-27',
  ];
  it('flags every obfuscated threat', () => { for (const s of scams) expect(C.pressurePhrases(s), s).not.toEqual([]); });
  it('stays quiet on every real purpose text in the demo (EN and HI)', () => { for (const s of honest) expect(C.pressurePhrases(s), s).toEqual([]); });
  it('names hidden characters, and treats bidi overrides as hostile', () => {
    expect(C.hiddenCharacters('Drishti ‮latipsoh‬')).toEqual(['bidi']);
    expect(C.hiddenCharacters('sus​pended')).toEqual(['invisible']);
    expect(C.hiddenCharacters('क्‍ष और क्‌ष')).toEqual([]); // ZWJ / ZWNJ are part of written Hindi
  });
  it('folds lookalikes to one skeleton', () => {
    expect(C.skeleton('Drishti Eye HospitaI')).toBe(C.skeleton('Drishti Eye Hospital'));
    expect(C.skeleton('Drіshtі Eye Hospіtal')).toBe(C.skeleton('Drishti Eye Hospital'));
    expect(C.skeleton('Aravali Kisan Bank')).not.toBe(C.skeleton('Aravali Kisan Seva'));
    expect(C.editDistance('drishti', 'drishit')).toBe(1);
  });
});

describe('Kavach flags lookalike verifiers and hijacked response addresses', async () => {
  const now = new Date('2026-12-10T10:00:00Z');
  const hospital = await C.generateSigningKey();
  const crook = await C.generateSigningKey();
  const reg: C.OvseRegistration = {
    id: 'ovse:drishti-eye-hospital', name: 'Drishti Eye Hospital, Jhunjhunu (demo)', name_hi: 'दृष्टि नेत्र अस्पताल', categories: ['hospital'], state: 'RJ', district: 'Jhunjhunu', status: 'active',
    purposes: { 'healthcare.appointment': { [C.VCT.AADHAAR]: ['ResidentName'] } }, retention_days: 30, grievance: 'x', jwk: hospital.publicJwk, response_origins: ['https://drishti.example'],
  };
  const registry = { ovses: [reg] };
  const assess = async (o: { key?: C.SigningKey; selfSigned?: boolean; clientId?: string; clientName?: string; responseUri?: string }) => {
    const key = o.key ?? hospital;
    const { jwt } = await C.createRequestObject({
      key: key.privateKey, ...(o.selfSigned ? { embedJwk: key.publicJwk } : {}), clientId: o.clientId ?? reg.id, clientName: o.clientName ?? reg.name, category: ['hospital'], state: 'RJ',
      responseUri: o.responseUri ?? 'https://drishti.example/api/ovse/requests/1/response', dcql: { credentials: [C.claimsQuery('aadhaar', C.VCT.AADHAAR, [['ResidentName']])] },
      purpose: { code: 'healthcare.appointment', text_en: 'Eye check', text_hi: 'नेत्र जाँच' }, now,
    });
    const { request, trust } = await C.inspectRequestObject(jwt, async (id) => (id === reg.id ? reg.jwk : null), now);
    return C.assessRequest({ request, trust, registration: request.client_id === reg.id ? reg : null, held: [], registry, now });
  };
  const codes = (a: C.KavachAssessment) => a.findings.map((f) => f.code);

  it('the genuine request raises none of these', async () => {
    const a = await assess({});
    expect(codes(a)).not.toContain('verifier.lookalike');
    expect(codes(a)).not.toContain('request.response_uri_unregistered');
    expect(codes(a)).not.toContain('verifier.name_mismatch');
  });
  it('a lookalike id or name is named as imitation', async () => {
    for (const o of [{ clientId: 'ovse:drishti-eye-hospitaI', clientName: 'Drishti Eye HospitaI' }, { clientId: 'drishti-eye-hospital.in', clientName: 'Drishti Eye Hospital' }, { clientId: 'x', clientName: 'Drіshtі Eye Hospіtal, Jhunjhunu' }]) {
      const a = await assess({ key: crook, selfSigned: true, ...o });
      expect(codes(a), JSON.stringify(o)).toContain('verifier.lookalike');
      expect(a.canShare).toBe(false);
      expect(C.explainFinding(a.findings.find((f) => f.code === 'verifier.lookalike')!, 'en')).toMatch(/imitates "Drishti Eye Hospital/);
    }
  });
  it('a genuinely signed request that sends the answer elsewhere is refused', async () => {
    for (const u of ['https://evil.example/r', 'http://drishti.example/r', 'https://drishti.example.evil.example/r', 'not a url']) {
      const a = await assess({ responseUri: u });
      expect(codes(a), u).toContain('request.response_uri_unregistered');
      expect(a.canShare).toBe(false);
    }
  });
  it('a registered verifier using another display name gets a caution', async () => {
    const a = await assess({ clientName: 'Jhunjhunu Health Camp' });
    expect(a.findings.find((f) => f.code === 'verifier.name_mismatch')?.severity).toBe('caution');
  });
});
