import { z } from 'zod';

/**
 * QA same-order successor for an order whose story phase settled completely (author, editor and both readings) and whose storyboard
 * preparation then refused deterministically before any storyboard call was claimed (order cmx5bnkqc, 12/02: the offered companion had
 * no approved numeric scale range; hosted companion-scale-unconfigured is the general fix). The successor keeps the order, payment,
 * profile and the original 157-call / $12 budget. Every settled story call is re-derived under the authority that bought it (the parent's,
 * or, for a story-review successor parent, its own parent for the author and editor) and served only from its settled receipt; the
 * successor owns the first storyboard call and every later call, in slots nobody ever claimed.
 */
export const STORYBOARD_CONTINUATION = 'engine-site-storyboard-continuation/v1' as const;
export const STORYBOARD_CONTINUATION_KIND = 'engine_site_storyboard_continuation_v1';
export const storyboardContinuationKey = (orderId: string) => `engine-site/v1/${orderId}/storyboard-continuation`;
/** The parent's settled story calls: author, editor and both readings (no citation correction, repair or retry was ever claimed). */
export const STORYBOARD_PARENT_STEPS = ['story_author', 'story_comparison', 'story_editor', 'story_final_review'] as const;
/** The parent's stop: the storyboard preparation refused outside any call (a quality hold, operator phase). */
export const STORYBOARD_PARENT_HOLD = 'engine_storyboard_preparation_refused' as const;

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const storyboardContinuationAuthoritySchema = z.object({
  version: z.literal(STORYBOARD_CONTINUATION), parentAuthoritySha256: digest, parentCheckpointSha256: digest,
  parentLedgerSha256: digest, originalPaymentSha256: digest,
  historicalSteps: z.tuple([z.literal('story_author'), z.literal('story_comparison'), z.literal('story_editor'), z.literal('story_final_review')]),
  activatedAt: z.number().int().positive(),
}).strict();
export const storyboardContinuationGrantSchema = storyboardContinuationAuthoritySchema.omit({ activatedAt: true, historicalSteps: true }).extend({
  orderId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/), sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  expectedDeliveryFence: z.number().int().nonnegative(), expiresAt: z.number().int().positive(),
}).strict();
export type StoryboardContinuationGrant = z.infer<typeof storyboardContinuationGrantSchema>;
