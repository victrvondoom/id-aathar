# Pratinidhi — verifiable delegation for Aadhaar VCs (design)

Date: 2026-12-08 · Target: UIDAI ID'athon on Aadhaar VC 2.0 (Round 1 closes 2026-12-20, demo day 2027-01-28)

## 1. Intent and the why

India runs on proxies. A 73-year-old mother's son books her hospital visit, a CSC operator files a
pension life-certificate, a parent consents for a child's app, and — from 2026 — AI agents start
acting for citizens. Today every one of these delegations is an **unverifiable authority letter plus
a photocopy of the full Aadhaar (or a shared OTP)**. The verifier cannot tell *who* is acting, *on
whose behalf*, *for what*, or *until when*; the principal cannot see or stop it. That gap is the root
of OTP-sharing fraud, Aadhaar photocopy misuse and, soon, unaccountable AI agents.

Aadhaar VCs make the *principal's* identity verifiable. **Pratinidhi** (प्रतिनिधि, "representative",
the same word in Hindi, Marathi, Bengali, Kannada, Telugu, Tamil) makes the *delegation* verifiable:

> A citizen gives a person or an AI agent a signed, scoped, time-boxed, use-limited, revocable
> **mandate** rooted in their Aadhaar VC. The delegate can only ever disclose the claims the mandate
> carries; any OVSE can verify the whole chain offline-capable; every use pings the citizen, lands in
> a tamper-evident consent ledger, and can be killed with one tap.

UPI made agentic *payments* possible (NPCI pilots, 2025). Pratinidhi is the matching agentic
*identity* layer for Aadhaar.

## 2. Goals, non-goals, anti-goals

Goals
- End-to-end working PoC: issuance → storage → presentation → verification, direct and delegated.
- Demonstrate the brief's encouraged capabilities: selective disclosure, composite credentials, QR
  proximity, consent-driven sharing, open standards, and **Agentic AI on both sides** (holder-side
  guardian + delegate agent; verifier-side explanation).
- A user journey an elderly Hindi-speaking user can follow (large type, voice readout, plain words).
- A swap-in adapter boundary so the simulated UIDAI issuer can be replaced by the real Aadhaar VC
  test environment in Round 2.

Non-goals
- Production key management, real biometrics, real UIDAI/NHA integration, BLE/NFC transport.
- A blockchain. We reuse blockchain *mechanisms*, not chains, tokens or gas.

Anti-goals (failure even if it "works")
- An AI agent that can see or leak more than the mandate allows (prompt-injection must not widen scope).
- Any PII sent to an LLM. The AI layer only ever sees claim *names* and verifier metadata.
- Impersonating UIDAI/NHA branding. Simulated issuers are labelled "simulated" everywhere.
- Fake success states: every green tick in the UI is backed by a real cryptographic check.

## 3. Web3 mechanisms → Aadhaar VC adaptations

| Web3 mechanism (hackathon-proven) | Pratinidhi adaptation |
|---|---|
| ERC-7710 delegations + caveat enforcers, session keys | Mandate credentials with caveats: claims, purposes, verifier categories, states, expiry, max uses, redelegation depth |
| UCAN / object-capability attenuation | Redelegation may only *narrow* scope (Kamla → Ravi → AI agent); verified link by link |
| Nullifier sets (Semaphore, World ID) / double-spend prevention | Mandate use registry: each presentation digest consumed once, per-mandate use counters enforced across all verifiers |
| revoke.cash (token-approval revocation) | "Permissions" screen: every active mandate, one-tap revoke cascading to sub-delegations |
| Wallet tx simulation + phishing warnings (Blockaid, Rabby) | **Kavach**: pre-share simulation of a request — verifier registration, purpose-vs-claims proportionality, scam language, minimisation via DCQL claim sets |
| ERC-8004 agent identity registry / Know-Your-Agent | Trust registry lists AI agents and providers; OVSEs reject unregistered agents |
| Certificate-transparency / on-chain event log | Hash-only, append-only Merkle log of mandate events with signed tree heads + inclusion proofs (no PII on log) |
| On-chain attestations / receipts | OVSE-signed consent receipts (DPDP Act 2023, ISO/IEC TS 27560-shaped) in a holder-side hash-chained ledger |
| Google AP2 intent mandates (VC-based) | Same shape, for identity: the agent carries a user-signed mandate, not the user's credentials |

