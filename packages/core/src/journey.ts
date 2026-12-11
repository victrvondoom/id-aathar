/**
 * Seva journey evidence and outcome model.
 *
 * A service journey has several independent facts, each coming from a different source:
 *
 *   planned          device preview (local)         — what the wallet thinks it could share
 *   consent          wallet + verifier receipt      — who approved, for which signed request
 *   verification     verifier                       — signatures, status, holder binding, mandate
 *   policy           verifier                       — service policy version and demo predicates
 *   action-pending   service adapter                — the request was handed to the service
 *   action-outcome   service adapter                — the service confirmed or failed the action
 *
 * The rule this module encodes: a verified presentation is *not* a completed service. Only a
 * service-adapter record with status `completed` produces an outcome of `done`, and a simulated
 * adapter's record always says so. Nothing here grants authority or decides eligibility.
 */
import type { ServicePlan, ServiceText } from './services';

// ---------------------------------------------------------------- Service-adapter boundary

/** submitted → acknowledged → completed | failed. A failed action may fail before or after acknowledgment. */
export type ServiceActionStatus = 'submitted' | 'acknowledged' | 'completed' | 'failed';
export const SERVICE_ACTION_TERMINAL: ReadonlySet<ServiceActionStatus> = new Set(['completed', 'failed']);

export interface ServiceActionEvent { status: ServiceActionStatus; at: string; note: ServiceText }

export interface ServiceActionRecord {
  /** The adapter's own confirmation reference, derived from the journey's request reference. */
  reference: string;
  /** The verifier request this action belongs to (the OID4VP session id). */
  request_ref: string;
  service_id: string;
  policy_version: string;
  policy_digest: string;
  adapter: string;
  /** True for every demo adapter. A UI must label these results as simulated. */
  simulated: boolean;
  status: ServiceActionStatus;
  events: ServiceActionEvent[];
  failure?: { code: string; message: ServiceText; recovery: ServiceText };
}

/** Facts the verifier hands to the service after verification. No identity values: only references. */
export interface ServiceSubmission {
  /** Retried submissions with the same key return the same record (no duplicate bookings). */
  idempotencyKey: string;
  requestRef: string;
  serviceId: string;
  policyVersion: string;
  policyDigest: string;
  verifiedAt: Date;
  /** Non-personal booking details already in the consent receipt's outcome (slot, booked_by). */
  details: Record<string, string>;
}

export interface ServiceAdapter {
  readonly id: string;
  readonly simulated: boolean;
  submit(input: ServiceSubmission): Promise<ServiceActionRecord>;
  /** Current state of an earlier submission, or null when the adapter does not know the reference. */
  status(reference: string): Promise<ServiceActionRecord | null>;
}

export type SimulatedScenario = 'confirm' | 'pending' | 'fail';
export const SIMULATED_SCENARIOS: readonly SimulatedScenario[] = ['confirm', 'pending', 'fail'];

/** Milliseconds after submission at which the simulated service acknowledges and then decides. */
export const SIMULATED_TIMING = { acknowledgeMs: 1_500, decideMs: 4_000 } as const;

