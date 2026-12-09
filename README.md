# Pratinidhi · प्रतिनिधि

**Consent you can hand over, and take back.** Built for UIDAI's ID'athon on Aadhaar Verifiable Credentials 2.0.

Pratinidhi turns the Aadhaar Verifiable Credential into **permission letters** (delegation mandates). Each one is scoped, time-boxed, limited in uses and revocable, and is rooted in the Aadhaar VC holder key. A 76-year-old in Jhunjhunu can let her son in Bengaluru, or an AI agent he picks, book her cataract appointment. They see only her name, "age above 75" and her Ayushman ID. She can cancel the whole chain with one tap.

> Demo only. The UIDAI and NHA issuers are **simulated**, and all residents, the hospital and the bank are fictional. Not affiliated with UIDAI or NHA.

## What's in it

| Blockchain idea | Aadhaar adaptation in Pratinidhi |
|---|---|
| ERC-7710 caveats / session keys | Mandate caveats: claims, purposes, verifier categories, states, max uses, expiry |
| UCAN attenuation | Redelegation can only narrow. Enforced in `issueMandate` and checked by verifiers |
| Nullifier sets | Each presentation digest is consumed once per link (no replay, no overuse) |
| revoke.cash | "Permissions you gave" screen; revoking cascades to every descendant |
| Blockaid tx simulation | **Kavach**: a pre-share guardian that catches unregistered verifiers, scare language and over-asking (EN/HI, voice) |
| ERC-8004 agent registry | Registered AI agents; unregistered agents are rejected |
| Certificate Transparency | RFC 6962 Merkle log of grant / use / revoke events, with inclusion proofs |
| EAS attestations | Verifier-signed DPDP consent receipts delivered to the principal's inbox |
| Safe multisig (M-of-N) | **Raksha co-sign**: a high-value withdrawal needs the elder's nominee *and* a second family member to approve that exact request |
| Dead-man / social-recovery switch | **Incapacity switch**: a sleeping mandate wakes only on a District Medical Board certificate (MHCA 2017) or after N days without heartbeats |
| Liveness / proof of humanity | **Proof of life**: pension and ration requests need a fresh face-check presence token signed by the principal's own key |
| Stealth addresses | **Unlinkable copies**: batch-issued Aadhaar VCs, each with its own key, id, status index and salts; each verifier always gets the same private copy and no two verifiers can link them |
| Bridging an existing signed asset | **Secure QR → VC**: the UIDAI-signed QR already on every Aadhaar card is verified on the phone and exchanged for a holder-bound Aadhaar VC |
| Tiered KYC / account limits | **Assurance levels**: each Aadhaar VC says how its holder was checked (`high` face auth, `substantial` Secure QR + mobile); a bank can demand `high` |

Raksha desk (`/raksha`, simulated OVSEs): bank, pension office, ration shop, hospital, medical board, collusion test, and a simulated civil-registration death notice that deactivates every copy.

### Stolen phone, no signal (`/shop`, `/attacks`)

| Idea | In Pratinidhi |
|---|---|
| Argent / ERC-4337 social recovery | **Guardian recovery**: while she has her phone, Kamla signs a guardian set with her credential key. A new phone gets her Aadhaar VC only with M distinct guardian approvals naming that recovery and that new key. A replacement guardian set waits 7 days and the current guardians are warned, so a thief can't swap in accomplices |
| On-chain revocation bitmap | **IETF Token Status List**: one signed, zlib-compressed bitstring (2^17 slots, random index per copy). Verifiers read one bit, so UIDAI never learns who was checked. Recovery and death registration flip bits |
| mDL reader auth (ISO 18013-5) | **Offline QR counter**: the shop's OVSE certifies a device key. Offline, the device signs a request QR, the wallet answers with a compressed vp_token QR (under 2,900 chars), and the device verifies issuer, holder binding, nonce and revocation from its cached list. An expired list fails closed |
| Audit contests | **Attack console**: 11 real attacks (replay, tampering, copied credential, forged letter, fake co-sign, fake life certificate, stolen phone offline, stale list, fake shop, recovery hijack, edited Aadhaar Secure QR). Each runs its honest twin first. The same suite is a unit test |

