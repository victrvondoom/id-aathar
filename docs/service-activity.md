# My services: device-local follow-up

My services gives a resident a place to return to requests already started on this device. Open `/activity?profile=kamla` to see Kamla's saved requests. Multiple attempts at the same service remain separate, including a failed attempt followed by a new request. Each record distinguishes the last service observation from the current ability to contact the demo server, and consent evidence from service delivery.

This continues the [Seva evidence and outcome journey](seva-evidence-outcome.md). The service catalogue, prerequisite guidance, consent flow and simulated service outcomes already existed. This addition makes those requests findable after navigation or reload, adds receipt integrity checking, and makes follow-up choices explicit.

## Resident flow

1. Start a service in Seva and review its signed request in the wallet. A local activity entry remembers the request reference; creation of that entry does not approve sharing.
2. Decide whether to share in the consent sheet. Successful verification produces a consent receipt. The simulated service may then confirm, remain pending or fail.
3. Open **My services**. Switch residents to see the records saved under that profile, or filter the list to find requests needing attention, waiting for an outcome or finished in the last observation.
4. **Refresh** checks the existing request. **View details** opens its evidence and outcome view. Both read existing server state; they do not submit another presentation.
5. **Start a fresh request** returns to the service plan. The old request stays in the list, the new attempt has a new reference, and the wallet asks for consent again.
6. **Remove from this device** asks for a separate confirmation. Keeping the record leaves it untouched. Removing it deletes the local activity entry, not the consent receipt in the wallet.

The profile selector groups records for the demo residents. It is not a sign-in mechanism or an access-control boundary against another person using the same unlocked browser.

## A saved observation is historical

The activity journal saves the latest response successfully observed for each request and the time it was observed. A later network failure does not replace that observation with a fabricated service outcome.

| Situation | What remains available | What the resident should infer |
| --- | --- | --- |
| The server answers a refresh | The new observation and its observation time | This is the latest response this device obtained. Service adapter events remain explicitly simulated. |
| The device cannot reach the server | The previous observation, with an offline/unavailable indication | The previous result is historical. The application has not learned whether the service changed since that observation. |
| The demo server returns `journey.unknown` | The previous observation, with an expired/unavailable indication | The request can no longer be read from this demo server. Expiry or a restart does not erase the local observation or the wallet's receipt. |
| No successful observation has been saved | The known request reference and follow-up choices | There is no saved service outcome to display. A missing observation must not be promoted to success. |

The existing demo server keeps request sessions in memory with a bounded lifetime. My services does not turn those sessions into a durable server history. The application's production offline shell can reopen the app after a successful online visit has installed and activated its service worker. Saved activity remains local IndexedDB data; the shell caches static application files, never API responses. An initial visit without connectivity or an incomplete shell installation cannot establish offline availability, and reopening a cached app does not make a saved service observation current.

## Consent receipt checking

A matching receipt hash associates the wallet's stored receipt with the observed request. Hash equality alone does not establish who signed it. The [registered-receipt verifier](../packages/core/src/receipt-inspection.ts) also checks the signature against the registered verifier's trusted public key, validates the receipt's structure and checks the expected context supplied by the caller. For tracked requests this can include the verifier, service policy, presentation digest, receipt identifier and receipt hash. The activity journal retains the result and the time of that check; it does not store another copy of the receipt token.

| Check state | Meaning |
| --- | --- |
| Checked | The stored receipt passed the implemented signature and context checks at the recorded time. This is consent and verification evidence, not proof that a real service was delivered. |
| Invalid | A candidate receipt failed its cryptographic, structural or expected-context checks. The page continues to render the request and identifies the problem. |
| Unavailable | The application could not complete a check, for example because the required verifier information could not be obtained. This does not establish either validity or forgery. |
| Missing | No corresponding receipt is available in this device's wallet. A receipt may exist on a different device, but this application has not established that. |
| Not checked | There is no saved check result yet. |

A previously saved successful check remains a statement about that earlier check. The list labels it as a **last receipt check** and shows its recorded time; it is not a new cryptographic verification merely because the list was opened. It does not establish current verifier registration, current credential status, future service performance or a fresh online check while offline. A malformed or modified token must never pass a fresh check merely because a response repeats its hash.

The configured application's registry supplies verifier keys; the receipt cannot nominate its own trusted key. A cached registry snapshot can support another signature check when the registry cannot be reached. The check time then records that local cryptographic check, not a fresh registry lookup. The registry does not provide a complete history of key validity, and checking an old receipt against a still-listed key does not authorize a new request from a suspended verifier.

