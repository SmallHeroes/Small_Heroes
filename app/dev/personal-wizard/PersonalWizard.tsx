'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

import { COMMON, STEP_NAMES, summaryCopy, tellCopy } from '@/lib/personal-wizard/copy';
import { normalizeText, type IntakeResult } from '@/lib/personal-wizard/contract';
import {
  abandonIntakeJob,
  applyIntakeResult,
  buildReviewedRequest,
  commitChildName,
  commitChildResidence,
  confirmFactsReview,
  failIntakeJob,
  randomId,
  requestIssues,
  setPhotoChoice,
  setCompanion,
  setLength,
  setVoice,
  startIntakeJob,
} from '@/lib/personal-wizard/draft';
import { runFixtureIntake, type FixtureExampleId } from '@/lib/personal-wizard/intake-fixture';
import {
  DEV_INTAKE_BASE,
  ENGINE_QA_INTAKE_BASE,
  fetchLiveIntakeAvailability,
  submitAudioIntake,
  submitTextIntake,
  type IntakeBase,
  type LiveIntakeResponse,
} from '@/lib/personal-wizard/intake-live-client';
import type { RecordedClip } from '@/lib/personal-wizard/recorder';
import { nextStartedLive, recordingRoute, type StartedLive } from '@/lib/personal-wizard/recording-route';
import { watchAvailability } from '@/lib/personal-wizard/availability-client';
import { prepareEnginePhotoUpload } from '@/lib/engine-site/photo-upload-client';
import { ENGINE_SITE_LAUNCH_OFFER, engineSitePriceIls } from '@/lib/engine-site/offer-definition';

import { useDraftStore, useObjectUrl, usePlayback, useRecorder, useSoftKeyboardOpen } from './hooks';
import styles from './personal-wizard.module.css';
import { StepBook } from './StepBook';
import { StepCompanion } from './StepCompanion';
import { StepSummary, type Submission } from './StepSummary';
import { showDraftNotice, switchTellMode, tellViewOf, type TellMode } from '@/lib/personal-wizard/tell-view';

import { StepTell, type IntakeNotice } from './StepTell';

export type WizardOptionsView = {
  companions: Array<{ id: string; name: string; image: string }>;
  /** Shown as "in preparation", never selectable; optional so older callers and fixtures keep working. */
  pendingCompanions?: Array<{ id: string; name: string; image: string | null }>;
  topics: Array<{ id: string; label: string }>;
  voices: Array<{ id: string; label: string; description: string; emoji: string; sampleUrl: string | null }>;
  lengths: Array<{ id: string; pages: number }>;
};

/** 1 = tell us (voice first, manual alternative), 2 = companion and direction, 3 = look and sound, 4 = summary. */
type Step = 1 | 2 | 3 | 4;

/**
 * The example answers after a delay close to a real job (a live one took about 11 s), so the
 * decoding screen and its cancel can be seen and exercised.
 */
const FIXTURE_DELAY_MS = 6000;

type Props = {
  options: WizardOptionsView;
  nativeBookPreview?: boolean;
  simpleBookPreview?: boolean;
  momentumBookPreview?: boolean;
  /**
   * `voiceIntake`: the server configured voice intake for the real order Wizard (protected QA Preview only). It only
   * shapes the UI; the QA intake routes enforce authority on every request.
   */
  launchOrder?: { optionsFingerprint: string; checkoutEnabled: boolean; fictionalQa?: boolean; qaFakePayment?: boolean; voiceIntake?: boolean };
};

