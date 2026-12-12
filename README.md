# Pratinidhi · प्रतिनिधि

**An Aadhaar Verifiable Credential wallet for the people who need it most: consent you can hand over and take back, a card you can't lose, and an Aadhaar you can bring in from the QR already on your card.** Built for UIDAI's ID'athon on Aadhaar Verifiable Credentials 2.0.

> Demo only. The UIDAI and NHA issuers are **simulated**, and every resident, hospital, bank, shop and office is fictional. Not affiliated with UIDAI or NHA.

## The six stories

| Story | What happens | Where |
|---|---|---|
| **1. Permission letters** | Kamla, 76, in Jhunjhunu lets her son Ravi in Bengaluru, or an AI agent he picks, book her cataract appointment. The hospital sees only her name, "age above 75" and her Ayushman ID. She cancels the whole chain with one tap. | `/wallet/kamla` → `/wallet/ravi` → `/agent` → `/ovse` |
| **2. Raksha (protection)** | A ₹80,000 withdrawal needs two family members; a pension needs Kamla's own fresh proof of life; a sleeping letter wakes only on a medical board certificate; a registered death stops everything. | `/raksha` |
| **3. Stolen phone, no signal** | Kamla's guardians move her Aadhaar to a new phone; the offline ration shop refuses the thief's phone and serves Kamla, QR to QR. Then 21 real attacks are run live. | `/shop`, `/attacks` |
| **4. Real Aadhaar in** | Meena scans the UIDAI-signed Secure QR on her own Aadhaar card. Her phone checks the signature offline, she confirms her registered mobile with a one-time code, and her Aadhaar VC appears. A bank asks for more: one face check upgrades it. | `/wallet/meena`, `/raksha` |
| **5. Seva: choose the errand first** | Pick a service, privately check which cards and fields it needs, resolve a missing card or assurance upgrade, then review the exact signed request in the wallet. The receipt records the policy used. Sahayak uses the same policies under its existing permission letters. | `/services`, `/agent` |
| **6. My services: come back to your requests** | Keep separate attempts, inspect last-observed service status and checked receipts, and follow up without repeating consent. Saved observations remain available when live status cannot be read. | `/activity` |

## Seva: from an errand to the minimum evidence

Seva connects the existing protocol features into a service journey. Its English/Hindi navigator reads the selected resident's own cards in IndexedDB. Browsing and planning send no credential tokens, values or wallet inventory to the server. It explains required fields, missing evidence, assurance, retention and next steps. A local **ready** result is a preparation check; the verifier independently checks the signed presentation before recording success.

| Demo service | Fields requested | Additional step |
|---|---|---|
| Ayushman enrolment | Name, issuer-provided `AgeAbove75`, state | This demonstration requires the age predicate to be true; it does not implement every rule of the real 70+ scheme |
| Eye appointment | Name, `AgeAbove75`, Ayushman ID, scheme | Get a missing demo Ayushman credential first |
| Bank passbook collection | Name, masked Aadhaar reference | The demo bank requires high assurance; a Secure QR card reaches the wallet's simulated upgrade flow |
| Pension certificate | Name, masked Aadhaar reference | The principal's presence requirement remains explicit |
| Ration collection | Name, masked Aadhaar reference | Credential verification alone does not establish ration entitlement |

The server publishes five versioned policies at `GET /api/services`. Creating a request sends only `{ policyVersion, policyDigest }` to `POST /api/services/:id/requests`. The server derives the verifier, purpose and exact query from its own policy; changed policies require another review. The signed request and successful consent receipt both carry the service ID, policy version and digest. Required age predicates are checked on verified issuer claims before a mandate use is consumed or a receipt is issued.

Sahayak's existing hospital and bank tasks use the same policies and report their minimum-evidence plan before presenting under their existing mandates. The navigator itself uses the chosen resident's own cards and does not automatically switch to another person's mandate.

### Evidence and outcome: verified is not done

