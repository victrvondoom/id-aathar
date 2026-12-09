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

Raksha desk (`/raksha`, simulated OVSEs): bank, pension office, ration shop, hospital, medical board, collusion test, and a simulated civil-registration death notice that deactivates every copy.

### Stolen phone, no signal (`/shop`, `/attacks`)

| Idea | In Pratinidhi |
|---|---|
| Argent / ERC-4337 social recovery | **Guardian recovery**: while she has her phone, Kamla signs a guardian set with her credential key. A new phone gets her Aadhaar VC only with M distinct guardian approvals naming that recovery and that new key. A replacement guardian set waits 7 days and the current guardians are warned, so a thief can't swap in accomplices |
| On-chain revocation bitmap | **IETF Token Status List**: one signed, zlib-compressed bitstring (2^17 slots, random index per copy). Verifiers read one bit, so UIDAI never learns who was checked. Recovery and death registration flip bits |
| mDL reader auth (ISO 18013-5) | **Offline QR counter**: the shop's OVSE certifies a device key. Offline, the device signs a request QR, the wallet answers with a compressed vp_token QR (under 2,900 chars), and the device verifies issuer, holder binding, nonce and revocation from its cached list. An expired list fails closed |
| Audit contests | **Attack console**: 10 real attacks (replay, tampering, copied credential, forged letter, fake co-sign, fake life certificate, stolen phone offline, stale list, fake shop, recovery hijack). Each runs its honest twin first. The same suite is a unit test |

### Real Aadhaar onboarding: Secure QR → VC (wallet → *Import from your Aadhaar Secure QR*)

The signed QR already printed on every e-Aadhaar, Aadhaar letter, PVC card and mAadhaar becomes a holder-bound SD-JWT Aadhaar VC:

- **On-device first.** The wallet decodes UIDAI's Secure QR format (decimal → gzip → 0xFF-separated fields → photo → mobile/email hashes → 256-byte RSA signature) and checks the SHA256withRSA signature in the browser before anything is sent. Scan with the camera, pick a photo or e-Aadhaar screenshot, or paste the digits.
- **A photocopy is not enough.** The issuer re-verifies against pinned anchors (never a key from the QR) and requires the registered mobile, checked against UIDAI's iterated-SHA-256 hash inside the QR; five wrong numbers lock that QR.
- **Honest provenance.** The VC carries `evidence: [{type: "aadhaar_secure_qr", signer, simulated, holder_check}]`, so a verifier can tell a Secure-QR VC from a face-authenticated one.
- **Trust anchors.** Set `UIDAI_SECURE_QR_CERT=/path/uidai_offline_publickey.cer[,more.cer]` to trust UIDAI's published certificate (`.cer`, PEM or DER; the public key is read from the X.509). In demo mode a separate, labelled *Demo Secure QR signer (simulated UIDAI)* signs sample QRs for the fictional residents; with `PRATINIDHI_DEMO=0` it does not exist. The decoder follows UIDAI's published layout and open-source decoders and is unit-tested against our own signer; it has not been run against a real card here (uidai.gov.in was unreachable from the build environment).
- **Assurance levels.** Every Aadhaar VC states how strongly its holder was checked: `assurance: "high"` (face authentication) or `"substantial"` (Secure QR + registered mobile). A verifier puts `min_assurance` in its signed request; the bank's KYC and high-value withdrawals ask for `high`. Kavach tells the holder before anything is shared and offers a one-tap face-check upgrade; a verifier that is sent a weaker card anyway refuses it with `vp.assurance_insufficient`. The wrong-mobile lockout is part of the persisted state, so a restart does not reset it.
- The attack console gains an 11th attack: an edited QR (birth year changed, re-signed by the fraudster) is refused with `secureqr.signature_invalid`.

Hardening: CSP and security headers, 256 KiB body cap, per-client rate limits (stricter on recovery and authority endpoints), `PRATINIDHI_DEMO=0` turns off simulated authority endpoints (death registration, medical board, reader certificates), a non-root Docker image with a health check, and GitHub Actions CI (typecheck, unit, build, Playwright). Durable state (status list, credential index, permission letters, transparency log, guardians, recoveries, inboxes) is written atomically to `DATA_DIR/state.json` after every write and survives restarts; verifier sessions and relay drops are short-lived and are not. Behind a reverse proxy set `TRUST_PROXY=1` so rate limits apply per real client.

Standards: SD-JWT VC (UIDAI claim names such as `ResidentName`, `AgeAbove75`), OID4VCI pre-authorised code with proof of possession, OID4VP request-by-reference with DCQL `claim_sets` and `direct_post`, `did:jwk`, ES256. Wallet keys are non-extractable WebCrypto keys stored in IndexedDB. Permission letters travel through an AES-GCM drop whose key sits in the URL fragment, so the relay only ever sees ciphertext.

## Run

```bash
npm ci
```
```bash
npm run build && npm start
```
Then open http://localhost:8787. For development, use `npm run dev` (Vite on :5173 proxies to :8787).

Demo path: **Home → Kamla's wallet** (download Aadhaar VC → check Ayushman eligibility → give a permission letter to Ravi) → **Ravi's wallet** (open the link → let Sahayak AI book) → **Agent console** (run task) → **Hospital desk** (chain of trust) → back to Kamla (notification → revoke). Also try **Simulate scam request** on the home page.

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

- Core tests: SD-JWT tampering and forged disclosures, KB-JWT replay, widening redelegation, forged chains, agent rules, revocation, Kavach, ledger, Merkle proofs, Raksha, Token Status List, guardian sets, QR packing, and the 10-attack suite
- Server integration tests: issuance → enrolment → delegation → agent → revoke; Raksha; guardian recovery, a thief's guardian swap, offline shop verification, security headers, body cap, demo gate, rate limits
- 5 Playwright journeys (run with one worker: they share one demo server). Screenshots are in `docs/screenshots/`

## Layout

`packages/core` holds the protocol library. `apps/server` is the Hono server (issuers, trust registry, OVSE verifiers, mandate status + log, relay, inbox, Sahayak agent). `apps/web` is the React wallet, agent console and hospital desk. The design rationale is in `docs/superpowers/specs/`.

The Sahayak planner is rule-based. Every tool call it makes is still enforced by the mandate cryptography, and no personal data goes to any language model.
