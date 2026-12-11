# Security

Pratinidhi is a hackathon demo with simulated issuers. Do not use it to hold real Aadhaar data in production until it has had an independent review.

## Reporting a vulnerability

Please use **GitHub → Security → Report a vulnerability** (private advisory) on this repository rather than a public issue.
The server also publishes this at `/.well-known/security.txt`. Include the request(s), the response, and what you expected.
We aim to acknowledge within 72 hours.

## What we defend, and how

| Threat | Defence | Where it is tested |
|---|---|---|
| Forged or altered credential | ES256 issuer signature on the SD-JWT; every disclosure hashed into it; issuer must be accredited for the credential type in the trust registry; `alg` is pinned (`none`/HS256 refused) | `packages/core/test/sdjwt.test.ts`, attack `alg_none` |
| Replayed presentation | Key-binding JWT bound to the verifier's `client_id` and one-time `nonce`; presentation digests consumed once per link | `hardening.test.ts`, API races |
| Delegate overreaching | Mandate chains (≤ 4 links) can only narrow claims, purposes, verifier categories, states, uses and time; scope fields are strictly typed (a string can never act as a substring wildcard) | `delegation.test.ts`, `security.test.ts`, attacks `widening_redelegation`, `claim_smuggling` |
| Revoked / over-used letter | IETF Token Status List + server use counters; revoking cascades down the chain | attacks `revoked_letter`, `overused_letter` |
| Rogue AI agent | Only agents registered in the trust registry may act; unregistered → `agent.unregistered` | attack `rogue_agent` |
| Phishing verifier | **Kavach** before anything is shared: unregistered verifier, purpose not registered, over-asking, scare language (normalised against homoglyphs, zero-width and bidi characters, leetspeak, spaced letters, fullwidth/mathematical letters, Devanagari digits), lookalike names/ids of registered verifiers, `response_uri` outside the verifier's registered origins | `security.test.ts`, attacks `lookalike_verifier`, `homoglyph_scam`, `response_uri_hijack` |
| Host-header injection / DNS rebinding | The server answers only to loopback, `PUBLIC_ORIGIN` and `ALLOWED_HOSTS` (421 otherwise); every signed URL is built from that checked origin, never from the request | `apps/server/test/security.test.ts` |
| Cross-site requests | POSTs must be `application/json`; `Sec-Fetch-Site: cross-site` and foreign/`null` `Origin` are refused (403); CSP `default-src 'self'`, `frame-ancestors 'none'`, COOP/CORP, `nosniff`, HSTS on https | `security.test.ts`, API contract |
| Rate-limit evasion | Client = the N-th `X-Forwarded-For` hop from the right (`TRUST_PROXY=N`), never a header the client controls; IPv6 grouped by /64; buckets expire individually, never all at once | `security.test.ts` |
| Memory / disk exhaustion | Every server table is a bounded, expiring map (sessions, offers, tokens, drops, inbox, recoveries, replay cache, lockouts…); issuance fails closed at 90 % status-list capacity; 256 KiB body cap; server header/request timeouts | `security.test.ts` |
| Decompression bombs | Every inflate (status list, offline QR, Secure QR) streams through a byte counter and stops at a cap | `packages/core/test/security.test.ts` |
| Rewritten history | RFC 6962/9162 Merkle log with signed tree heads, inclusion **and consistency** proofs (`/api/status/log/proof`, `/api/status/log/consistency`); the registry publishes the log key | core + server `security.test.ts`, attack `log_rewrite` |
| Aadhaar photocopy | A Secure QR's mobile hash can be brute-forced offline in about a second (see `docs/BENCHMARKS.md`), so the issuer also sends a 6-digit one-time code to the registered mobile: 3 tries, 5-minute expiry, 3 sends / 15 min, 5 wrong numbers lock the QR | `secureqr.test.ts`, e2e `secureqr.spec.ts` |
| Stolen phone | Wallet keys are non-extractable; guardian recovery needs M-of-N approvals bound to the new key; a replacement guardian set waits 7 days; future-dated guardian sets are refused | `recovery.test.ts`, `security.test.ts` |
| DID sign-in abuse | Short-lived (≤ 5 min), audience-bound, unique `jti`, replay cache keyed by DID + jti, fail-closed when full | `security.test.ts`, API DID-auth abuse |
| Vulnerable dependencies | `npm audit` must be clean in CI; Dependabot for npm, Actions and Docker | `.github/workflows/ci.yml` |

The attack console (`/attacks`, `attackSuite()` in core) runs 21 of these attacks live, each after an honest twin that must pass.

## Running it safely

- Set `PUBLIC_ORIGIN=https://your.domain` when serving beyond localhost, and `TRUST_PROXY=1` (or the number of proxies) behind a reverse proxy.
- Set `PRATINIDHI_DEMO=0` to remove the simulated authorities, demo signer and sample QRs. Without an SMS gateway hook, production mode refuses Secure QR imports rather than skipping the one-time code.
- Keep `DATA_DIR` private: it holds the server's signing keys.

## Known gaps

- Issuers, face authentication and SMS delivery are simulated.
- Simulated authority endpoints (medical board, civil registry, reader certificates) have no operator login.
- State is a single JSON file; there is no multi-instance deployment story.
