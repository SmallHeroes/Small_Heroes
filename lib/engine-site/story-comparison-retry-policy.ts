import { ENGINE_REPAIRED_STORY_READINGS, ENGINE_STORY_READINGS } from './story-content-repair-policy';

export const STORY_COMPARISON_OUTPUT_RETRY_POLICY = 'story-comparison-output-retry/v1' as const;
export const STORY_COMPARISON_RETRY_SLOT = { id: 'story_comparison_retry', maximumMicroUsd: 600_000 } as const;
export const STORY_COMPARISON_STEPS = [ENGINE_STORY_READINGS.comparison, ENGINE_REPAIRED_STORY_READINGS.comparison] as const;
export const ENGINE_RESPONSES_OUTPUT_LIMIT = 'engine_responses_output_limit';

export function isStoryComparisonStep(step: string) {
  return STORY_COMPARISON_STEPS.some(comparison => comparison === step);
}
