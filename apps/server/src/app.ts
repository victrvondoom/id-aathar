/**
 * Pratinidhi server: simulated issuers (UIDAI, NHA), trust registry, OVSE verifiers, mandate status
 * registry + Merkle transparency log, E2E-encrypted relay, DID-auth inbox and the Sahayak agent.
 * One process, logically separate services, each with its own keys.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import * as C from '@pratinidhi/core';
import { RESIDENTS } from './residents';
import { loadKeys, type ServerKeys } from './keys';

type Session = {
  id: string; ovse: string; jwt: string; request: C.RequestObject; status: 'pending' | 'processing' | 'verified' | 'rejected';
  result?: C.VerificationResult; receipt?: string; offer?: string; createdAt: number; meta?: Record<string, string>;
};
type Offer = { code: string; issuer: 'uidai' | 'nha'; claims: Record<string, unknown>; residentId?: string; token?: string; nonce?: string; used?: boolean };
type MandateRec = { jwt: string; payload: C.MandatePayload; revoked: boolean; revokedBy?: string; uses: number; consumed: Set<string>; registeredAt: number; activation?: { by: string; basis: string; at: string } };
type Ask = { id: string; kind: 'cosign' | 'presence'; rid: string; mandate?: string; to: string[]; from: string; answers: Record<string, string>; createdAt: number };

const PURPOSE_TEXT: Record<string, [string, string]> = {
  'healthcare.appointment': ['Book a cataract consultation (Ayushman Vay Vandana)', 'मोतियाबिंद जाँच अपॉइंटमेंट (आयुष्मान वय वंदना)'],
  'banking.document_collection': ['Hand over pension passbook to an authorised person', 'पेंशन पासबुक अधिकृत व्यक्ति को सौंपना'],
  'issuance.pmjay_enrolment': ['Check eligibility for Ayushman Vay Vandana card (70+)', 'आयुष्मान वय वंदना कार्ड (70+) की पात्रता जाँच'],
  'banking.high_value_withdrawal': ['Withdraw ₹80,000 from savings (needs family co-sign)', 'बचत खाते से ₹80,000 निकालना (परिवार की सह-स्वीकृति ज़रूरी)'],
  'pension.life_certificate': ['Annual life certificate (Jeevan Pramaan) for pension', 'पेंशन के लिए वार्षिक जीवन प्रमाण पत्र'],
  'pds.ration_collection': ['December ration: 35 kg rice/wheat (AAY)', 'दिसंबर का राशन: 35 किलो चावल/गेहूँ (AAY)'],
};

export async function createApp(opts: { dataDir: string; now?: () => Date }) {
  const now = opts.now ?? (() => new Date());
  const keys: ServerKeys = await loadKeys(opts.dataDir);
  const sessions = new Map<string, Session>();
  const offers = new Map<string, Offer>();
  const tokens = new Map<string, Offer>();
  const mandates = new Map<string, MandateRec>();
  const drops = new Map<string, { ciphertext: string; exp: number }>();
  const inbox = new Map<string, Array<{ ts: string; kind: string; data: Record<string, unknown> }>>();
  const logLeaves: Uint8Array[] = [];
  const logEvents: Array<{ index: number; type: string; jti: string; ts: string }> = [];
  const agentState: { bundles: C.MandateBundle[]; tasks: unknown[] } = { bundles: [], tasks: [] };
  const issued = new Map<number, { active: boolean; residentId?: string }>(); // credential status by random index
  const lastSeen = new Map<string, number>(); // principal DID → last check-in (incapacity switch)
  const asks = new Map<string, Ask>();

  // ---------------------------------------------------------------- trust registry
  const A = C.VCT.AADHAAR, P = C.VCT.PMJAY;
  const ovses: C.OvseRegistration[] = [
    {
      id: 'ovse:drishti-eye-hospital', name: 'Drishti Eye Hospital, Jhunjhunu (demo)', name_hi: 'दृष्टि नेत्र अस्पताल, झुंझुनू (डेमो)',
      categories: ['hospital', 'hospital.pmjay'], state: 'RJ', district: 'Jhunjhunu', status: 'active',
      purposes: { 'healthcare.appointment': { [A]: ['ResidentName', 'ResidentImage', 'AgeAbove60', 'AgeAbove75', 'Dob', 'District'], [P]: ['PmjayId', 'Scheme', 'BeneficiaryName'] } },
      retention_days: 180, grievance: 'grievance@drishti.example', jwk: keys.ovse.hospital.publicJwk,
    },
    {
      id: 'ovse:aravali-kisan-bank', name: 'Aravali Kisan Bank, Jhunjhunu (demo)', name_hi: 'अरावली किसान बैंक, झुंझुनू (डेमो)',
      categories: ['bank'], state: 'RJ', district: 'Jhunjhunu', status: 'active',
      purposes: { 'banking.document_collection': { [A]: ['ResidentName', 'ResidentImage', 'MaskedUID'] }, 'banking.high_value_withdrawal': { [A]: ['ResidentName', 'MaskedUID'] } },
      retention_days: 365, grievance: 'nodal@aravali.example', jwk: keys.ovse.bank.publicJwk,
    },
    {
      id: 'ovse:nha-enrolment', name: 'NHA Ayushman enrolment (simulated)', name_hi: 'एनएचए आयुष्मान नामांकन (सिम्युलेटेड)',
      categories: ['issuer'], state: 'RJ', district: 'Jaipur', status: 'active',
      purposes: { 'issuance.pmjay_enrolment': { [A]: ['ResidentName', 'AgeAbove75', 'Dob', 'State'] } },
      retention_days: 30, grievance: 'support@nha.example', jwk: keys.ovse.nha.publicJwk,
    },
    {
      id: 'ovse:rj-pension-office', name: 'District Pension Office, Jhunjhunu (demo)', name_hi: 'ज़िला पेंशन कार्यालय, झुंझुनू (डेमो)',
      categories: ['pension'], state: 'RJ', district: 'Jhunjhunu', status: 'active',
      purposes: { 'pension.life_certificate': { [A]: ['ResidentName', 'MaskedUID'] } },
      retention_days: 400, grievance: 'pension-grievance@rj.example', jwk: keys.ovse.pension.publicJwk,
    },
    {
      id: 'ovse:fps-jhunjhunu-112', name: 'Fair Price Shop #112, Jhunjhunu (demo)', name_hi: 'उचित मूल्य दुकान #112, झुंझुनू (डेमो)',
      categories: ['fps'], state: 'RJ', district: 'Jhunjhunu', status: 'active',
      purposes: { 'pds.ration_collection': { [A]: ['ResidentName', 'MaskedUID'] } },
      retention_days: 90, grievance: 'dso-jhunjhunu@rj.example', jwk: keys.ovse.fps.publicJwk,
    },
    {
      id: 'ovse:jhunjhunu-medical-board', name: 'District Medical Board, Jhunjhunu (demo)', name_hi: 'ज़िला मेडिकल बोर्ड, झुंझुनू (डेमो)',
      categories: ['medical_board'], state: 'RJ', district: 'Jhunjhunu', status: 'active',
      purposes: {}, retention_days: 3650, grievance: 'cmho-jhunjhunu@rj.example', jwk: keys.ovse.board.publicJwk,
    },
  ];
  /** Purposes where the holder must personally sign even when a nominee submits (proof of life). */
  const PRESENCE_PURPOSES = new Set(['pension.life_certificate']);
  const ovseKey = { 'ovse:drishti-eye-hospital': keys.ovse.hospital, 'ovse:aravali-kisan-bank': keys.ovse.bank, 'ovse:nha-enrolment': keys.ovse.nha, 'ovse:rj-pension-office': keys.ovse.pension, 'ovse:fps-jhunjhunu-112': keys.ovse.fps, 'ovse:jhunjhunu-medical-board': keys.ovse.board } as Record<string, C.SigningKey>;
  const agentDid = C.didFromJwk(keys.agent.publicJwk);
  const registry: C.RegistrySnapshot = {
    issuers: [
      { id: C.SIM_ISSUERS.UIDAI, name: 'UIDAI Aadhaar VC issuer (simulated)', vcts: [A], jwks: [keys.uidai.publicJwk], simulated: true },
      { id: C.SIM_ISSUERS.NHA, name: 'NHA Ayushman Bharat issuer (simulated)', vcts: [P], jwks: [keys.nha.publicJwk], simulated: true },
    ],
    ovses,
    agents: [{ id: 'agent:sahayak', did: agentDid, name: 'Sahayak AI', provider: 'Pratinidhi Labs (demo)', capabilities: ['healthcare.appointment', 'banking.document_collection'], status: 'active', human_in_loop: 'Principal notified on every use; payments always need human approval' }],
  };
  const issuerJwk = async (iss: string, kid?: string) => {
    const i = registry.issuers.find((x) => x.id === iss);
    let k: C.JWK | undefined;
    for (const j of i?.jwks ?? []) if (!kid || j.kid === kid || (await C.thumbprint(j)) === kid) { k = j; break; }
    if (!k) throw new C.ProtocolError('registry.issuer_unknown', `Issuer ${iss} is not in the trust registry`);
    return k;
  };

  // ---------------------------------------------------------------- mandate registry + log
  async function log(type: string, jti: string) {
    const leaf = await C.leafHash(C.utf8(C.canonicalJson({ type, jti: await C.sha256b64u(jti), ts: now().toISOString() })));
    logLeaves.push(leaf);
    logEvents.push({ index: logLeaves.length - 1, type, jti, ts: now().toISOString() });
    return logLeaves.length - 1;
  }
  async function treeHead() {
    const root = await C.merkleRoot(logLeaves);
    const sth = await C.signJwt({ iss: C.REGISTRY_ID, tree_size: logLeaves.length, root_hash: root, iat: C.epochSeconds(now()) }, { key: keys.registry.privateKey, typ: 'tree-head+jwt' });
    return { tree_size: logLeaves.length, root_hash: root, sth };
  }
  function notify(did: string, kind: string, data: Record<string, unknown>) {
    const list = inbox.get(did) ?? [];
    list.push({ ts: now().toISOString(), kind, data });
    inbox.set(did, list.slice(-100));
  }
  function chainOf(jti: string): MandateRec[] {
    const out: MandateRec[] = [];
    let cur = mandates.get(jti);
    while (cur) { out.unshift(cur); cur = cur.payload.parent ? mandates.get(cur.payload.parent) : undefined; }
    return out;
  }

  /** Incapacity switch: dormant until a medical board attests, or the principal misses check-ins. */
  function isDormant(m: MandateRec): boolean | undefined {
    const rule = m.payload.caveats.activation;
    if (!rule) return undefined;
    if (m.activation) return false;
    if (rule.inactivity_days) {
      const principal = chainOf(m.payload.jti)[0]!.payload.iss;
      const since = Math.max(lastSeen.get(principal) ?? 0, m.registeredAt);
      if (now().getTime() - since > rule.inactivity_days * 86400_000) return false;
    }
    return true;
  }

  const env = (): C.VerifyEnv => ({
    now: now(),
    resolveIssuerJwk: issuerJwk,
    issuerAccreditedFor: async (iss, vct) => !!registry.issuers.find((i) => i.id === iss && i.vcts.includes(vct)),
    credentialActive: async (status) => {
      const idx = Number((status as { idx?: number })?.idx);
      return Number.isNaN(idx) || issued.get(idx)?.active !== false;
    },
    mandateState: async (jti) => {
      const m = mandates.get(jti);
      if (!m) return { registered: false, revoked: false, uses: 0, maxUses: 0 };
      return { registered: true, revoked: m.revoked, revokedBy: m.revokedBy, uses: m.uses, maxUses: m.payload.caveats.max_uses, dormant: isDormant(m) };
    },
    agentRegistration: async (did) => {
      const a = registry.agents.find((x) => x.did === did && x.status === 'active');
      return a ? { registered: true, name: a.name, provider: a.provider } : { registered: false };
    },
  });

  // ---------------------------------------------------------------- OVSE sessions
  async function createSession(ovseId: string, purposeCode: string, claimSets: string[][], withPmjay: boolean, base: string, meta?: Record<string, string>) {
    const reg = ovses.find((o) => o.id === ovseId);
    const key = ovseKey[ovseId];
    if (!reg || !key) throw new C.ProtocolError('ovse.unknown');
    const id = C.randomId(9);
    const credentials = [C.claimsQuery('aadhaar', A, claimSets)];
    if (withPmjay) credentials.push(C.claimsQuery('pmjay', P, [['PmjayId', 'Scheme']]));
    const [en, hi] = PURPOSE_TEXT[purposeCode] ?? [C.purposeLabel(purposeCode), C.purposeLabel(purposeCode, 'hi')];
    const { jwt, request } = await C.createRequestObject({
      key: key.privateKey, kid: key.kid, clientId: reg.id, clientName: reg.name, category: reg.categories, state: reg.state,
      responseUri: `${base}/api/ovse/requests/${id}/response`, dcql: { credentials },
      purpose: { code: purposeCode, text_en: en, text_hi: hi, ...(PRESENCE_PURPOSES.has(purposeCode) ? { presence_required: true } : {}) }, now: now(),
    });
    sessions.set(id, { id, ovse: ovseId, jwt, request, status: 'pending', createdAt: Date.now(), meta });
    return { id, request_uri: `${base}/api/ovse/requests/${id}/object`, link: `openid4vp://?client_id=${encodeURIComponent(reg.id)}&request_uri=${encodeURIComponent(`${base}/api/ovse/requests/${id}/object`)}` };
  }

  async function handleResponse(sid: string, vp: C.VpToken) {
    const s = sessions.get(sid);
    if (!s) throw new C.ProtocolError('session.unknown');
    if (s.status !== 'pending') throw new C.ProtocolError('session.used', 'This request was already answered');
    if (s.request.exp * 1000 < now().getTime()) throw new C.ProtocolError('session.expired');
    const reg = ovses.find((o) => o.id === s.ovse)!;
    s.status = 'processing'; // claimed synchronously: a concurrent response for the same nonce is refused above
    const result = await C.verifyPresentation(vp, s.request, { id: reg.id, categories: reg.categories, state: reg.state }, env());
    if (result.ok && result.actor.kind === 'delegate') {
      // Atomic consume on every link: rejects replays and exhausted mandates (double-spend prevention).
      const links = result.actor.chain.map((l) => mandates.get(l.jti)!);
      const bad = links.find((m) => m.consumed.has(result.presentationDigest) || m.uses >= m.payload.caveats.max_uses || m.revoked);
      if (bad) {
        result.ok = false;
        result.error = { code: 'status.consume_failed', message: 'Mandate already used up or replayed' };
        result.checks.push({ id: 'status.consume_failed', ok: false });
      } else {
        for (const m of links) { m.uses += 1; m.consumed.add(result.presentationDigest); await log('mandate.used', m.payload.jti); }
        result.checks.push({ id: 'use_consumed', ok: true, detail: links.map((m) => `${m.payload.label}: ${m.uses}/${m.payload.caveats.max_uses}`).join('; ') });
      }
    }
    s.result = result;
    // A failed attempt (possibly an attacker posting junk to a public request_uri) must not burn the session.
    s.status = result.ok ? 'verified' : 'pending';
    if (!result.ok) return { ...s, status: 'rejected' as const };

    const principalRef = await C.sha256b64u(`${result.principalKeyThumbprint}|${reg.id}`);
    const { jwt: receipt } = await C.createReceipt({
      iss: reg.id, verifier_name: reg.name, purpose: s.request.purpose,
      data: result.credentials.map((c) => ({ vct: c.vct, claims: Object.keys(c.disclosed) })),
      actor: result.actor.kind === 'self' ? { kind: 'self' } : { kind: 'delegate', chain: result.actor.chain.map((l) => l.jti), delegates: result.actor.chain.map((l) => ({ name: l.delegate.name, kind: l.delegate.kind })) },
      principal_ref: principalRef, retentionDays: reg.retention_days, grievance: reg.grievance, presentation_digest: result.presentationDigest,
      outcome: s.meta,
    }, ovseKey[reg.id]!.privateKey, now());
    s.receipt = receipt;
    if (result.actor.kind === 'delegate') {
      const principal = result.actor.chain[0]!.from;
      const parties = new Set([principal, ...result.actor.chain.map((l) => l.from)]);
      for (const did of parties) notify(did, 'mandate.used', { receipt, verifier: reg.name, verifier_hi: reg.name_hi, delegate: result.actor.final.name, delegateKind: result.actor.final.kind, outcome: s.meta ?? {} });
    }
    if (reg.id === 'ovse:nha-enrolment') {
      const d = result.credentials[0]!.disclosed;
      if (d.AgeAbove75 === true || (typeof d.Dob === 'string' && C.ageOn(d.Dob, now()) >= 70)) {
        const code = C.randomId(12);
        offers.set(code, { code, issuer: 'nha', claims: {
          BeneficiaryName: d.ResidentName, PmjayId: `PMJAY-RJ-${C.randomId(4).toUpperCase().replace(/[^A-Z0-9]/g, '7')}`,
          Scheme: 'AB PM-JAY — Ayushman Vay Vandana (70+)', Coverage: '₹5,00,000 per year (senior top-up)', ValidUntil: '2027-12-31', SchemeState: 'RJ',
        } });
        s.offer = code;
      }
    }
    return s;
  }

  const seenAuth = new Map<string, number>();
  /** DID-auth with replay protection: each token (jti) is accepted once within its 5-minute life. */
  async function didAuth(token: string, aud: string) {
    const did = await C.verifyDidAuth(token, aud, now());
    const { jti, exp } = C.peekJwt<{ jti?: string; exp?: number }>(token, 'didauth').payload;
    if (!jti) throw new C.ProtocolError('didauth.no_jti');
    const t = now().getTime();
    for (const [k, e] of seenAuth) if (e * 1000 < t) seenAuth.delete(k);
    if (seenAuth.has(jti)) throw new C.ProtocolError('didauth.replayed', 'This sign-in token was already used');
    seenAuth.set(jti, exp ?? 0);
    return did;
  }
  /** Public views never carry raw Aadhaar data: photos dropped, text masked, age-band booleans kept. */
  const redact = (r?: C.VerificationResult) => r && ({ ...r, credentials: r.credentials.map((cr) => ({ ...cr, disclosed: Object.fromEntries(Object.entries(cr.disclosed).map(([k, v]) =>
    [k, typeof v === 'boolean' ? v : k === 'ResidentImage' ? '[photo received]' : String(v).replace(/(\p{L})[\p{L}\p{M}]*/gu, '$1•••').replace(/\d(?=\d{2})/g, '•')])) })) });

  // ---------------------------------------------------------------- HTTP
  const app = new Hono();
  const baseOf = (url: string) => new URL(url).origin;
  app.onError((e, c) => {
    const code = (e as C.ProtocolError).code ?? 'server.error';
    const status = e instanceof z.ZodError ? 400 : code.startsWith('server') ? 500 : 400;
    return c.json({ error: code, message: e instanceof z.ZodError ? 'Invalid request body' : e.message }, status);
  });
  const body = async <T>(c: { req: { json: () => Promise<unknown> } }, schema: z.ZodType<T>) => schema.parse(await c.req.json());

  app.get('/api/health', (c) => c.json({ ok: true, llm: !!process.env.ANTHROPIC_API_KEY }));
  app.get('/api/registry', (c) => c.json(registry));
  app.get('/api/residents', (c) => c.json(RESIDENTS.map((r) => ({ id: r.id, name: r.ResidentName, name_local: r.LocalResidentName, uid: r.demoUid }))));

  // OID4VCI pre-authorised code flow (simulated face authentication precedes the offer).
  app.post('/api/issuers/uidai/offer', async (c) => {
    const { residentId } = await body(c, z.object({ residentId: z.string().max(40), faceAuth: z.literal(true) }));
    const r = RESIDENTS.find((x) => x.id === residentId);
    if (!r) throw new C.ProtocolError('issuer.resident_unknown', 'Unknown demo resident');
    const code = C.randomId(12);
    offers.set(code, { code, issuer: 'uidai', claims: r.claims(now()), residentId: r.id });
    return c.json({ credential_issuer: C.SIM_ISSUERS.UIDAI, grants: { 'urn:ietf:params:oauth:grant-type:pre-authorized_code': { 'pre-authorized_code': code } } });
  });
  app.post('/api/issuers/token', async (c) => {
    const { code } = await body(c, z.object({ code: z.string().max(64) }));
    const o = offers.get(code);
    if (!o || o.used) throw new C.ProtocolError('issuer.code_invalid', 'Offer code invalid or already used');
    o.used = true; o.token = C.randomId(24); o.nonce = C.randomId(12);
    tokens.set(o.token, o);
    return c.json({ access_token: o.token, token_type: 'Bearer', expires_in: 300, c_nonce: o.nonce, credential_issuer: o.issuer === 'uidai' ? C.SIM_ISSUERS.UIDAI : C.SIM_ISSUERS.NHA });
  });
  app.post('/api/issuers/credential', async (c) => {
    const token = (c.req.header('authorization') ?? '').replace(/^Bearer /, '');
    const o = tokens.get(token);
    if (!o) throw new C.ProtocolError('issuer.token_invalid');
    tokens.delete(token);
    // Batch issuance (OID4VCI `proofs`): one copy per holder key, each with its own id, status index and salts,
    // so the wallet can show a different copy to every verifier (unlinkable, like stealth addresses).
    const { proofs } = await body(c, z.object({ proofs: z.object({ jwt: z.array(z.string().max(4000)).min(1).max(6) }) }));
    const iss = o.issuer === 'uidai' ? C.SIM_ISSUERS.UIDAI : C.SIM_ISSUERS.NHA;
    const k = o.issuer === 'uidai' ? keys.uidai : keys.nha;
    const holderKeys: C.JWK[] = [];
    for (const p of proofs.jwt) {
      const jwk = await C.verifyIssuanceProof(p, iss, o.nonce!, now());
      const tp = await C.thumbprint(jwk);
      if (await Promise.all(holderKeys.map(C.thumbprint)).then((t) => t.includes(tp))) throw new C.ProtocolError('issuer.duplicate_key', 'Each copy needs its own key');
      holderKeys.push(jwk);
    }
    const credentials = [];
    for (const holderJwk of holderKeys) {
      let idx: number;
      do idx = crypto.getRandomValues(new Uint32Array(1))[0]!; while (issued.has(idx));
      issued.set(idx, { active: true, residentId: o.residentId });
      const { token: credential } = await C.issueSdJwt({
        key: k.privateKey, kid: k.kid,
        payload: { iss, vct: o.issuer === 'uidai' ? A : P, id: `urn:uuid:${crypto.randomUUID()}`, cnf: { jwk: holderJwk }, status: { idx, uri: `${baseOf(c.req.url)}/api/issuers/status` } },
        sdClaims: o.claims, now: now(), ttlSeconds: 365 * 86400,
      });
      credentials.push({ credential });
    }
    return c.json({ credentials });
  });

  // OVSE verifier backends
  app.post('/api/ovse/:id/requests', async (c) => {
    const b = await body(c, z.object({ purpose: z.string().max(60), claimSets: z.array(z.array(z.string().max(40)).max(12)).min(1).max(4), withPmjay: z.boolean().optional() }));
    return c.json(await createSession(c.req.param('id'), b.purpose, b.claimSets, !!b.withPmjay, baseOf(c.req.url)));
  });
  app.get('/api/ovse/requests/:rid/object', (c) => {
    const s = sessions.get(c.req.param('rid'));
    if (!s) return c.json({ error: 'session.unknown' }, 404);
    return c.body(s.jwt, 200, { 'content-type': 'application/oauth-authz-req+jwt' });
  });
  app.post('/api/ovse/requests/:rid/response', async (c) => {
    const { vp_token } = await body(c, z.object({ vp_token: z.record(z.array(z.string().max(200_000)).max(1)), state: z.string().optional() }));
    const s = await handleResponse(c.req.param('rid'), vp_token);
    return c.json({ status: s.status, result: s.result, receipt: s.receipt, offer: s.offer });
  });
  app.get('/api/ovse/requests/:rid', (c) => {
    const s = sessions.get(c.req.param('rid'));
    return s ? c.json({ id: s.id, ovse: s.ovse, status: s.status, result: redact(s.result), receipt: s.receipt, request: s.request, meta: s.meta }) : c.json({ error: 'session.unknown' }, 404);
  });
  app.get('/api/ovse/:id/sessions', (c) => c.json([...sessions.values()].filter((s) => s.ovse === c.req.param('id')).sort((a, b) => b.createdAt - a.createdAt).slice(0, 30)
    .map((s) => ({ id: s.id, status: s.status, result: redact(s.result), receipt: s.receipt, purpose: s.request.purpose, meta: s.meta, createdAt: s.createdAt }))));

  // A fraudulent "KYC update" request — self-signed, unregistered, threatening, over-asking.
  app.post('/api/scam/request', async (c) => {
    const id = C.randomId(9);
    const { jwt, request } = await C.createRequestObject({
      key: keys.scam.privateKey, embedJwk: keys.scam.publicJwk, clientId: 'aadhaar-kyc-update-kendra.in', clientName: 'Aadhaar KYC Update Kendra',
      responseUri: `${baseOf(c.req.url)}/api/ovse/requests/${id}/response`,
      dcql: { credentials: [C.claimsQuery('aadhaar', A, [['ResidentName', 'Dob', 'Address', 'MaskedUID', 'ResidentImage']])] },
      purpose: { code: 'kyc.update', text_en: 'URGENT: Your Aadhaar will be suspended within 24 hours. Verify immediately to avoid police action.', text_hi: 'तुरंत: 24 घंटे में आपका आधार निलंबित हो जाएगा। पुलिस कार्रवाई से बचने के लिए अभी सत्यापित करें।' },
      now: now(),
    });
    sessions.set(id, { id, ovse: 'scam', jwt, request, status: 'pending', createdAt: Date.now() });
    return c.json({ id, request_uri: `${baseOf(c.req.url)}/api/ovse/requests/${id}/object` });
  });

  // Mandate status registry + transparency log
  app.post('/api/status/mandates', async (c) => {
    const { jwt } = await body(c, z.object({ jwt: z.string().max(20000) }));
    const payload = await C.verifyMandateJwt(jwt, now());
    if (mandates.has(payload.jti)) throw new C.ProtocolError('status.duplicate');
    if (payload.parent) {
      const chain = [...chainOf(payload.parent).map((m) => m.jwt), jwt];
      const root = chain[0] ? C.decodeMandate(chain[0]) : null;
      if (!root || !mandates.has(payload.parent)) throw new C.ProtocolError('status.parent_unknown', 'Register the parent mandate first');
      await C.verifyMandateChain(chain, C.jwkFromDid(root.iss), now());
      if (chainOf(payload.parent).some((m) => m.revoked)) throw new C.ProtocolError('status.parent_revoked');
    } else {
      await C.verifyMandateChain([jwt], C.jwkFromDid(payload.iss), now());
    }
    // The delegator labels the delegate's kind; a registered agent key can't be passed off as a human.
    if (registry.agents.some((a) => a.did === payload.sub) && payload.delegate.kind !== 'ai_agent') {
      throw new C.ProtocolError('status.agent_mislabelled', 'This delegate is a registered AI agent');
    }
    mandates.set(payload.jti, { jwt, payload, revoked: false, uses: 0, consumed: new Set(), registeredAt: now().getTime() });
    const index = await log('mandate.registered', payload.jti);
    const leaves = logLeaves.slice();
    return c.json({ jti: payload.jti, log_index: index, inclusion_proof: await C.inclusionProof(index, leaves), leaf: C.b64u.encode(leaves[index]!), ...(await treeHead()) });
  });
  app.post('/api/status/mandates/revoke', async (c) => {
    const { jwt } = await body(c, z.object({ jwt: z.string().max(4000) }));
    const peek = C.peekJwt<{ iss: string; jti: string }>(jwt, 'revocation').payload;
    const { payload } = await C.verifyJwt<{ iss: string; mandate: string }>(jwt, C.jwkFromDid(peek.iss), { typ: 'mandate-revocation+jwt', now: now(), errorPrefix: 'revocation' });
    const target = mandates.get(payload.mandate);
    if (!target) throw new C.ProtocolError('status.unknown');
    // The delegator of this link, or anyone above it in the chain, may revoke.
    if (!chainOf(payload.mandate).some((m) => m.payload.iss === payload.iss)) throw new C.ProtocolError('status.not_authorised', 'Only the grantor or an ancestor can revoke');
    target.revoked = true; target.revokedBy = payload.iss;
    await log('mandate.revoked', target.payload.jti);
    const descendants = [...mandates.values()].filter((m) => chainOf(m.payload.jti).includes(target));
    for (const m of descendants) notify(m.payload.sub, 'mandate.revoked', { label: m.payload.label, by: target.payload.iss === payload.iss ? 'grantor' : 'principal' });
    return c.json({ revoked: target.payload.jti, cascaded_to: descendants.length - 1, ...(await treeHead()) });
  });
  app.get('/api/status/mandates/:jti', (c) => {
    const m = mandates.get(c.req.param('jti'));
    if (!m) return c.json({ error: 'status.unknown' }, 404);
    const chain = chainOf(m.payload.jti);
    return c.json({ jti: m.payload.jti, revoked: chain.some((x) => x.revoked), uses: m.uses, max_uses: m.payload.caveats.max_uses, exp: m.payload.exp, dormant: chain.map(isDormant).some((d) => d === true) ? true : chain.some((x) => x.payload.caveats.activation) ? false : undefined });
  });
  app.get('/api/status/log', async (c) => c.json({ ...(await treeHead()), events: logEvents.slice(-50).reverse() }));

  // Relay (ciphertext only) + inbox (DID-authenticated)
  app.post('/api/relay/drops', async (c) => {
    const { ciphertext } = await body(c, z.object({ ciphertext: z.string().max(600_000) }));
    const id = C.randomId(12);
    drops.set(id, { ciphertext, exp: Date.now() + 24 * 3600_000 });
    return c.json({ id });
  });
  app.get('/api/relay/drops/:id', (c) => {
    const d = drops.get(c.req.param('id'));
    return d && d.exp > Date.now() ? c.json({ ciphertext: d.ciphertext }) : c.json({ error: 'drop.unknown' }, 404);
  });
  app.get('/api/inbox', async (c) => {
    const did = await didAuth(c.req.query('auth') ?? '', 'pratinidhi:inbox');
    return c.json(inbox.get(did) ?? []);
  });

  // ---------------------------------------------------------------- Raksha
  // Principal check-in (resets the inactivity clock of incapacity mandates)
  app.post('/api/status/heartbeat', async (c) => {
    const { auth } = await body(c, z.object({ auth: z.string().max(4000) }));
    const did = await didAuth(auth, 'pratinidhi:heartbeat');
    lastSeen.set(did, now().getTime());
    return c.json({ ok: true, at: now().toISOString() });
  });
  async function activate(jti: string, attestation: string) {
    const m = mandates.get(jti);
    if (!m) throw new C.ProtocolError('status.unknown');
    const rule = m.payload.caveats.activation;
    if (!rule) throw new C.ProtocolError('status.not_dormant', 'This mandate has no incapacity switch');
    const att = await C.verifyIncapacityAttestation(attestation, async (iss) => ovses.find((o) => o.id === iss && o.status === 'active' && o.categories.some((cat) => rule.attester_categories.includes(cat)))?.jwk ?? null, now());
    const principal = chainOf(jti)[0]!.payload.iss;
    if (att.sub !== principal || att.mandate !== jti) throw new C.ProtocolError('incapacity.mismatch', 'Attestation is for another person or mandate');
    m.activation = { by: att.iss, basis: att.basis, at: now().toISOString() };
    await log('mandate.activated', jti);
    notify(principal, 'mandate.activated', { label: m.payload.label, by: ovses.find((o) => o.id === att.iss)?.name, basis: att.basis });
    notify(m.payload.sub, 'mandate.activated', { label: m.payload.label, by: ovses.find((o) => o.id === att.iss)?.name, basis: att.basis });
    return m;
  }
  app.post('/api/status/mandates/:jti/activate', async (c) => {
    const { attestation } = await body(c, z.object({ attestation: z.string().max(4000) }));
    const m = await activate(c.req.param('jti'), attestation);
    return c.json({ activated: m.payload.jti, ...m.activation });
  });
  // The demo medical board console: the board (an OVSE run by this server) signs and submits.
  app.post('/api/ovse/ovse:jhunjhunu-medical-board/attest', async (c) => {
    const { mandate, basis } = await body(c, z.object({ mandate: z.string().max(200), basis: z.string().min(5).max(300) }));
    const m = mandates.get(mandate);
    if (!m) throw new C.ProtocolError('status.unknown');
    const attestation = await C.createIncapacityAttestation({ key: keys.ovse.board.privateKey, attester: 'ovse:jhunjhunu-medical-board', principalDid: chainOf(mandate)[0]!.payload.iss, mandate, basis, now: now() });
    await activate(mandate, attestation);
    return c.json({ attestation });
  });
  app.get('/api/status/dormant', (c) => c.json([...mandates.values()].filter((m) => m.payload.caveats.activation).map((m) => ({ jti: m.payload.jti, label: m.payload.label, to: m.payload.delegate.name, dormant: isDormant(m), activation: m.activation }))));

  // Asks: a delegate needs family co-signatures or the principal's proof of life for one specific request.
  app.post('/api/asks', async (c) => {
    const b = await body(c, z.object({ kind: z.enum(['cosign', 'presence']), rid: z.string().max(40), mandate: z.string().max(200).optional(), auth: z.string().max(4000) }));
    const from = await didAuth(b.auth, 'pratinidhi:ask');
    const s = sessions.get(b.rid);
    if (!s || s.status !== 'pending') throw new C.ProtocolError('session.unknown', 'No open request to ask about');
    let to: string[];
    let label = '';
    if (b.kind === 'cosign') {
      const m = b.mandate ? mandates.get(b.mandate) : undefined;
      const rule = m?.payload.caveats.cosign;
      if (!m || !rule) throw new C.ProtocolError('ask.no_cosign_rule');
      if (!chainOf(m.payload.jti).some((x) => x.payload.sub === from)) throw new C.ProtocolError('ask.not_delegate');
      to = rule.signers.filter((d) => d !== from);
      label = m.payload.label;
    } else {
      // Presence goes to the principal of a mandate the asker holds.
      const m = b.mandate ? mandates.get(b.mandate) : undefined;
      if (!m || !chainOf(m.payload.jti).some((x) => x.payload.sub === from)) throw new C.ProtocolError('ask.not_delegate');
      to = [chainOf(m.payload.jti)[0]!.payload.iss];
      label = m.payload.label;
    }
    const id = C.randomId(9);
    asks.set(id, { id, kind: b.kind, rid: b.rid, mandate: b.mandate, to, from, answers: {}, createdAt: Date.now() });
    const reg = ovses.find((o) => o.id === s.ovse);
    const fromName = [...mandates.values()].find((m) => m.payload.sub === from)?.payload.delegate.name ?? 'A family member';
    for (const d of to) notify(d, `${b.kind}.requested`, { ask: id, from: fromName, verifier: reg?.name, verifier_hi: reg?.name_hi, purpose: s.request.purpose, client_id: s.request.client_id, nonce: s.request.nonce, mandate: b.mandate, label });
    return c.json({ id, to: to.length });
  });
  app.post('/api/asks/:id/answer', async (c) => {
    const a = asks.get(c.req.param('id'));
    if (!a) throw new C.ProtocolError('ask.unknown');
    const { token } = await body(c, z.object({ token: z.string().max(4000) }));
    const s = sessions.get(a.rid)!;
    // Check the answer now so the asker gets a clear error; the verifier checks again independently.
    const iss = a.kind === 'cosign' ? C.peekJwt<{ iss: string }>(token, 'approval').payload.iss : a.to[0]!;
    if (!a.to.includes(iss)) throw new C.ProtocolError('ask.not_addressed');
    if (a.kind === 'cosign') {
      await C.verifyJwt(token, C.jwkFromDid(iss), { typ: C.APPROVAL_TYP, now: now(), errorPrefix: 'approval' });
    } else {
      // Presence must be signed by the key the Aadhaar VC is bound to: verified against the root's issuer key.
      await C.verifyPresence(token, C.jwkFromDid(iss), s.request.client_id, s.request.nonce, now());
    }
    a.answers[iss] = token;
    notify(a.from, `${a.kind}.answered`, { ask: a.id, by: iss });
    return c.json({ ok: true, answered: Object.keys(a.answers).length, of: a.to.length });
  });
  app.get('/api/asks/:id', (c) => {
    const a = asks.get(c.req.param('id'));
    return a ? c.json({ id: a.id, kind: a.kind, answers: Object.values(a.answers), answered: Object.keys(a.answers).length, of: a.to.length }) : c.json({ error: 'ask.unknown' }, 404);
  });
  app.post('/api/asks/:id/decline', async (c) => {
    const a = asks.get(c.req.param('id'));
    if (!a) throw new C.ProtocolError('ask.unknown');
    const { auth } = await body(c, z.object({ auth: z.string().max(4000) }));
    const who = await didAuth(auth, 'pratinidhi:ask');
    if (!a.to.includes(who)) throw new C.ProtocolError('ask.not_addressed');
    notify(a.from, `${a.kind}.declined`, { ask: a.id, by: who });
    // A declined co-sign is also flagged to the principal: an early-warning signal of possible coercion.
    if (a.kind === 'cosign' && a.mandate) notify(chainOf(a.mandate)[0]!.payload.iss, 'cosign.declined', { by: who, label: mandates.get(a.mandate)?.payload.label });
    return c.json({ ok: true });
  });

  // Simulated death registration (Civil Registration System → UIDAI): deactivates every copy of the
  // deceased's Aadhaar VC, which stops every mandate rooted in it, pensions and rations included.
  app.post('/api/issuers/uidai/death-registration', async (c) => {
    const { residentId } = await body(c, z.object({ residentId: z.string().max(40) }));
    let n = 0;
    for (const [, v] of issued) if (v.residentId === residentId && v.active) { v.active = false; n++; }
    return c.json({ deactivated: n });
  });

  // Sahayak agent
  app.get('/api/agent', (c) => c.json({
    did: agentDid, name: 'Sahayak AI', llm: !!process.env.ANTHROPIC_API_KEY ? 'claude' : 'rule-based planner',
    mandates: agentState.bundles.map((b) => { const m = C.decodeMandate(b.chain[b.chain.length - 1]!); return { jti: m.jti, label: m.label, from: b.from.name, principal: b.principalName, scope: m.scope, caveats: m.caveats, exp: m.exp, status: mandates.get(m.jti) ? chainOf(m.jti).some((x) => x.revoked) ? 'revoked' : `${mandates.get(m.jti)!.uses}/${m.caveats.max_uses} used` : 'unregistered' }; }),
    tasks: agentState.tasks.slice(-10).reverse(),
  }));
  app.post('/api/agent/accept', async (c) => {
    const { dropId, key } = await body(c, z.object({ dropId: z.string().max(40), key: z.string().max(80) }));
    const d = drops.get(dropId);
    if (!d) throw new C.ProtocolError('drop.unknown');
    const bundle = JSON.parse(await C.openDrop(d.ciphertext, key)) as C.MandateBundle;
    const last = C.decodeMandate(bundle.chain[bundle.chain.length - 1]!);
    if (last.sub !== agentDid) throw new C.ProtocolError('agent.not_for_me', 'This permission letter names a different agent');
    const root = C.decodeMandate(bundle.chain[0]!);
    await C.verifyMandateChain(bundle.chain, C.jwkFromDid(root.iss), now());
    // `from` is unsigned JSON: bind it to the signed chain so only the real grantor can instruct the agent.
    bundle.from = { ...bundle.from, did: last.iss };
    agentState.bundles.push(bundle);
    drops.delete(dropId);
    return c.json({ accepted: last.jti, label: last.label });
  });
  app.post('/api/agent/tasks', async (c) => {
    const { instruction, auth } = await body(c, z.object({ instruction: z.string().min(3).max(500), auth: z.string().max(4000) }));
    // Only a person who handed the agent a permission letter may instruct it, and only to use their letters.
    const principal = await didAuth(auth, 'pratinidhi:agent');
    if (!agentState.bundles.some((b) => b.from.did === principal)) throw new C.ProtocolError('agent.not_authorised', 'You have not given Sahayak any permission letter');
    const task = await runAgentTask(instruction, baseOf(c.req.url), principal);
    agentState.tasks.push(task);
    return c.json(task);
  });

  /**
   * Rule-based planner (Claude can replace the *planning*; tools below enforce the mandate either way):
   * understand → pick mandate → find registered OVSE → book slot → Kavach check → present → report.
   */
  async function runAgentTask(instruction: string, base: string, principal: string) {
    const trace: Array<{ step: string; detail: string; ok: boolean }> = [];
    const t = instruction.toLowerCase();
    const purpose = /eye|cataract|hospital|doctor|appointment|आँख|आंख|मोतियाबिंद|अस्पताल|डॉक्टर/.test(t) ? 'healthcare.appointment'
      : /bank|passbook|pension|बैंक|पासबुक|पेंशन/.test(t) ? 'banking.document_collection' : null;
    trace.push({ step: 'Understand request', detail: purpose ? `Intent: ${C.purposeLabel(purpose)}` : 'Could not map the request to a supported task', ok: !!purpose });
    if (!purpose) return { instruction, ok: false, trace };
    const usable = agentState.bundles.filter((b) => {
      if (b.from.did !== principal) return false;
      const m = C.decodeMandate(b.chain[b.chain.length - 1]!);
      const rec = mandates.get(m.jti);
      return m.scope.purposes.includes(purpose) && rec && !chainOf(m.jti).some((x) => x.revoked) && m.exp * 1000 > now().getTime();
    });
    const bundle = usable[usable.length - 1];
    trace.push({ step: 'Check my permission letters', detail: bundle ? `Using "${C.decodeMandate(bundle.chain[bundle.chain.length - 1]!).label}" from ${bundle.from.name} for ${bundle.principalName}` : 'No active permission covers this task — asking the family to grant one', ok: !!bundle });
    if (!bundle) return { instruction, ok: false, trace };
    const mandate = C.decodeMandate(bundle.chain[bundle.chain.length - 1]!);
    const ovse = ovses.find((o) => o.status === 'active' && o.purposes[purpose] && o.categories.some((cat) => mandate.scope.verifier_categories.includes(cat)) && (!mandate.scope.states || mandate.scope.states.includes(o.state)));
    trace.push({ step: 'Search trust registry', detail: ovse ? `Found ${ovse.name} (registered OVSE, ${ovse.district})` : 'No registered verifier matches the permission letter', ok: !!ovse });
    if (!ovse) return { instruction, ok: false, trace };
    const slot = purpose === 'healthcare.appointment' ? 'Fri 12 Dec, 10:30 — Dr. S. Meena, cataract OPD' : 'Mon 15 Dec, 11:00 — Branch counter 2';
    trace.push({ step: 'Pick earliest slot', detail: slot, ok: true });
    const wantPmjay = !!mandate.scope.claims[P]?.length && purpose === 'healthcare.appointment';
    const claimSets = purpose === 'healthcare.appointment' ? [['ResidentName', 'Dob'], ['ResidentName', 'AgeAbove75']] : [['ResidentName', 'ResidentImage', 'MaskedUID']];
    const sess = await createSession(ovse.id, purpose, claimSets, wantPmjay, base, { booking: slot, booked_by: 'Sahayak AI' });
    const s = sessions.get(sess.id)!;
    trace.push({ step: 'Receive verification request', detail: `Signed OID4VP request from ${ovse.name}`, ok: true });
    const held = bundle.credentials.map((cr, i) => ({ id: String(i), vct: cr.vct, sdJwt: cr.sdJwt }));
    const { trust } = await C.inspectRequestObject(s.jwt, async (id) => ovses.find((o) => o.id === id)?.jwk ?? null, now());
    const a = await C.assessRequest({ request: s.request, trust, registration: ovse, held, mandateScope: mandate.scope, now: now() });
    trace.push({ step: 'Kavach check against my mandate', detail: `${a.verdict.toUpperCase()}: ${a.findings.map((f) => C.explainFinding(f, 'en')).join(' ') || 'Request is within the permission letter.'}`, ok: a.canShare });
    if (!a.canShare) { s.status = 'rejected'; return { instruction, ok: false, trace }; }
    const vp = await C.buildVpToken({
      request: s.request, key: keys.agent.privateKey, now: now(), chain: bundle.chain,
      selections: a.plan.map((p) => ({ queryId: p.queryId, sdJwt: held.find((h) => h.vct === p.vct)!.sdJwt, claims: p.claims })),
    });
    trace.push({ step: 'Present on behalf of principal', detail: `Shared only: ${a.plan.map((p) => p.claims.map((cl) => C.claimLabel(p.vct, cl)).join(', ')).join(' + ')}`, ok: true });
    const done = await handleResponse(sess.id, vp);
    trace.push({ step: 'OVSE verdict', detail: done.status === 'verified' ? `Verified. Booked: ${slot}. Consent receipt issued; ${bundle.principalName} notified.` : `Rejected: ${done.result?.error?.message}`, ok: done.status === 'verified' });
    return { instruction, ok: done.status === 'verified', trace, session: sess.id, ts: now().toISOString() };
  }

  return { app, keys };
}
