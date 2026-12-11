# Seva service navigator

Implemented on 10 December 2026. Seva connects the existing Pratinidhi wallet, assurance checks, selective disclosure, delegated agent and consent receipts through a shared catalog of service policies.

## Why this change

The repository already had many protocol capabilities. A resident still had to understand which wallet, desk, credential and permission to use. Seva starts with the errand and explains the necessary evidence before opening the existing consent screen.

The design draws on the policy-first intent pattern in QIE winner SpendGrid, precise human consent in ETHGlobal winner Airlock, composable policy outcomes in OpenCompliance and Deflow, and evidence-oriented benefits UX in Equitas. The [research report](hackathon-research-2026-12-10.md) records exact awards, links, source limitations and further ideas. This implementation uses original code and existing project dependencies.

## What the person sees

The English/Hindi page at `/services` offers five demonstration services. The profile selector chooses the resident's own wallet. A card explains the purpose, minimum fields, why they are needed, recipient, retention and required assurance. Counts are computed from the selected local credentials rather than illustrative numbers.

| State | Meaning | Next action |
|---|---|---|
| `ready` | Stored disclosure structure appears sufficient for the selected policy | Review a signed request in the wallet; actual verification still follows |
| `needs-credential` | A required card or field is absent | Open the wallet or follow the missing Ayushman-card prerequisite |
| `needs-upgrade` | The Aadhaar card does not state sufficient assurance | Open the signed request and review the existing wallet upgrade flow |
| `needs-review` | A required age predicate is not true in the available card | Explain the unsupported demo path; do not equate it with denial of real benefits |

Planning is local. The initial server request retrieves a public policy catalog; no card contents or inventory are sent. Choosing a service does not issue a presentation. The final **Share these** action remains in the existing Kavach consent sheet.

The new service handoff explicitly uses self-presentation. Previously, a wallet automatically preferred a covering held mandate. That is suitable for the existing assisted-service flow, but would change the principal after Seva had previewed the selected resident's own card. Requests marked with the service policy use the resident's own cards. Ordinary desk flows retain their delegation behavior.

## Policy catalog

`packages/core/src/services.ts` is the shared catalog and planner. Policies are deeply frozen and versioned. The initial version is `2026-12-10.1`.

| Service | Verifier | Required disclosed fields | Assurance / presence |
|---|---|---|---|
| `ayushman-enrolment` | Simulated NHA enrolment | Aadhaar `ResidentName`, `AgeAbove75`, `State` | Substantial or high |
| `eye-appointment` | Demo Drishti Eye Hospital | Aadhaar `ResidentName`, `AgeAbove75`; PMJAY `PmjayId`, `Scheme` | Substantial or high |
| `bank-passbook` | Demo Aravali Kisan Bank | Aadhaar `ResidentName`, `MaskedUID` | High |
| `pension-certificate` | Demo district pension office | Aadhaar `ResidentName`, `MaskedUID` | Substantial or high; principal presence |
| `ration-collection` | Demo fair-price shop | Aadhaar `ResidentName`, `MaskedUID` | Substantial or high |

These policies use existing trust-registry entries and their retention periods. They are not current legal KYC or government-benefit rules. Aadhaar evidence does not establish income, employment, creditworthiness or ration entitlement. The above-75 demonstration does not cover every resident eligible under a real 70+ scheme.

## Planning and disclosure counts

`buildServicePlan(policy, held)` inspects stored disclosure structure, chooses credentials with the necessary fields, and prefers sufficient assurance over an otherwise matching weaker credential. It handles invalid stored records and conflicting local IDs without reporting them ready. It returns field names and opaque local credential IDs, never claim values or credential tokens.

`requiredClaimCount` counts the policy's required fields. `sharedClaimCount` counts the available requested fields in selected cards. `availableClaimCount` counts disclosure fields actually present in those selected cards; `withheldClaimCount` is the difference. Counts are deduplicated so repeated records do not inflate the result. A missing card is shown as missing evidence, not included in a fabricated privacy percentage.

The planner does not authenticate the issuer, establish holder binding, check current revocation, or turn an old credential into a valid one. Those checks remain in presentation verification. The interface labels a plan as a preview for that reason.

## Reviewed policy and signed request

The policy digest is SHA-256 over deterministic, canonical JSON of the complete policy. It includes the service, version, verifier, purpose, fields, minimum assurance, presence, retention, prerequisites and notices. It contains no resident data and is not a user identifier.

