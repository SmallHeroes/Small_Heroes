import { z } from 'zod';

/**
 * QA same-order successor for an order whose storyboard successor settled the first planner answer and then stopped before the bounded
 * compile-refusal repair was claimed, because the repair request's size fence refused it (order cmx5bnkqc, 12/02 01:31Z:
 * engine_storyboard_packet_limit <- engine_initial_repair_wire_limit; storyboard-repair-capacity/v1 is the general fix). It INHERITS the
 * consumed storyboard successor (its record and binding stay as they are) and appends its own record. It keeps the order, payment, profile and
 * the original 157-call / $12 budget; every settled call stays under the authority that bought it (author/editor: the story-review parent;
 * readings: the storyboard parent; first planner answer: the held storyboard successor). The successor owns the unused first repair slot on.
 */
export const STORYBOARD_REPAIR_CONTINUATION = 'engine-site-storyboard-repair-continuation/v1' as const;
export const STORYBOARD_REPAIR_CONTINUATION_KIND = 'engine_site_storyboard_repair_continuation_v1';
export const storyboardRepairContinuationKey = (orderId: string) => `engine-site/v1/${orderId}/storyboard-repair-continuation`;
/** The held parent's settled calls: the four story calls and the first planner answer (sorted). */
export const STORYBOARD_REPAIR_PARENT_STEPS = ['initial_storyboard', 'story_author', 'story_comparison', 'story_editor', 'story_final_review'] as const;
/** The parent's stop: the repair request was refused by a size fence before any reservation (a storyboard hold, operator phase). */
export const STORYBOARD_REPAIR_PARENT_HOLD = 'engine_storyboard_packet_limit' as const;

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const storyboardRepairContinuationAuthoritySchema = z.object({
  version: z.literal(STORYBOARD_REPAIR_CONTINUATION), parentAuthoritySha256: digest, parentCheckpointSha256: digest,
  parentLedgerSha256: digest, originalPaymentSha256: digest,
  historicalSteps: z.tuple([z.literal('initial_storyboard'), z.literal('story_author'), z.literal('story_comparison'), z.literal('story_editor'),
    z.literal('story_final_review')]),
  activatedAt: z.number().int().positive(),
}).strict();
export const storyboardRepairContinuationGrantSchema = storyboardRepairContinuationAuthoritySchema.omit({ activatedAt: true, historicalSteps: true }).extend({
  orderId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/), sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  expectedDeliveryFence: z.number().int().nonnegative(), expiresAt: z.number().int().positive(),
}).strict();
export type StoryboardRepairContinuationGrant = z.infer<typeof storyboardRepairContinuationGrantSchema>;