const SIM_TEXT: Record<string, { done: ServiceText; failCode: string; fail: ServiceText; recovery: ServiceText }> = {
  'eye-appointment': {
    done: { en: 'Simulated hospital desk confirmed the appointment slot.', hi: 'सिम्युलेटेड अस्पताल डेस्क ने अपॉइंटमेंट स्लॉट की पुष्टि की।' },
    failCode: 'slot.unavailable',
    fail: { en: 'Simulated hospital desk reports that the slot is no longer available.', hi: 'सिम्युलेटेड अस्पताल डेस्क के अनुसार यह स्लॉट अब उपलब्ध नहीं है।' },
    recovery: { en: 'Nothing was booked. Your evidence was verified, but you need a fresh request for another slot. Start again from Seva; you will review and approve it again.', hi: 'कुछ बुक नहीं हुआ। आपका प्रमाण सत्यापित हुआ, पर दूसरे स्लॉट के लिए नया अनुरोध चाहिए। सेवा से फिर शुरू करें; आप उसे दोबारा देखकर स्वीकृत करेंगे।' },
  },
  'ayushman-enrolment': {
    done: { en: 'Simulated enrolment desk recorded the enrolment request.', hi: 'सिम्युलेटेड नामांकन डेस्क ने नामांकन अनुरोध दर्ज किया।' },
    failCode: 'enrolment.queue_closed',
    fail: { en: 'Simulated enrolment desk could not record the request today.', hi: 'सिम्युलेटेड नामांकन डेस्क आज अनुरोध दर्ज नहीं कर सका।' },
    recovery: { en: 'No enrolment was recorded. Start a fresh request later; nothing is shared until you approve again.', hi: 'कोई नामांकन दर्ज नहीं हुआ। बाद में नया अनुरोध शुरू करें; दोबारा स्वीकृति तक कुछ साझा नहीं होगा।' },
  },
};
const SIM_DEFAULT = {
  done: { en: 'Simulated service desk confirmed the request.', hi: 'सिम्युलेटेड सेवा डेस्क ने अनुरोध की पुष्टि की।' },
  failCode: 'service.declined',
  fail: { en: 'Simulated service desk could not complete the request.', hi: 'सिम्युलेटेड सेवा डेस्क अनुरोध पूरा नहीं कर सका।' },
  recovery: { en: 'Nothing was completed. Contact the service desk or start a fresh request; you will review and approve it again.', hi: 'कुछ पूरा नहीं हुआ। सेवा डेस्क से संपर्क करें या नया अनुरोध शुरू करें; आप उसे दोबारा देखकर स्वीकृत करेंगे।' },
};

/**
 * Deterministic state of a simulated action at `now`: a pure function of the submission time and
 * scenario, so reloads and retries never advance, duplicate or rewrite it.
 */
export function simulatedActionAt(base: { reference: string; request_ref: string; service_id: string; policy_version: string; policy_digest: string; submittedAt: number; scenario: SimulatedScenario }, now: number): ServiceActionRecord {
  const text = SIM_TEXT[base.service_id] ?? SIM_DEFAULT;
  const iso = (ms: number) => new Date(ms).toISOString();
  const events: ServiceActionEvent[] = [{ status: 'submitted', at: iso(base.submittedAt), note: { en: 'Verified request handed to the simulated service desk.', hi: 'सत्यापित अनुरोध सिम्युलेटेड सेवा डेस्क को सौंपा गया।' } }];
  const ack = base.submittedAt + SIMULATED_TIMING.acknowledgeMs, decide = base.submittedAt + SIMULATED_TIMING.decideMs;
  if (now >= ack) events.push({ status: 'acknowledged', at: iso(ack), note: { en: 'Simulated service desk acknowledged receipt. Not yet confirmed.', hi: 'सिम्युलेटेड सेवा डेस्क ने प्राप्ति स्वीकार की। अभी पुष्टि नहीं हुई।' } });
  let failure: ServiceActionRecord['failure'];
  if (now >= decide && base.scenario === 'confirm') events.push({ status: 'completed', at: iso(decide), note: text.done });
  if (now >= decide && base.scenario === 'fail') {
    events.push({ status: 'failed', at: iso(decide), note: text.fail });
    failure = { code: text.failCode, message: text.fail, recovery: text.recovery };
  }
  return {
    reference: base.reference, request_ref: base.request_ref, service_id: base.service_id,
    policy_version: base.policy_version, policy_digest: base.policy_digest,
    adapter: 'simulated-service-desk', simulated: true,
    status: events[events.length - 1]!.status, events, ...(failure ? { failure } : {}),
  };
}

/**
 * The demo adapter: no network, no endpoint, no credentials. `scenarioFor` lets a demo choose the
 * outcome; `store` is supplied by the host so it can be bounded.
 */