The service observation and receipt check are separate. An integrity problem does not rewrite a prior service response into a different response; it marks the consent evidence as needing attention. Likewise, a valid consent receipt does not convert a pending or failed service into a completed one.

Wallet **History** also uses a [verified receipt card](../apps/web/src/ui/ReceiptCard.tsx). It renders the receipt's fields after signature and structure checks succeed, and shows an isolated invalid or unavailable state otherwise. One malformed saved token does not break the other history entries. An unavailable card offers **Recheck receipt**, which requests fresh registry information and can recover after connectivity returns. Ordinary checks reuse known registry information; simultaneous registry reads are coalesced.

Newly returned receipts retain the originating request's expected verifier, service policy and actual presentation digest alongside the wallet token, keyed by its hash. History uses that context too, so a signed receipt for a different request cannot become checked merely by switching from activity details to History or deleting the activity record. The context comes from the inspected request and the presentation sent, not from unverified receipt fields. Older saved receipts without this context remain supported through signature and structure checks; the application does not invent missing request context for them.

## Data and boundaries

The [activity storage module](../apps/web/src/lib/activity.ts) uses a separate IndexedDB database, `pratinidhi-service-activity`, version 2, with a `requests` store keyed by `[profile, ref]`. A `removed` store keeps up to 200 short deletion markers per resident. While retained, a marker prevents an old navigation hint or an already-running observation from recreating its deleted entry. These bounded local markers do not provide permanent revocation. The journal retains up to 100 requests per resident; recording newer requests can prune the oldest journal entries. The existing wallet remains in `pratinidhi-wallet`. A record contains:

- Its local profile, service identifier, request reference and creation time, plus a request URI when known.
- Optional `requestExpiresAt`, learned from the registered verifier's signed request when the wallet inspects it.
- Optional policy version, policy digest, verifier identifier and presentation digest for checking the expected context.
- An optional `previousRef` linking a fresh attempt to the earlier request.
- The latest saved journey response and its observation time.
- A separate offline/expired availability observation, and a receipt-check result with its time and limited receipt identifiers.

Activity entries do not contain credential tokens, presentation tokens or consent receipt tokens. The wallet holds its existing credentials and receipts. Responses are reduced to known metadata, helper names become generic role labels, and the displayed journey state is derived again from those saved facts. Saved responses still contain service metadata, verification results, disclosed field names and actor roles; they are personal service history even though disclosed identity field values are absent.

Records are scoped to the browser's origin and profile key. They are not synced to another phone, recovered by guardian recovery or discoverable as a complete server history. Existing Seva return hints can be carried over locally when present; a hint cannot reconstruct older attempts the device never retained. Capacity pruning uses the same bounded deletion markers as explicit removal and cleans matching legacy hints after the database transaction commits. It runs when inserting a new request, rather than sorting the whole profile on every status update. Actual status checks still persist their check times and notify the list, so freshness information and response ordering remain accurate.

Removing an activity entry does not cancel a service, revoke a mandate, withdraw previously given consent, delete a verifier's records or delete a wallet receipt. No server mutation accompanies local removal. Clearing browser storage can remove the activity journal independently of what a verifier still holds.

The existing **Reset this demo wallet** action is broader: after its confirmation, it first commits deletion of that resident's local wallet, then attempts to remove activity records and auxiliary navigation/contact data. If wallet deletion fails, the page reports that failure without claiming the wallet was removed. If later cleanup fails, the page confirms the wallet deletion and separately identifies the remaining local cleanup. It does not silently provision replacement keys. Other residents' records remain. Retained local deletion markers prevent replayed legacy hints from restoring the removed activity.

Ordinary wallet updates must find the same stored wallet DID inside the transaction that writes the update. An in-flight recovery or another stale operation cannot recreate a deleted wallet or overwrite an explicitly created replacement. Only opening a new demo wallet can create a missing row; its create-if-absent transaction preserves an existing wallet if two opens race.

## Fresh attempts and safe follow-up

A fresh-request link has this form:

```text
/services?profile=kamla&service=bank-passbook&fresh=1&previous=REQUEST_REF
```

The link contains request identifiers rather than a credential, presentation or receipt token. Opening it only prepares the service plan. Choosing **Review in wallet** creates a new request; choosing **Share these** in the wallet approves a new presentation. Neither opening the activity page nor refreshing a saved request can consume a mandate or repeat a service action.