## 4. Approaches considered

1. **Pure demo UI with mocked crypto** — fastest, but fails the "real behaviour" bar and the judges'
   technical scrutiny. Rejected.
2. **Use OpenWallet Foundation sd-jwt-js for everything** — standard library, but delegated key
   binding (KB-JWT signed by a delegate with a mandate chain) needs custom verification anyway, and
   the 0.2x API is unfamiliar. Partially used: as an **interop test oracle** only.
3. **Own minimal SD-JWT VC + OID4VCI/OID4VP subset in an isomorphic TypeScript core (chosen).**
   Flat claims, ES256 via `jose`, WebCrypto keys. Small enough to test exhaustively, identical code in
   browser wallet, server verifiers and the agent runtime.

## 5. Architecture

```
apps/web (React+Vite)          apps/server (Hono on Node, tsx)            packages/core (isomorphic TS)
 /wallet/:profile  ──OID4VCI──▶ /issuers/uidai, /issuers/nha (simulated)   sd-jwt, oid4vci, oid4vp+dcql,
 /agent            ──OID4VP───▶ /ovse/:id  (verifier backends + receipts)   mandates (issue/attenuate/verify),
 /ovse/:id         ◀──SSE────── /registry (trust registry, KYA, Merkle log) kavach policy engine,
 /registry                      /status (mandate revocation + use counter)  consent receipts, ledger,
 /                              /relay (E2E-encrypted drops, DID-auth inbox) did:jwk, crypto utils
                                /agent (Sahayak runtime; Claude optional)
```
- One Node process, logically separate services with separate keys and base paths. JSON-file store
  (`data/`), atomic writes; swap for Postgres later.
- Wallet keys: WebCrypto ECDSA P-256, `extractable:false`, stored in IndexedDB per profile; holder
  identifier `did:jwk`. Server never sees holder private keys.
- Trust anchor = the trust registry: issuer keys, OVSE keys + registered purposes/allowed claims, agent
  registrations. Issuer identifiers are stable URIs under `https://sim.pratinidhi.local/...`, resolved
  through the registry (like EUDI trusted lists), so host changes do not break verification.

## 6. Protocol decisions

**Aadhaar VC (simulated)** — SD-JWT VC, header `{alg:ES256, typ:"dc+sd-jwt", kid}`; payload `iss, iat,
exp, vct, cnf.jwk, status.status_list{idx,uri}, _sd_alg:"sha-256", _sd[]` (sorted, with decoys).
Selectively disclosable: `name, name_local, dob, gender, photo, address{…}, district, state, pincode,
aadhaar_masked, age_over_18, age_over_60, age_over_70`. Derived age booleans and coarse location
claims exist so wallets can minimise. Composite partner: NHA-simulated "Ayushman Vay Vandana" card
(`beneficiary_name, pmjay_id, scheme, coverage, valid_until, state`), issued only after the wallet
presents its Aadhaar VC (`name, age_over_70`) — Aadhaar VC used to onboard to another issuer.

**Issuance** — OID4VCI pre-authorised code: (simulated face-auth) → credential offer → `/token` →
access token + `c_nonce` → credential request with proof JWT (`typ:openid4vci-proof+jwt`, holder key,
`aud`=issuer, `nonce`) → SD-JWT VC bound to that key.

