import 'server-only';
import { ReviewedAuditionError } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { AUDITION_PAGE_RECHECK_BUDGET_EXHAUSTED, AUDITION_PIXEL_OUTPUT_LIMIT, pageReviewRetrySlot } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { EngineSiteError } from './contract';
import type { EngineRuntime } from './durable-worker';
import { nativePlanningAuthority } from './landmark-review-continuation-record';
import { landmarkReviewSuccessorStep } from './landmark-review-continuation-policy';
import { prepareEngineResponse, type EngineProviderPorts } from './provider-plans';
import { ENGINE_RESPONSES_OUTPUT_LIMIT } from './story-comparison-retry-policy';

/** Page reviews keep their original wire if the provider returned a bound, known-cost output limit.
 * Worker replay raises the same error from the settled receipt; the retry still uses the only _qa2 claim. */
export function createNativeReviewCaller(runtime: EngineRuntime, ports: EngineProviderPorts) {
  const { authority } = runtime.checkpoint;
  const truncatedReviews = new Map<string, string>();
  return async (step: string, body: Parameters<typeof prepareEngineResponse>[2], kind: 'page' | 'sheet') => {
    const continuation = authority.landmarkReviewContinuation;
    const fresh = continuation && kind === 'page' && step === `page_${continuation.pageNumber}_0_qa`;
    const originalStep = truncatedReviews.get(step);
    const plannedStep = originalStep ?? step;
    const plan = prepareEngineResponse(fresh ? authority : nativePlanningAuthority(runtime.checkpoint, plannedStep), plannedStep, body, x => x, ports,
      originalStep ? { repeatPageReview: true } : undefined);
    try {
      return (await runtime.call(fresh ? { ...plan, call: { ...plan.call, step: landmarkReviewSuccessorStep(continuation.pageNumber) } } : plan)).output;
    } catch (error) {
      if (kind !== 'page' || !authority.savedPageRecoveryPolicy || runtime.signal.aborted || !(error instanceof EngineSiteError)) throw error;
      // This reserve refusal precedes dispatch. Report the existing (paid) candidate and why its review was unavailable: the first
      // review or the repeat of a frame's first or correction drawing.
      if (error.code === 'engine_budget_exhausted' && (pageReviewRetrySlot(step.slice(0, -1)) === step || pageReviewRetrySlot(step)))
        throw new ReviewedAuditionError(AUDITION_PAGE_RECHECK_BUDGET_EXHAUSTED);
      const cause = (error as Error & { cause?: unknown }).cause;
      if (!['engine_worker_provider_result_unusable', 'engine_worker_saved_result_unusable'].includes(error.code) ||
          !(cause instanceof EngineSiteError) || cause.code !== ENGINE_RESPONSES_OUTPUT_LIMIT) throw error;
      const retrySlot = pageReviewRetrySlot(step);
      if (retrySlot) truncatedReviews.set(retrySlot, step);
      throw new ReviewedAuditionError(AUDITION_PIXEL_OUTPUT_LIMIT);
    }
  };
}
