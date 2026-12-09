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

- 34 core tests: SD-JWT tampering and forged disclosures, KB-JWT replay, widening redelegation, forged chains, agent rules, revocation, Kavach, ledger, Merkle proofs
- 4 server integration tests: issuance → NHA enrolment → scam block → delegation → agent booking → single-use enforcement → cascading revoke
- 3 Playwright journeys. Screenshots are in `docs/screenshots/`

## Layout

`packages/core` holds the protocol library. `apps/server` is the Hono server (issuers, trust registry, OVSE verifiers, mandate status + log, relay, inbox, Sahayak agent). `apps/web` is the React wallet, agent console and hospital desk. The design rationale is in `docs/superpowers/specs/`.

The Sahayak planner is rule-based. Every tool call it makes is still enforced by the mandate cryptography, and no personal data goes to any language model.