After consent, Seva shows an **evidence and service status** panel with six separately sourced dimensions:

- service planned
- consent (who approved: the resident, or which helper or agent, under which permission letter)
- identity and card verification
- service-policy conditions
- sent to the service
- service outcome

A device plan is visibly a dashed "preview · not verified". The outcome becomes **confirmed** only when the server holds a response from the service adapter. In this build that adapter is a clearly labelled **simulated** desk; you can set it to confirm, stay pending or fail. Failures come with recovery guidance.

The panel links to the service ID, policy version and digest, request reference and consent receipt. The wallet now checks the receipt's signature against a known registry key, its structure and expected context as well as its `jti` and SHA-256. It exposes no claim values or tokens. The signed receipt format is unchanged.

The eye-appointment flow is now guided end to end:

1. A missing Aadhaar card is explained first.
2. A missing Ayushman card is fetched only after an explicit choice.
3. The offered card is added only when the resident taps **Add Ayushman card**.
4. The resident returns to the original service, and the plan is rebuilt from the current wallet.
5. The resident approves the exact presentation.

Reloads, declines, cancellation, profile switches and changed policies are all handled. A read-only English/Hindi **voice guide** reads status, needs and next steps using the browser's speech engines. It refuses to approve anything by voice. Details: [docs/seva-evidence-outcome.md](docs/seva-evidence-outcome.md).

These are simulated services. A verification receipt does not prove an external appointment, payment or benefit was delivered; only a real service adapter could, and none is connected (see the doc for what a real integration needs). No paid model or new external service is needed. See the [implementation guide](docs/seva-service-navigator.md), [verified hackathon research and roadmap](docs/hackathon-research-2026-12-10.md), and [15-project source table](docs/hackathon-projects-2026-12-10.csv).

### My services: history and safe follow-up

Open **My services** from Seva, the home page or Wallet History. Its English/Hindi list retains up to **100 requests per resident on this device**, including multiple attempts at one service. Filters identify requests needing attention, waiting, or finished in their last observation.

- **Refresh status** reads the existing journey; it never sends another presentation or repeats a service submission.
- Offline or expired server references retain their previous observation with an explicit **last checked** time. A saved completion is historical, not a new live confirmation.
- **Plan a fresh request** keeps the previous attempt and requires a fresh policy review and consent. Signed-request expiry is retained when the wallet reads the request.
- Receipt badges distinguish checked, invalid, unavailable and missing evidence. Signature verification confirms receipt integrity within the configured registry trust model; it does not establish current authorization or external completion.
- Local removal is an explicit choice. It does not cancel the service, withdraw consent or delete the signed receipt in the wallet. Resetting a demo wallet clears that resident's local activity too.

The journal stores references and minimized observations in a separate IndexedDB database. It does not duplicate credential, presentation or receipt tokens, create a server-side resident index, or sync to another device. The profile selector is a demo grouping, not an authentication boundary. Details and the local/offline limits: [docs/service-activity.md](docs/service-activity.md).

## Blockchain ideas, adapted to Aadhaar

