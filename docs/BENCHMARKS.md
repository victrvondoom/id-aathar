# Benchmarks

Measured with `npm run bench` on Intel(R) Xeon(R) Processor @ 2.10GHz (4 cores, 16 GB), Node v22.23.5, linux-x64, 2026-12-11.
Single process, single thread, WebCrypto ES256 (P-256). Each line ran for ~1.2 s after a warm-up; times are per operation.
Raw numbers: [`bench/results.json`](../bench/results.json).

## Credentials

| Operation | ops/s | mean (ms) | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---:|---:|---:|---:|---:|
| Issue Aadhaar SD-JWT VC (9 selectively-disclosable claims) | 2376 | 0.421 | 0.375 | 0.599 | 1.70 |
| Present: select 2 of 11 claims + key-binding JWT | 2211 | 0.452 | 0.403 | 0.686 | 1.25 |
| Verify direct presentation (issuer sig, KB, DCQL, status) | 1059 | 0.944 | 0.850 | 1.50 | 2.92 |

## Delegation

| Operation | ops/s | mean (ms) | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---:|---:|---:|---:|---:|
| Verify delegated presentation, chain depth 1 | 780 | 1.28 | 1.16 | 1.84 | 4.83 |
| Verify delegated presentation, chain depth 2 | 528 | 1.89 | 1.75 | 2.72 | 5.46 |
| Verify delegated presentation, chain depth 3 | 472 | 2.12 | 1.88 | 4.23 | 5.97 |
| Verify delegated presentation, chain depth 4 | 370 | 2.70 | 2.38 | 5.09 | 7.23 |
| Issue a mandate (attenuation-checked redelegation) | 6516 | 0.153 | 0.130 | 0.260 | 0.592 |

## Status list

| Operation | ops/s | mean (ms) | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---:|---:|---:|---:|---:|
| Sign + compress a 131,072-entry status list | 2233 | 0.448 | 0.399 | 0.637 | 1.14 |
| Verify + inflate it (1 MiB decompression cap) | 1840 | 0.544 | 0.455 | 0.815 | 1.97 |

## Transparency log

| Operation | ops/s | mean (ms) | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---:|---:|---:|---:|---:|
| Before: root over 1,000 leaves (recursive) | 28.0 | 35.71 | 35.15 | 42.30 | 42.30 |
| Before: inclusion proof at 1,000 | 24.9 | 40.11 | 38.33 | 47.26 | 47.26 |
| After: append to 1,000-leaf log + new root | 4229 | 0.236 | 0.227 | 0.344 | 0.503 |
| After: root at 1,000 (cached subtrees) | 5439 | 0.184 | 0.175 | 0.231 | 0.366 |
| After: inclusion proof at 1,000 | 5810 | 0.172 | 0.157 | 0.237 | 0.421 |
| After: consistency proof 500 → 1,000 | 6287 | 0.159 | 0.147 | 0.206 | 0.427 |
| Before: root over 10,000 leaves (recursive) | 2.76 | 363 | 352 | 387 | 387 |
| Before: inclusion proof at 10,000 | 2.62 | 381 | 380 | 406 | 406 |
| After: append to 10,000-leaf log + new root | 3457 | 0.289 | 0.274 | 0.419 | 0.681 |
| After: root at 10,000 (cached subtrees) | 6887 | 0.145 | 0.138 | 0.191 | 0.301 |
| After: inclusion proof at 10,000 | 7255 | 0.138 | 0.123 | 0.189 | 0.387 |
| After: consistency proof 5,000 → 10,000 | 8115 | 0.123 | 0.117 | 0.162 | 0.288 |
| Before: root over 100,000 leaves (recursive) | 0.27 | 3765 | 3748 | 3897 | 3897 |
| Before: inclusion proof at 100,000 | 0.26 | 3874 | 3848 | 3954 | 3954 |
| After: append to 100,000-leaf log + new root | 3081 | 0.325 | 0.317 | 0.440 | 0.591 |
| After: root at 100,000 (cached subtrees) | 5480 | 0.182 | 0.176 | 0.227 | 0.367 |
| After: inclusion proof at 100,000 | 5782 | 0.173 | 0.161 | 0.215 | 0.354 |
| After: consistency proof 50,000 → 100,000 | 5424 | 0.184 | 0.164 | 0.285 | 0.571 |

