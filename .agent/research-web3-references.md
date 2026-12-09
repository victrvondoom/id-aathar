# Web3 hackathon references for Aadhaar VC 2.0 (no blockchain)

Researched 2026-12-08. Anything marked UNVERIFIED is not confirmed by a primary page.

Context: UIDAI's earlier VC ID'athon shortlisted Bajaj Finserv Health, TruScholar, Ooru Digital, SrashtaSoft, MatrSphere and FRS Labs, covering health, education, finance and public administration ([biometricupdate, Mar 2026](https://www.biometricupdate.com/202603/hyperverge-wins-indiaai-face-authentication-challenge-uidai-taps-six-for-vc-prototypes)). To stand out, pick mechanisms and sectors outside that set.

## 1. Winning and finalist projects, 2024-2026

| Project | Event and prize | Mechanism (one line) | Core primitive | URL |
|---|---|---|---|---|
| ENShell | ETHGlobal Cannes 2026 Finalist; Chainlink CRE prize | An LLM firewall scores each agent intent (approve, escalate or block); escalations go to a human with clear-signing; trust score and strikes kept in oracle-only records | Agent intent firewall and reputation | [link](https://ethglobal.com/showcase/enshell-6t95y) |
| VEIL VPN | Cannes 2026 Finalist; World ID 4.0 1st, Arc nanopayments 1st, ENS 1st | Nodes are listed only after a TEE attests their code hash; access is for World ID-verified humans and paid per use via x402 | Remote attestation of "no logs" | [link](https://ethglobal.com/showcase/veil-vpn-c643n) |
| Harness | ETHOnline 2026; Ledger "AI Agents x Ledger" 1st | One hardware-signed grant sets a spend limit per period; above it a human must sign; one revocation cuts every capability | Bounded agent grant with a kill switch | [link](https://ethglobal.com/showcase/harness-vvvaq) |
| NoNet | ETHGlobal New Delhi 2025 Finalist; Hedera 1st | Signed transactions are fragmented into BLE advertisements and relayed with a dedup cache; a gateway submits them; receipts come back through the mesh; QR fallback | Offline BLE store-and-forward | [link](https://ethglobal.com/showcase/nonet-xyebu) |
| Wisk | New Delhi 2025; EF General Privacy 2nd | A DigiLocker PDF is parsed locally; zkPDF proves the PKCS#7 signature plus selected fields (name, CGPA) for the employer | Selective disclosure from a signed PDF | [link](https://ethglobal.com/showcase/wisk-gdvfw) |
| Revoke.Delegate | ETHGlobal Bangkok 2024; NounsDAO public good 1st, MetaMask/Linea | User pre-delegates only "set approval to 0"; when an exploit is reported, the service revokes for every wallet and sends a notification | Revoke-only delegation | [link](https://ethglobal.com/showcase/revoke-delegate-usnjs) |
| Zhat's Me | ETHGlobal Taipei 2025; Self offchain SDK 2nd | Combines a Self identity proof and a ZK Email ticket proof into one presentation | Composite credential | [link](https://ethglobal.com/showcase/zhats-me-vioyt) |
| Halo | Buenos Aires 2025 Finalist | Receipts become private rewards for World ID-verified humans | Nullifier-gated rewards | [link](https://ethglobal.com/showcase/halo-hi8bv), [finalists](https://en.theblockbeats.news/news/60319) |
| zkx402 (ProofofLeak) | Buenos Aires 2025 Finalist | x402 payments plus ZK credentials: discounts for proven identity and anonymous whistleblower rewards | Paid access gated by a credential | [finalists](https://en.theblockbeats.news/news/60319) |
| Hubble Trading Arena | Buenos Aires 2025 Finalist | Agents hire and pay each other using x402 and ERC-8004 | Agent registry and payments | [finalists](https://en.theblockbeats.news/news/60319) |
| LensMint | Buenos Aires 2025 Finalist | A photo signed by the capture hardware, a ZK proof, and a QR code to claim it | Provenance credential | [finalists](https://en.theblockbeats.news/news/60319) |
| Paybot / Payload Exchange | Buenos Aires 2025 Finalists | x402 unlocks physical devices; sponsors pay in exchange for user actions | Pay-per-request with a policy | [finalists](https://x.com/ETHGlobal/status/1992678906978259449) |
| POAPrivacy | Cannes 2025 Finalist | Attendance badge minted to a single-use stealth address | Unlinkable receipt | [link](https://ethglobal.com/showcase/poaprivacy-ykk5a) |
| PrivacyLinks | Cannes 2025 Finalist | A fresh address for each dApp to isolate sessions | Pairwise identifiers | [link](https://ethglobal.com/showcase/privacylinks-y30gr) |
| PrivyCycle | Cannes 2025 Finalist | Encrypted health data shared privately using threshold keys | Threshold-gated sharing | [finalists](https://en.theblockbeats.news/news/58863) |
| MCPay | Colosseum Solana Cypherpunk 2025; Stablecoin 1st | MCP tools paid via x402, with automatic 402 handling and a `maxPaymentValue` cap | Agent spend cap | [blog](https://blog.colosseum.com/announcing-the-winners-of-the-solana-cypherpunk-hackathon/), [repo](https://github.com/microchipgnu/MCPay) |
| BackItUp | ETHIndia 2023; Anon Aadhaar 1st | Aadhaar ZK login sets up wallet recovery after an inactivity check | Aadhaar-proof recovery | [link](https://ethglobal.com/showcase/backitup-oghff) |
| Banganoir | ETHGlobal Circuit Breaker 2024; PSE Anon Aadhaar prize | An Aadhaar proof bound to one operation (`signalHash = hash(userOpHash)`), with a TOTP Merkle proof as a second factor | Proof bound to a single action | [link](https://ethglobal.com/showcase/banganoir-sozqd) |

UNVERIFIED (prize names come from search snippets only):
- Identifi (Taipei 2025, World pool)
- SelfSphere and TaskVault_AI (Self 1st places)
- Axis (EIP-712 mandate with caps)
- Reputed (ERC-8004 plus World ID)
- SIGILO (vlayer zkTLS role proof)
- WanderLink (Reclaim travel documents)

## 2. Primitive summaries

- **Anon Aadhaar** ([repo](https://github.com/anon-aadhaar/anon-aadhaar), [docs](https://documentation.anon-aadhaar.pse.dev))
  - Groth16 proof of the UIDAI RSA signature on the secure QR, generated client-side.
  - Selectively reveals age over 18, gender, state and PIN code, plus `nullifierSeed` and `signal`.
  - The verifier checks the UIDAI public key hash and that the timestamp is under 1 hour old.
  - Built on it:
    - Privado ID: issues a revocable W3C VC from the proof.
    - AFK.ID: composite claims as hash commitments in a Merkle tree ([blog](https://documentation.anon-aadhaar.pse.dev/blog)).
- **MetaMask Delegation / ERC-7710 / ERC-7715** ([caveats](https://docs.metamask.io/smart-accounts-kit/concepts/delegation/caveat-enforcers/), [EIP-7715](https://eips.ethereum.org/EIPS/eip-7715))
  - Caveats limit targets, methods, time, amount and call frequency.
  - A redelegation can only narrow authority.
  - `wallet_requestExecutionPermissions` carries a `justification` and an `isAdjustmentAllowed` flag.
- **Session keys / ERC-4337** ([EIP-7715](https://eips.ethereum.org/EIPS/eip-7715); Banganoir above)
  - A scoped key is valid only within the granted permission.
  - Signing a hash of the operation binds the proof to that one action.
- **ERC-8004** ([EIP](https://eips.ethereum.org/EIPS/eip-8004))
  - Identity registry: an agent card lists A2A, MCP and DID endpoints, plus domain proof via `/.well-known/agent-registration.json`.
  - Reputation registry: `giveFeedback` with tags, optionally carrying proof of payment.
  - Validation registry: TEE, zkML or re-execution.
- **Google AP2** ([site](https://ap2-protocol.org/), [FIDO Verifiable Intent](https://fidoalliance.org/building-the-trust-layer-for-agentic-payments-with-ap2-and-verifiable-intent/))
  - Mandates are verifiable credentials: a Checkout Mandate and a Payment Mandate, each Open (constraints) or Closed (final).
  - The earlier version used Intent, Cart and Payment mandates.
  - Supports flows with the human present and with the human absent.
- **x402 / AgentKit** ([x402 docs](https://docs.x402.org/core-concepts/http-402), [CDP](https://docs.cdp.coinbase.com/x402/how-it-works))
  - Uses HTTP 402 with the PAYMENT-REQUIRED, PAYMENT-SIGNATURE and PAYMENT-RESPONSE headers; a facilitator verifies and settles.
  - AgentKit wallet tooling: UNVERIFIED (docs page not fetched).
- **Self / zkPassport**
  - Self: ZK proofs from passport NFC chips and, since Sept 2025, from the mAadhaar QR ([biometricupdate](https://www.biometricupdate.com/202509/self-integrates-aadhaar-to-enable-age-identity-verification-with-zkps)).
  - zkPassport: Noir NFC circuits ([github](https://github.com/zkpassport)).
- **World ID nullifiers** ([docs](https://docs.world.org/world-id/idkit/integrate), [4.0](https://docs.world.org/world-id/4-0-migration))
  - The nullifier is derived from user, app and action, so it cannot be linked across apps.
  - Version 4.0 adds one-time nullifiers, `session_id` and signal binding.
- **Reclaim / zkTLS** ([zk-fetch](https://github.com/reclaimprotocol/zk-fetch)): proves an HTTPS response with regex matches and redactions, backed by TEE or ZK.
- **EAS** ([docs](https://docs.attest.org/docs/core--concepts/how-eas-works)): a schema registry, on-chain or off-chain attestations, `refUID` chaining, revocation and expiry.
- **revoke.cash** ([blog](https://revoke.cash/blog/2026/how-auto-revoking-works-under-the-hood)): auto-revokes through a revoke-only ERC-7715 permission, triggered by an exploit database.
- **Blockaid / Rabby**
  - Blockaid in MetaMask simulates locally and keeps a malicious-dApp list ([MetaMask](https://support.metamask.io/configure/wallet/security-alerts/)).
  - Rabby shows the balance-change preview and flags when the label does not match what the transaction does ([Rabby](https://support.rabby.io/en/articles/14124199-understanding-rabby-s-transaction-simulation)).
- **BC-UR animated QR** ([TypeScript lib](https://github.com/ngraveio/bc-ur), [spec](https://www.blockchaincommons.com/specifications/Blockchain-Commons-URs-Support-Airgapped-PSBTs/))
  - Multipart CBOR with fountain codes: scanning can start at any frame and survives missed frames.
  - Needed because one QR holds at most 2,953 bytes.
- **Semaphore / MACI**
  - Semaphore: nullifier = hash(secret, scope), proving group membership ([github](https://github.com/semaphore-protocol/semaphore)).
  - MACI: a coordinator runs receipt-free, collusion-resistant voting, and voters can re-vote to override ([docs](https://maci.pse.dev/docs/introduction)).
- **zkPDF (PSE)**: SP1 proofs of the PKCS#7 signature plus a substring in a government PDF ([repo](https://github.com/privacy-ethereum/zkpdf)).

## 3. Top 8 primitives for a non-blockchain Aadhaar VC wallet

Novelty = how new this would look to UIDAI judges; Feas = feasibility as a 4-week TypeScript PoC. Both are scored 1-5.

| # | Primitive (source) | What it becomes in the Aadhaar VC wallet | Indian problem solved | Novelty | Feas |
|---|---|---|---|---|---|
| 1 | ERC-7715 caveats plus Harness grant | **Consent mandate VC**: the user signs an SD-JWT that delegates to an AI agent, limited by purpose, verifier allow-list, claims, expiry and max uses. Re-delegation (agent to CSC operator) can only narrow it. The OVSE verifies the chain. | Assisted access: a family member or Common Service Centre operator applies for a pension or scholarship without getting the full Aadhaar | 5 | 4 |
| 2 | AP2 Open/Closed mandates | Open "intent VC" (e.g. "find a crop-insurance scheme, disclose only district and land size") plus a per-transaction Closed VP signed by the wallet; human-present and human-absent modes | Agent-run benefit and loan applications that can be audited | 5 | 4 |
| 3 | World ID / Semaphore scoped nullifiers | Per-scheme pairwise nullifier = HMAC(wallet secret, scheme ID plus period), included in the VP. The scheme detects double claims but cannot link them across schemes. Avoid the ETHIndia 2023 replay bug by binding the nullifier to the verifier nonce. | Duplicate claims in DBT, ration and relief camps without a central lookup | 4 | 5 |
| 4 | ERC-8004 plus ENShell | **Verifier/agent registry**: a signed JSON transparency log listing each OVSE agent card, its accredited purposes, and reputation attestations issued after each presentation. The wallet's AI scores a request before showing it. | Fake "KYC agents" and over-collection by small verifiers | 5 | 4 |
| 5 | Rabby/Blockaid simulation | **Presentation preview**: before consent, the wallet shows in plain Hindi or English exactly which fields leave, flags a mismatch between the stated purpose and the fields asked, and warns about verifiers on a denylist | KYC phishing, loan-app scams | 4 | 5 |
| 6 | revoke.cash / Revoke.Delegate | **Consent watchdog**: the wallet keeps a ledger of standing consents. When a verifier is reported breached, its agent auto-revokes (status list or StatusList2021) and files a deletion request. | Withdrawing consent under the DPDP Act 2023 in practice | 5 | 4 |
| 7 | BC-UR animated QR plus NoNet BLE | Offline proximity presentation: a composite VC is split into fountain-coded QR frames or BLE chunks; the verifier stores receipts and syncs later | Low-connectivity places: forest rights, mining-area health camps, disaster relief | 4 | 4 |
| 8 | VEIL TEE attestation (or zkPDF/Wisk) | The verifier proves it will not retain data (attestation of the code hash) before the wallet releases a VP. Alternatively, a composite of the Aadhaar VC and a DigiLocker PDF field proof. | Trust in data handling for hospitals and labs; composite tenancy or employment checks | 4 | 2 (TEE) / 3 (zkPDF) |

Other blue-sky sectors these enable:
- Agri-input subsidy at the dealer counter (mandate plus nullifier)
- Tenant and domestic-worker police verification (composite plus preview)
- Clinical trial enrolment, consent only (mandate plus watchdog)
- Migrant-worker portability under One Nation One Ration Card (nullifier plus offline QR)
- Anonymous whistleblower or RTI eligibility (nullifier, as in zkx402)

## 4. India: hackathon winners and discussion

- **ETHIndia 2023, EF Anon Aadhaar prize, $8k** ([prize page](https://ethglobal.com/events/ethindia2023/prizes/ethereum-foundation))
  - Winners: BackItUp 1st, Aadhaar Shield 3rd (packs proofs into a QR), VerifyChainX (mobile prize).
  - Judging criteria: technical implementation, proving time and UX on mobile; impact for the social-good prize.
- **ETHIndia 2024 quadratic voting** ([Devfolio](https://devfolio.co/blog/when-india-came-together-to-vote-at-ethindia/))
  - Anon Aadhaar provided Sybil resistance and votes were attested on EAS; the matching pool grew from 4.337 to 7.25 ETH.
  - The 2023 attempt was dropped because of a nullifier replay attack.
  - Organisers called judges' feedback "beyond expectations".
- **ETHGlobal New Delhi 2025**
  - Self launched Aadhaar support there and its prize asked for Aadhaar use cases ([prize](https://ethglobal.com/events/newdelhi/prizes/self)).
  - Wisk (zkPDF on DigiLocker) and NoNet placed.
- **Devcon 7 talk** on Anon Aadhaar with Halo2/Noir ([archive](https://archive.devcon.org/devcon-7/anon-aadhaar-protocol-using-halo2-and-noir)).
- **Google Wallet Aadhaar partnership**: shows UIDAI is open to wallets beyond its own ([Google blog](https://blog.google/intl/en-in/company-news/technology/partnering-with-uidai-to-bring-a-secure-digital-first-identity-with-aadhaar-on-google-wallet/)).
- **X discussion**: there was no specific thread whose judge praise I could verify (UNVERIFIED).
- **What judges consistently rewarded** (inferred from the prize criteria above):
  - client-side proving speed on mobile
  - binding proofs to one action or nonce (replay safety)
  - real social-good impact
  - a working end-to-end demo rather than slides