export function createSimulatedServiceAdapter(opts: {
  now: () => number;
  scenarioFor: (input: ServiceSubmission) => SimulatedScenario;
  store: { get(k: string): StoredSimulation | undefined; set(k: string, v: StoredSimulation): void };
}): ServiceAdapter {
  const byKey = (key: string) => opts.store.get(`key:${key}`);
  return {
    id: 'simulated-service-desk',
    simulated: true,
    async submit(input) {
      const existing = byKey(input.idempotencyKey);
      if (existing) return simulatedActionAt(existing, opts.now());
      const stored: StoredSimulation = {
        reference: `SIM-${input.serviceId.slice(0, 3).toUpperCase()}-${input.requestRef}`,
        request_ref: input.requestRef, service_id: input.serviceId, policy_version: input.policyVersion, policy_digest: input.policyDigest,
        submittedAt: Math.max(opts.now(), input.verifiedAt.getTime()), scenario: opts.scenarioFor(input),
      };
      opts.store.set(`key:${input.idempotencyKey}`, stored);
      opts.store.set(`ref:${stored.reference}`, stored);
      return simulatedActionAt(stored, opts.now());
    },
    async status(reference) {
      const s = opts.store.get(`ref:${reference}`);
      return s ? simulatedActionAt(s, opts.now()) : null;
    },
  };
}
export interface StoredSimulation { reference: string; request_ref: string; service_id: string; policy_version: string; policy_digest: string; submittedAt: number; scenario: SimulatedScenario }

// ---------------------------------------------------------------- Journey view

export type JourneyDimensionId = 'planned' | 'consent' | 'verification' | 'policy' | 'action-pending' | 'action-outcome';
/** `preview` is reserved for the local plan: it is never shown as a server-checked result. */
export type JourneyState = 'not-started' | 'preview' | 'waiting' | 'done' | 'failed' | 'not-applicable';
export type EvidenceSource = 'device-preview' | 'signed-request' | 'verifier' | 'consent-receipt' | 'service-adapter';

export interface JourneyDimension {
  id: JourneyDimensionId;
  state: JourneyState;
  /** Where this status came from; null when nothing has happened yet. */
  source: EvidenceSource | null;
  label: ServiceText;
  detail: ServiceText;
  simulated?: boolean;
}

export type JourneyStage =
  | 'planning' | 'awaiting-consent' | 'verification-failed' | 'policy-not-met' | 'policy-changed'
  | 'with-service' | 'service-pending' | 'completed' | 'service-failed';

export interface JourneyFacts {
  preview?: { status: ServicePlan['status'] };
  request?: { ref: string; serviceId: string; policyVersion: string; policyDigest: string; currentPolicyDigest?: string };
  verification?: { status: 'pending' | 'verified' | 'rejected'; errorCode?: string; checks: Array<{ id: string; ok: boolean }> };
  consent?: { receiptJti: string; actor: { kind: 'self' | 'delegate'; delegates?: Array<{ name: string; kind: string }> } };
  action?: ServiceActionRecord | null;
}

export interface JourneyView {
  stage: JourneyStage;
  /** True only when a service adapter returned `completed`. Never inferred from verification. */
  completed: boolean;
  simulated: boolean;
  dimensions: JourneyDimension[];
  summary: ServiceText;
  next: ServiceText;
}

const L: Record<JourneyDimensionId, ServiceText> = {
  planned: { en: 'Service planned', hi: 'सेवा की योजना' },
  consent: { en: 'Consent', hi: 'सहमति' },
  verification: { en: 'Identity and card verification', hi: 'पहचान और कार्ड सत्यापन' },
  policy: { en: 'Service-policy conditions', hi: 'सेवा-नीति शर्तें' },
  'action-pending': { en: 'Sent to the service', hi: 'सेवा को भेजा गया' },
  'action-outcome': { en: 'Service outcome', hi: 'सेवा का परिणाम' },
};
const tx = (en: string, hi: string): ServiceText => ({ en, hi });
const SERVICE_CHECKS = new Set(['service_policy', 'service_age_predicate']);

