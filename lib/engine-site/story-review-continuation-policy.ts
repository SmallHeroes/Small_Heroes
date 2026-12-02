import { z } from 'zod';

/**
 * QA same-order successor for an order whose story phase stopped after its author and editor settled, before the story readings were
 * claimed (order cmx5bnkqc, 12/02: the review packets refused the author draft's corrected fact-id slip, a deterministic stop the old
 * deployment cannot get past). The successor keeps the order, payment, profile and the original 157-call / $12 budget. Its two parent
 * calls are re-derived with the parent authority from their settled receipts (never reserved again); the successor owns the readings
 * and every later call, in the slots the parent never used.
 */
export const STORY_REVIEW_CONTINUATION = 'engine-site-story-review-continuation/v1' as const;
export const STORY_REVIEW_CONTINUATION_KIND = 'engine_site_story_review_continuation_v1';
export const storyReviewContinuationKey = (orderId: string) => `engine-site/v1/${orderId}/story-review-continuation`;
/** The parent's only calls: the story author and editor, both settled. */
export const STORY_REVIEW_PARENT_STEPS = ['story_author', 'story_editor'] as const;
/** The parent's stop: an infrastructure hold raised outside any call (three retries, then the operator). */
export const STORY_REVIEW_PARENT_HOLD = 'engine_infrastructure_unavailable' as const;

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const storyReviewContinuationAuthoritySchema = z.object({
  version: z.literal(STORY_REVIEW_CONTINUATION), parentAuthoritySha256: digest, parentCheckpointSha256: digest,
  parentLedgerSha256: digest, originalPaymentSha256: digest,
  historicalSteps: z.tuple([z.literal('story_author'), z.literal('story_editor')]),
  activatedAt: z.number().int().positive(),
}).strict();
export const storyReviewContinuationGrantSchema = storyReviewContinuationAuthoritySchema.omit({ activatedAt: true, historicalSteps: true }).extend({
  orderId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/), sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  expectedDeliveryFence: z.number().int().nonnegative(), expiresAt: z.number().int().positive(),
}).strict();
export type StoryReviewContinuationGrant = z.infer<typeof storyReviewContinuationGrantSchema>;