| Proven idea | In Pratinidhi |
|---|---|
| ERC-7710 caveats / session keys | Mandate caveats: claims, purposes, verifier categories, states, max uses, expiry |
| UCAN attenuation | Redelegation can only narrow; enforced at issue and checked by every verifier |
| Nullifier sets | Each presentation digest is consumed once per link: no replay, no overuse |
| revoke.cash | "Permissions you gave": revoking cascades to every descendant |
| Blockaid transaction simulation | **Kavach**: a pre-share check that catches unregistered and lookalike verifiers, answers sent to an unregistered address, scare language even when disguised (homoglyphs, invisible characters, leetspeak), over-asking and too-weak cards (EN/HI, voice) |
| ERC-8004 agent registry | Registered AI agents only; unregistered agents are rejected |
| Certificate Transparency | RFC 6962/9162 Merkle log of grant / use / revoke events: signed tree heads, inclusion **and consistency** proofs, O(log n) appends |
| EAS attestations | Verifier-signed DPDP consent receipts in the principal's inbox |
| Safe multisig (M-of-N) | **Raksha co-sign**: a high-value withdrawal needs the nominee *and* a second family member to approve that exact request |
| Dead-man switch | **Incapacity switch**: a dormant mandate wakes on a District Medical Board certificate (MHCA 2017) or after N days without heartbeats |
| Proof of humanity | **Proof of life**: pension and ration requests need a fresh presence token signed by the principal's own key |
| Stealth addresses | **Unlinkable copies**: batch-issued VCs, each with its own key, id, status index and salts; no two verifiers can link them |
| ERC-4337 social recovery | **Guardian recovery**: M-of-N guardian approvals bound to the recovery and the new key; a replacement guardian set waits 7 days and the current guardians are warned |
| On-chain revocation bitmap | **IETF Token Status List**: one signed, compressed bitstring (2^17 slots, random index per copy); UIDAI never learns who was checked |
| mDL reader auth (ISO 18013-5) | **Offline QR counter**: a certified reader key signs the request QR; the wallet answers with a compressed vp_token QR; revocation is checked from a cached list that fails closed when stale |
| Bridging a signed asset | **Secure QR → VC**: the UIDAI-signed QR already printed on Aadhaar cards becomes a holder-bound Aadhaar VC |
| Tiered KYC limits | **Assurance levels**: each VC says how its holder was checked; a bank can demand the higher level |
| Audit contests | **Attack console**: 21 attacks, each run after its honest twin; the same suite is a unit test and a CI gate |

## Story 4 in detail: Secure QR → VC, with assurance levels

**On the phone first.** The wallet decodes UIDAI's Secure QR (decimal → gzip → 0xFF-separated fields → photo → mobile/email hashes → 256-byte RSA signature) and checks the SHA256withRSA signature in the browser before anything is sent. Input: camera, a photo or e-Aadhaar screenshot, or the pasted digits.

**A photocopy is not enough.** The issuer verifies again against pinned trust anchors (never a key carried in the QR) and requires the registered mobile number, checked against UIDAI's iterated-SHA-256 hash inside the QR. That hash alone proves little: with the last 4 digits printed in the QR, the rest can be brute-forced from a photocopy in about a second ([measured](docs/BENCHMARKS.md#why-the-secure-qr-import-now-needs-a-one-time-code)). So the issuer then sends a **6-digit one-time code** to that number (3 tries, 5-minute expiry, at most 3 codes per QR per 15 minutes). Five wrong numbers lock that QR, and the lock survives restarts. Without an SMS gateway, demo mode shows the code as a simulated SMS on screen and production mode refuses.



| How the VC was obtained | `assurance` | `evidence[0].type` |
|---|---|---|
| Face authentication (simulated), or guardian recovery | `high` | `face_auth` |
| Aadhaar Secure QR + registered mobile + one-time code | `substantial` | `aadhaar_secure_qr` |

A verifier puts `purpose.min_assurance` in its signed request. In the demo, the bank's account opening (`banking.document_collection`) and high-value withdrawals (`banking.high_value_withdrawal`) require `high`; the hospital, pension office, NHA enrolment and ration shop accept either. If the card is too weak, Kavach says so before anything is shared, hides *Share*, and offers **Upgrade with face check**; a weaker card sent anyway is refused with `vp.assurance_insufficient`.

**Trust anchors.** Set `UIDAI_SECURE_QR_CERT` to UIDAI's published Secure QR certificate (`.cer`, PEM or DER; the public key is read from the X.509). In demo mode, a separate signer labelled *Demo Secure QR signer (simulated UIDAI)* makes sample QRs for the fictional residents; with `PRATINIDHI_DEMO=0` it does not exist.

## Run

```bash
npm ci
```
```bash
npm run build && npm start
```

