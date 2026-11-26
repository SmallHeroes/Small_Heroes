import { z } from 'zod';
import { STORY_CONTENT_REPAIR_RESERVE_MICRO_USD, storyRepairRangeSchema } from '@/lib/personal-wizard/story-content-repair-policy';
import { ENGINE_REPAIRED_STORY_READINGS, ENGINE_STORY_READINGS, ENGINE_STORY_REPAIR_EDITOR } from './story-content-repair-policy';

export const STORY_CONTINUATION_VERSION = 'engine-site-story-continuation/v1' as const;
export const STORY_CONTINUATION_KIND = 'engine_site_story_continuation_v1';
export const STORY_CONTINUATION_EDITOR = 'story_continuation_editor' as const;
export const STORY_CONTINUATION_READINGS = {
  final_review: 'story_continuation_final_review', comparison: 'story_continuation_comparison',
} as const;
export const STORY_CONTINUATION_STEPS = [STORY_CONTINUATION_EDITOR, ...Object.values(STORY_CONTINUATION_READINGS),
  ...Object.values(STORY_CONTINUATION_READINGS).map(step => `${step}_citation`)].map(id => ({ id, maximumMicroUsd: STORY_CONTENT_REPAIR_RESERVE_MICRO_USD }));
export const HISTORICAL_STORY_STEPS: readonly string[] = ['story_author', 'story_editor',
  ...Object.values(ENGINE_STORY_READINGS), ENGINE_STORY_REPAIR_EDITOR, ...Object.values(ENGINE_REPAIRED_STORY_READINGS)];
export const storyContinuationKey = (orderId: string) => `engine-site/v1/${orderId}/story-continuation`;

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const storyContinuationAuthoritySchema = z.object({
  version: z.literal(STORY_CONTINUATION_VERSION), parentAuthoritySha256: hash,
  parentCheckpointSha256: hash, parentLedgerSha256: hash, originalPaymentSha256: hash,
  targetSourceSha256: hash, editorInputSha256: hash, scope: storyRepairRangeSchema,
  approvedReviewSha256: hash, activatedAt: z.number().int().positive(),
}).strict();

export const storyContinuationGrantSchema = storyContinuationAuthoritySchema.omit({ activatedAt: true }).extend({
  orderId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/), sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  expectedDeliveryFence: z.number().int().nonnegative(), expiresAt: z.number().int().positive(),
}).strict();

export type StoryContinuationGrant = z.infer<typeof storyContinuationGrantSchema>;
