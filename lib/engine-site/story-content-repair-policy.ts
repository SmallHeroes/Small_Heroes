import { STORY_CONTENT_REPAIR_RESERVE_MICRO_USD } from '@/lib/personal-wizard/story-content-repair-policy';

export const ENGINE_STORY_READINGS = { final_review: 'story_final_review', comparison: 'story_comparison' } as const;
export const ENGINE_REPAIRED_STORY_READINGS = {
  final_review: 'story_repair_final_review', comparison: 'story_repair_comparison',
} as const;
export const ENGINE_STORY_REPAIR_EDITOR = 'story_repair_editor' as const;
export type EngineStoryReadingStep = typeof ENGINE_STORY_READINGS[keyof typeof ENGINE_STORY_READINGS] |
  typeof ENGINE_REPAIRED_STORY_READINGS[keyof typeof ENGINE_REPAIRED_STORY_READINGS] |
  typeof import('./story-continuation-policy').STORY_CONTINUATION_READINGS[keyof typeof import('./story-continuation-policy').STORY_CONTINUATION_READINGS];

export const ENGINE_STORY_REPAIR_SLOTS = [
  ENGINE_STORY_REPAIR_EDITOR,
  ENGINE_REPAIRED_STORY_READINGS.final_review, `${ENGINE_REPAIRED_STORY_READINGS.final_review}_citation`,
  ENGINE_REPAIRED_STORY_READINGS.comparison, `${ENGINE_REPAIRED_STORY_READINGS.comparison}_citation`,
].map(id => ({ id, maximumMicroUsd: STORY_CONTENT_REPAIR_RESERVE_MICRO_USD }));
