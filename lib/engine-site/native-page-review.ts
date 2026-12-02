import 'server-only';
import { ReviewedAuditionError } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { AUDITION_PAGE_RECHECK_BUDGET_EXHAUSTED, AUDITION_PIXEL_OUTPUT_LIMIT, AUDITION_REVIEW_DISPATCH_UNKNOWN, pageReviewRetrySlot } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { EngineSiteError, engineSiteFail } from './contract';
import { ENGINE_DISPATCH_UNKNOWN_SPENT, type EngineRuntime } from './durable-worker';
import { nativePlanningAuthority } from './landmark-review-continuation-record';
import { nativeReviewReceiptStep } from './frame-review-materiality';
import { prepareEngineResponse, type EngineProviderPorts } from './provider-plans';
import { ENGINE_RESPONSES_OUTPUT_LIMIT } from './story-comparison-retry-policy';
import { QA_FRAME_SWEEP_REVIEW_FILTERED, qaFrameSweepFirstReview } from './qa-frame-sweep-policy';
import { AUDITION_FRAME_SWEEP_REVIEW_FILTERED } from '@/lib/personal-wizard/frame-review-sweep';

/** Page reviews keep their original wire if the provider returned a bound, known-cost output limit.
 * Worker replay raises the same error from the settled receipt; the retry still uses the only _qa2 claim. */
export function createNativeReviewCaller(runtime: EngineRuntime, ports: EngineProviderPorts) {
  const { authority } = runtime.checkpoint;
  const truncatedReviews = new Map<string, string>();
  return async (step: string, body: Parameters<typeof prepareEngineResponse>[2], kind: 'page' | 'sheet') => {
    const materiality = kind === 'page' ? authority.frameReviewContinuation : undefined;
    const receiptStep = kind === 'page' ? nativeReviewReceiptStep(step, authority.landmarkReviewContinuation?.pageNumber, materiality?.pageNumber) : step;
    const fresh = receiptStep !== step;
    if (materiality && step === `page_${materiality.pageNumber}_1_qa`) {
      const text = body.input?.[0]?.content?.[0]?.text;
      const bound = typeof text === 'string' ? JSON.parse(text) : null;
      if (bound?.candidateSha !== materiality.candidateSha || bound?.contextSha !== materiality.parentContextSha)
        engineSiteFail('engine_frame_review_binding_changed');
    }
    const originalStep = truncatedReviews.get(step);
    const plannedStep = originalStep ?? step;
    const plan = prepareEngineResponse(nativePlanningAuthority(runtime.checkpoint, fresh ? receiptStep : plannedStep), plannedStep, body, x => x, ports,
      originalStep ? { repeatPageReview: true } : undefined);
    try {
      return (await runtime.call(fresh ? { ...plan, call: { ...plan.call, step: receiptStep } } : plan)).output;
    } catch (error) {
      if (kind !== 'page' || !authority.savedPageRecoveryPolicy || runtime.signal.aborted || !(error instanceof EngineSiteError)) throw error;
      // This reserve refusal precedes dispatch. Report the existing (paid) candidate and why its review was unavailable: the first
      // review or the repeat of a frame's first or correction drawing.
      const ladder = authority.pageDeliveryPolicy;
      if (error.code === 'engine_budget_exhausted' && (pageReviewRetrySlot(step.slice(0, -1), ladder) === step || pageReviewRetrySlot(step, ladder)))
        throw new ReviewedAuditionError(AUDITION_PAGE_RECHECK_BUDGET_EXHAUSTED);
      const cause = (error as Error & { cause?: unknown }).cause;
      if (!['engine_worker_provider_result_unusable', 'engine_worker_saved_result_unusable'].includes(error.code) ||
          !(cause instanceof EngineSiteError)) throw error;
      if (cause.code === QA_FRAME_SWEEP_REVIEW_FILTERED && authority.qaFrameSweep &&
          qaFrameSweepFirstReview(authority.qaFrameSweep.pageNumber, step))
        throw new ReviewedAuditionError(AUDITION_FRAME_SWEEP_REVIEW_FILTERED);
      // dispatch-unknown-spent/v1: the recorded first review with no knowable answer takes the same single exact-wire `_qa2` repeat as an
      // output cutoff (nothing was returned to correct, so the original request is repeated unchanged); the meter binds that wire.
      if (cause.code !== ENGINE_RESPONSES_OUTPUT_LIMIT && !(cause.code === ENGINE_DISPATCH_UNKNOWN_SPENT && pageReviewRetrySlot(step, authority.pageDeliveryPolicy)))
        throw error;
      const retrySlot = pageReviewRetrySlot(step, ladder);
      if (retrySlot) truncatedReviews.set(retrySlot, step);
      // The repeat is the same exact wire either way; the diagnostic stays genuine (an unknowable outcome is not an output cutoff).
      throw new ReviewedAuditionError(cause.code === ENGINE_DISPATCH_UNKNOWN_SPENT ? AUDITION_REVIEW_DISPATCH_UNKNOWN : AUDITION_PIXEL_OUTPUT_LIMIT);
    }
  };
}