### Real Aadhaar onboarding: Secure QR → VC (wallet → *Import from your Aadhaar Secure QR*)

The signed QR already printed on every e-Aadhaar, Aadhaar letter, PVC card and mAadhaar becomes a holder-bound SD-JWT Aadhaar VC:

- **On-device first.** The wallet decodes UIDAI's Secure QR format (decimal → gzip → 0xFF-separated fields → photo → mobile/email hashes → 256-byte RSA signature) and checks the SHA256withRSA signature in the browser before anything is sent. Scan with the camera, pick a photo or e-Aadhaar screenshot, or paste the digits.
- **A photocopy is not enough.** The issuer re-verifies against pinned anchors (never a key from the QR) and requires the registered mobile, checked against UIDAI's iterated-SHA-256 hash inside the QR; five wrong numbers lock that QR.
- **Honest provenance.** The VC carries `evidence: [{type: "aadhaar_secure_qr", signer, simulated, holder_check}]`, so a verifier can tell a Secure-QR VC from a face-authenticated one.
- **Trust anchors.** Set `UIDAI_SECURE_QR_CERT=/path/uidai_offline_publickey.cer[,more.cer]` to trust UIDAI's published certificate (`.cer`, PEM or DER; the public key is read from the X.509). In demo mode a separate, labelled *Demo Secure QR signer (simulated UIDAI)* signs sample QRs for the fictional residents; with `PRATINIDHI_DEMO=0` it does not exist. The decoder follows UIDAI's published layout and open-source decoders and is unit-tested against our own signer; it has not been run against a real card here (uidai.gov.in was unreachable from the build environment).
- The attack console's 11th attack: an edited QR (birth year changed, re-signed by the fraudster) is refused with `secureqr.signature_invalid`.

### Assurance levels (how strongly was the holder checked?)

| Way the VC was obtained | `assurance` | `evidence[0].type` |
|---|---|---|
| Face authentication (simulated) or guardian recovery | `high` | `face_auth` |
| Aadhaar Secure QR + registered mobile | `substantial` | `aadhaar_secure_qr` |

- A verifier states `purpose.min_assurance` in its **signed** request object. In the demo, the bank's KYC (`banking.document_collection`) and high-value withdrawals (`banking.high_value_withdrawal`) require `high`; the hospital, pension office, NHA enrolment and ration shop accept either.
- **Kavach warns first.** If the card is too weak, the consent sheet says so in English or Hindi (`credential.assurance_low`), hides *Share*, and offers **Upgrade with face check**, which re-issues the card and re-checks the same request.
- **The verifier enforces it.** A weaker card sent anyway is refused with `vp.assurance_insufficient`; an accepted one shows an `assurance` check in the verification trace.
- The wallet card shows a chip: *High assurance · face verified* or *Substantial assurance · Secure QR + mobile*.

Hardening: CSP and security headers, 256 KiB body cap, per-client rate limits (stricter on recovery and authority endpoints), `PRATINIDHI_DEMO=0` turns off simulated authority endpoints (death registration, medical board, reader certificates), a non-root Docker image with a health check, and GitHub Actions CI (typecheck, unit, build, Playwright). Durable state (status list, credential index, permission letters, transparency log, guardians, recoveries, inboxes, Secure QR lockouts) is written atomically to `DATA_DIR/state.json` after every write and survives restarts; verifier sessions and relay drops are short-lived and are not. Behind a reverse proxy set `TRUST_PROXY=1` so rate limits apply per real client.

Standards: SD-JWT VC (UIDAI claim names such as `ResidentName`, `AgeAbove75`), OID4VCI pre-authorised code with proof of possession, OID4VP request-by-reference with DCQL `claim_sets` and `direct_post`, `did:jwk`, ES256. Wallet keys are non-extractable WebCrypto keys stored in IndexedDB. Permission letters travel through an AES-GCM drop whose key sits in the URL fragment, so the relay only ever sees ciphertext.

## Run

```bash
npm ci
```
```bash
npm run build && npm start
```
Then open http://localhost:8787. For development, use `npm run dev` (Vite on :5173 proxies to :8787).

Demo paths:

