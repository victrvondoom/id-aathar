# Competitor intelligence: Aadhaar VC ID'athon 2.0

Researched 2026-12-11, three days after the [PIB launch](https://www.pib.gov.in/PressReleasePage.aspx?PRID=2347004) (8 Dec 2026). Shortlisting is due about 24 Dec, so most teams have not published code yet. **This list is not exhaustive.**

**Method.** GitHub repository search (name, description, recent pushes) and code search for UIDAI spec identifiers (`AgeAbove75`, `maadhaar.com/openid`, `in.gov.uidai.aadhaar.1`, `pehchaan.uidai.gov.in`). READMEs were read from `raw.githubusercontent.com`. Web search covered LinkedIn, X and Reddit. Discord, private repositories and the ID'athon portal could not be searched.

**Second pass, same day:** repositories pushed since 1 Dec 2026 and code search for the same identifiers found no new ID'athon 2.0 repository. The only new hits were unrelated "pehchaan" projects and DigiLocker-adjacent apps.

**Confidence.** *Confirmed*: an official submission or repository names ID'athon 2.0. *Strong*: the team announces participation. *Probable*: several public signals point to it. *Unverified*: relevant work, but no link to 2.0. As of this date, no public repository names ID'athon 2.0.

## A. Repositories in the field

| Team / developer | Project | Repository | Evidence | Last push | Confidence |
|---|---|---|---|---|---|
| AYANWORKS | CREDEBL SSI platform; DigiLocker Aadhaar package in its mobile SDK | [credebl/platform](https://github.com/credebl/platform), [credebl/mobile-sdk](https://github.com/credebl/mobile-sdk) | [X post](https://x.com/ayanworkstech) on offline verification with Aadhaar VCs; registered company (eligible) | 2026-12-09 | Probable |
| Roshan11032005 | Verifier and mobile app against UIDAI's pehchaan staging; a direct_post format write-up | [sandboxapp](https://github.com/Roshan11032005/sandboxapp), [document](https://github.com/Roshan11032005/document) | Uses `pehchaanstage.uidai.gov.in` (sandbox access) | 2026-07-15 | Probable (edition 1 or sandbox) |
| dweepsolanki | Aadhaar VC + DPDP consent PoC (Python, W3C VC, SD-JWT, QR) | [aadhaar-vc-dpdp](https://github.com/dweepsolanki/aadhaar-vc-dpdp) | README mentions a UIDAI HQ visit | 2026-06-01 | Unverified |
| amulyaa-mohan | Nagarik Setu (life events); Shakti Yatra (offline ticketing) | [NagarikSetu](https://github.com/amulyaa-mohan/NagarikSetu-AadhaarVC-Based-Life-Event-Identity-System), [ShaktiYatra](https://github.com/amulyaa-mohan/ShaktiYatra-AadhaarVC-Ticketing-System) | "AadhaarVC" in the names; edition 1 timing | 2026-04-12 | Unverified |
| MrAkashKumar | StayProof: hotel guest verification layer for existing hotel software | [stayproof-app](https://github.com/MrAkashKumar/stayproof-app) | Hotel check-in is a live Aadhaar app use case; created 4 Dec | 2026-12-04 | Unverified |
| roy2oo5 | Tenure backend with an Aadhaar credential module | [tenure-backend](https://github.com/roy2oo5/tenure-backend) | `pehchaan.uidai.gov.in` in code | 2026-12-08 | Unverified |
| bhargava-sarma | zkID: ZK proofs over Secure QR and DigiLocker PAN XML, in the browser | [zkID](https://github.com/bhargava-sarma/zkID) | Adjacent: ZK, not VCs | 2026-11-12 | Unverified |
| agnij-dutta | Human Behind the Agent: anon-aadhaar proof bound to an ERC-8004 agent | [humanbehind](https://github.com/agnij-dutta/humanbehind) | Adjacent: agents plus Aadhaar, on-chain | 2026-11-11 | Unverified |
| openmobilehub | CredentAgent: wallet credential check before an AI agent acts | [credentagent](https://github.com/openmobilehub/credentagent) | Adjacent: agentic consent, not Aadhaar-specific | active | Unverified |
| Pradeeptalari14 | Aadhaar-authenticated agentic workflows | [tp-aadhaar-agentic-workflows](https://github.com/Pradeeptalari14/tp-aadhaar-agentic-workflows) | Portfolio repo | 2026-12-10 | Unverified |

Reference code, not competitors: [abee-narayan](https://github.com/abee-narayan) publishes an RS256 SD-JWT verifier for Aadhaar app responses, a trust-registry demo and an OVSE dashboard. [subhra-io/openid4vp-verifier](https://github.com/subhra-io/openid4vp-verifier) (2025) generates `maadhaar.com/openid` QRs.

## B. Social activity

| Developer / team | Platform | Post | What they are building | Repository |
|---|---|---|---|---|
| Udhayakumar Mani | LinkedIn | [post](https://www.linkedin.com/posts/udhayakumar-mani-ph-d-a006501ab_idathon2-aadhaarvc-digitalidentity-activity-7534639026880864256-nGTz) | "Building for UIDAI's ID'athon 2.0": faster welfare and scholarship verification, on test data | not found |
| AYANWORKS | X | [profile](https://x.com/ayanworkstech) | Offline identity verification with Aadhaar VCs | CREDEBL (above) |

## C. Implementation analysis

| Project | Stack | What works | Missing (from public code and docs) |
|---|---|---|---|
| CREDEBL | NestJS, Aries/OID4VC, React Native SDK | Multi-tenant issuer and verifier platform; DigiLocker fetch | No Aadhaar-specific consent, delegation or offline-revocation story found |
| StayProof | TypeScript, server-backed demo | Hotel QR → document choice → simulated identity → hotel-software handoff; PRD and market study | Simulated identity only; hotel is an existing use case (2.0 asks for blue-sky) |
| aadhaar-vc-dpdp | Python | W3C VC, SD-JWT, QR sharing, DPDP consent records | No holder-bound wallet, revocation or delegation |
| Nagarik Setu / Shakti Yatra | Web front end and back end | Life-event service orchestration; conductor-side offline ticket check | Spec alignment (OID4VP/DCQL, status lists) not shown |
| zkID | JS, Anon Aadhaar circuits | Real ZK predicates over UIDAI-signed QR and DigiLocker XML | Not a VC wallet; no revocation or consent lifecycle |
| sandboxapp | TypeScript | Works against UIDAI's staging callback format (Presentation Exchange) | No delegation, offline or recovery features |

## D. Announced or likely, no repository found

- Udhayakumar Mani's team: welfare and scholarship verification (strong evidence, LinkedIn).
- Edition 1 shortlist, likely to return: Bajaj Finserv Health (winner), Ooru Digital, MatrSphere, TruScholar, SrashtaSoft, FRS Labs ([Biometric Update](https://www.biometricupdate.com/202603/hyperverge-wins-indiaai-face-authentication-challenge-uidai-taps-six-for-vc-prototypes)). Unverified for 2.0.

## E. How Pratinidhi compares

Ranked by observable implementation, Pratinidhi is ahead on lifecycle depth. No public competitor has scoped and revocable delegation, AI-agent mandates, M-of-N co-sign, guardian recovery, a Token Status List, offline QR verification with fail-closed revocation, Secure QR → VC with assurance levels, and a 21-attack console together. Most of these competitors show one flow with simulated identity.

**Where competitors pointed at real gaps, and what changed (2026-12-11):**

| Gap | Seen in | Change in Pratinidhi |
|---|---|---|
| Real wallets send the OID4VP response form-encoded with `state`. Our verifier refused that with 415 and ignored `state` | UIDAI staging format (sandboxapp); OpenID4VP 1.0 §8.2 | The response endpoint takes the standard form-encoded response and requires a matching `state`, checked before the request is claimed. The wallet now sends that format. Covered by contract tests and the browser journeys |
| A "no signal" story needs the wallet itself to open offline | Shakti Yatra (offline ticketing), AYANWORKS (offline verification), UIDAI's own wallet-assignment criteria (offline PWA) | Installable app with a build-generated offline shell: the wallets and shop reader reload with no signal; API answers are never cached. New Playwright journey |
| The Aadhaar App has its own cross-device format: a `maadhaar.com` QR, RS256 JWTs, `presentation_definition` and a `{txn, token}` callback. Its tokens carry no `vct` and often no key binding. We spoke only DCQL and ES256 | sandboxapp (UIDAI staging callback format), abee-narayan's verifier; UIDAI's OVSE documentation | Each desk shows the Aadhaar App QR and serves both calls. Desk RSA keys are in the trust registry, and each pinned key fixes its algorithm. Bearer tokens are off by default, unrequested claims are discarded, and a fresh issuance time stands in for a missing status list. UIDAI's sample token reaches the signature check. 36 unit and API tests plus an e2e test ([details](aadhaar-app-interop.md)) |

**Still behind; next steps, in order of value:**

1. ~~**Presentation Exchange and RS256.**~~ *Done 2026-12-11.* Each desk now shows UIDAI's cross-device QR and answers the Aadhaar App's documented calls (RS256 QR JWT and request object, `presentation_definition`, `{txn, token}` callback). It verifies UIDAI's token shapes, including its published sample format. The Pratinidhi wallet answers the same QR. See [`aadhaar-app-interop.md`](aadhaar-app-interop.md). Not yet run against the real Aadhaar App, which needs OVSE onboarding.
2. **ISO mdoc and the W3C Digital Credentials API.** This is how Google Wallet holds Aadhaar (multipaz, longfellow-zk).
3. **ZK predicates** such as "age ≥ 18" without a signed claim (zkID; UIDAI lists BBS+ and Longfellow as work in progress).
