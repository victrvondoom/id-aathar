# Aadhaar App interoperability (UIDAI cross-device format)

A verifier desk can show the QR that UIDAI's **Aadhaar App** scans, and the server answers the app's two calls the way UIDAI's OVSE integration documentation describes them (docs.uidai.gov.in, OpenID4VP cross-device flow, read 2026-12-11). Pratinidhi's own wallet answers the same QR, so the whole flow can be demonstrated without UIDAI's test environment.

On the hospital desk (`/ovse`), press **Aadhaar App QR (UIDAI format)**.

## The flow

1. **Desk creates the request.** `POST /api/ovse/:id/uidai-requests` with `{ purpose, claims }` returns `{ id, link, value, expires_at }`. Only purposes and claims that the desk is registered for in the trust registry are accepted (`purpose.not_registered`, `scope.claims`). The claim names must be UIDAI's (`uidai.claims_invalid`).
2. **The QR.** `link` is `https://maadhaar.com/openid?value=<digits>`. The digits are the big-endian integer of `gzip(ISO-8859-1(QR JWT) + 0xFF)`, as UIDAI specifies. The QR JWT is RS256 with `typ: JWT`, signed by the desk's own 2048-bit RSA key. Its public half is published in the trust registry as `uidai_jwk`. Claims: `client_id`, `response_type: vp_token`, `scope: "openid vp_token"`, `redirect_uri`, `request_uri`, `nonce` and `state` (UUIDs), `iat`, `exp` (5 minutes).
3. **The app fetches the request.** `GET request_uri` with `Authorization: Bearer <QR JWT>` returns `{ "request": "<request object JWT>" }`, or the bare JWT when the caller sends `Accept: application/oauth-authz-req+jwt`. The request object is RS256 with `typ: oauth-authz-req+jwt`. It carries `iss`, `aud`, `client_id`, `ac`, `sc`, `response_type`, `scope`, `call_back`, `nonce`, `txn` (= the QR's `state`), `iat`, `exp` and a `presentation_definition` with input descriptor `aadhaar_credential` and fields `$.credentialSubject.<Claim>`. A wallet must verify it with the same registered key as the QR and check that `nonce` and `txn` match.
4. **The app answers.** `POST call_back` with `{ txn, token }` and the same Bearer. `token` is the SD-JWT, raw or base64 (the portal journey sends base64). The answer is UIDAI's `{ txn, responseCode, responseMsg }` plus Pratinidhi's `status`, `result` and `receipt`. A credential that was processed but rejected is HTTP 200 with a failure `responseCode`. A missing or wrong Bearer, an unknown `txn` or a malformed body is a 4xx with `error` and `message`.

| `responseCode` | Meaning |
|---|---|
| `200` | Verified |
| `102` | This request was already answered (replay) |
| `161` | Expired |
| `802` | A claim was not authorised for this desk or purpose |
| `801` | Any other failure; `result.error.code` says which |

## What is verified, and why

- **Both token shapes.** UIDAI's spec format (`iss: https://uidai.gov.in`, `typ: vc+sd-jwt`) and its published sample (W3C `issuer: "UIDAI"`, `typ: sd-JWT`, `_sd_alg: SHA256`, RS256, no trailing `~`). The sample's disclosure digests follow RFC 9901, not the formula in the spec's prose. This was checked against the sample itself (`packages/core/test/fixtures/uidai-sample-sdjwt.txt`).
- **The pinned key fixes the algorithm.** An RSA trust anchor verifies RS256 only and an EC anchor ES256 only, so neither can be swapped for the other. RSA keys under 2048 bits are refused.
- **Credential type.** UIDAI tokens carry no `vct`. The type is implied only for issuers registered with `vct_implied`, never guessed.
- **Holder binding.** A token with a key-binding JWT is checked as usual (`aud` = `client_id`, `nonce` = the request's). A token without one (bearer, like UIDAI's sample) is refused (`kb.missing`) unless `UIDAI_ALLOW_BEARER=1`. Even then it is refused for composite requests (only key binding shows one person behind both credentials) and for purposes that need the holder in person. Accepted bearer tokens are marked `bearer_presentation` in the result.
- **Data minimisation.** In Aadhaar App sessions, claims the request did not ask for are discarded before storage, and the `minimization` check lists them. The Aadhaar App may send companion claims, which is why this applies only to these sessions. The OpenID4VP endpoint still refuses unrequested claims outright.
- **Revocation.**
  - A token with an IETF Token Status List reference is checked only when the server can read that list, which today means its own simulated issuers. Any other issuer's list fails closed (`status.unsupported`), so an index is never read against the wrong list.
  - UIDAI's sample has no status, and the spec gives a bare URL with no documented response format. Such a token is accepted only if UIDAI signed an issuance time within the session lifetime of 5 minutes. That time is `iat`, or else the disclosed `CredentialIssuingDate`, read as IST when it has no offset. Reading it in the wrong zone can only make the token look older, so a wrong guess fails closed.
  - The Aadhaar App mints a token for each share, so this freshness check stands in for a status check. Without a fresh issuance time the token is refused (`status.ref_invalid`).
- **Assurance.** A UIDAI token states no assurance level. Purposes that need `high` (bank KYC) are therefore refused for it (`vp.assurance_insufficient`) rather than assumed to pass.

## Where UIDAI's documentation leaves a choice

| Point | UIDAI documentation | Pratinidhi's choice |
|---|---|---|
| Body of the GET response | "a JSON object containing a signed JWT", no field name | `{ "request": jwt }`; the bare JWT for `Accept: application/oauth-authz-req+jwt` |
| `sc` bitmap | Bit positions 1–40 per claim | 64 characters; bit *n* at position *n* (1-based), the rest `0` |
| `iss` / `aud` of the request object | Not stated | `iss` = `client_id`, `aud` = `https://uidai.gov.in/` |
| `request_uri` and `call_back` | Separate fields | One endpoint: GET serves the request, POST takes the answer |
| `ac` | Values not documented | `UIDAI_AC`, default `000` |
| Time zone of `CredentialIssuingDate` | None in the sample | IST when there is no offset (fails closed if wrong) |
| `status` URL | Format not documented | Not fetched; the freshness rule above applies |

## Configuration

| Variable | Default | Effect |
|---|---|---|
| `UIDAI_VC_JWKS` | unset | Path to a JWKS with UIDAI's Aadhaar VC signing key(s), RSA ≥ 2048 bits or P-256. Registers `https://uidai.gov.in` and `UIDAI` as accredited Aadhaar issuers. Without it, only the simulated issuer's credentials verify. |
| `UIDAI_ALLOW_BEARER` | unset | `1` accepts tokens without holder key binding in Aadhaar App sessions (UIDAI's sample has none) |
| `UIDAI_AC` | `000` | `ac` value written into request objects |

Each desk's RSA key is created on first use and kept in `DATA_DIR/uidai-rsa.json` (mode 0600).

## Tests

- `packages/core/test/uidai.test.ts`: UIDAI's sample token (parsing, digests, the RS256 path); algorithm confusion; small RSA keys; the QR codec including a gzip bomb; `presentation_definition` and `sc`; QR JWT and request object signing, with `typ` kept separate; the bearer, minimisation and freshness rules; a mapped request going through Kavach and being answered.
- `apps/server/test/uidai.test.ts`: the HTTP round trip exactly as the Aadhaar App makes it. Also covers replay (`102`), the Bearer requirement, `txn` and `nonce` binding, bearer off by default, registry scope, assurance, and UIDAI-format RS256 tokens with `UIDAI_VC_JWKS` set: fresh, stale, undated, and carrying another issuer's status list.
- `e2e/aadhaar-app.spec.ts`: the desk shows the `maadhaar.com` QR, Kamla's wallet answers at the callback, and the desk shows it verified.
- The API contract and fuzz suites cover the three new routes.

## Not yet verified

- Not run against the real Aadhaar App or UIDAI's staging environment, which needs OVSE onboarding. The wire details come from UIDAI's documentation and its published sample token. Where the documentation leaves a choice, the table above says what was chosen.
- UIDAI does not publish its VC signing key as a JWKS. Until it does, real tokens need `UIDAI_VC_JWKS` set by hand.
