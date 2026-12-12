/**
 * Simulated residents for the control room (demo builds only).
 *
 * Nothing here is an animation: three simulated people (a principal and two family members) hold real keys and talk to
 * this server through its own public API, exactly as wallets do. The verifier, the mandate registry and the
 * transparency log decide every outcome. A refused presentation is refused by the verifier's real checks. A question in
 * "Needs you" is a real co-sign ask, and answering it signs a real approval.
 *
 * Each tick first finishes the requests opened on the previous tick, then opens one more, so a request is visible
 * while it waits. Scenarios rotate in a fixed order, so every kind of event shows up within one cycle.
 */
import * as C from '@pratinidhi/core';

export type SimCall = (method: 'GET' | 'POST', path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; json: any; text: string }>;
export type SimEvent = { at: string; kind: string; ok: boolean | null; source: string; detail: string };

type Person = { name: string; key: C.SigningKey & { publicKey: CryptoKey }; did: string };
type Letter = { jwt: string; payload: C.MandatePayload };
type Job = {
  scenario: Scenario; rid: string; requestUri: string; source: string; claims: string[];
  presenter: 'self' | 'delegate'; letter?: Letter; ask?: string;
};
type Scenario = 'self' | 'delegate' | 'ration' | 'no-presence' | 'revoked' | 'out-of-scope' | 'cosign' | 'scam' | 'exhausted';

const ORDER: Scenario[] = ['delegate', 'self', 'ration', 'cosign', 'revoked', 'delegate', 'scam', 'out-of-scope', 'no-presence', 'exhausted'];
const A = C.VCT.AADHAAR;
const DAY = 86400_000;
const MAX_OPEN_ASKS = 3;
const BANK = 'ovse:aravali-kisan-bank', HOSPITAL = 'ovse:drishti-eye-hospital', PENSION = 'ovse:rj-pension-office', FPS = 'ovse:fps-jhunjhunu-112';

const SCOPES = {
  bank: { claims: { [A]: ['ResidentName', 'MaskedUID'] }, purposes: ['banking.document_collection'], verifier_categories: ['bank'], states: ['RJ'] },
  nominee: { claims: { [A]: ['ResidentName', 'MaskedUID'] }, purposes: ['pension.life_certificate', 'pds.ration_collection'], verifier_categories: ['pension', 'fps'], states: ['RJ'] },
  withdrawal: { claims: { [A]: ['ResidentName', 'MaskedUID'] }, purposes: ['banking.high_value_withdrawal'], verifier_categories: ['bank'], states: ['RJ'] },
} satisfies Record<string, C.MandateScope>;