| API | Contract |
|---|---|
| `GET /api/services` | `{ demo: true, enabled, policies }`; each policy includes its digest |
| `POST /api/services/:id/requests` | Strict JSON containing only `policyVersion` and `policyDigest` |
| Existing request-object endpoint | Returns the verifier-signed OID4VP request |
| Existing presentation endpoint | Verifies the presentation, evaluates the service predicate, then issues a consent receipt on success |

The server rejects an unknown policy, a changed version or digest, or extra request-body fields. It derives the destination and DCQL query itself. It checks that the registry still permits the policy's claims and that retention matches the reviewed policy. Demo service creation is disabled with `PRATINIDHI_DEMO=0`.

The signed request includes:

```json
{
  "purpose": {
    "code": "banking.document_collection",
    "min_assurance": "high",
    "service": {
      "id": "bank-passbook",
      "policy_version": "2026-12-10.1",
      "policy_digest": "<SHA-256 base64url digest of the public policy>"
    }
  }
}
```

The existing holder-bound presentation uses the signed request's verifier audience and unique nonce. The consent sheet displays its service metadata. Existing signature, holder, assurance, scope, status and unrequested-field checks still apply. For policies requesting `AgeAbove75`, the server checks that the authenticated issuer claim is literally true before consuming any mandate use or creating a success receipt.

The receipt retains the service metadata in its signed purpose and outcome. It describes the fields actually disclosed and the registry's retention policy. This binds the verifier's recorded result to a versioned policy; it does not prove that an external bank, hospital or benefit agency completed an action.

## Shared policy for Sahayak

The existing rule-based Sahayak planner still recognizes the supported hospital and bank tasks. It now selects the same `eye-appointment` or `bank-passbook` policy, produces a minimum-evidence trace, and uses the shared signed-request builder. Existing mandate scope, allowed-agent, expiry, revocation and use-limit checks remain authoritative.

The hospital policy needs both the Aadhaar and PMJAY evidence. A delegated bundle missing that evidence stops with an explained plan state. This does not introduce autonomous cross-service enrolment. The bank task requests name and masked reference instead of also requesting a photo. A configured model API key is no longer displayed as proof that a language model is active: this implementation remains deterministic and does not call one.

## Validation and operational limits

New tests cover local matching, counts, stronger-card selection, false predicates, catalog immutability, complete-policy digest changes, exact derived requests, stale reviews, metadata-only creation, assurance rejection, composite enrolment and hospital verification, signed receipts and demo-mode gating. The API inventory includes both new routes. The delegated-agent integration test checks the policy metadata in its receipt.

Browser tests cover English/Hindi missing-evidence navigation, bank consent, metadata-only network requests, mobile layout, the unavailable age path and the assurance upgrade. The Raksha journey verifies that a self-service request stays with Ravi even when he holds Kamla's mandate, while ordinary delegation continues to work.

The existing CI server-isolation fixes from branch `fix/ci-isolate-test-servers` are carried as predecessor commits so the API live-test process does not occupy Playwright's port. Playwright now starts the server with `node --import tsx`, avoiding the unnecessary IPC pipe created by the `tsx` CLI.

Local verification on 10 December 2026: **343 unit/integration/API tests passed**, TypeScript checks passed, and the production build passed. The browser suite was prepared but could not run locally: the system Chromium launcher points to a missing binary, and downloading the matching Playwright browser returned HTTP 403. Hosted CI results are reported in the pull request; this local limitation is not a claim that the browser journeys passed.

The underlying project still simulates UIDAI/NHA issuance and face authentication. Real authorized sandbox interoperability, user research, and any external service fulfillment need separate integration. There is no new payment rail, zero-knowledge circuit, global duplicate-benefit guarantee or financial scoring system in this change.

To run:

```sh
npm ci
npm run typecheck
npm test
npm run build
npm start
```

Open `/services` on the local server. For the browser suite, set `PW_CHROMIUM` to an installed Chromium binary and run `npm run test:e2e`.

## Follow-up: evidence and outcome

The evidence/outcome view, the service-adapter boundary, the guided prerequisite return flow and the voice guide are described in [seva-evidence-outcome.md](seva-evidence-outcome.md). The validation numbers above are historical; current results are in that document.
