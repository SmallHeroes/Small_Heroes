import 'server-only';
import { ReviewedAuditionError } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { AUDITION_PIXEL_OUTPUT_LIMIT, pageReviewRetrySlot } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { EngineSiteError } from './contract';
import type { EngineRuntime } from './durable-worker';
import { prepareEngineResponse, type EngineProviderPorts } from './provider-plans';
import { ENGINE_RESPONSES_OUTPUT_LIMIT } from './story-comparison-retry-policy';

/** Page reviews keep their original wire if the provider returned a bound, known-cost output limit.
 * Worker replay raises the same error from the settled receipt; the retry still uses the only _qa2 claim. */
export function createNativeReviewCaller(runtime: EngineRuntime, ports: EngineProviderPorts) {
  const { authority } = runtime.checkpoint;
  const truncatedReviews = new Map<string, string>();
  return async (step: string, body: Parameters<typeof prepareEngineResponse>[2], kind: 'page' | 'sheet') => {
    const originalStep = truncatedReviews.get(step);
    const plan = prepareEngineResponse(authority, originalStep ?? step, body, x => x, ports,
      originalStep ? { repeatPageReview: true } : undefined);
    try {
      return (await runtime.call(plan)).output;
    } catch (error) {
      const cause = error instanceof Error ? (error as Error & { cause?: unknown }).cause : undefined;
      if (kind !== 'page' || !authority.savedPageRecoveryPolicy || runtime.signal.aborted ||
          !(error instanceof EngineSiteError) ||
          !['engine_worker_provider_result_unusable', 'engine_worker_saved_result_unusable'].includes(error.code) ||
          !(cause instanceof EngineSiteError) || cause.code !== ENGINE_RESPONSES_OUTPUT_LIMIT) throw error;
      const retrySlot = pageReviewRetrySlot(step);
      if (retrySlot) truncatedReviews.set(retrySlot, step);
      throw new ReviewedAuditionError(AUDITION_PIXEL_OUTPUT_LIMIT);
    }
  };
}
