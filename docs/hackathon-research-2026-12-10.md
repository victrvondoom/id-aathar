# Hackathon research and an original direction for Pratinidhi

Research date: **10 December 2026**. Project: [`victrvondoom/id-aathar`](https://github.com/victrvondoom/id-aathar).

## Recommendation

Build **Seva: a consent-controlled service planner** on top of the wallet that already exists. A person selects a service, sees the smallest supported credential request and why each claim is needed, approves that exact request, and receives a verifier-signed record of the policy that was applied.

The useful lesson from the projects below is to connect a clear user goal to constrained execution and inspectable evidence. Adding a token, chain, bridge, autonomous payment system, or another generic agent screen would not by itself improve this Aadhaar VC demonstration. The adaptation should solve an identity-sharing problem in its own right.

This report separates three things: organizer-confirmed awards, newer reported awards that could not be confirmed directly, and our own proposed adaptations. An award confirms competition recognition, not production readiness or correctness of every claim in a repository. Repository HEAD can also differ from the code judged during an event. Date precision is deliberately limited to what was established: a year or month is not an invented event-day range.

The accompanying [project table](hackathon-projects-2026-12-10.csv) contains the sources, repository verification status, and suggested adaptations in a reusable format.

## 1. Current competition: UIDAI Aadhaar VC ID'athon 2.0

The official [UIDAI challenge page](https://sandbox.uidai.gov.in/ideathoncontent) was read in the live browser on **10 December 2026**, after following **Explore ID’athon 2026** from the [event index](https://sandbox.uidai.gov.in/ideathonPage). Its JavaScript-rendered content was not available through the search reader. The [PIB/UIDAI announcement of 8 December 2026](https://www.pib.gov.in/PressReleasePage.aspx?PRID=2347004&lang=1&reg=6) separately corroborates the new edition, the ₹19 lakh prize pool, and the encouragement of Agentic AI and underused Aadhaar VC applications.

### Requirements observed on the official challenge page

| Item | Current published requirement |
|---|---|
| Eligibility | A company incorporated under the Companies Act, 2013, or an organization directly regulated by RBI, SEBI, IRDAI, or another regulator. |
| Team | Teams of 2–4 are encouraged. |
| Applications | 30 November–**20 December 2026**. |
| Shortlisting | Review on 21–23 December; notification by 24 December; approximately ten teams. |
| Prototype stage | 24 December 2026–20 January 2027, with a test environment, technical resources, and mentorship. |
| Demo Day | **28 January 2027**. |
| Initial selection | Potential impact, innovation, and feasibility. |
| Build | Functional Aadhaar VC wallet or wallet-enabled PoC; consent, privacy, interoperability, open standards, and an intuitive user journey. |
| Suggested capabilities | Selective disclosure, composite credentials, proximity verification, QR/Bluetooth/NFC, and relevant Agentic AI. |
| Final materials | Demo including the Aadhaar App verification flow; 6–8 slides covering the use case, integration, journey, validation, and learnings. |

Source: [official challenge page, observed 10 December 2026](https://sandbox.uidai.gov.in/ideathoncontent). An unaffiliated individual or student should not assume eligibility from the word “innovator” alone. The public page did **not establish a rule about pre-existing code**; that question remains open. The separate UIDAI **Data Hackathon** is a different event, so its rules must not be substituted here.

The official [PIB announcement](https://www.pib.gov.in/PressReleasePage.aspx?PRID=2347004&lang=1&reg=6) specifically asks participants to look beyond established hotel check-in, age-verification, and gig-worker-verification examples. Our inference is that a credible service workflow with accountable assisted consent is a stronger direction than adding more standalone age-check screens. A service's policy in this repository remains a fictional demonstration policy, not a representation of a real government scheme's eligibility rules.

## 2. Recent ETHGlobal examples with organizer award evidence

These are **sponsor/track awards**, not claims that the projects won the entire event. Each project title links to its official ETHGlobal showcase. Event dates are shown at the precision verified during this research.

| Project and event | Exact award status established | Repository status | Original adaptation for Pratinidhi |
|---|---|---|---|
| [BombayLocal](https://ethglobal.com/showcase/bombaylocal-etdph), ETHGlobal Mumbai, **November 2026** | Ethereum Foundation **Best CROPS**, first place. | [Harshittgupta/BombayLocal](https://github.com/Harshittgupta/BombayLocal), project repository identified. | Give one locally meaningful workflow a complete, understandable journey. Demonstrate exactly what the person shares and what the verifier can conclude. |
| [Deflow](https://ethglobal.com/showcase/deflow-4it5u), ETHOnline **2026** | Chainlink **Best Confidential Workflow** award. | Exact repository not verified; do not substitute a similarly named project. | Make the policy decision and final result visible while minimizing the private inputs. Do not call a normal server-side decision a confidential-computing proof. |
| [Airlock](https://ethglobal.com/showcase/airlock-ph6bx), ETHGlobal Tokyo **2026** | World **Best Use of World ID for Agents** award. | [cheng-chun-yuan/airlock](https://github.com/cheng-chun-yuan/airlock), project repository identified. | Separate an agent's identity from its authority. Show which person approved a specific service request and what the approval permits. |
| [OpenCompliance](https://ethglobal.com/showcase/opencompliance-b89x9), ETHGlobal Cannes **2026** | Chainlink **Best usage of the privacy standard** award. | Exact repository not verified. | Represent service requirements as versioned policies whose evaluation can be explained. Identity verification alone must not be labeled regulatory compliance. |
| [Equitas](https://ethglobal.com/showcase/equitas-rzw7i), ETHGlobal Cannes **2026** | World sponsor award, **third place**. | [drewmanley16/equitas](https://github.com/drewmanley16/equitas), project repository identified. | Keep proof verification and application policy distinct. A result may state only what the upstream verifier actually established. |

Equitas implementation review found an important trust boundary: its API relies on upstream proof validation. That is an implementation limitation to learn from, not a reason to claim independent verification in our own UI. Source: [Equitas repository](https://github.com/drewmanley16/equitas). None of the proposed adaptations requires copying these projects' code or adopting their chains.

## 3. QIE Hackathon 2: useful, organizer-confirmed 2026 winners

QIE's own [results announcement, published 22 July 2026](https://medium.com/@QIEecosystem/qie-blockchain-hackathon-2-concludes-with-record-participation-as-hackathon-3-launches-on-1-august-cb49d72c604f), establishes the following placements. The publication date should not be confused with the event's complete build window.

| Project | Verified placement and concept | Source and repository | Original adaptation |
|---|---|---|---|
| **SpendGrid** | Fourth place; payment intentions checked against budgets, identity requirements, liquidity, and permissions. | [Organizer results](https://medium.com/@QIEecosystem/qie-blockchain-hackathon-2-concludes-with-record-participation-as-hackathon-3-launches-on-1-august-cb49d72c604f). Winning team: Estar Kunmi; exact public repository **not verified**. | Check a service intention before disclosure: recognized policy, allowed purpose, verifier, claims, and expiry. The Seva work adopts policy-first planning, not financial execution. |
| **Qantara** | First place; programmable payment infrastructure with verified invoices and settlement-related operations. | [Organizer results](https://medium.com/@QIEecosystem/qie-blockchain-hackathon-2-concludes-with-record-participation-as-hackathon-3-launches-on-1-august-cb49d72c604f); [kravadk/Qantara](https://github.com/kravadk/Qantara), README read. | Make a receipt the result of verified evidence. Display the policy and request binding alongside the identity-verification result. |
| **Fluenci** | Third place; streaming payments with AI monitoring. | [Organizer results](https://medium.com/@QIEecosystem/qie-blockchain-hackathon-2-concludes-with-record-participation-as-hackathon-3-launches-on-1-august-cb49d72c604f); [mrnetwork0001/Fluenci](https://github.com/mrnetwork0001/Fluenci), README read. | Future work could constrain repeated disclosures per person and service. The current Seva addition does **not** implement spending limits or disclosure budgets. |

The current [Qantara README](https://github.com/kravadk/Qantara/blob/main/README.md) describes receipts derived from backend-verified settlement and a frontend that cannot declare an invoice paid independently. The current [Fluenci README](https://github.com/mrnetwork0001/Fluenci/blob/main/README.md) describes configurable identity gates and caps scoped to a subscriber/merchant pair. These are concrete design references; this research did not independently audit their live contracts or performance claims.

## 4. Newest QIE 3 reports: prominent watchlist, not silently confirmed awards

There is a source discrepancy as of this research. Mirrors of the official **@qieblockchain** account report winners on 8 December. The live [QIE winners page](https://hackathon.qie.digital/winners), opened on **10 December 2026**, still stated that winners would be announced on 10 December and showed no names. The entries below are therefore **reported organizer-social awards, not directly reconfirmed on the event site**.

Exact official post URLs recovered from the mirrored post IDs:

- [8 December 2026, 05:12 UTC: winner announcement](https://x.com/qieblockchain/status/2130168654549389483); [accessible mirror](https://www.nitter.cf/qieblockchain/status/2130168654549389483).
- [9 December 2026, 12:21 UTC: project links](https://x.com/qieblockchain/status/2130639047869763928); [accessible mirror](https://www.nitter.cf/qieblockchain/status/2130639047869763928).

| Project | Reported placement | Verified project material | Original adaptation worth considering |
|---|---|---|---|
| **Veriga** | First place, $5,000. | [angelraph/VERIQA](https://github.com/angelraph/VERIQA), README read; [live project](https://veriga.xyz). | Separate credential authenticity, participant confirmation, and independently established external facts. A signed identity must not automatically become proof of income or creditworthiness. |
| **Landfall** | Second place, $3,000. | [Live project linked by the organizer post](https://landfall-nu.vercel.app). Exact original repository was not verified in this research. | Treat a user goal as one reviewed plan, with clear pending, completed, and failure states. A plan must not be presented as an executed external action. |
| **Tapname** | Third place, $2,000. | [Live project linked by the organizer post](https://tapname.vercel.app). Exact repository and implementation were not verified. | A possible UX reference for readable recipient identity; investigate before making technical claims or selecting an implementation. |

[Veriga's README](https://github.com/angelraph/VERIQA/blob/master/README.md) distinguishes customer-confirmed cash-sale records from settled digital payments and describes independently recomputable evidence. It is a useful reason to display evidence categories rather than an unexplained universal “trust score.” Its mainnet and traction descriptions are project claims, not measurements independently reproduced here.

## 5. NEAR: verified examples and a newer candidate

The first three examples below have direct NEAR organizer reporting. They are explicitly dated **2025**; they are not represented as the latest winners of the November 2026 event.

| Project | Confirmed event and award | Sources and repository | Original adaptation |
|---|---|---|---|
| **DiligenceAI / Due Diligence Agent** | NEAR Useful Agents Hackathon, San Francisco, **March 2025**; second place, $3,000. | [NEAR report, 1 April 2025](https://near.org/blog/building-useful-agents-sf-hackathon-shows-the-power-of-practical-ai); [Machiavelli-DaVinci/near-ai-hackathon-2025](https://github.com/Machiavelli-DaVinci/near-ai-hackathon-2025), README identifies DiligenceAI. | Separate evidence gathering, policy evaluation, and explanation. The user's eligibility must not depend on an LLM's unsupported inference. |
| **Chainsmokers** | Coinbase Onchain AI Hackathon, **1–2 February 2025**; **NEAR bounty winner**. | [NEAR report, 12 February 2025](https://near.org/blog/coinbase-onchain-ai-hackathon). Exact hackathon repository not verified. | Convert a goal into an allowlisted typed plan; do not let generated language create disclosure permissions. |
| **Mosaia / Walley** | Same **1–2 February 2025** event; **NEAR bounty winner**. | [NEAR report, 12 February 2025](https://near.org/blog/coinbase-onchain-ai-hackathon). Exact hackathon repository not verified. | Suggest the next step while keeping final recipient, purpose, and claims visible to the person who approves. |

The NEAR report describes DiligenceAI's specialized-agent approach and identifies Chainsmokers and Mosaia as two bounty winners. We do not repeat reported performance percentages as independently reproduced benchmarks, and neither bounty is labeled an overall championship.

### KAVREN: highly relevant 2026 project; individual award remains reported

- Event: **NEAR HACKATHON 2026**, whose announced build window was **1–14 November 2026** ([official NEAR event announcement](https://near.org/blog/near-hackathon-build-beyond-boundaries)).
- Project: [lahdlahd/kavren](https://github.com/lahdlahd/kavren), README read. It describes scoped owner budgets, exact-job evidence binding, and a deterministic evaluator that can be rerun. Its documented deployment is **NEAR testnet**.
- Award claim: the project author's [5 December post](https://x.com/_joelad/status/2129087590049407244), available through [a mirror](https://www.nitter.cf/_joelad/status/2129087590049407244), reports first place in the AI Agents track.
- Evidence boundary: the [organizer's 4 December announcement](https://x.com/ilblackdragon/status/2128944680113144094) and [NEAR account post](https://x.com/NEARProtocol/status/2128952252358627554) report 39 track winners, but the individual winner graphics could not be directly checked here. KAVREN's individual placement is therefore **author-reported**, not independently organizer-confirmed in this report. No grand-prize claim is made.

Our adaptation is evidence binding: a verifier should be able to associate its decision with the exact reviewed policy and request. Adding NEAR, escrow, or paid agent tasks is unnecessary for that property.

## 6. What the repository already has

The existing [README](../README.md) and [earlier research notes](../.agent/research-web3-references.md) already describe delegation attenuation, purpose and claim caveats, revocation, an agent registry, Kavach previews, signed consent receipts, co-signing, proof of life, guardian recovery, status lists, offline QR, Secure QR import, assurance levels, and separate credential copies.

Those are existing capabilities and research directions, not new inventions delivered by this research pass. The existing README also records simulated issuers and face authentication and limitations on real Secure QR testing. The new work must preserve those boundaries rather than treating a richer demo as a live UIDAI integration.

## 7. Scope of the companion Seva addition

The companion implementation is deliberately scoped to:

1. **A local service planner** with five fictional demo services and a self-service resident navigator.
2. **Versioned minimum-claim policies** with an explanation of why each supported claim is requested.
3. **Request digest binding**, so the approved request can be associated with the policy and service context.
4. **Signed policy metadata in verification receipts**, allowing the verifier's record to identify the relevant policy and binding.
5. **The same service policies in the existing Sahayak delegated flow**, with a deterministic plan trace. The existing agent remains constrained by the existing mandate checks. Seva's self-service navigator does not silently switch to a held mandate.

Consult the current [README](../README.md) and implementation changes for the exact routes, schemas, and validation results. This report does not itself assert that a test suite passed or that the implementation has production approval.

This work adds no language model, autonomous cross-service workflow, payment rail, fee collection, financial or disclosure budget, Sybil-resistance guarantee, zero-knowledge proof system, or third-party integration. A minimal set of disclosed signed claims is not automatically a new zero-knowledge predicate proof. A signed receipt is evidence of the signer's recorded verification decision; it cannot by itself prove that an external appointment, benefit application, or payment completed.

## 8. Priorities after Seva

| Priority | Work | Why it helps | Completion evidence |
|---|---|---|---|
| **Now** | Finish one end-to-end Seva journey and explain five demo policies. | Makes the current wallet understandable and shows how each service's information needs differ. | A person can inspect the selected claims, approve, and inspect the policy metadata in the resulting receipt. |
| **Next** | Exercise a real authorized UIDAI sandbox flow once available. | Resolves the main gap between simulated issuance and the competition's Aadhaar App demonstration requirement. | Documented authorized sandbox setup, actual supported credential format, and a reproducible demo with clearly identified environment. |
| **Next** | Add a composite-credential service only when the second issuer and claim semantics are established. | Identity, qualifications, income, entitlement, and external execution are different facts. | Each policy requirement points to the appropriate credential and trusted issuer; missing evidence stays missing. |
| **Next** | Measure the journey on a phone and with assistive use. | A technically strong consent design still needs an understandable user experience. | Recorded completion time, error/recovery paths, and which information participants understood; no invented impact numbers. |
| **Later** | Consider repeated-disclosure budgets or richer agent planning. | These may help recurring workflows but require separate state, expiry, and enforcement design. | Clearly specified counters and deterministic enforcement, not a UI-only limit. |
| **Only if justified** | Explore ZK predicates, confidential compute, or proximity transport beyond the existing QR flow. | Useful only for a demonstrated gap that the selected credential format and threat model cannot already address. | A real integration, explicit trust assumptions, and measurements of proof/verification cost on the target device. |

## 9. A coherent demonstration

Use a fictional resident and one practical service. Show the requested action and the minimum supported claims. Compare the approved plan with an excessive request, then show that the successful verification receipt records the policy and request binding. Finish by stating what was verified, which authorities are simulated, and what an actual sandbox integration still needs.

The claim is **a more inspectable, constrained service workflow**, not “20× better” without a defined measure. Useful measures for the next build are unnecessary claims avoided, journey completion time, correctly handled failure cases, and consistency between the reviewed request and the verifier's signed record.

## Source and reuse notes

Every factual project row links to its award evidence. Repository links are included only when a specific project was identified; unresolved repositories remain unresolved. “Organizer-confirmed,” “organizer social post seen through a mirror,” and “author-reported” describe the actual source path rather than an arbitrary confidence score.

The adaptation recommendations are our analysis, not statements by the organizers. This work uses architectural inspiration and original implementation. Any future code reuse requires checking the particular source license and preserving its obligations. Competition rules about pre-existing work still need confirmation from the applicable UIDAI registration terms or organizers; the public challenge page did not settle that point.
