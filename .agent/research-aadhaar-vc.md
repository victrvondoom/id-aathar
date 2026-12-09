# Aadhaar VC research (as of 2026-12-08)

Tags: **C** = confirmed (source URL given); **INF** = inferred/unconfirmed. Note: sandbox.uidai.gov.in (ID'athon portal) was unreachable from our network; 2.0 details come from PIB + secondary sources.

## Summary
- Two official formats: **SD-JWT VC** (RFC 9901) and **ISO 18013-5 mDoc** (docType `in.gov.uidai.aadhaar.1`); every claim is selectively disclosable, incl. `AgeAbove18/50/60/75` (C: https://docs.uidai.gov.in/readme/verifiable-credential-specifications/aadhaar-sd-jwt-specifications , https://docs.uidai.gov.in/readme/verifiable-credential-specifications/iso-18013-5-aadhaar-mdoc-specs).
- Sharing = OVSE-generated QR (cross-device OpenID4VP-style), app-to-app Android intent, or wallet issuance (OID4VCI pre-auth); W3C DC API and ZKP (BBS+/Longfellow) are WIP (C: https://id4africa.com/2026/files/P7-S0-UIDAI-FINAL.pdf).
- Spec text and real sample disagree: spec says ES256/`vc+sd-jwt`/`iss=https://uidai.gov.in`; UIDAI's sample token is RS256/`sd-JWT`/`issuer:"UIDAI"` (C: our decode of the sample on the SD-JWT spec page).
- 2.0: Rs 19L pool, PoC interoperable wallet, Agentic AI explicitly invited; demo day 28 Jan 2027 (C: https://www.pib.gov.in/PressReleseDetailm.aspx?PRID=2347004).
- Edition 1 winners: Bajaj Finserv Health, Ooru Digital, MatrSphere (C via search snippet of UIDAI Threads post @aadhaar_official; shortlist C: https://www.biometricupdate.com/202603/hyperverge-wins-indiaai-face-authentication-challenge-uidai-taps-six-for-vc-prototypes).

## Q1. VC format, signing, keys, claims
- SD-JWT header: `alg ES256`, `typ vc+sd-jwt`, `kid` -> UIDAI JWKS. Mandatory: `iss`, `id` (UUIDv4), `iat`, `exp`, `status` (URL `https://pehchaan.uidai.gov.in/credentials/status/<id>`, values active/suspended/revoked), `_sd_alg`, `_sd`, `cnf.jwk` (P-256 holder key in Aadhaar app) (C: SD-JWT spec URL above).
- Claims (PascalCase): CredentialIssuingDate, EnrolmentDate, EnrolmentNumber, IsNRI, IsResidentForeigner, AadhaarType (IN/NRI/RF), AadhaarExpiresOn, MaskedUID, ResidentName, LocalResidentName, Dob, Email, MaskedEmail, Mobile, MaskedMobile, Gender, ResidentImage, AgeAbove18/50/60/75, CareOf, Building, Locality, Street, Landmark, Vtc, SubDistrict, District, State, PoName, Pincode (each with a `Local*` twin), Address, RegionalAddress (C: same).
- Sample token decoded: header `{"alg":"RS256","typ":"sd-JWT"}`, payload has `@context` W3C VC v1, `issuer:"UIDAI"`, `_sd_alg:"SHA256"`, 41 digests; disclosure salts are UUIDs; digests follow standard RFC 9901 (b64url(SHA-256(disclosure))), not the concatenation formula in the spec prose (C: our verification of the sample).
- mDoc: CBOR, COSE_Sign1, MSO SHA-256 digests, deviceKey, X.509 chain in unprotected header; validity = min(1 year, AadhaarExpiresOn, status change); uses `PinCode` (C: mDoc spec URL).
- Naming inconsistencies: intent `sc` bitmap uses camelCase (`residentName`, `ageAbove18`); presentation_definition paths are `$.credentialSubject.ResidentName` (cross-device) vs lowercase `name/dob` (same-device) (C: flow pages in Q2).
- Public key/JWKS: docs only say "UIDAI public key available at www.uidai.gov.in"; no JWKS URL found; `uidai.gov.in/.well-known/openid-credential-issuer` returns 404 (C, by our test). Download page lists offline e-KYC/Secure QR certs, not a VC JWKS (C: https://uidai.gov.in/en/data-and-download).
- Google Wallet holds Aadhaar as ISO mDoc via W3C DC API with ZKP age (C: https://blog.google/intl/en-in/company-news/technology/partnering-with-uidai-to-bring-a-secure-digital-first-identity-with-aadhaar-on-google-wallet/).

## Q2. Sharing flows and verifier tooling
- **Cross-device QR** (C: https://docs.uidai.gov.in/readme/app-to-app-credential-flows/openid4vp-specifications/openid4vp-cross-device-flow): OVSE backend signs JWT (client_id, response_type `vp_token`, nonce, state, request_uri); QR = ISO-8859-1 bytes + 0xFF -> gzip -> big-endian bigint -> base10, inside `https://maadhaar.com/openid?value=<n>`. App GETs request_uri with `Bearer <QR JWT>`, receives RS256 JWT with `ac`, `sc`, `call_back`, `txn`, `presentation_definition` (id `aadhaar_credential`); user does FaceAuth; app POSTs `{"txn","token":"<sd-jwt>"}` to callback; OVSE replies `{"txn","responseCode":"200","responseMsg":"Success"}`.
- **Same-device / app-to-app intent** (C: https://docs.uidai.gov.in/readme/app-to-app-credential-flows/uidai-specifications/app-intiated-credential-exchange-journey): action `in.gov.uidai.rdservice.face.CREDENTIAL`, extra `request` = JWT (`typ credential-req+jwt`, RS256) with txn, `i:"credential"`, lang, `sc` bitmap, `m` (0 offline/1 online face), `ac`, `cb`, aud, iss, exp (~5 min), jti; response `{txn, response(base64 SD-JWT), dateTime, errCode, errInfo}`. Staging host `myaadhaarstage.uidai.gov.in`.
- Error codes: 000 ok, 001 face mismatch, 102 dup txn, 161 expired, 801 invalid request, 802 unauthorised claim, 905 callback failed, 731 user abort (C: https://docs.uidai.gov.in/readme/app-to-app-credential-flows/uidai-specifications/error-codes).
- **Wallet issuance**: OID4VCI-like pre-authorized code, offer `credential_issuer:"https://uidai.gov.in"`, config id `aadhaar`; key attestation JWT (ES256, x5c); response encrypted RSA-OAEP-256/A256GCM; Android Credential Manager (C: https://docs.uidai.gov.in/readme/app-to-app-credential-flows/wallet-flow-specifications).
- BLE/NFC: only listed for event/ZKP use cases, no spec found (C slide: ID4Africa; INF: not yet published).
- Offline: optional offline face verification against photo held in app; signed VC verified with UIDAI public key (C: https://uidai.gov.in/images/OVSE_Playbook.pdf).
- OVSE registration: legal basis Reg 13A (C: https://uidai.gov.in/images/The_Aadhaar_Authentication_and_Offline_Verifications_Regulations_2021-_Clean_copy-30122025.pdf); portal https://ovse.uidai.gov.in/ needs SVG logo, callback URL, domain, Class 2/3 cert, app IDs (C: https://uidai.gov.in/en/ovse). QR scanning only by Aadhaar App; no SDK needed (C: https://uidai.gov.in/en/aadhaar-app-faq). ~300 OVSEs onboarded (C: https://dailypioneer.com/india/uidai-onboards-300-offline-verification-seeking-entities).

## Q3. ID'athon editions
- Ed. 1 announced 29 Dec 2025 with MicroSave Consulting (C: https://x.com/UIDAI/status/2005620348906356877). Shortlist: Bajaj Finserv Health, TruScholar, Ooru Digital, SrashtaSoft, MatrSphere, FRS Labs (C: biometricupdate URL). Winners 1st Bajaj Finserv Health (Rs 5L), 2nd Ooru Digital (3L), 3rd MatrSphere (1L) (C, snippet only). Demo content: **not found**.
- 2.0: Rs 19L (5L + 3x3L + 5x1L); blue-sky beyond hotel/age/gig; low-adoption sectors; Agentic AI in Aadhaar app and OVSE verification (C: PIB URL). Interoperable wallet PoC (issuance, storage, presentation), consent, open standards, selective disclosure, composite credentials, QR/BLE/NFC; teams 2-4 from registered companies/regulated entities; webinar 10 Dec 2026 11:00 IST; ~10 shortlisted by 24 Dec; mentorship + test environment; deliverables demo video + 6-8 slides (secondary: https://eventopia.in/event/aadhaar-vc-id-athon-2-0-2027-01-28-ipg). MSC role in 2.0, judging criteria, mentor names: **UNCONFIRMED**.

## Q4. Secure QR
- Fields: ref ID, name, gender, DOB, masked mobile/email, address, photo, 2048-bit signature; readers: Android `in.net.uidai.qrcodescanner`, Windows QrCodeReaderV4.2 (C: https://uidai.gov.in/en/qr-code-reader).
- Encoding: base10 bigint -> bytes -> gzip; "V2"+0xFF header, 0xFF-delimited fields, JPEG2000 photo, last 256 bytes RSA-SHA256 signature (C: https://reports.zksecurity.xyz/reports/self-aadhaar-circuits/ ; https://raw.githubusercontent.com/tanmoysrt/pyaadhaar/main/pyaadhaar/decode.py). Legacy form adds SHA-256 email/mobile hashes iterated by last Aadhaar digit.
- Certs: `uidai_offline_publickey_2026.cer` (exp 2029) for offline e-KYC/Secure QR (C: data-and-download URL). Official V3/V4 spec: **not found**.

## Q5. Aadhaar app (late 2026)
- Full launch 28 Jan 2026: OVSE QR hotel check-in, age proof, hospitals, gig workers, biometric lock, auth history, contact-card QR, up to 5 profiles, mobile/address update (C: https://pib.gov.in/PressReleasePage.aspx?PRID=2219790). Package `in.gov.uidai.pehchaan`, Android 9+/iOS 16+, VC selective sharing, 6-digit PIN, SIM binding (C: app FAQ). 21M credential downloads in 3 months, 110 RPs (C: ID4Africa). Google Wallet live 28 Apr 2026 (C: https://blog.google/products-and-platforms/platforms/google-pay/aadhaar-digital-id/); DigiLocker, Samsung Wallet "coming soon" (C: ID4Africa).

## Q6. Agentic AI and interoperability
- Agentic AI: only the 2.0 PIB release; no technical guidance found (C/absence).
- Interop: Google Wallet live, trust registry, India-Ethiopia (Fayda) pilot (C: ID4Africa); handbook mentions cross-border use (C: OVSE Playbook). MOSIP Inji/EUDI alignment: **not found**.

## Implications for our PoC
1. Issue SD-JWT VC with exact UIDAI PascalCase claims, UUID salts, RFC 9901 digests, `cnf.jwk` P-256, `status` URL, JWKS with `kid`. Verifier must accept both ES256/`vc+sd-jwt` and RS256/`sd-JWT` variants.
2. Add mDoc (`in.gov.uidai.aadhaar.1`) only if time allows; it shows wallet interop with Google Wallet.
3. Mirror the cross-device flow precisely: base10 gzip QR, `maadhaar.com/openid?value=`-style deep link (own domain), request_uri GET with Bearer, presentation_definition, callback `{txn, token}`, UIDAI error codes. Mirror the CREDENTIAL intent JWT + `sc` bitmap for app-to-app.
4. Simulated issuer: OID4VCI pre-auth offer `credential_configuration_ids:["aadhaar"]`, key attestation, status endpoint (active/suspended/revoked).
5. Include a Secure QR V2 decoder so the verifier also reads legacy credentials.
6. Agentic AI angle (INF): agent helps OVSE build minimal-disclosure requests (e.g. AgeAbove18 only) and explains consent to holder; never handles raw Aadhaar numbers.
7. Ask on the 10 Dec webinar: judging criteria, test-environment endpoints/JWKS, whether RS256 or ES256 is current, BLE/NFC expectations.