/** Derives the six dimensions and one stage from separately sourced facts. Pure; safe on client and server. */
export function deriveJourney(f: JourneyFacts): JourneyView {
  const dims: JourneyDimension[] = [];
  const req = f.request, v = f.verification, a = f.action ?? null;
  const policyChanged = !!req?.currentPolicyDigest && req.currentPolicyDigest !== req.policyDigest;

  dims.push(req
    ? { id: 'planned', state: 'done', source: 'signed-request', label: L.planned, detail: tx(`Signed request ${req.ref} names ${req.serviceId} · ${req.policyVersion}.`, `हस्ताक्षरित अनुरोध ${req.ref} में ${req.serviceId} · ${req.policyVersion} दर्ज है।`) }
    : f.preview
      ? { id: 'planned', state: 'preview', source: 'device-preview', label: L.planned, detail: tx('Preview on this device only. Nothing has been checked by a verifier yet.', 'केवल इस उपकरण पर पूर्वावलोकन। अभी किसी सत्यापक ने कुछ नहीं जाँचा।') }
      : { id: 'planned', state: 'not-started', source: null, label: L.planned, detail: tx('Choose a service to see the evidence it needs.', 'आवश्यक प्रमाण देखने के लिए सेवा चुनें।') });

  const delegates = f.consent?.actor.delegates ?? [];
  dims.push(f.consent
    ? { id: 'consent', state: 'done', source: 'consent-receipt', label: L.consent, detail: f.consent.actor.kind === 'self'
      ? tx(`Approved by the resident in their own wallet. Receipt ${f.consent.receiptJti}.`, `निवासी ने अपने वॉलेट में स्वीकृति दी। रसीद ${f.consent.receiptJti}।`)
      : tx(`Approved under a permission letter by ${delegates.map((d) => `${d.name} (${d.kind})`).join(' → ')} on behalf of the resident. Receipt ${f.consent.receiptJti}.`, `अनुमति पत्र के तहत ${delegates.map((d) => `${d.name} (${d.kind})`).join(' → ')} ने निवासी की ओर से स्वीकृति दी। रसीद ${f.consent.receiptJti}।`) }
    : req
      ? { id: 'consent', state: v?.status === 'rejected' ? 'failed' : 'waiting', source: 'signed-request', label: L.consent, detail: v?.status === 'rejected'
        ? tx('A response was refused, so no consent receipt was issued.', 'उत्तर अस्वीकार हुआ, इसलिए कोई सहमति रसीद जारी नहीं हुई।')
        : tx('Required: review and approve the exact fields in the wallet. Nothing has been shared yet.', 'आवश्यक: वॉलेट में सटीक फ़ील्ड देखकर स्वीकृति दें। अभी कुछ साझा नहीं हुआ।') }
      : { id: 'consent', state: f.preview ? 'waiting' : 'not-started', source: f.preview ? 'device-preview' : null, label: L.consent, detail: tx('Required before anything is shared. Your wallet will ask.', 'कुछ भी साझा करने से पहले आवश्यक। आपका वॉलेट पूछेगा।') });

  const idChecks = v?.checks.filter((c) => !SERVICE_CHECKS.has(c.id)) ?? [];
  const svcChecks = v?.checks.filter((c) => SERVICE_CHECKS.has(c.id)) ?? [];
  const idFailed = v?.status === 'rejected' && (idChecks.some((c) => !c.ok) || !svcChecks.some((c) => !c.ok));
  dims.push(!v || v.status === 'pending' && !v.checks.length
    ? { id: 'verification', state: 'not-started', source: null, label: L.verification, detail: tx('Not verified yet. Card signatures, status and holder binding are checked only when you share.', 'अभी सत्यापित नहीं। कार्ड हस्ताक्षर, स्थिति और धारक बंधन साझा करते समय ही जाँचे जाते हैं।') }
    : idFailed
      ? { id: 'verification', state: 'failed', source: 'verifier', label: L.verification, detail: tx(`The verifier refused the presentation (${v.errorCode ?? 'error'}). Nothing was sent to the service.`, `सत्यापक ने प्रस्तुति अस्वीकार की (${v.errorCode ?? 'error'})। सेवा को कुछ नहीं भेजा गया।`) }
      : { id: 'verification', state: 'done', source: 'verifier', label: L.verification, detail: tx(`Verifier checked ${idChecks.length} items: signatures, status, holder binding and permissions.`, `सत्यापक ने ${idChecks.length} बातें जाँचीं: हस्ताक्षर, स्थिति, धारक बंधन और अनुमति।`) });

  const policyFailed = svcChecks.some((c) => !c.ok);
  dims.push(policyChanged && !v?.checks.length
    ? { id: 'policy', state: 'failed', source: 'signed-request', label: L.policy, detail: tx('The service policy changed after this request was signed. Review the new policy before sharing.', 'यह अनुरोध हस्ताक्षरित होने के बाद सेवा नीति बदल गई। साझा करने से पहले नई नीति देखें।') }
    : !svcChecks.length
      ? { id: 'policy', state: 'not-started', source: null, label: L.policy, detail: tx('Checked by the verifier using issuer-signed values, not the device preview.', 'सत्यापक इसे जारीकर्ता-हस्ताक्षरित मानों से जाँचता है, उपकरण के पूर्वावलोकन से नहीं।') }
      : policyFailed
        ? { id: 'policy', state: 'failed', source: 'verifier', label: L.policy, detail: v?.errorCode === 'service.policy_changed'
          ? tx('The policy in the request no longer matches the published policy. Start a fresh review.', 'अनुरोध की नीति अब प्रकाशित नीति से मेल नहीं खाती। नई समीक्षा शुरू करें।')
          : tx('A demo-route condition was not met. This is not a decision about real scheme eligibility.', 'डेमो मार्ग की एक शर्त पूरी नहीं हुई। यह वास्तविक योजना पात्रता का निर्णय नहीं है।') }
        : { id: 'policy', state: 'done', source: 'verifier', label: L.policy, detail: tx('Verifier confirmed the policy version and the demo-route conditions.', 'सत्यापक ने नीति संस्करण और डेमो मार्ग की शर्तों की पुष्टि की।') });

  const sim = !!a?.simulated;
  const simNote = sim ? tx(' (simulated)', ' (सिम्युलेटेड)') : tx('', '');
  const verifiedOk = v?.status === 'verified';
  dims.push(!a
    ? { id: 'action-pending', state: verifiedOk ? 'waiting' : 'not-started', source: verifiedOk ? 'verifier' : null, label: L['action-pending'], detail: verifiedOk
      ? tx('Verified, but no service response yet.', 'सत्यापित, पर अभी सेवा का कोई उत्तर नहीं।')
      : tx('Nothing is sent to the service until verification succeeds.', 'सत्यापन सफल होने तक सेवा को कुछ नहीं भेजा जाता।') }
    : { id: 'action-pending', state: a.status === 'submitted' ? 'waiting' : a.status === 'failed' && a.events.length === 1 ? 'failed' : 'done', source: 'service-adapter', simulated: sim, label: L['action-pending'],
      detail: a.status === 'submitted'
        ? tx(`Sent${simNote.en}; waiting for the service to acknowledge. Reference ${a.reference}.`, `भेजा गया${simNote.hi}; सेवा की पावती की प्रतीक्षा। संदर्भ ${a.reference}।`)
        : tx(`Acknowledged by the service${simNote.en}. Reference ${a.reference}.`, `सेवा ने प्राप्ति स्वीकार की${simNote.hi}। संदर्भ ${a.reference}।`) });

  dims.push(!a || a.status === 'submitted' || a.status === 'acknowledged'
    ? { id: 'action-outcome', state: a ? 'waiting' : 'not-started', source: a ? 'service-adapter' : null, simulated: a ? sim : undefined, label: L['action-outcome'], detail: a
      ? tx(`Not confirmed yet${simNote.en}. Do not treat this as done until the service confirms.`, `अभी पुष्टि नहीं${simNote.hi}। सेवा की पुष्टि तक इसे पूरा न मानें।`)
      : tx('Unknown until the service responds. Verification alone does not complete a service.', 'सेवा के उत्तर तक अज्ञात। केवल सत्यापन से सेवा पूरी नहीं होती।') }
    : a.status === 'completed'
      ? { id: 'action-outcome', state: 'done', source: 'service-adapter', simulated: sim, label: L['action-outcome'], detail: a.events[a.events.length - 1]!.note }
      : { id: 'action-outcome', state: 'failed', source: 'service-adapter', simulated: sim, label: L['action-outcome'], detail: a.failure?.message ?? tx('The service reported a failure.', 'सेवा ने विफलता बताई।') });

  const stage: JourneyStage = a?.status === 'completed' ? 'completed'
    : a?.status === 'failed' ? 'service-failed'
      : a?.status === 'acknowledged' ? 'service-pending'
        : a ? 'with-service'
          : v?.errorCode === 'service.policy_changed' || (policyChanged && !verifiedOk) ? 'policy-changed'
            : policyFailed ? 'policy-not-met'
              : v?.status === 'rejected' ? 'verification-failed'
                : req ? 'awaiting-consent' : 'planning';
  return { stage, completed: stage === 'completed', simulated: sim, dimensions: dims, summary: STAGE[stage].summary, next: a?.status === 'failed' && a.failure ? a.failure.recovery : STAGE[stage].next };
}