export function PersonalWizard({ options, nativeBookPreview = false, simpleBookPreview = false, momentumBookPreview = false, launchOrder }: Props) {
  const { draft, update, read } = useDraftStore();
  const fictionalQa = launchOrder?.fictionalQa === true;
  // Optional, non-authoritative product-preview choices. Unknown/legacy direction hints are ignored.
  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current) return;
    prefilled.current = true;
    const params = new URLSearchParams(window.location.search);
    const companion = params.get('companion');
    const length = params.get('length');
    update((current) => {
      let next = current;
      if (!next.companionId && companion && options.companions.some((item) => item.id === companion)) next = setCompanion(next, companion);
      if (launchOrder) next = setLength(next, 'short');
      else if (!next.bookOptions.lengthId && options.lengths.some((item) => item.id === length)) next = setLength(next, length);
      if (fictionalQa) {
        next = setPhotoChoice(next, 'none');
        const qaVoice = options.voices[0]?.id;
        if (qaVoice && next.bookOptions.voiceId !== qaVoice) next = setVoice(next, qaVoice);
      }
      return next;
    });
  }, [options.companions, options.lengths, options.voices, update, launchOrder, fictionalQa]);
  const recorder = useRecorder();
  const playback = usePlayback();
  const [step, setStep] = useState<Step>(1);
  const [returnToSummary, setReturnToSummary] = useState(false);
  const [showErrors, setShowErrors] = useState({ tell: false, companion: false });
  const [manualOpen, setManualOpen] = useState(false);
  // The order Wizard starts with the form unless the server configured voice intake for it (QA Preview only).
  const orderVoice = launchOrder?.voiceIntake === true;
  const intakeBase: IntakeBase = orderVoice ? ENGINE_QA_INTAKE_BASE : DEV_INTAKE_BASE;
  const [tellMode, setTellMode] = useState<TellMode>(launchOrder && !orderVoice ? 'chips' : 'voice');
  const [cardOpened, setCardOpened] = useState(false);
  const [intakeNotice, setIntakeNotice] = useState<IntakeNotice | null>(null);
  const [lateIgnored, setLateIgnored] = useState(false);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const photoUrl = useObjectUrl(photoFile);
  const [submission, setSubmission] = useState<Submission>({ state: 'idle' });
  const [appearanceDescription, setAppearanceDescription] = useState('');
  const [confirmedFictional, setConfirmedFictional] = useState(false);
  const [orderState, setOrderState] = useState<{ busy: boolean; message: string; signIn?: boolean; orderId?: string }>({ busy: false, message: '' });
  const orderInFlight = useRef(false);
  const uploadedPhoto = useRef<{ file: File; draftId: string; assetId: string } | null>(null);
  const keyboardOpen = useSoftKeyboardOpen();
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const shownStep = useRef<Step>(1);
  const allowedTopicIds = useMemo(() => new Set(options.topics.map((topic) => topic.id)), [options.topics]);
  const issues = requestIssues(draft);
  const name = normalizeText(draft.child.name);
  const tellView = tellViewOf({ draft, phase: recorder.snapshot.phase, mode: tellMode, cardOpened });
  useEffect(() => {
    if (tellView === 'card' && !cardOpened) setCardOpened(true);
  }, [tellView, cardOpened]);
  // Step 1 before the card: only the start screen, the recording or the processing. No bottom bar.
  const focusedTell = step === 1 && tellView !== 'card';

  // Live intake (P2) is offered only when the server says this signed-in operator may use it.
  // The answer only shapes the UI; the intake routes enforce authority on every request.
  const [liveIntake, setLiveIntake] = useState<boolean | 'audio'>(false);
  const [intakeSignInRequired, setIntakeSignInRequired] = useState(false);
  useEffect(() => {
    if (launchOrder && !orderVoice) return;
    return watchAvailability(window, () => fetchLiveIntakeAvailability(fetch, intakeBase), status => {
    // The order Wizard never uses the local audio-only path: only full live intake on its own QA routes.
    setLiveIntake(status.live ? status.audioOnly ? (orderVoice ? false : 'audio') : true : false);
    setIntakeSignInRequired(status.signInRequired);
    });
  }, [launchOrder, orderVoice, intakeBase]);
  const pendingLive = useRef<{ jobId: string; controller: AbortController } | null>(null);
  const [sentClip, setSentClip] = useState<Blob | null>(null);
  useEffect(() => () => pendingLive.current?.controller.abort(), []);

  // Only a real step change moves focus (not the initial mount, even under StrictMode re-runs).
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    window.scrollTo({ top: 0 });
    titleRef.current?.focus({ preventScroll: true });
  }, [step]);

  // Marks hydration, so scripted QA does not type into server HTML that React will replace.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  // Focus scrolling keeps fields clear of the fixed bottom bar.
  useEffect(() => {
    const root = document.documentElement;
    const previous = root.style.getPropertyValue('scroll-padding-block-end');
    root.style.setProperty('scroll-padding-block-end', '112px');
    return () => {
      if (previous) root.style.setProperty('scroll-padding-block-end', previous);
      else root.style.removeProperty('scroll-padding-block-end');
    };
  }, []);

  const hasContent = draft.revision > 0;
  useEffect(() => {
    if (!hasContent) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasContent]);

  // P1 never submits audio. If a send request ever appears without live intake, drop it.
  const sendRequested = recorder.snapshot.sendRequested;
  const recorderController = recorder.controller;
  useEffect(() => {
    if (!liveIntake && sendRequested) recorderController()?.withdrawSendRequest();
  }, [liveIntake, sendRequested, recorderController]);

  const goTo = (target: Step) => {
    if (step === 1 && target !== 1) {
      const controller = recorder.controller();
      controller?.withdrawSendRequest();
      controller?.stop('left_step');
    }
    playback.stop();
    setStep(target);
  };

  const advance = () => {
    if (returnToSummary) {
      setReturnToSummary(false);
      goTo(4);
    } else {
      goTo((step + 1) as Step);
    }
  };

  const receiveIntake = (result: IntakeResult) => {
    const outcome = applyIntakeResult(read(), result, { allowedTopicIds, makeId: randomId });
    if (!outcome.applied) {
      if (result.source === 'fixture') setLateIgnored(true);
      return;
    }
    update(() => outcome.draft);
    if (!outcome.understood) setIntakeNotice({ kind: 'not_understood' });
    else if (outcome.added > 0 || outcome.suggestions > 0 || outcome.retired > 0) {
      setIntakeNotice({ kind: 'added', count: outcome.added, suggestions: outcome.suggestions, retired: outcome.retired });
    } else if (outcome.conflicts === 0) setIntakeNotice({ kind: 'nothing_new' });
    else setIntakeNotice(null);
  };

  const startFixture = (exampleId: FixtureExampleId) => {
    const current = read();
    if (current.intake?.status === 'processing') return;
    const jobId = randomId('j');
    update((latest) => startIntakeJob(latest, jobId, 'fixture'));
    setIntakeNotice(null);
    setLateIgnored(false);
    void runFixtureIntake(
      { jobId, exampleId, address: current.child.address ?? 'boy' },
      { delayMs: FIXTURE_DELAY_MS, setTimeout: (callback, ms) => window.setTimeout(callback, ms) },
    ).then(receiveIntake);
  };

  /**
   * One live job at a time; cancel and "continue without" abort it, and a late answer cannot land.
   * Returns false (and says so) when another job, live or example, is still processing.
   */
  const runLiveJob = (
    submitJob: (jobId: string, signal: AbortSignal) => Promise<LiveIntakeResponse>,
    options: { supersedesJobId?: string; medium?: 'voice' | 'written' } = {},
  ): boolean => {
    if (read().intake?.status === 'processing') {
      setIntakeNotice({ kind: 'error', error: 'busy' });
      return false;
    }
    const jobId = randomId('j');
    const controller = new AbortController();
    pendingLive.current?.controller.abort();
    pendingLive.current = { jobId, controller };
    update((latest) => startIntakeJob(latest, jobId, 'transcript', options));
    setIntakeNotice(null);
    void submitJob(jobId, controller.signal).then((response) => {
      if (pendingLive.current?.jobId === jobId) pendingLive.current = null;
      if (response.ok) {
        receiveIntake(response.result);
        return;
      }
      if (response.error === 'aborted') return;
      update((latest) => failIntakeJob(latest, jobId));
      if (read().intake?.jobId === jobId) setIntakeNotice({ kind: 'error', error: response.error });
    });
    return true;
  };

  const sendClip = (clip: RecordedClip) => {
    if (!clip.sendable) {
      setIntakeNotice({ kind: 'error', error: 'rejected_audio' });
      return;
    }
    const started = runLiveJob((jobId, signal) =>
      submitAudioIntake({ jobId, draftId: read().draftId, audio: clip.blob, mimeType: clip.mimeType, signal, base: intakeBase }),
    );
    // Only a clip that really left is marked sent; a refused start leaves "send" available.
    if (started) setSentClip(clip.blob);
  };

  // A corrected transcript replaces the one it corrects: its stale proposals are retired, not kept.
  const reorganizeTranscript = (text: string) => {
    runLiveJob((jobId, signal) => submitTextIntake({ jobId, draftId: read().draftId, text, signal, base: intakeBase }), {
      supersedesJobId: read().transcript?.jobId,
      medium: read().transcript?.medium ?? 'voice',
    });
  };

  // Writing instead of talking: the same extraction, one job, the same card.
  const submitWritten = (text: string) => {
    runLiveJob((jobId, signal) => submitTextIntake({ jobId, draftId: read().draftId, text, signal, base: intakeBase }), {
      medium: 'written',
    });
  };

  // "Done, organise the details" requests exactly one submission; the controller hands it out once.
  const recorderPhase = recorder.snapshot.phase;
  // Codex VOICE-F1: where a recording goes is fixed when it STARTS, under the notice the parent saw then. A recording
  // begun while the screen said "stays on the device" stays local even if live intake becomes available mid-recording
  // or after it; it can leave only through an explicit send offer shown with the external-processing notice.
  const [recordingStartedLive, setRecordingStartedLive] = useState<StartedLive>(null);
  useEffect(() => {
    // `liveIntake` is true (live) or 'audio' (the dev machine's local voice path); both route a clip off the device.
    setRecordingStartedLive(current => nextStartedLive(current, recorderPhase, Boolean(liveIntake)));
    // Only a phase change captures; a later liveIntake change must not rewrite the started recording's route.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recorderPhase]);
  const { recorderLive, offerLocalSend } = recordingRoute(Boolean(liveIntake), recordingStartedLive);
  useEffect(() => {
    if (!recorderLive || !sendRequested || recorderPhase !== 'recorded') return;
    const clip = recorderController()?.takeSendRequest();
    if (clip) sendClip(clip);
    // sendClip reads the latest draft through the store ref; re-running on its identity is not wanted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recorderLive, sendRequested, recorderPhase, recorderController]);

  const abortLive = () => {
    pendingLive.current?.controller.abort();
    pendingLive.current = null;
  };

  const cancelIntake = () => {
    abortLive();
    update(abandonIntakeJob);
    setIntakeNotice({ kind: 'abandoned' });
  };

  const focusFirstInvalid = (selector: string) => {
    window.setTimeout(() => document.querySelector<HTMLElement>(selector)?.focus(), 0);
  };

  /** Where each must-have is asked in the card, in the order the card asks them. */
  const MUST_HAVE_FIELD: Record<string, string> = {
    child_name_missing: '#pw-child-name',
    child_name_invalid: '#pw-child-name',
    child_age_missing: 'input[name="pw-age"]',
    child_address_missing: 'input[name="pw-address"]',
    child_residence_missing: '#pw-residence',
    loves_missing: '#pw-loves button, #pw-loves input',
    hard_missing: '#pw-hard button, #pw-hard input',
    direction_unconfirmed: '[data-conflict="stale_direction"] button',
  };

  /** The five must-haves are required before leaving step 1; the card asks for what is missing. */
  const mustHavesReady = (): boolean => {
    const missing = requestIssues(read()).filter((issue) => issue.code in MUST_HAVE_FIELD);
    if (missing.length === 0) return true;
    setShowErrors((current) => ({ ...current, tell: true }));
    focusFirstInvalid(MUST_HAVE_FIELD[missing[0].code]);
    return false;
  };

  /**
   * "These are the details, continue": approves the one shared version and moves on. The button is
   * only there with the card, never while recording or processing (those screens have their own
   * finish and cancel), so nothing can be approved behind an unfinished job.
   */
  const continueFromTell = () => {
    const { phase } = recorder.snapshot;
    if (phase === 'requesting' || phase === 'recording' || phase === 'stopping') return;
    if (read().intake?.status === 'processing') return;
    if (!mustHavesReady()) return;
    update((current) => confirmFactsReview(commitChildResidence(commitChildName(current))));
    advance();
  };

  const submit = async () => {
    if (launchOrder) {
      if (orderInFlight.current || (fictionalQa && !confirmedFictional)) return;
      const built = buildReviewedRequest(read());
      if (!built.ok || (!photoFile && normalizeText(appearanceDescription).length < 10)) {
        setOrderState({ busy: false, message: 'יש להשלים את פרטי הספר ותיאור המראה לפני ההמשך.' }); return;
      }
      orderInFlight.current = true;
      setOrderState({ busy: true, message: 'שומרים את פרטי הספר…' });
      try {
        let appearance: { kind: 'description'; description: string } | { kind: 'private_photo'; assetId: string } =
          { kind: 'description', description: normalizeText(appearanceDescription) };
        if (photoFile) {
          if (uploadedPhoto.current?.file !== photoFile || uploadedPhoto.current.draftId !== built.request.draftId) {
            const photoBytes = await prepareEnginePhotoUpload(photoFile);
            const upload = await fetch('/api/engine-site/v1/photos', { method: 'POST', cache: 'no-store',
              headers: { 'Content-Type': photoBytes.type, 'X-Engine-Draft': built.request.draftId }, body: photoBytes });
            const photo = await upload.json().catch(() => null);
            if (upload.status === 401) {
              setOrderState({ busy: false, signIn: true, message: 'יש להתחבר לחשבון לפני שמירת התמונה.' }); return;
            }
            if (!upload.ok || typeof photo?.assetId !== 'string') throw Error('engine_photo_upload_failed');
            uploadedPhoto.current = { file: photoFile, draftId: built.request.draftId, assetId: photo.assetId };
          }
          appearance = { kind: 'private_photo', assetId: uploadedPhoto.current.assetId };
        }
        if (read().revision !== built.request.draftRevision) throw Error('details_changed');
        const response = await fetch('/api/engine-site/v1/orders', { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, cache: 'no-store', body: JSON.stringify({
            version: 'engine-site-order-input/v1', optionsFingerprint: launchOrder.optionsFingerprint,
            request: built.request, appearance,
            ...(fictionalQa ? { fictionalQa: true } : {}),
          }) });
        const body = await response.json().catch(() => null);
        if (!response.ok || body?.status !== 'personal_order_created' || typeof body.orderId !== 'string') {
          setOrderState({ busy: false, signIn: response.status === 401,
            message: response.status === 401 ? 'יש להתחבר לחשבון לפני שמירת ההזמנה.' : response.status === 409
              ? fictionalQa ? 'הזמנת הבדיקה כבר נשמרה. אפשר להמשיך רק עם הפרטים המקוריים.' : 'פרטי ההזמנה כבר נשמרו. לשינוי ספר שנשמר יש להתחיל הזמנה חדשה.'
              : response.status === 403 && fictionalQa ? 'יש להתחבר בחשבון ההורה שהוגדר לבדיקה.'
                : 'לא הצלחנו לשמור. הפרטים נשארו כאן ואפשר לנסות שוב.' });
          return;
        }
        if (launchOrder.checkoutEnabled && fictionalQa && launchOrder.qaFakePayment) {
          // QA only: simulated payment for the fictional order, then the real status page.
          setOrderState({ busy: true, message: 'מבצעים תשלום מדומה לבדיקה…' });
          const payment = await fetch('/api/engine-site/v1/qa/fake-payment', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            cache: 'no-store', body: JSON.stringify({ orderId: body.orderId }) });
          const paid = await payment.json().catch(() => null);
          if (!payment.ok || typeof paid?.next !== 'string' || !paid.next.startsWith('/personal/orders/')) throw Error('qa_fake_payment_failed');
          window.location.assign(paid.next);
          return;
        }
        if (launchOrder.checkoutEnabled) {
          const payment = await fetch('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ orderId: body.orderId }) });
          const checkout = await payment.json().catch(() => null);
          const url = typeof checkout?.url === 'string' ? new URL(checkout.url, window.location.origin) : null;
          if (!payment.ok || !url || url.protocol !== 'https:') throw Error('checkout_unavailable');
          // Leaving for the payment provider is an explicit action from the final summary button.
          window.location.assign(url.href);
        }
        setOrderState({ busy: false, orderId: body.orderId, message: 'פרטי הספר נשמרו. התשלום עדיין אינו פתוח.' });
      } catch (error) { setOrderState({ busy: false, message: error instanceof Error && error.message.startsWith('engine_photo_')
        ? 'לא הצלחנו להכין את התמונה. אפשר לבחור תמונה אחרת, או לתאר את הילד או הילדה במקום תמונה.'
        : 'לא הצלחנו להמשיך. הפרטים נשארו כאן ואפשר לנסות שוב.' }); }
      finally { orderInFlight.current = false; }
      return;
    }
    if (submission.state === 'submitting') return;
    const built = buildReviewedRequest(read());
    if (!built.ok) return;
    const revision = built.request.draftRevision;
    setSubmission({ state: 'submitting', revision });
    try {
      const response = await fetch('/api/dev/personal-wizard/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(built.request),
        cache: 'no-store',
      });
      const body = await response.json().catch(() => null);
      if (response.ok && body?.status === 'accepted_preview' && typeof body.requestId === 'string') {
        setSubmission({
          state: 'accepted',
          revision,
          requestId: body.requestId,
          containsFixtureData: Boolean(body.containsFixtureData),
          canonical: body.canonical,
        });
      } else if (response.status === 422) {
        setSubmission({ state: 'rejected', revision, issues: Array.isArray(body?.issues) ? body.issues : [] });
      } else {
        setSubmission({ state: 'network', revision });
      }
    } catch {
      setSubmission({ state: 'network', revision });
    }
  };

  const onContinue = () => {
    if (step === 1) {
      continueFromTell();
      return;
    }
    if (step === 2) {
      if (!draft.companionId) {
        setShowErrors((current) => ({ ...current, companion: true }));
        focusFirstInvalid('input[name="pw-companion"]');
        return;
      }
      advance();
      return;
    }
    if (step === 3) {
      advance();
      return;
    }
    void submit();
  };

  const onBack = () => {
    if (orderInFlight.current) return;
    setReturnToSummary(false);
    goTo((step - 1) as Step);
  };

  const onEdit = (target: 1 | 2 | 3) => {
    if (orderInFlight.current) return;
    setReturnToSummary(true);
    goTo(target);
  };

  const onPhoto = (file: File | null) => {
    setPhotoFile(file);
    update((current) => setPhotoChoice(current, file ? 'local_preview_not_sent' : 'none'));
  };

  const summaryBuild = step === 4 ? buildReviewedRequest(draft) : null;
  const acceptedCurrent = submission.state === 'accepted' && submission.revision === draft.revision;
  let continueLabel = returnToSummary ? COMMON.backToSummary : COMMON.next;
  if (step === 1 && !returnToSummary) continueLabel = tellCopy(name, draft.child.address).continue;
  if (step === 4) continueLabel = launchOrder ? (launchOrder.checkoutEnabled
    ? fictionalQa ? (launchOrder.qaFakePayment ? 'תשלום מדומה ויצירת הספר (בדיקה)' : 'לבדיקת תשלום ב־PayMe') : `לתשלום · ₪${engineSitePriceIls()}`
    : 'שמירת פרטי הספר') : summaryCopy(name, draft.child.address).finish;
  const continueDisabled =
    step === 4 && (submission.state === 'submitting' || !summaryBuild?.ok || acceptedCurrent || orderState.busy ||
      Boolean(orderState.orderId) || (fictionalQa && !confirmedFictional));

  return (
    <div className={styles.page} data-ready={ready || undefined}>
      <header className={styles.topbar}>
        <span className={styles.brand}>גיבורים קטנים</span>
        {!launchOrder ? <span className={styles.prototypeBadge}>{COMMON.prototypeBadge}</span> : null}
      </header>

      {/* On the focused voice screens only the bar shows; the step name is still read out. */}
      <div className={styles.progress} hidden={step === 1 && tellView === 'processing'}>
        <p className={focusedTell ? 'sr-only' : styles.progressLabel}>
          <span className="sr-only">{COMMON.stepOf(step)}: </span>
          {STEP_NAMES[step - 1]}
        </p>
        <ol className={styles.pills} aria-hidden="true">
          {STEP_NAMES.map((stepName, index) => (
            <li
              key={stepName}
              className={styles.pill}
              data-state={index + 1 < step ? 'done' : index + 1 === step ? 'active' : undefined}
            />
          ))}
        </ol>
      </div>
      {/* The voice/processing stage stays quiet; unsent text and a retained clip need a loss notice. */}
      <p className={styles.draftNotice} hidden={!showDraftNotice(step, tellView, recorder.snapshot.clip !== null)}>
        {COMMON.draftNotice}
      </p>

      <main className={styles.main} data-focused={focusedTell || undefined}>
        {step === 1 ? (
          <StepTell
            view={tellView}
            mode={tellMode}
            onMode={(mode) => {
              setIntakeNotice(null);
              const switched = switchTellMode({ mode: tellMode, cardOpened }, mode, read());
              setTellMode(switched.mode);
              setCardOpened(switched.cardOpened);
            }}
            draft={draft}
            update={update}
            titleRef={titleRef}
            recorder={recorder}
            playback={playback}
            liveIntake={Boolean(liveIntake)}
            recorderLive={recorderLive}
            offerLocalSend={offerLocalSend}
            signInRequired={intakeSignInRequired}
            intakeNotice={intakeNotice}
            lateIgnored={lateIgnored}
            onStartFixture={startFixture}
            onCancelIntake={cancelIntake}
            onSendClip={() => {
              const clip = recorder.snapshot.clip;
              if (clip) sendClip(clip);
            }}
            clipSent={Boolean(recorder.snapshot.clip && recorder.snapshot.clip.blob === sentClip)}
            onReorganize={liveIntake === true ? reorganizeTranscript : undefined}
            onSubmitWritten={liveIntake === true ? submitWritten : undefined}
            issues={issues}
            showErrors={showErrors.tell}
            manualOpen={manualOpen}
            onToggleManual={() => setManualOpen((open) => !open)}
            topics={options.topics}
            customerMode={Boolean(launchOrder)}
          />
        ) : null}
        {step === 2 ? (
          <StepCompanion
            draft={draft}
            update={update}
            options={options}
            showErrors={showErrors.companion}
            titleRef={titleRef}
          />
        ) : null}
        {step === 3 ? (
          <StepBook
            draft={draft}
            update={update}
            options={options}
            titleRef={titleRef}
            photoUrl={photoUrl}
            onPhoto={onPhoto}
            playback={playback}
            launchOrder={Boolean(launchOrder)}
            descriptionOnly={fictionalQa}
          />
        ) : null}
        {step === 3 && launchOrder ? <div className={styles.card}>
          <label className={styles.sectionTitle} htmlFor="pw-appearance">איך נראה הגיבור או הגיבורה?</label>
          <textarea id="pw-appearance" className={styles.textarea} value={appearanceDescription} maxLength={1200}
            onChange={event => setAppearanceDescription(event.target.value)} aria-describedby="pw-appearance-note" />
          <p id="pw-appearance-note" className={styles.hint}>תיאור שיער, עיניים ומראה. ללא תמונה, נדרש תיאור והאיורים יתבססו עליו.</p>
        </div> : null}
        {step === 4 ? (
          <StepSummary
            draft={draft}
            options={options}
            titleRef={titleRef}
            photoUrl={photoUrl}
            submission={submission}
            onEdit={onEdit}
            nativeBookPreview={nativeBookPreview}
            simpleBookPreview={simpleBookPreview}
            momentumBookPreview={momentumBookPreview}
            customerMode={Boolean(launchOrder)}
          />
        ) : null}
        {step === 4 && launchOrder ? <div className={styles.card}>
          <p className={styles.summaryText}>כריכה + {ENGINE_SITE_LAUNCH_OFFER.narrativePages} עמודי סיפור, קריינות ו־PDF
            {launchOrder.qaFakePayment ? ' · הזמנת בדיקה' : ` · ₪${engineSitePriceIls()}`}</p>
          {fictionalQa ? <label>
            <input type="checkbox" checked={confirmedFictional} onChange={event => setConfirmedFictional(event.target.checked)} />
            {launchOrder.qaFakePayment
              ? 'הפרטים מתארים ילד או ילדה בדיוניים. התשלום מדומה. הפקת הספר משתמשת בספקים בתשלום.'
              : 'הפרטים מתארים ילד או ילדה בדיוניים. התשלום יתבצע בכרטיס בדיקה של PayMe.'}
          </label> : null}
          <p>{photoFile ? 'התמונה תישמר באופן פרטי ותשמש להכנת הספר.' : appearanceDescription}</p>
          <p role="status" aria-live="polite">{orderState.message}</p>
          {orderState.signIn ? <a href="/login?returnTo=/wizard/personal" target="_blank" rel="noreferrer">כניסה לחשבון בחלון נוסף</a> : null}
        </div> : null}
      </main>

      <nav
        className={styles.bottomBar}
        aria-label="ניווט בין השלבים"
        data-keyboard={keyboardOpen || undefined}
        hidden={focusedTell}
      >
        <div className={styles.bottomBarInner}>
          {step > 1 ? (
            <button type="button" className={styles.btnBack} onClick={onBack}>
              {COMMON.back}
            </button>
          ) : null}
          <button type="button" className={styles.btnContinue} onClick={onContinue} disabled={continueDisabled}>
            {continueLabel}
          </button>
        </div>
      </nav>
    </div>
  );
}