Open http://localhost:8787. For development, `npm run dev` (Vite on :5173, proxied to :8787). A `Dockerfile` (non-root, read-only app files, health check, graceful shutdown) is included; set `PUBLIC_ORIGIN` when it is reachable from anywhere but localhost.

### Demo walkthrough

1. **Permission letters.** Home → Kamla's wallet: *Verify face & download* → check Ayushman eligibility → give Ravi a permission letter → Ravi's wallet: open the link, let Sahayak AI book → Agent console: run the task → Hospital desk: see the chain of trust → back to Kamla: notification, revoke. Also try *Simulate scam request* on the home page.
2. **Raksha.** `/raksha`: create each desk's request and open it in the named wallet (co-signed withdrawal, proof of life, nominee ration, collusion test), then the medical board and death registration.
3. **Stolen phone.** In Kamla's wallet, make Ravi and Meena her guardians. In a second browser profile, open Kamla's wallet and choose *Lost your old phone? Recover with family*; Ravi and Meena approve from their inboxes. `/shop` syncs, goes offline, refuses the old phone and serves the new one. Finish on `/attacks` → **Run all 21 attacks**.
4. **Real Aadhaar in.** Meena's wallet → *Import from your Aadhaar Secure QR* → *Sample QR (demo signer)* → change one digit (refused), restore it → type the demo mobile shown → *Send code to my mobile* → type the code from the simulated SMS → *Verify code and create my Aadhaar VC*. Then `/raksha` → **Bank: open an account (KYC)** → *Create request* → *Open in Meena's wallet*: Kavach explains the bank needs a face-verified Aadhaar → *Upgrade with face check* → *Share these* → the desk shows *Verified*.
5. **Seva.** Open Kamla's wallet and obtain a demo Aadhaar. Open `/services` → **Collect a bank passbook** → review the two requested fields → **Review in wallet** → inspect the service policy → **Share these**. The signed receipt is in History. Select **Book an eye appointment** for the guided composite journey: get the Aadhaar card, choose **Get a demo Ayushman card → Yes, get this card first**, approve the enrolment, tap **Add Ayushman card**, then **Return to the service you started**. Review and share, then **See evidence and service status** to watch the simulated desk acknowledge and confirm. Use "Demo setting: simulated service outcome" to see pending or failed outcomes. For the assurance path, import Meena's sample Secure QR, choose the bank service, then **Review required upgrade**.
6. **Control room.** Open `/live` and press **Run continuously** (or **Run one round** a few times). Requests appear in the table as the verifier decides them; open a refused row to see the verifier's code. When *Waiting for a family member* shows a co-sign question, press **Approve as Meena**: the bank checks both signatures. On the *Transparency log* tab press **Check** on a row, then **Check the history** under *Log integrity*.
7. **Aadhaar App format.** Get Kamla's Aadhaar in her wallet, then on `/ovse` press *Aadhaar App QR (UIDAI format)*. The QR is the `maadhaar.com` link UIDAI's Aadhaar App scans. *Open in Kamla's wallet* answers it at the same UIDAI-style callback, and the desk shows the result tagged *Aadhaar App format*. See [`docs/aadhaar-app-interop.md`](docs/aadhaar-app-interop.md).

### Pages