export const STAGE: Record<JourneyStage, { summary: ServiceText; next: ServiceText }> = {
  planning: { summary: tx('Planning on this device', 'इस उपकरण पर योजना'), next: tx('Review the evidence needed, then open the request in your wallet.', 'आवश्यक प्रमाण देखें, फिर वॉलेट में अनुरोध खोलें।') },
  'awaiting-consent': { summary: tx('Waiting for your approval', 'आपकी स्वीकृति की प्रतीक्षा'), next: tx('Open the request in your wallet and decide. You can decline; nothing is shared without your approval.', 'वॉलेट में अनुरोध खोलकर निर्णय लें। आप मना कर सकते हैं; आपकी स्वीकृति के बिना कुछ साझा नहीं होता।') },
  'verification-failed': { summary: tx('Verification failed — nothing was sent to the service', 'सत्यापन विफल — सेवा को कुछ नहीं भेजा गया'), next: tx('Check that your card is current (upgrade or re-download it in the wallet), then try the request again.', 'जाँचें कि आपका कार्ड वर्तमान है (वॉलेट में अपग्रेड या दोबारा डाउनलोड करें), फिर अनुरोध दोबारा करें।') },
  'policy-not-met': { summary: tx('A demo-route condition was not met', 'डेमो मार्ग की एक शर्त पूरी नहीं हुई'), next: tx('This demo does not decide real eligibility. Ask the service desk about other routes.', 'यह डेमो वास्तविक पात्रता तय नहीं करता। अन्य मार्गों के लिए सेवा डेस्क से पूछें।') },
  'policy-changed': { summary: tx('The service policy changed', 'सेवा नीति बदल गई'), next: tx('Review the new policy and approve a fresh request. Your earlier approval does not carry over.', 'नई नीति देखें और नया अनुरोध स्वीकृत करें। पिछली स्वीकृति आगे लागू नहीं होती।') },
  'with-service': { summary: tx('Verified and sent — not completed', 'सत्यापित और भेजा गया — पूरा नहीं'), next: tx('Waiting for the service to acknowledge. You can leave this page; the status is kept.', 'सेवा की पावती की प्रतीक्षा। आप यह पेज छोड़ सकते हैं; स्थिति सुरक्षित रहती है।') },
  'service-pending': { summary: tx('Service acknowledged — awaiting confirmation', 'सेवा ने प्राप्ति स्वीकार की — पुष्टि की प्रतीक्षा'), next: tx('Not confirmed yet. If this stays pending, contact the service desk with the reference shown.', 'अभी पुष्टि नहीं। यदि यह लंबित रहे, तो दिखाए गए संदर्भ के साथ सेवा डेस्क से संपर्क करें।') },
  completed: { summary: tx('Service confirmed', 'सेवा की पुष्टि हुई'), next: tx('Keep the reference and your consent receipt. You can ask the verifier to erase your data after the retention period.', 'संदर्भ और अपनी सहमति रसीद रखें। संग्रह अवधि के बाद आप सत्यापक से डेटा मिटाने को कह सकते हैं।') },
  'service-failed': { summary: tx('The service could not complete the action', 'सेवा कार्य पूरा नहीं कर सकी'), next: tx('Nothing was completed. Start a fresh request.', 'कुछ पूरा नहीं हुआ। नया अनुरोध शुरू करें।') },
};

