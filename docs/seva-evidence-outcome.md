# Seva: evidence, consent and service outcome

This change completes one service journey end to end. A resident picks a service and sees the minimum evidence it needs. They get a missing card only when they choose to. They come back to the original service, approve the exact presentation, and can then inspect what was verified, by whom, and what the service actually did.

The design rule is: **a verified presentation is not a completed service.**

## Six separate dimensions

`packages/core/src/journey.ts` exports `deriveJourney()`, a pure function that both the server and the browser use. Each dimension has its own state and **source**. The UI shows the source on every line (`data-source` in the DOM).

| Dimension | Possible states | Source |
|---|---|---|
| Service planned | `preview` (dashed, "not verified") → `done` once a signed request exists | device preview → the verifier's signed request |
| Consent | `waiting` → `done`, or `failed` when the response was refused | signed request → verifier-signed consent receipt |
| Identity / card verification | `not-started` → `done` / `failed` | verifier checks: signature, status, holder binding, mandate |
| Service-policy conditions | `not-started` → `done` / `failed`; `failed` also when the policy changed | verifier (`service_policy`, `service_age_predicate`) |
| Sent to the service (action pending) | `waiting` → `done` (acknowledged) | service adapter |
| Service outcome | `waiting` → `done` (confirmed) / `failed` | service adapter only |

From these the function derives one stage: `planning`, `awaiting-consent`, `verification-failed`, `policy-not-met`, `policy-changed`, `with-service`, `service-pending`, `completed` or `service-failed`. Each stage has an English/Hindi summary and a next step. Failures include recovery guidance.

Invariants, each covered by tests in `packages/core/test/journey.test.ts` and `apps/server/test/journey.test.ts`:

- `completed` is true only when a service-adapter record says `completed`. Verification, consent and the receipt never set it.
- A device plan is shown as `preview` from `device-preview`. It never carries a verifier or adapter source.
- Identity failure and an unmet demo predicate are reported separately. An unmet predicate means "not a decision about real scheme eligibility".
- Simulated adapter records carry `simulated: true`. Every dimension sourced from them is labelled **Simulated** in the UI, and the panel says no real hospital, NHA, bank or pension office was contacted.

## Service-adapter boundary

The adapter interface is `ServiceAdapter { id, simulated, submit(input), status(reference) }`. Its states are `submitted → acknowledged → completed | failed`.

- **When it is called.** The server calls `submit` only after every other step has succeeded, in this order: verification, service-policy checks, mandate-use consumption, the consent receipt. An unmet predicate or failed verification never reaches the adapter.
- **What it receives.** The request reference, service ID, policy version and digest, and the non-personal booking details already in the receipt's `outcome` (`booking`, `booked_by`). It receives no claim values and no tokens.
- **Idempotency.** The idempotency key is the verifier session ID. A retried submit returns the same reference without restarting the clock. A replayed presentation is refused (`session.used`), and the action stays unchanged.
- **The confirmation reference** (`SIM-EYE-<request ref>`) is derived from the journey's request reference, so it stays tied to that journey.
- **The demo adapter** (`createSimulatedServiceAdapter`) has no network calls, no endpoint and no credentials. Its state is a pure function of the submission time and a scenario, so reloading never advances or rewrites it:
  - `confirm`: acknowledged after 1.5 s, confirmed after 4 s.
  - `pending`: acknowledged, never confirmed.
  - `fail`: for example, `slot.unavailable` for the hospital, with recovery text.
- **Choosing a scenario.** The Seva page has a "Demo setting: simulated service outcome" control. It sends an optional `simulate` field. The scenario is stored on the server session only; it is not part of the signed request or the receipt.
- **If the adapter throws,** the verification stands and the journey shows that no service response was received.

### Real integration needs (not done, not invented)

No real hospital, NHA, bank, pension or ration endpoint exists in this repository. A real adapter needs, from the service operator:

- the endpoint and API contract;
- client authentication and credentials, held outside the repo;
- the operator's own confirmation semantics, and how they map to `acknowledged`, `completed` and `failed`;
- retry/idempotency guarantees on their side;
- an asynchronous callback or polling contract;
- a decision on what data, if any, beyond the references may be sent;
- authorised UIDAI/NHA sandbox issuance and trust anchors in place of the simulated issuers.

Until then the UI keeps every outcome labelled as simulated.

## Journey endpoint

`GET /api/services/journeys/:rid` returns the following fields:

- `request_ref`
- `service` (id, version, digest)
- `current_policy`
- `verifier`
- `verification` (status, error code, check names and booleans)
- `consent`: receipt `jti`, receipt SHA-256, actor kind and helper/agent chain, the claim **names** disclosed, retention
- `action` (the adapter record)
- the derived `journey`

The response contains no claim values, credential, presentation or receipt token, and no pairwise principal reference. A test asserts that the response contains no name, digits, `~` or `eyJ`. Unknown, expired or non-service sessions return `404 journey.unknown`.

The UI then shows: "The demo server no longer holds this request… your signed receipt remains your evidence". Sessions live up to 6 hours in memory and are not persisted.

**Receipts are unchanged.** A test pins the receipt's exact key set and `outcome`. The evidence view links to the receipt by `jti` and hash. The browser hashes the receipts held in the wallet and shows "✓ Matches the signed receipt held here". Wallet History marks service receipts as "evidence of consent and verification, not of service completion". The OID4VP response gains one additive field, `journey_ref`, for service requests.

## Guided prerequisite journey

The eye appointment needs Aadhaar and PM-JAY evidence. The flow:

1. **Missing Aadhaar.** This is explained first: *Get the Aadhaar card in the wallet*. The wallet shows a return banner (`?return=` accepts only `/services?…` paths). *Back to the service plan* returns to the same resident and service.
2. **Missing PM-JAY.** The plan says so. *Get a demo Ayushman card →* only opens a confirmation ("No card is issued automatically"; focus moves to it). The detour starts only after *Yes, get this card first*. *Not now* keeps the original service.
3. **Saving progress.** The detour is saved on the device: profile, origin service ID, version and digest. It contains no identity data or tokens, so it survives a reload or an interrupted step. A banner offers *Back to…* and *Cancel this detour*.
4. **Enrolment.** The resident reviews and approves the enrolment in their own wallet. The NHA offer is **no longer auto-accepted**. The resident taps *Add Ayushman card* (this also changed the existing home-screen flow).
5. **Return.** *Return to the service you started* goes back to the eye appointment. The plan is rebuilt from the wallet's current cards. If the origin policy version or digest changed meanwhile, the page asks for a fresh review.
6. **Approval.** The resident approves the exact presentation. The consent sheet names the principal ("Approving for: Kamla Devi, yourself… No helper or agent"). It also states that verified is not the same as done.
7. **Evidence and status.** The panel polls until the adapter reaches a terminal state, then stops.

Other paths:

- **Declining** in the wallet keeps the detour. The status panel shows *awaiting consent*, with *Open the request in the wallet*.
- **Switching** to another resident never carries the journey over ("A paused journey belongs to Kamla Devi").
- **An unmet demo predicate** (Ravi's `AgeAbove75=false`) stays a review state. **Insufficient assurance** goes to the existing upgrade path.

## Principals, helpers and Sahayak

Self-service Seva requests remain self-only; the wallet still does not cover them with a mandate.

Sahayak still uses the authoritative service-policy builder and the existing mandate checks:

- purpose and claim scope
- allowed agents
- expiry and revocation
- use limits
- presence, where required

Sahayak's trace now ends with *Hand to service*. That step quotes the adapter's state ("Simulated service desk reference SIM-EYE-…: submitted. Not complete until the service confirms"). The result no longer says "appointment booked". It links to the evidence view, which names the chain (*Ravi Kumar (helper) → Sahayak AI (AI agent)*). It also states that the agent's explanation is not authority. No language model is called.

## Voice guide

The Seva page has a read-only voice guide:

- **Buttons:** *Status*, *What is needed*, *What next*. With a browser speech recogniser, *Ask* also works.
- **Engines:** it uses the browser's own `speechSynthesis` and `SpeechRecognition`, in English or Hindi. No paid or remote model is called by this app. Some browsers' recognisers use the vendor's own service.
- **Text fallback:** every answer is also shown as text.
- **No approval by voice:** `parseVoiceIntent()` maps any approval phrase ("yes share it", "approve", "हाँ साझा करो", "मंज़ूर") to `approve-refused`. The guide answers that approval is only by tapping in the wallet. A browser test with a stand-in recogniser checks that no request is created and no consent dialog opens.

## Hackathon patterns used (original adaptations; no code copied)

The award evidence labels follow [the research note](hackathon-research-2026-12-10.md):

| Project | Evidence label | What this change adapts |
|---|---|---|
| SpendGrid (QIE 2) | organizer-confirmed | Check a service intention against policy before any disclosure |
| Qantara (QIE 2) | organizer-confirmed | Only verified backend evidence produces the record; the frontend cannot declare an outcome itself |
| Veriga (QIE 3) | organizer social posts, via mirrors | Separate evidence categories instead of one "trust" verdict |
| Airlock (ETHGlobal) | organizer-confirmed | Show which principal and which helper/agent approved |
| OpenCompliance (ETHGlobal) | organizer-confirmed | Versioned, explainable policy conditions; verification is not labelled compliance |
| Deflow (ETHGlobal) | organizer-confirmed | A visible decision and result with minimized inputs (no confidential-computing claim) |
| Equitas (ETHGlobal) | organizer-confirmed | Proof verification kept distinct from application policy |
| BombayLocal (ETHGlobal) | organizer-confirmed | One local workflow made completely understandable |
| KAVREN (NEAR 2026) | author-reported | Bind the decision to the exact reviewed policy and request (digest, request reference, receipt hash) |

No repository code was copied, so no license obligations apply.

## Tests actually run (11 December 2026, this branch, local container)

| Check | Result |
|---|---|
| `npm run typecheck` | passed |
| `npx vitest run` | 438 passed (132 core, 306 server); new: 16 core journey tests, 8 server journey tests, agent-trace assertions |
| `FUZZ_RUNS=250 npm run test:api` | 230 passed (now 47 routes in the contract) |
| Live black-box (`PRATINIDHI_RATE_LIMIT=0 PORT=8798`, then `npm run test:api:live`) | 226 passed, 4 skipped (the in-process-only checks) |
| `npm run build` | passed |
| `npx playwright test --trace off` | 15 passed: the 10 earlier journeys plus 5 new Seva journeys |
| `npm audit` | 0 vulnerabilities |
| `npm run bench:quick` | 21/21 attacks blocked |

**The live run found one real gap.** Node's HTTP parser answered an over-16 KiB request line with an empty-body 431 before the app saw it. The new route shifted the seeded fuzzer onto that case. `apps/server/src/main.ts` now answers parser-level rejections with the standard JSON error shape (`request.headers_too_large` / `request.malformed`), and the test was not relaxed.

The new browser journeys cover:

- the full composite journey, including the reload, the explicit card add, the receipt hash match, and a URL without tokens or names
- 360 px mobile without horizontal overflow
- cancel, decline and profile switch
- a changed policy after the detour
- a simulated failure with recovery
- the voice guide in English and Hindi, including refusal of approval by voice

Screenshots:

- `docs/screenshots/24-seva-detour-choice.png`
- `docs/screenshots/25-seva-evidence-outcome.png`
- `docs/screenshots/26-seva-evidence-mobile.png`
- `docs/screenshots/27-seva-service-failed.png`

No claim of an "N×" improvement is made; nothing here was measured that way.