1. **Delegation**: Home → Kamla's wallet (download Aadhaar VC → check Ayushman eligibility → give a permission letter to Ravi) → Ravi's wallet (open the link → let Sahayak AI book) → Agent console (run task) → Hospital desk (chain of trust) → back to Kamla (notification → revoke). Also try **Simulate scam request** on the home page.
2. **Raksha** (`/raksha`): co-signed withdrawal, proof of life, incapacity switch, death registration.
3. **Stolen phone, no signal** (`/shop`, `/attacks`): name guardians, recover on a new phone, the offline ration shop refuses the thief, then **Run all 11 attacks**.
4. **Secure QR onboarding**: Meena's wallet → *Import from your Aadhaar Secure QR* → *Sample QR (demo signer)* → type the demo mobile shown → *Create my Aadhaar VC*. Then open a bank request for Meena (e.g. `POST /api/ovse/ovse:aravali-kisan-bank/requests` with purpose `banking.document_collection`, as the e2e test does) and paste its link to see the assurance warning and the face-check upgrade.

| Page | What it is |
|---|---|
| `/` | Landing page and story |
| `/wallet/kamla`, `/wallet/ravi`, `/wallet/meena` | Resident wallets (each browser profile keeps its own keys) |
| `/ovse` | Hospital desk (verifier sessions, chain of trust, transparency log) |
| `/agent` | Sahayak AI agent console |
| `/raksha` | Raksha desk: bank, pension, ration, medical board, civil registry |
| `/shop` | Offline ration-shop reader |
| `/attacks` | Attack console |

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `8787` / `127.0.0.1` | Listen address |
| `DATA_DIR` | `./data` | Server keys, demo Secure QR signer key, `state.json` |
| `PRATINIDHI_DEMO` | `1` | `0` disables simulated authority endpoints, the demo Secure QR signer and sample QRs |
| `UIDAI_SECURE_QR_CERT` | unset | Comma-separated paths to UIDAI's Secure QR certificate(s) (`.cer`, PEM or DER) |
| `TRUST_PROXY` | unset | `1` behind a reverse proxy: rate limits use `X-Forwarded-For` |
| `STATUS_LIST_TTL_S` | `86400` | Validity of the signed Token Status List; offline readers fail closed after it |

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

90 unit and integration tests, 6 Playwright journeys, all run in CI.

- Core tests: SD-JWT tampering and forged disclosures, KB-JWT replay, widening redelegation, forged chains, agent rules, revocation, Kavach, ledger, Merkle proofs, Raksha, Token Status List, guardian sets, QR packing, Secure QR decode / signature / tamper / mobile hash / `.cer` parsing, and the 11-attack suite
- Server integration tests: issuance → enrolment → delegation → agent → revoke; Raksha; guardian recovery, a thief's guardian swap, offline shop verification, security headers, body cap, demo gate, rate limits; Secure QR bridge (forged QR, photocopy lockout, evidence, production mode); assurance (bank refuses a Secure-QR VC, accepts a face-verified one); state and lockouts surviving a restart
- 6 Playwright journeys (run with one worker: they share one demo server): delegation hero journey, Kavach scam block in Hindi, hospital self-presentation, Raksha, stolen phone, Secure QR → VC with assurance upgrade. Screenshots are in `docs/screenshots/` (19–21 cover Secure QR and assurance)

### Known limits

- The Secure QR decoder has been tested against our own signer only, not a real card or UIDAI's live certificate.
- Face authentication is simulated, so `high` assurance is only as real as that step. Which purposes need `high` is server policy, not yet a trust-registry field.
- Photos on real Secure QRs are JPEG 2000; Chrome cannot display them, so the preview omits the picture (the data is still carried).
- Offline verification covers self-presentation only (no delegated presentations offline).

## Layout

`packages/core` holds the protocol library (SD-JWT, OID4VP/DCQL, mandates, Kavach, Raksha, status list, recovery, offline QR, Secure QR, attack suite). `apps/server` is the Hono server (issuers, trust registry, OVSE verifiers, mandate status + log, relay, inbox, Sahayak agent). `apps/web` is the React wallet, verifier desks, agent console, Raksha desk, offline shop and attack console. The design rationale is in `docs/superpowers/specs/`.

The Sahayak planner is rule-based. Every tool call it makes is still enforced by the mandate cryptography, and no personal data goes to any language model.