The presentation uses the application's OID4VP `direct_post` transport: a form-encoded `vp_token` and the signed request's `state`. Receipt expectations bind to the actual presentation object sent; the transport change does not bypass receipt checking or create automatic consent.

The previous request remains visible even if the new attempt succeeds. This is useful for explaining a failed or pending attempt without losing the consent evidence from that attempt. A new attempt is a separate request, not an assertion that the earlier one was cancelled or that the external service deduplicated both attempts.

The signed consent request can expire before the demo server drops its session. When `requestExpiresAt` is known and has passed, an awaiting-consent activity card explains that expiry. The detail view offers a fresh review instead of reopening the expired request. A pending session is not an extension of the signed request's validity. Legacy navigation hints have no invented expiry value.

The [wallet presentation flow](../apps/web/src/lib/ops.ts) also separates a server response from saving its evidence locally. A bounded, structurally plausible returned receipt is saved as untrusted evidence before signature checking. A registry outage therefore does not discard the receipt or label it forged: cached trusted keys can still support verification, and lack of usable keys produces an unavailable check. Tokens that fail the basic size and compact-receipt shape checks are not saved. Retaining a token does not make its contents trusted; History and activity details still verify them before using them as evidence.

If the server has already returned `verified` and a subsequent wallet or journal write fails, an optional `storage_warning` preserves the verified response. The consent sheet says that some evidence could not be saved and tells the resident not to resend the same request. An invalid, unavailable or missing response receipt produces a separate receipt warning. These messages do not assert that the external service completed.

## Demo boundaries

All service adapter results in this build are simulated. A completed bank demonstration does not mean a bank printed a passbook; a hospital demonstration does not reserve a real appointment. This feature adds no real UIDAI credential integration, bank API, hospital API, payment, automated retry, background notification or cross-device synchronisation.

It also makes no claim that a browser-local activity record is tamper-proof. The signed consent receipt provides independently checkable integrity within the configured verifier trust model. The cached service observation is a saved response, not a newly signed external-service completion certificate.

## Focused validation

The browser scenarios are in [services-activity.spec.ts](../e2e/services-activity.spec.ts). They exercise:

- Two attempts at the same service, explicit consent for the second attempt, reloads, profile switching and a 360-pixel layout.
- Read-only refresh after connectivity loss and a `journey.unknown` response, preserving the last observed stage.
- Forged and malformed local receipt fixtures, including a matching mocked hash, so signature checking cannot be replaced by hash matching.
- Cancelling and confirming local removal, preserving wallet receipts and checking that no POST occurs.
- Importing legacy navigation hints without inventing an outcome, then ensuring removal and wallet reset cannot be undone by a replayed hint or spill into another resident's activity.

A separate [response-ordering scenario](../e2e/activity-ordering.spec.ts) holds an older pending response until a newer completed status has been saved, then checks that the late response cannot replace the newer observation. Both successful and failed status reads carry a local ordering timestamp captured before the GET. A late read also cannot overwrite newer receipt or presentation context from sharing.

[Retention coverage](../e2e/activity-retention.spec.ts) exercises the request and deletion-marker limits, replay of a pruned legacy hint, preservation of another resident's records and the absence of POST requests. [Wallet reset coverage](../e2e/wallet-reset.spec.ts) injects activity-storage failure, an aborted wallet-deletion transaction and a browser-storage cleanup failure, checking the actual stored wallet and the reported result separately.

[Recovery/reset race coverage](../e2e/wallet-reset-race.spec.ts) releases in-flight recovery work after wallet reset and checks that the old wallet generation cannot be written back.

[Receipt browser coverage](../e2e/receipt-resilience.spec.ts) checks retained evidence during registry failure, History rechecking and isolation of malformed or altered receipts, and completed sharing when local writes fail. [Client-side receipt tests](../apps/web/test/receipt-share.test.ts) use real locally generated signatures and request-context verification with mocked browser/server IO to cover cold-cache trust failures, cached trust, context mismatches and storage warnings.

Run the focused suite against a fresh build:

```sh
npm run build
npx vitest run --project web
npx playwright test e2e/services-activity.spec.ts e2e/activity-ordering.spec.ts e2e/activity-retention.spec.ts e2e/receipt-resilience.spec.ts e2e/wallet-reset.spec.ts e2e/wallet-reset-race.spec.ts --trace off
```

These scenarios describe the intended regression coverage. Test results should be taken from the current run or CI, rather than inferred from this document.
