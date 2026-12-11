/**
 * Pratinidhi benchmarks: `npm run bench` (full, ~2 min) or `npm run bench -- --quick` (CI smoke, ~15 s).
 *
 * Every number is measured on this machine, in this process, with Node's WebCrypto (ES256 / P-256).
 * Writes bench/results.json and docs/BENCHMARKS.md.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, totalmem, tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from '../packages/core/src';
import { createApp } from '../apps/server/src/app';
import { makeWorld, NOW, HOSPITAL_SCOPE } from '../packages/core/test/fixtures';
import * as V1 from './baseline/merkle-v1';
import { pressurePhrasesV1 } from './baseline/kavach-v1';

const QUICK = process.argv.includes('--quick');
const TIME_MS = QUICK ? 150 : 1200;

interface Row { group: string; name: string; ops: number; mean: number; p50: number; p95: number; p99: number; n: number }
const rows: Row[] = [];
const facts: Record<string, unknown> = {};

const pct = (s: number[], p: number) => s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
async function bench(group: string, name: string, fn: () => Promise<unknown> | unknown, opts: { ms?: number; min?: number } = {}) {
  const budget = opts.ms ?? TIME_MS;
  const warm = performance.now();
  while (performance.now() - warm < Math.min(150, budget / 4)) await fn();
  const times: number[] = [];
  const start = performance.now();
  while (performance.now() - start < budget || times.length < (opts.min ?? 5)) {
    const t = performance.now(); await fn(); times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  const r: Row = { group, name, ops: 1000 / mean, mean, p50: pct(times, 50), p95: pct(times, 95), p99: pct(times, 99), n: times.length };
  rows.push(r);
  console.log(`${group.padEnd(14)} ${name.padEnd(52)} ${r.ops.toFixed(1).padStart(10)} ops/s  p50 ${r.p50.toFixed(3)} ms  p99 ${r.p99.toFixed(3)} ms  (n=${r.n})`);
  return r;
}

const DAY = 86400_000;
const verifier = { id: 'ovse:drishti-eye-hospital', categories: ['hospital', 'hospital.pmjay'], state: 'RJ' };

// ---------------------------------------------------------------- credentials and presentations
async function credentials() {
  const w = await makeWorld();
  const claims = ['ResidentName', 'AgeAbove75'];
  const sd = { ResidentName: 'Kamla Devi', Dob: '1950-03-14', Gender: 'F', District: 'Jhunjhunu', State: 'Rajasthan', MaskedUID: 'xxxx-xxxx-4821', AgeAbove18: true, AgeAbove60: true, AgeAbove75: true };
  await bench('credential', 'Issue Aadhaar SD-JWT VC (9 selectively-disclosable claims)', () =>
    C.issueSdJwt({ key: w.uidai.privateKey, kid: w.uidai.kid, payload: { iss: C.SIM_ISSUERS.UIDAI, vct: C.VCT.AADHAAR, cnf: { jwk: w.kamla.publicJwk } }, sdClaims: sd, now: NOW, ttlSeconds: 86400 }));
  const { request } = await w.hospitalRequest([claims]);
  const present = () => C.buildVpToken({ request, selections: [{ queryId: 'aadhaar', sdJwt: w.aadhaar.token, claims }], key: w.kamla.privateKey, now: NOW });
  await bench('credential', 'Present: select 2 of 11 claims + key-binding JWT', present);
  const vp = await present();
  const r0 = await C.verifyPresentation(vp, request, verifier, w.env);
  if (!r0.ok) throw new Error(`direct verify failed: ${r0.error?.code}`);
  await bench('credential', 'Verify direct presentation (issuer sig, KB, DCQL, status)', () => C.verifyPresentation(vp, request, verifier, w.env));
  facts.vp_bytes_direct = JSON.stringify(vp).length;
  facts.offline_qr_chars_direct = (await C.packQr('PVP1', vp)).length;

  // Delegation chains of depth 1..4 (MAX_CHAIN_LENGTH): Kamla → Ravi → … each link a fresh key.
  const people = [w.ravi, ...(await Promise.all([1, 2, 3].map(() => C.generateSigningKey())))];
  const chain: { jwt: string; payload: C.MandatePayload }[] = [];
  let fromKey = w.kamla;
  for (let d = 0; d < 4; d++) {
    const to = people[d]!;
    const m = await C.issueMandate({
      delegatorKey: fromKey.privateKey, delegatorJwk: fromKey.publicJwk, delegateJwk: to.publicJwk, delegate: { kind: 'human', name: `Helper ${d + 1}` },
      scope: HOSPITAL_SCOPE, caveats: { max_uses: 100, can_redelegate: d < 3, max_depth: 4, allow_agents: false }, label: `link ${d + 1}`,
      parent: chain[d - 1]?.payload, validFrom: NOW, validUntil: new Date(NOW.getTime() + 30 * DAY), statusBaseUri: 'https://x/status/mandates', now: NOW,
    });
    w.mandateDb.set(m.payload.jti, { revoked: false, uses: 0, maxUses: 100 });
    chain.push(m); fromKey = to;
    const bundle = await C.buildBundle({ chain: chain.map((c) => c.jwt), scope: m.payload.scope, credentials: [{ vct: C.VCT.AADHAAR, sdJwt: w.aadhaar.token }, { vct: C.VCT.PMJAY, sdJwt: w.pmjay.token }], principalName: 'Kamla Devi', from: { name: 'x', did: m.payload.iss } });
    const dvp = await C.buildVpToken({ request, selections: [{ queryId: 'aadhaar', sdJwt: bundle.credentials[0]!.sdJwt, claims }], key: to.privateKey, now: NOW, chain: bundle.chain });
    const r = await C.verifyPresentation(dvp, request, verifier, w.env);
    if (!r.ok) throw new Error(`delegated depth ${d + 1} failed: ${r.error?.code}`);
    await bench('delegation', `Verify delegated presentation, chain depth ${d + 1}`, () => C.verifyPresentation(dvp, request, verifier, w.env));
    (facts.offline_qr_chars_delegated ??= {} as Record<string, number>);
    (facts.offline_qr_chars_delegated as Record<string, number>)[`depth_${d + 1}`] = (await C.packQr('PVP1', dvp)).length;
  }
  await bench('delegation', 'Issue a mandate (attenuation-checked redelegation)', () => C.issueMandate({
    delegatorKey: w.ravi.privateKey, delegatorJwk: w.ravi.publicJwk, delegateJwk: people[1]!.publicJwk, delegate: { kind: 'human', name: 'x' },
    scope: HOSPITAL_SCOPE, caveats: { max_uses: 1, can_redelegate: false, max_depth: 4, allow_agents: false }, label: 'x', parent: chain[0]!.payload,
    validFrom: NOW, validUntil: new Date(NOW.getTime() + DAY), statusBaseUri: 'https://x/status/mandates', now: NOW,
  }));
}

// ---------------------------------------------------------------- status list
async function statusList() {
  const key = await C.generateSigningKey(true);
  const bits = C.newStatusBits();
  for (let i = 0; i < 2000; i++) C.setStatus(bits, (i * 7919) % C.STATUS_LIST_SIZE, 1);
  const sign = () => C.signStatusList({ key: key.privateKey, kid: key.kid, uri: 'https://x/s', bits, now: NOW, ttlSeconds: 300 });
  await bench('status list', `Sign + compress a ${C.STATUS_LIST_SIZE.toLocaleString('en')}-entry status list`, sign);
  const jwt = await sign();
  facts.status_list_jwt_bytes = jwt.length;
  await bench('status list', 'Verify + inflate it (1 MiB decompression cap)', () => C.verifyStatusList(jwt, key.publicJwk, 'https://x/s', NOW));
}

// ---------------------------------------------------------------- transparency log: before vs after
async function merkle() {
  const sizes = QUICK ? [1000] : [1000, 10_000, 100_000];
  const out: Record<string, Record<string, number>> = {};
  for (const n of sizes) {
    const leaves = await Promise.all(Array.from({ length: n }, (_, i) => C.leafHash(C.utf8(`event ${i}`))));
    const log = await C.MerkleLog.from(leaves);
    const extra = await C.leafHash(C.utf8('new event'));
    const few = { ms: n >= 100_000 ? 1 : TIME_MS / 2, min: n >= 100_000 ? 3 : 5 };
    const v1Root = await bench('merkle', `Before: root over ${n.toLocaleString('en')} leaves (recursive)`, () => V1.merkleRoot(leaves), few);
    const v1Proof = await bench('merkle', `Before: inclusion proof at ${n.toLocaleString('en')}`, () => V1.inclusionProof(n >> 1, leaves), few);
    if ((await log.root()) !== (await V1.merkleRoot(leaves))) throw new Error('root mismatch');
    const app = await bench('merkle', `After: append to ${n.toLocaleString('en')}-leaf log + new root`, async () => { await log.append(extra); await log.root(); });
    const root = await bench('merkle', `After: root at ${n.toLocaleString('en')} (cached subtrees)`, () => log.root(n));
    const proof = await bench('merkle', `After: inclusion proof at ${n.toLocaleString('en')}`, () => log.inclusionProof(n >> 1, n));
    const cons = await bench('merkle', `After: consistency proof ${(n >> 1).toLocaleString('en')} → ${n.toLocaleString('en')}`, () => log.consistencyProof(n >> 1, n));
    out[n] = { before_root_ms: v1Root.mean, before_proof_ms: v1Proof.mean, after_append_ms: app.mean, after_root_ms: root.mean, after_proof_ms: proof.mean, after_consistency_ms: cons.mean, root_speedup: v1Root.mean / root.mean, proof_speedup: v1Proof.mean / proof.mean };
  }
  facts.merkle = out;
}

// ---------------------------------------------------------------- Kavach
const SCAMS = [
  'URGENT: your Aadhaar will be suspended', 'Yоur Аadhaar will be ѕuspended', 'Your Aadhaar will be sus​pended', 'Your Aadhaar will be sus­pended',
  '𝐔𝐫𝐠𝐞𝐧𝐭: verify KYC', 'ＵＲＧＥＮＴ verify KYC', 'u r g e n t: verify KYC', 'u.r.g.e.n.t verify KYC',
  'p0l1ce case filed against you', '$u$pended account', 'आपका आधार २४ घंटे में बंद हो जाएगा', 'गिरफ़्तारी का वारंट', 'Aadhaar band ho jayega, turant verify karein',
  'Final notice: money laundering case', 'Cyber crime branch: act now', 'Account freeze in 2 hours', 'डिजिटल अरेस्ट से बचने के लिए', 'खाता बंद कर दिया जाएगा',
  'Pay jurmana or face giraftari', 'Your SIM will be disconnected today', 'ACCOUNT ЅUSPENDED', 'Immеdiately verify', 'P O L I C E verification pending', 'KYC exp1red, update n0w',
];
const HONEST = [
  'Book a cataract consultation (Ayushman Vay Vandana)', 'मोतियाबिंद जाँच अपॉइंटमेंट (आयुष्मान वय वंदना)', 'Hand over pension passbook to an authorised person', 'पेंशन पासबुक अधिकृत व्यक्ति को सौंपना',
  'Check eligibility for Ayushman Vay Vandana card (70+)', 'आयुष्मान वय वंदना कार्ड (70+) की पात्रता जाँच', 'Withdraw ₹80,000 from savings (needs family co-sign)', 'बचत खाते से ₹80,000 निकालना (परिवार की सह-स्वीकृति ज़रूरी)',
  'Annual life certificate (Jeevan Pramaan) for pension', 'पेंशन के लिए वार्षिक जीवन प्रमाण पत्र', 'December ration: 35 kg rice/wheat (AAY)', 'दिसंबर का राशन: 35 किलो चावल/गेहूँ (AAY)',
  'Eye check', 'नेत्र जाँच', 'Public bike sharing registration', 'Insurance premium receipt for 2026-27', 'Open a savings account (KYC)', 'Scholarship verification for class 10',
];
async function kavach() {
  const hit = (f: (s: string) => string[], xs: string[]) => xs.filter((s) => f(s).length > 0).length;
  facts.kavach = {
    scam_corpus: SCAMS.length, honest_corpus: HONEST.length,
    before_detected: hit(pressurePhrasesV1, SCAMS), after_detected: hit(C.pressurePhrases, SCAMS),
    before_false_positives: hit(pressurePhrasesV1, HONEST), after_false_positives: hit(C.pressurePhrases, HONEST),
  };
  console.log('kavach detection', facts.kavach);
  const w = await makeWorld();
  const { jwt } = await w.hospitalRequest([['ResidentName', 'AgeAbove75']]);
  const { request, trust } = await C.inspectRequestObject(jwt, async () => w.hospital.jwk, NOW);
  const held = [{ id: 'a', vct: C.VCT.AADHAAR, sdJwt: w.aadhaar.token }];
  const registry = { ovses: [w.hospital, ...Array.from({ length: 200 }, (_, i) => ({ ...w.hospital, id: `ovse:clinic-${i}`, name: `Clinic number ${i} of Rajasthan` }))] };
  await bench('kavach', 'Assess a request (no registry)', () => C.assessRequest({ request, trust, registration: w.hospital, held, now: NOW }));
  await bench('kavach', 'Assess a request + lookalike scan over 201 verifiers', () => C.assessRequest({ request, trust, registration: w.hospital, held, registry, now: NOW }));
  await bench('kavach', 'Normalise + scan one purpose text (folded)', () => C.pressurePhrases(SCAMS[4]!));
}

// ---------------------------------------------------------------- Secure QR and why the one-time code exists
async function secureQr() {
  const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const spki = C.b64u.encode(new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey)));
  const mobile = '9000006402';
  const fields = { referenceid: '6402' + '20261210100000000', name: 'Meena Sharma', dob: '01-01-1960', gender: 'F', district: 'Jhunjhunu', pincode: '333001', state: 'Rajasthan', vtc: 'Jhunjhunu' };
  const qr = await C.encodeSecureQr({ privateKey: kp.privateKey, fields, mobile, photo: new Uint8Array(1500).fill(7) });
  const anchors = [{ name: 'bench', spki, simulated: true }];
  facts.secure_qr_digits = qr.length;
  await bench('secure qr', 'Decode + verify RSA-2048 signature on device', () => C.verifySecureQr(qr, anchors));

  // The QR carries the last 4 mobile digits and SHA-256^n(mobile), n ≤ 9. Anyone holding a photocopy can search the rest.
  const d = await C.decodeSecureQr(qr);
  const n = Number(d.uidLast4.at(-1)) || 1;
  const last4 = d.fields.last_4_digits_mobile_no!;
  const target = Buffer.from(d.mobileHash!).toString('hex');
  const t0 = performance.now();
  let found = '', tried = 0;
  outer: for (const first of '6789') for (let mid = 0; mid < 100_000; mid++) {
    const cand = `${first}${String(mid).padStart(5, '0')}${last4}`; tried++;
    let h: Buffer = Buffer.from(cand);
    for (let i = 0; i < n; i++) h = createHash('sha256').update(h).digest();
    if (h.toString('hex') === target) { found = cand; break outer; }
  }
  const ms = performance.now() - t0;
  facts.mobile_hash_bruteforce = { found: found === mobile, candidates_tried: tried, search_space: 400_000, hash_iterations: n, ms: Math.round(ms), full_space_ms: Math.round((ms / tried) * 400_000) };
  console.log('mobile hash brute force', facts.mobile_hash_bruteforce);
}

// ---------------------------------------------------------------- attack suite and HTTP
async function attacksAndHttp() {
  const t = performance.now();
  const outcomes = await C.runAttacks(NOW);
  facts.attacks = { total: outcomes.length, blocked: outcomes.filter((o) => o.blocked).length, honest_twin_passed: outcomes.filter((o) => o.controlOk).length, ms: Math.round(performance.now() - t) };
  console.log('attack suite', facts.attacks);
  const leaked = outcomes.filter((o) => !o.blocked || !o.controlOk);
  if (leaked.length) throw new Error(`attack suite regressed: ${leaked.map((o) => o.id).join(', ')}`);

  const dir = mkdtempSync(join(tmpdir(), 'pratinidhi-bench-'));
  try {
    const { app } = await createApp({ dataDir: dir, persist: false, rateLimit: false });
    const get = (p: string) => app.request(`http://localhost${p}`);
    await bench('http', 'GET /api/health', () => get('/api/health'));
    await bench('http', 'GET /api/registry (signed snapshot)', () => get('/api/registry'));
    await bench('http', 'GET /api/status/log (signed tree head)', () => get('/api/status/log'));
    await bench('http', 'POST create + sign an OID4VP request object', () => app.request('http://localhost/api/ovse/ovse:nha-enrolment/requests', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ purpose: 'issuance.pmjay_enrolment', claimSets: [['ResidentName', 'AgeAbove75']] }),
    }));
    await bench('http', 'Rejected: spoofed Host header (421)', () => app.request('http://evil.example/api/registry'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------- report
const machine = { node: process.version, cpu: cpus()[0]?.model ?? 'unknown', cores: cpus().length, ram_gb: Math.round(totalmem() / 2 ** 30), platform: `${process.platform}-${process.arch}`, date: new Date().toISOString().slice(0, 10), quick: QUICK };
console.log(machine);
await credentials();
await statusList();
await merkle();
await kavach();
await secureQr();
await attacksAndHttp();

const result = { machine, rows, facts };
if (!QUICK) {
  writeFileSync('bench/results.json', JSON.stringify(result, null, 2) + '\n');
  writeFileSync('docs/BENCHMARKS.md', markdown(result));
  console.log('\nwrote bench/results.json and docs/BENCHMARKS.md');
}

function markdown(r: typeof result) {
  const f = (x: number) => (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2));
  const ms = (x: number) => (x >= 100 ? x.toFixed(0) : x >= 1 ? x.toFixed(2) : x.toFixed(3));
  const groups = [...new Set(r.rows.map((x) => x.group))];
  const m = r.facts.merkle as Record<string, Record<string, number>>;
  const k = r.facts.kavach as Record<string, number>;
  const b = r.facts.mobile_hash_bruteforce as Record<string, number | boolean>;
  const a = r.facts.attacks as Record<string, number>;
  return `# Benchmarks

Measured with \`npm run bench\` on ${r.machine.cpu} (${r.machine.cores} cores, ${r.machine.ram_gb} GB), Node ${r.machine.node}, ${r.machine.platform}, ${r.machine.date}.
Single process, single thread, WebCrypto ES256 (P-256). Each line ran for ~${TIME_MS / 1000} s after a warm-up; times are per operation.
Raw numbers: [\`bench/results.json\`](../bench/results.json).

${groups.map((g) => `## ${({ credential: 'Credentials', delegation: 'Delegation', 'status list': 'Status list', merkle: 'Transparency log', kavach: 'Kavach', 'secure qr': 'Secure QR', http: 'HTTP (in-process, no network)' } as Record<string, string>)[g] ?? g}

| Operation | ops/s | mean (ms) | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---:|---:|---:|---:|---:|
${r.rows.filter((x) => x.group === g).map((x) => `| ${x.name} | ${f(x.ops)} | ${ms(x.mean)} | ${ms(x.p50)} | ${ms(x.p95)} | ${ms(x.p99)} |`).join('\n')}
`).join('\n')}
## Transparency log: before and after

The log used to recompute every root and proof from all leaves (recursive RFC 6962, O(n) per signed tree head).
It now keeps complete-subtree hashes (O(log n) append, root and proofs) and adds RFC 9162 consistency proofs.

| Leaves | Root before (ms) | Root after (ms) | Speed-up | Proof before (ms) | Proof after (ms) | Speed-up |
|---:|---:|---:|---:|---:|---:|---:|
${Object.entries(m).map(([n, v]) => `| ${Number(n).toLocaleString('en')} | ${ms(v.before_root_ms!)} | ${ms(v.after_root_ms!)} | ${Math.round(v.root_speedup!).toLocaleString('en')}× | ${ms(v.before_proof_ms!)} | ${ms(v.after_proof_ms!)} | ${Math.round(v.proof_speedup!).toLocaleString('en')}× |`).join('\n')}

## Kavach: obfuscated scam text

${k.scam_corpus} pressure messages disguised with homoglyphs (Cyrillic/Greek), zero-width and soft-hyphen characters, mathematical/fullwidth letters,
leetspeak, spaced-out letters, Devanagari digits and nukta spellings, plus ${k.honest_corpus} real purpose texts (EN/HI) from the demo.

| | Scams caught | False alarms on real purposes |
|---|---:|---:|
| Before (lowercase substring) | ${k.before_detected} / ${k.scam_corpus} | ${k.before_false_positives} / ${k.honest_corpus} |
| After (NFKC + confusables + leet + skeleton) | ${k.after_detected} / ${k.scam_corpus} | ${k.after_false_positives} / ${k.honest_corpus} |

## Why the Secure QR import now needs a one-time code

A Secure QR carries the last 4 digits of the registered mobile and SHA-256ⁿ(mobile) with n ≤ 9.
From a photocopy alone, the remaining ${(b.search_space as number).toLocaleString('en')} candidates were searched in **${b.ms} ms** on one core
(found: ${b.found}; whole space: ${b.full_space_ms} ms). So "knows the mobile number" proves nothing; the issuer now also sends a
6-digit code to that number (3 tries, 5-minute expiry, 3 sends per 15 minutes, 5 wrong numbers lock the QR).

## Attack console

${a.blocked} / ${a.total} attacks blocked with the expected error code, ${a.honest_twin_passed} / ${a.total} honest twins accepted; whole suite: ${a.ms} ms.

## Sizes

| Item | Size |
|---|---:|
| Direct presentation (vp_token JSON) | ${r.facts.vp_bytes_direct} bytes |
| Offline QR, direct presentation | ${r.facts.offline_qr_chars_direct} chars |
${Object.entries(r.facts.offline_qr_chars_delegated as Record<string, number>).map(([d, n]) => `| Offline QR, delegated (${d.replace('_', ' ')}) | ${n} chars |`).join('\n')}
| Signed status list (${C.STATUS_LIST_SIZE.toLocaleString('en')} entries) | ${r.facts.status_list_jwt_bytes} bytes |
| Secure QR (with 1.5 KB photo) | ${r.facts.secure_qr_digits} digits |
`;
}