## Kavach

| Operation | ops/s | mean (ms) | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---:|---:|---:|---:|---:|
| Assess a request (no registry) | 3095 | 0.323 | 0.297 | 0.422 | 0.940 |
| Assess a request + lookalike scan over 201 verifiers | 3111 | 0.321 | 0.302 | 0.399 | 0.897 |
| Normalise + scan one purpose text (folded) | 49423 | 0.020 | 0.017 | 0.030 | 0.048 |

## Secure QR

| Operation | ops/s | mean (ms) | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---:|---:|---:|---:|---:|
| Decode + verify RSA-2048 signature on device | 1883 | 0.531 | 0.457 | 0.777 | 3.12 |

## HTTP (in-process, no network)

| Operation | ops/s | mean (ms) | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---:|---:|---:|---:|---:|
| GET /api/health | 32134 | 0.031 | 0.029 | 0.049 | 0.077 |
| GET /api/registry (signed snapshot) | 22666 | 0.044 | 0.040 | 0.072 | 0.089 |
| GET /api/status/log (signed tree head) | 29191 | 0.034 | 0.030 | 0.052 | 0.077 |
| POST create + sign an OID4VP request object | 1441 | 0.694 | 0.633 | 1.01 | 2.36 |
| Rejected: spoofed Host header (421) | 195017 | 0.005 | 0.004 | 0.006 | 0.017 |

## Transparency log: before and after

The log used to recompute every root and proof from all leaves (recursive RFC 6962, O(n) per signed tree head).
It now keeps complete-subtree hashes (O(log n) append, root and proofs) and adds RFC 9162 consistency proofs.

| Leaves | Root before (ms) | Root after (ms) | Speed-up | Proof before (ms) | Proof after (ms) | Speed-up |
|---:|---:|---:|---:|---:|---:|---:|
| 1,000 | 35.71 | 0.184 | 194× | 40.11 | 0.172 | 233× |
| 10,000 | 363 | 0.145 | 2,498× | 381 | 0.138 | 2,768× |
| 100,000 | 3765 | 0.182 | 20,631× | 3874 | 0.173 | 22,400× |

## Kavach: obfuscated scam text

24 pressure messages disguised with homoglyphs (Cyrillic/Greek), zero-width and soft-hyphen characters, mathematical/fullwidth letters,
leetspeak, spaced-out letters, Devanagari digits and nukta spellings, plus 18 real purpose texts (EN/HI) from the demo.

| | Scams caught | False alarms on real purposes |
|---|---:|---:|
| Before (lowercase substring) | 4 / 24 | 0 / 18 |
| After (NFKC + confusables + leet + skeleton) | 24 / 24 | 0 / 18 |

## Why the Secure QR import now needs a one-time code

A Secure QR carries the last 4 digits of the registered mobile and SHA-256ⁿ(mobile) with n ≤ 9.
From a photocopy alone, the remaining 400,000 candidates were searched in **1266 ms** on one core
(found: true; whole space: 1688 ms). So "knows the mobile number" proves nothing; the issuer now also sends a
6-digit code to that number (3 tries, 5-minute expiry, 3 sends per 15 minutes, 5 wrong numbers lock the QR).

## Attack console

21 / 21 attacks blocked with the expected error code, 21 / 21 honest twins accepted; whole suite: 328 ms.

## Sizes

| Item | Size |
|---|---:|
| Direct presentation (vp_token JSON) | 1999 bytes |
| Offline QR, direct presentation | 1932 chars |
| Offline QR, delegated (depth 1) | 4243 chars |
| Offline QR, delegated (depth 2) | 6383 chars |
| Offline QR, delegated (depth 3) | 8036 chars |
| Offline QR, delegated (depth 4) | 9899 chars |
| Signed status list (131,072 entries) | 810 bytes |
| Secure QR (with 1.5 KB photo) | 1016 digits |