| Page | What it is |
|---|---|
| `/` | Landing page and story, with a live trust pulse read from `GET /api/pulse`: whole-system counts (cards issued, shares verified and refused, letters granted, used and revoked, recoveries) and the latest transparency-log event types. It returns no jti, DID, name or claim. The counters persist in the state file. |
| `/wallet/kamla`, `/wallet/ravi`, `/wallet/meena` | Resident wallets (each browser profile keeps its own non-extractable keys) |
| `/ovse` | Hospital desk: verifier sessions, chain of trust, transparency log; also shows the QR in the Aadhaar App's format |
| `/agent` | Sahayak AI agent console |
| `/services` | Seva: local service planning, minimal evidence, prerequisites and wallet handoff |
| `/activity` | My services: private device history, checked receipts and explicit follow-up |
| `/raksha` | Bank, pension office, ration shop, hospital, medical board, civil registry |
| `/shop` | Offline ration-shop reader |
| `/attacks` | Attack console |
| `/live` | Control room: an operations console read from `GET /api/flow` every 1.5 s (no names, DIDs or tokens in it). Requests per minute for the last 10 minutes; the newest requests with office, purpose, who presented and the verifier's result (open a row for its code); refusal reasons grouped by code; the transparency log with a per-row inclusion check and CSV download; co-sign questions answered in place; offices, letters and a check that the log only grew. *Run one round* or *Run continuously* drives simulated residents (marked Simulated) through the same public API, `POST /api/demo/traffic`; the verifier decides every outcome. Demo mode only for the simulator. |

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `8787` / `127.0.0.1` | Listen address |
| `PUBLIC_ORIGIN` | unset | Canonical `https://host` the server is reached at. Signed URLs use it, and only it (plus loopback) is answered; enables HSTS |
| `ALLOWED_HOSTS` | unset | Extra comma-separated Host names to answer to, e.g. a LAN IP for phone testing. Anything else gets 421 |
| `DATA_DIR` | `./data` | Server keys, the demo Secure QR signer key, `state.json` |
| `PRATINIDHI_DEMO` | `1` | `0` turns off simulated authority endpoints (death registration, medical board, reader certificates), the demo Secure QR signer and sample QRs |
| `UIDAI_SECURE_QR_CERT` | unset | Comma-separated paths to UIDAI's Secure QR certificate(s) |
| `UIDAI_VC_JWKS` | unset | JWKS file with UIDAI's Aadhaar VC signing key(s), RSA ≥ 2048 bits or P-256. Lets the desks verify real UIDAI tokens ([details](docs/aadhaar-app-interop.md)) |
| `UIDAI_ALLOW_BEARER` | unset | `1` accepts Aadhaar App tokens without holder key binding (UIDAI's sample has none); never for composite or in-person purposes |
| `UIDAI_AC` | `000` | `ac` value in Aadhaar App request objects |
| `TRUST_PROXY` | `0` | Number of reverse proxies in front; the client is that many `X-Forwarded-For` hops from the right (a client-written header is never trusted) |
| `STATUS_LIST_TTL_S` | `86400` | Validity of the signed status list; offline readers fail closed after it |
| `PRATINIDHI_RATE_LIMIT` | `1` | `0` disables rate limits — only for API test rigs (`npm run test:api:live`); logs a warning |

## Security and standards

- **Standards:** SD-JWT VC with UIDAI claim names (`ResidentName`, `AgeAbove75`, …), OID4VCI pre-authorised code with proof of possession and batch issuance, OID4VP request-by-reference with DCQL `claim_sets` and a spec-conformant `direct_post` (form-encoded `vp_token` + `state`, as OpenID4VP 1.0 §8.2 has standard wallets send it; JSON also accepted), `did:jwk`, ES256, IETF Token Status List.
- **Aadhaar App format:** each desk can also show UIDAI's cross-device QR (`maadhaar.com` link with an RS256 JWT) and answers the app's documented GET and `{txn, token}` callback. It verifies UIDAI's own token shapes: RS256 pinned per key, no `vct`, bearer tokens off by default, unrequested claims discarded, and a fresh issuance time where there is no status list. See [`docs/aadhaar-app-interop.md`](docs/aadhaar-app-interop.md).
- **Keys:** wallet keys are non-extractable WebCrypto keys in IndexedDB. Permission letters travel through an AES-GCM drop whose key is in the URL fragment, so the relay only sees ciphertext.
- **Hardening:** see [`SECURITY.md`](SECURITY.md) for the threat model. In short:
  - **Host and origin:** only loopback, `PUBLIC_ORIGIN` and `ALLOWED_HOSTS` are answered (421 otherwise), and every signed URL is built from that checked origin, so a forged `Host` header can no longer redirect a hospital's signed request to an attacker (DNS rebinding and Host injection).
  - **Cross-site:** JSON-only POSTs, plus `Sec-Fetch-Site`/`Origin` checks (403); strict CSP, `frame-ancestors 'none'`, COOP/CORP, Permissions-Policy, HSTS on https, `no-store` on the API, `/.well-known/security.txt`.
  - **Rate limits that hold:** the client address is taken from the proxy hop you configured, never a spoofable header; IPv6 is grouped per /64; buckets expire one by one instead of being cleared all at once.
  - **Bounded state:** every table (sessions, offers, tokens, drops, inbox, recoveries, DID-auth replay cache, lockouts…) has a size cap and expiry; issuance fails closed before the status list fills; server header/request timeouts; graceful shutdown flushes state.
  - **Strict tokens:** DID sign-in tokens must be short-lived with a unique id; mandate scopes, delegates and windows are type-checked; future-dated guardian sets are refused; co-sign answers must match the exact request (nonce, audience, mandate, purpose).
  - **Decompression caps** on the status list, offline QR and Secure QR (zip-bomb proof).
  - **Supply chain:** `npm audit` must be clean in CI, Dependabot for npm/Actions/Docker, `.dockerignore`, `npm ci --ignore-scripts` in the image.
- **Offline shell:** a service worker (generated at build with the exact file list) lets the wallets and the shop reader open and reload with no signal after one visit; the app is installable (web manifest). API answers are never cached, so status and revocation are always live or explicitly cached by the reader.
- **API contract:** every API `POST` must be `application/json` (else 415), so cross-site forms and `text/plain` beacons cannot reach a handler. The one exception is the OID4VP response endpoint, which also takes the standard form-encoded response; it authenticates the response itself (single-use nonce, holder key binding, `state` checked before the request is claimed). Every error is `{ error: "<dotted.code>", message, fields? }` with a status taken from the code: 400 refused, 401 bad DID-auth or token, 403 demo off, 404 unknown resource or route, 405 wrong method (with `Allow`), 413 body too large, 415 wrong content type, 429 rate limit or Secure QR lockout. Unknown `/api` paths never fall through to the web app's HTML, and unexpected exceptions are logged but answered as a bare `server.error`, without internals.
- **Durable state:** status list, credential index, permission letters, transparency log, guardians, recoveries, inboxes, Secure QR lockouts and pending offers (with their remaining lifetime) are written atomically to `DATA_DIR/state.json` after every write. Verifier sessions and relay drops are short-lived and are not kept.
- **Privacy:** Secure QR data is checked on the device and only sent when the holder chooses to create the VC. The Sahayak planner is rule-based, every action it takes is still enforced by the mandate cryptography, and no personal data goes to any language model.

## Verify

```bash
npm test
```
```bash
npm run typecheck
```
```bash
PW_CHROMIUM=/path/to/chrome npm run test:e2e
```

Benchmarks (writes `bench/results.json` and `docs/BENCHMARKS.md`; `npm run bench:quick` is the CI smoke run):

```bash
npm run bench
```

API suite only, in-process (scale the fuzzer with `FUZZ_RUNS`, replay a failure with `FUZZ_SEED`):

```bash
FUZZ_RUNS=250 npm run test:api
```

The same suite black-box against a running server (start it with `PRATINIDHI_RATE_LIMIT=0 PORT=8798`):

```bash
API_BASE_URL=http://127.0.0.1:8798 npm run test:api:live
```

The automated suites cover core protocols, server/API behavior, OID4VP direct-post responses, client-side receipt failure handling, and Playwright service, wallet and offline-shell journeys. CI runs type checking, these suites, `npm audit`, deep API fuzzing, a live-server API run, the benchmark smoke gate and a production build. Use the [current GitHub Actions run](https://github.com/victrvondoom/id-aathar/actions) for the tested commit and results. My services regressions include receipt trust outages, local storage failures, wallet reset, retention and delayed status responses; see [the focused validation guide](docs/service-activity.md#focused-validation).

- **API (234 tests across 47 endpoints):**
  - **Route inventory:** the build fails if any route lacks a contract entry.
  - **Per endpoint:** documented status and error code for a bare request; JSON error shape; security headers; 405 + `Allow` for the wrong method; 400 `request.malformed_json` for broken JSON; 415 for `text/plain`, form and multipart bodies; 4xx for non-object JSON.
  - **Edges:** validation errors name the bad fields; length caps; 413 that does not poison keep-alive; no stack traces or paths in any error.
  - **DID-auth abuse:** replay, wrong audience, expired, swapped `iss`, `alg=none` and garbage, all 401.
  - **OID4VP direct_post:** a form-encoded wallet response verifies; a wrong `state` is refused without burning the request; missing or repeated parameters and broken `vp_token` JSON are 400; forms stay 415 everywhere else.
  - **Races:** a pre-authorised code and an access token each redeem exactly once under parallel requests; junk posted to a live request does not burn it.
  - **Limits:** rate limit with `Retry-After`; `PRATINIDHI_DEMO=0` gate.
  - **Seeded fuzzer:** random near-miss and corrupted JSON, prototype-pollution payloads, hostile path params and query strings, junk `Authorization` headers. Invariants: never a 5xx, always the JSON error shape, `Object.prototype` untouched.
  - **Mutation check:** reintroducing the malformed-JSON 500, removing the content-type gate, a token-redeem race or DID-auth replay each turns the suite red.

- **Core:** SD-JWT tampering and forged disclosures, KB-JWT replay, widening redelegation, forged chains, agent rules, revocation, Kavach, ledger, Merkle proofs, Raksha, status list, guardian sets, offline QR packing, Secure QR (decode, signature, tampering, mobile hash, `.cer` parsing), the 21-attack suite, the incremental Merkle log against a reference RFC 6962 implementation (every root, audit path and consistency proof up to 70 leaves), decompression bombs, strict token shapes, and Kavach against obfuscated scam text and lookalike verifiers with zero false alarms on the demo's real purposes.
- **Server:** issuance → enrolment → delegation → agent → revoke; Raksha; guardian recovery and a thief's guardian swap; offline shop; security headers, body cap, demo gate, rate limits; Secure QR bridge (forged QR, photocopy lockout, one-time code mismatch / expiry / throttling, SMS hook, evidence, production mode); Host injection and DNS rebinding, cross-site POSTs, spoofed `X-Forwarded-For`, bounded tables and expiry, DID-auth replay, log proofs over HTTP; assurance (bank refuses a Secure-QR VC, accepts a face-verified one); state and lockouts surviving a restart.
- **Browser (one worker, shared demo server):** delegation journey, Kavach scam block in Hindi, hospital self-presentation, Raksha, stolen phone, Secure QR → VC → bank KYC upgrade; Seva local-only planning, minimum bank request, false-age review and assurance upgrade; Seva composite journey (missing cards → chosen detour → return → approval → evidence → simulated confirmation, with reload and 360 px mobile), cancel/decline/profile switch, changed policy, simulated failure, and the voice guide's refusal to approve; offline shell (wallet and shop reload with no signal; no API answer cached); control room (simulated traffic, co-sign answer, inclusion and consistency checks, Hindi phone layout). Screenshots are in `docs/screenshots/`.
- **Receipt inspection and activity:** 41 core receipt tests cover trusted key resolution, signature/shape checks, legacy compatibility and expected context; 14 client tests cover receipt retention and failure handling. Browser coverage includes separate same-service attempts, fresh consent, resident isolation, historical offline/expired observations, malformed or altered stored receipts, local removal, retention, reset failures, late recovery writes, delayed response ordering and 360 px layout. Activity screenshots are retained as CI artifacts for visual review.

## Benchmarks

Measured with `npm run bench` on Intel(R) Xeon(R) Processor @ 2.10GHz (4 cores), Node v22.23.5, one thread, ES256 via WebCrypto. Full tables with p50/p95/p99: [docs/BENCHMARKS.md](docs/BENCHMARKS.md); raw: [bench/results.json](bench/results.json).

| Operation | ops/s | p50 (ms) | p99 (ms) |
|---|---:|---:|---:|
| Issue an Aadhaar SD-JWT VC | 2,376 | 0.38 | 1.70 |
| Present 2 of 11 claims with key binding | 2,211 | 0.40 | 1.25 |
| Verify a direct presentation | 1,059 | 0.85 | 2.92 |
| Verify a delegated presentation (1 link) | 780 | 1.16 | 4.83 |
| Verify a delegated presentation (4 links, the maximum) | 370 | 2.38 | 7.23 |
| Sign a 131,072-entry status list | 2,233 | 0.40 | 1.14 |
| Kavach check incl. lookalike scan over 201 verifiers | 3,111 | 0.30 | 0.90 |
| Decode + verify a Secure QR | 1,883 | 0.46 | 3.12 |
| HTTP: create + sign a verifier request | 1,441 | 0.63 | 2.36 |
| HTTP: trust registry | 22,666 | 0.04 | 0.09 |

**What changed, measured before and after:**

| | Before | After |
|---|---:|---:|
| Transparency log: new root at 100,000 events | 3,765 ms | 0.18 ms (**20,631×**) |
| Transparency log: inclusion proof at 100,000 | 3,874 ms | 0.17 ms (**22,400×**) |
| Transparency log: consistency proofs | none | 0.18 ms |
| Kavach: disguised scam messages caught | 4 / 24 | **24 / 24** |
| Kavach: false alarms on real purposes | 0 / 18 | 0 / 18 |
| Attack console | 11 / 11 blocked | **21 / 21** blocked, 21 / 21 honest twins pass (328 ms) |
| Secure QR from a photocopy | mobile hash brute-forced in 1,266 ms | still brute-forceable, so a one-time code to that phone is now required |
| Forged `Host` header | signed request pointed at the attacker | 421 in 4 µs |

## Known limits

- The Secure QR decoder follows UIDAI's published layout and open-source decoders but has only been tested against our own signer, not a real card or UIDAI's live certificate.
- SMS delivery of the Secure QR one-time code is simulated: plug a gateway into `createApp({ sms })`; production mode refuses imports without one.
- Face authentication is simulated, so `high` assurance is only as strong as that step. Which purposes need `high` is server policy, not yet a trust-registry field.
- Real Secure QR photos are JPEG 2000, which Chrome cannot display; the preview omits the picture (the data is still carried).
- Offline verification covers self-presentation only, not delegated presentations.
- The Aadhaar App format follows UIDAI's documentation and published sample token but has not been run against the real Aadhaar App or UIDAI's staging environment (that needs OVSE onboarding). UIDAI's VC key must be supplied by hand (`UIDAI_VC_JWKS`).
- Simulated authority endpoints have no operator login; turn them off with `PRATINIDHI_DEMO=0`.

## Layout

| Path | Contents |
|---|---|
| `packages/core` | Protocol library: SD-JWT, OID4VP/DCQL, mandates, Kavach, Raksha, status list, recovery, offline QR, Secure QR, assurance, attack suite |
| `apps/server` | Hono server: simulated issuers and Secure QR bridge, trust registry, verifiers, mandate status and log, relay, inbox, Sahayak agent |
| `apps/web` | React wallet, verifier desks, agent console, Raksha desk, offline shop, attack console |
| `e2e` | Playwright journeys |
| `bench` | Benchmark harness (`npm run bench`) and the previous implementations it compares against |
| `docs` | Pitch, screenshots, [benchmarks](docs/BENCHMARKS.md), design rationale (`docs/superpowers/specs/`), [competitor analysis](docs/competitors.md) |