export function createSimulator(opts: { call: SimCall; origin: string; now: () => Date }) {
  const { call, now } = opts;
  let ready: Promise<{ kamla: Person; ravi: Person; meena: Person; aadhaar: string }> | null = null;
  let busy = false;
  let turn = 0;
  let rounds = 0;
  let blockedOnPhone = 0;
  const jobs: Job[] = [];
  const letters: Partial<Record<'bank' | 'nominee', Letter>> = {};
  const rids = new Set<string>();
  const asks = new Map<string, Job>();
  const events: SimEvent[] = [];
  let registryCache: C.RegistrySnapshot | null = null;

  const ok = (r: { status: number; json: any }, what: string) => {
    if (r.status >= 300) throw new Error(`${what} failed: ${r.status} ${r.json?.error ?? ''}`);
    return r.json;
  };
  const event = (kind: string, ok: boolean | null, source: string, detail: string) => {
    events.push({ at: now().toISOString(), kind, ok, source, detail });
    if (events.length > 60) events.splice(0, events.length - 60);
  };
  const person = async (name: string): Promise<Person> => {
    const key = await C.generateSigningKey(false);
    return { name, key, did: C.didFromJwk(key.publicJwk) };
  };
  const registry = async () => (registryCache ??= ok(await call('GET', '/api/registry'), 'registry') as C.RegistrySnapshot);

  async function setup() {
    const [kamla, ravi, meena] = await Promise.all([person('Kamla Devi'), person('Ravi Kumar'), person('Meena Sharma')]);
    // Kamla's Aadhaar card comes from the simulated UIDAI issuer, through the same OID4VCI flow a wallet uses.
    const offer = ok(await call('POST', '/api/issuers/uidai/offer', { residentId: 'kamla', faceAuth: true }), 'offer');
    const tok = ok(await call('POST', '/api/issuers/token', { code: offer.grants['urn:ietf:params:oauth:grant-type:pre-authorized_code']['pre-authorized_code'] }), 'token');
    const proof = await C.createIssuanceProof({ key: kamla.key.privateKey, jwk: kamla.key.publicJwk, issuer: C.SIM_ISSUERS.UIDAI, nonce: tok.c_nonce, now: now() });
    const cred = ok(await call('POST', '/api/issuers/credential', { proofs: { jwt: [proof] } }, { authorization: `Bearer ${tok.access_token}` }), 'credential');
    event('credential.issued', true, 'uidai', 'Simulated UIDAI issued an Aadhaar card to Kamla (simulated resident)');
    return { kamla, ravi, meena, aadhaar: cred.credentials[0].credential as string };
  }
  const people = () => (ready ??= setup().catch((e) => { ready = null; throw e; }));

  async function grant(to: Person, scope: C.MandateScope, label: string, maxUses: number, cosign?: string[]): Promise<Letter> {
    const { kamla } = await people();
    const t = now();
    const letter = await C.issueMandate({
      delegatorKey: kamla.key.privateKey, delegatorJwk: kamla.key.publicJwk, delegateJwk: to.key.publicJwk,
      delegate: { kind: 'human', name: `${to.name} (sim)` }, scope,
      caveats: { max_uses: maxUses, can_redelegate: false, max_depth: 1, allow_agents: false, ...(cosign ? { cosign: { threshold: 2, signers: cosign } } : {}) },
      label: `${label} (simulated)`, validFrom: t, validUntil: new Date(t.getTime() + 7 * DAY), statusBaseUri: `${opts.origin}/api/status/mandates`, now: t,
    });
    ok(await call('POST', '/api/status/mandates', { jwt: letter.jwt }), 'register letter');
    event('mandate.registered', true, 'registry', `Kamla gave ${to.name} a letter: ${label}`);
    return letter;
  }
  async function standing(kind: 'bank' | 'nominee') {
    const { ravi, meena } = await people();
    const cur = letters[kind];
    if (cur) {
      const st = await call('GET', `/api/status/mandates/${encodeURIComponent(cur.payload.jti)}`);
      if (st.status === 200 && !st.json.revoked && st.json.uses < st.json.max_uses && st.json.exp * 1000 > now().getTime() + DAY) return cur;
    }
    letters[kind] = kind === 'bank'
      ? await grant(ravi, SCOPES.bank, 'Collect pension passbook', 20)
      : await grant(meena, SCOPES.nominee, 'Pension certificate & ration', 20);
    return letters[kind]!;
  }

  async function open(source: string, purpose: string, claims: string[]) {
    const s = ok(await call('POST', `/api/ovse/${encodeURIComponent(source)}/requests`, { purpose, claimSets: [claims] }), 'open request');
    rids.add(s.id);
    if (rids.size > 2000) rids.delete(rids.values().next().value!);
    return { rid: s.id as string, requestUri: new URL(s.request_uri).pathname };
  }

  /** Open one request (or play one wallet-side event). */
  async function start(scenario: Scenario) {
    const { ravi, meena } = await people();
    switch (scenario) {
      case 'self': {
        const s = await open(HOSPITAL, 'healthcare.appointment', ['ResidentName', 'AgeAbove75']);
        jobs.push({ scenario, ...s, source: HOSPITAL, claims: ['ResidentName', 'AgeAbove75'], presenter: 'self' });
        break;
      }
      case 'delegate': case 'out-of-scope': case 'exhausted': {
        const letter = scenario === 'exhausted' ? await grant(ravi, SCOPES.bank, 'One passbook visit', 1) : await standing('bank');
        // Out of scope: the bank letter is presented at the ration shop by a wallet that skips its own Kavach check.
        const target = scenario === 'out-of-scope' ? FPS : BANK;
        const purpose = scenario === 'out-of-scope' ? 'pds.ration_collection' : 'banking.document_collection';
        const s = await open(target, purpose, ['ResidentName', 'MaskedUID']);
        jobs.push({ scenario, ...s, source: target, claims: ['ResidentName', 'MaskedUID'], presenter: 'delegate', letter });
        if (scenario === 'exhausted') {
          // The same one-use letter is used for a second request straight after: the second must be refused.
          const again = await open(BANK, purpose, ['ResidentName', 'MaskedUID']);
          jobs.push({ scenario, ...again, source: BANK, claims: ['ResidentName', 'MaskedUID'], presenter: 'delegate', letter });
        }
        break;
      }
      case 'ration': case 'no-presence': {
        const letter = await standing('nominee');
        const [source, purpose] = scenario === 'ration' ? [FPS, 'pds.ration_collection'] : [PENSION, 'pension.life_certificate'];
        const s = await open(source, purpose, ['ResidentName', 'MaskedUID']);
        // Meena presents; a life certificate needs Kamla's own proof of presence, which this wallet does not have.
        jobs.push({ scenario, ...s, source, claims: ['ResidentName', 'MaskedUID'], presenter: 'delegate', letter });
        break;
      }
      case 'revoked': {
        const letter = await grant(ravi, SCOPES.bank, 'Passbook (to be cancelled)', 3);
        const { kamla } = await people();
        const rev = await C.createRevocation({ key: kamla.key.privateKey, jwk: kamla.key.publicJwk, mandate: letter.payload.jti, now: now() });
        ok(await call('POST', '/api/status/mandates/revoke', { jwt: rev }), 'revoke');
        event('mandate.revoked', true, 'registry', 'Kamla cancelled the letter she gave Ravi');
        // A stolen or out-of-date wallet still holds the letter and tries it at the bank.
        const s = await open(BANK, 'banking.document_collection', ['ResidentName', 'MaskedUID']);
        jobs.push({ scenario, ...s, source: BANK, claims: ['ResidentName', 'MaskedUID'], presenter: 'delegate', letter });
        break;
      }
      case 'cosign': {
        if ([...asks.values()].length >= MAX_OPEN_ASKS) return start('delegate');
        const letter = await grant(ravi, SCOPES.withdrawal, 'Large withdrawal, Meena co-signs', 2, [ravi.did, meena.did]);
        const s = await open(BANK, 'banking.high_value_withdrawal', ['ResidentName', 'MaskedUID']);
        const auth = await C.createDidAuth({ key: ravi.key.privateKey, jwk: ravi.key.publicJwk, aud: 'pratinidhi:ask', now: now() });
        const a = ok(await call('POST', '/api/asks', { kind: 'cosign', rid: s.rid, mandate: letter.payload.jti, auth }), 'ask');
        const job: Job = { scenario, ...s, source: BANK, claims: ['ResidentName', 'MaskedUID'], presenter: 'delegate', letter, ask: a.id };
        asks.set(a.id, job);
        event('cosign.requested', null, BANK, 'Ravi asks Meena to co-sign a ₹80,000 withdrawal for Kamla');
        break;
      }
      case 'scam': {
        // The fake "KYC update" request is checked on the phone. Kavach refuses it before anything leaves the wallet.
        const s = ok(await call('POST', '/api/scam/request', {}), 'scam request');
        const jwt = (await call('GET', new URL(s.request_uri).pathname)).text;
        const reg = await registry();
        const { request, trust } = await C.inspectRequestObject(jwt, async (id) => reg.ovses.find((o) => o.id === id)?.jwk ?? null, now());
        const { aadhaar } = await people();
        const a = await C.assessRequest({ request, trust, registration: null, held: [{ id: '0', vct: A, sdJwt: aadhaar }], registry: reg, now: now() });
        if (!a.canShare) blockedOnPhone += 1;
        event('wallet.blocked', !a.canShare, 'scam', a.canShare ? 'Kavach did not block the fake KYC request' : `Kavach blocked "${request.client_metadata?.client_name ?? request.client_id}" on the phone: ${a.verdict}`);
        break;
      }
    }
  }

  /** Present for an open request and return the verifier's answer. */
  async function finish(job: Job, approvals: string[] = []) {
    const { kamla, ravi, meena, aadhaar } = await people();
    const jwt = (await call('GET', job.requestUri)).text;
    const reg = await registry();
    const { request } = await C.inspectRequestObject(jwt, async (id) => reg.ovses.find((o) => o.id === id)?.jwk ?? null, now());
    const presenter = job.presenter === 'self' ? kamla : job.letter?.payload.sub === meena.did ? meena : ravi;
    const vp = await C.buildVpToken({
      request, key: presenter.key.privateKey, now: now(), ...(job.letter ? { chain: [job.letter.jwt] } : {}), ...(approvals.length ? { approvals } : {}),
      selections: [{ queryId: 'aadhaar', sdJwt: aadhaar, claims: job.claims }],
    });
    const r = await call('POST', `/api/ovse/requests/${encodeURIComponent(job.rid)}/response`, { vp_token: vp, state: request.state });
    const verified = r.json?.status === 'verified';
    const code = r.json?.result?.error?.code ?? r.json?.error ?? null;
    const who = job.letter ? `${presenter.name} for Kamla` : 'Kamla';
    event(verified ? 'presentation.verified' : 'presentation.refused', verified, job.source, verified ? `${who}: verified` : `${who}: refused (${code ?? 'unknown'})`);
    return { verified, code };
  }

  return {
    rids,
    /** Answer a simulated co-sign ask as Meena. */
    async answer(id: string, decision: 'approve' | 'decline') {
      const job = asks.get(id);
      if (!job) throw new C.ProtocolError('ask.unknown', 'This question is not one the simulated family can answer');
      const { meena } = await people();
      if (decision === 'decline') {
        const auth = await C.createDidAuth({ key: meena.key.privateKey, jwk: meena.key.publicJwk, aud: 'pratinidhi:ask', now: now() });
        ok(await call('POST', `/api/asks/${encodeURIComponent(id)}/decline`, { auth }), 'decline');
        asks.delete(id);
        event('cosign.declined', false, job.source, 'Meena declined; the withdrawal was not attempted');
        return { decision, verified: false };
      }
      const jwt = (await call('GET', job.requestUri)).text;
      const reg = await registry();
      const { request } = await C.inspectRequestObject(jwt, async (rid) => reg.ovses.find((o) => o.id === rid)?.jwk ?? null, now());
      const token = await C.createApproval({ key: meena.key.privateKey, jwk: meena.key.publicJwk, mandate: job.letter!.payload.jti, clientId: request.client_id, nonce: request.nonce, purpose: request.purpose.code, now: now() });
      ok(await call('POST', `/api/asks/${encodeURIComponent(id)}/answer`, { token }), 'answer');
      asks.delete(id);
      event('cosign.approved', true, job.source, 'Meena approved the withdrawal');
      const r = await finish(job, [token]);
      return { decision, ...r };
    },
    isSimAsk: (id: string) => asks.has(id),
    async tick() {
      if (busy) return { busy: true, rounds };
      busy = true;
      try {
        await people();
        // Questions the server has let expire (an hour unanswered) are forgotten here too.
        for (const id of [...asks.keys()]) if ((await call('GET', `/api/asks/${encodeURIComponent(id)}`)).status === 404) asks.delete(id);
        for (const job of jobs.splice(0)) {
          try { await finish(job); } catch (e) { event('sim.error', false, job.source, `Could not finish: ${(e as Error).message}`.slice(0, 200)); }
        }
        const scenario = ORDER[turn % ORDER.length]!;
        turn += 1;
        try { await start(scenario); } catch (e) { event('sim.error', false, 'sim', `Could not start ${scenario}: ${(e as Error).message}`.slice(0, 200)); }
        rounds += 1;
        return { busy: false, rounds };
      } finally { busy = false; }
    },
    state: () => ({ rounds, waiting: jobs.length, open_asks: asks.size, blocked_on_phone: blockedOnPhone, events: events.slice(-20).reverse() }),
  };
}