// ---------------------------------------------------------------- Prerequisite detour

/** Stored on the device only: ids, versions and a request reference — no identity data, no tokens. */
export interface SavedSevaJourney {
  v: 1;
  profile: string;
  /** The service the resident originally chose and must come back to. */
  originServiceId: string;
  originPolicyVersion: string;
  originPolicyDigest: string;
  /** The prerequisite the resident explicitly chose to get first. */
  detourServiceId?: string;
  startedAt: string;
}

export type ResumeDecision =
  | { kind: 'none' }
  | { kind: 'other-profile' }
  | { kind: 'in-detour'; detourServiceId: string; originServiceId: string }
  | { kind: 'return'; originServiceId: string; policyChanged: boolean };

/** What to do with a saved detour for this profile and the current catalogue. Never switches principal. */
export function resumeSevaJourney(saved: SavedSevaJourney | null, profile: string, selectedServiceId: string, catalogue: Array<{ id: string; version: string; digest: string }>): ResumeDecision {
  if (!saved || saved.v !== 1) return { kind: 'none' };
  if (saved.profile !== profile) return { kind: 'other-profile' };
  const origin = catalogue.find((p) => p.id === saved.originServiceId);
  if (!origin) return { kind: 'none' };
  if (saved.detourServiceId && selectedServiceId === saved.detourServiceId) return { kind: 'in-detour', detourServiceId: saved.detourServiceId, originServiceId: saved.originServiceId };
  return { kind: 'return', originServiceId: saved.originServiceId, policyChanged: origin.version !== saved.originPolicyVersion || origin.digest !== saved.originPolicyDigest };
}

// ---------------------------------------------------------------- Voice

export type VoiceIntent = 'status' | 'needed' | 'next' | 'help' | 'approve-refused' | 'unknown';

/**
 * Maps a spoken phrase (English or Hindi) to a read-only intent. Approval words never map to an
 * action: consent requires an explicit tap in the wallet, so they return `approve-refused`.
 */
export function parseVoiceIntent(text: string): VoiceIntent {
  const t = text.toLowerCase().normalize('NFC');
  if (/\b(approve|share|consent|agree|yes|confirm|submit|send)\b|स्वीकृ|साझा|हाँ|हां|मंज़ूर|मंजूर|भेज/.test(t)) return 'approve-refused';
  if (/\b(status|progress|done|happened|where)\b|स्थिति|क्या हुआ|कहाँ|हुआ क्या/.test(t)) return 'status';
  if (/\b(need|needed|evidence|require|documents?|cards?)\b|चाहिए|प्रमाण|ज़रूरी|जरूरी|कार्ड/.test(t)) return 'needed';
  if (/\b(next|what now|then)\b|आगे|अब क्या/.test(t)) return 'next';
  if (/\b(help|options)\b|मदद|सहायता/.test(t)) return 'help';
  return 'unknown';
}