**Presentation** — OID4VP subset: signed request object (`typ:oauth-authz-req+jwt`, signed by the
OVSE's registered key) by reference (`openid4vp://?client_id=…&request_uri=…`), `response_mode:
direct_post`, `dcql_query` with optional `claim_sets` (Kavach picks the most private satisfiable set),
`nonce`, `state`, plus `purpose{code,text_en,text_hi}`. Response `vp_token = {<dcql id>: [<sd-jwt~kb>]}`.
KB-JWT `{typ:kb+jwt}` payload `{iat, aud:client_id, nonce, sd_hash}`.

**Mandate** — JWS `typ:"pratinidhi-mandate+jwt"`, payload `{iss: did:jwk(delegator), sub:
did:jwk(delegate), jti, iat, nbf, exp, vct:"urn:pratinidhi:mandate:1", cnf.jwk(delegate), parent
(jti|null), depth, delegate{kind:"human"|"ai_agent", name, agent_id?}, scope{claims{<vct>:[…]},
purposes[], verifier_categories[], states[]}, caveats{max_uses, can_redelegate, max_depth},
status{uri}}`. The delegate receives the SD-JWT issuer part plus **only the disclosures in scope** —
scope is enforced cryptographically, not by policy. Hand-off is AES-GCM encrypted with the key in the
URL fragment; the relay stores ciphertext only.

**Delegated presentation** — same vp_token, but the KB-JWT is signed by the final delegate and carries
`pratinidhi.chain = [mandate₀ … mandateₙ]`. Verifier checks: issuer sig → `cnf` == mandate₀.iss key →
each link signed by previous `sub` with `parent` linkage → attenuation (scope ⊆ parent, exp ≤ parent,
max_uses ≤ parent, depth ≤ max_depth) → KB signed by last `cnf` → disclosed ⊆ effective scope →
purpose/category/state allowed → final agent registered (KYA) → no link revoked → consume one use on
every link atomically (rejects replays and exhausted mandates). Composite presentations must share the
same holder key and chain.

**Status & log** — mandate registry: delegator registers mandate (signed), delegator (or any
ancestor) revokes with a signed message; revocation cascades. Every register/revoke/consume event is
hashed into an RFC 6962-style Merkle log; signed tree heads; inclusion proofs returned to wallets.

**Consent receipt** — JWS by the OVSE: `{jti, iss, iat, purpose, data[{vct, claims}], actor{kind,
chain, delegate_name}, retention{days, delete_by}, legal_basis, grievance, presentation_digest}`.
Erasure request: holder-signed → OVSE-signed erasure confirmation. Holder ledger: hash-chained
entries (`prev`, `hash` over canonical JSON); integrity check in UI.

**Kavach** — deterministic findings engine (unsigned/invalid request, unregistered/suspended verifier,
unregistered purpose, over-ask vs registered allowed claims, sensitive claims with a predicate
alternative, scam/urgency language EN+HI, expired request, out-of-mandate scope) → verdict
`safe|caution|danger`. Explanations: templated EN/HI; if `ANTHROPIC_API_KEY` is set, Claude rewrites
them from findings JSON only (no PII).

**Agent (Sahayak)** — server runtime with its own registered key. Tools: `list_mandates,
search_services, get_slots, start_booking, evaluate_request, present, notify_principal`. Claude
tool-use loop when a key is configured; otherwise a labelled rule-based planner runs the same tools.
LLM proposes, cryptography disposes: tools enforce mandate scope regardless of model output.

## 7. Hero journey (demo video)

1. Kamla Devi (73, Jhunjhunu, Hindi) gets her Aadhaar VC (simulated face-auth) and her Vay Vandana
   card (issued after presenting Aadhaar VC).
2. She gives son Ravi (Bengaluru) a mandate: name, photo, 70+ status, PM-JAY card → registered
   PM-JAY hospitals → appointments → 30 days → 3 uses → may redelegate once.
3. Ravi redelegates a narrower mandate to Sahayak AI: 1 use, 48 h.
4. Ravi types (Hindi or English) "book Amma's earliest cataract check-up near Jhunjhunu". The agent
   searches the registry, picks a slot, receives the hospital's request, runs Kavach against its
   mandate, presents the delegated VP.
5. The hospital console shows the verified chain UIDAI → Kamla → Ravi → Sahayak → Hospital, what was
   and wasn't disclosed, and issues a consent receipt.
6. Kamla's phone speaks in Hindi who used her data, for what. She revokes Ravi's mandate; the agent's
   next attempt fails at the hospital (cascade).
7. Scam check: a fake "KYC update" QR asks for everything with a threat; Kavach blocks it.

## 8. Left to the builder / open items
- Real Aadhaar VC field names and format: adapter in `packages/core/src/aadhaar-adapter.ts` (to be
  aligned with research in `.agent/research-aadhaar-vc.md`).
- Batch issuance / pairwise keys for unlinkability across OVSEs (known SD-JWT correlation limit).
- Offline animated-QR presentation; BLE/NFC transports.
