import { z } from 'zod';
import { ENGINE_STORY_REPAIR_EDITOR } from './story-content-repair-policy';

export const APPEARANCE_CONTINUATION = 'engine-site-appearance-continuation/v1' as const;
export const APPEARANCE_CONTINUATION_KIND = 'engine_site_appearance_continuation_v1';
export const appearanceContinuationKey = (orderId: string) => `engine-site/v1/${orderId}/appearance-continuation`;
export const APPEARANCE_CONTINUATION_SLOTS = {
  initial_storyboard: 'appearance_initial_storyboard',
  initial_storyboard_review: 'appearance_initial_storyboard_review',
  reference_child: 'appearance_reference_child',
  reference_child_style_qa: 'appearance_reference_child_style_qa',
  reference_child_qa: 'appearance_reference_child_qa',
  prep_child_bound_review: 'appearance_bound_review',
} as const;
// This stage has an accepted manuscript and a description-only child. These slots were unused.
export const APPEARANCE_CLOSED_SLOTS: readonly string[] = [
  'story_final_review_citation', 'story_comparison_citation', ENGINE_STORY_REPAIR_EDITOR,
  'photo_appearance', 'reference_child_identity', 'reference_child_repair_identity',
];
export const APPEARANCE_PARENT_STEPS = [
  'story_author', 'story_editor', 'story_final_review', 'story_comparison', ...Object.keys(APPEARANCE_CONTINUATION_SLOTS),
].sort();
export const APPEARANCE_REPLACEMENTS: Readonly<Record<string, string>> = APPEARANCE_CONTINUATION_SLOTS;
export const APPEARANCE_NEW_STEPS: readonly string[] = Object.values(APPEARANCE_CONTINUATION_SLOTS);
export const APPEARANCE_PARENT_DIAGNOSIS = 'personal_storyboard_repair_unbound_finding';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const appearanceContinuationAuthoritySchema = z.object({
  version: z.literal(APPEARANCE_CONTINUATION), parentAuthoritySha256: digest, parentCheckpointSha256: digest,
  parentLedgerSha256: digest, originalPaymentSha256: digest, boundReviewSha256: digest, approvedReviewSha256: digest,
  activatedAt: z.number().int().positive(),
}).strict();
export const appearanceContinuationGrantSchema = appearanceContinuationAuthoritySchema.omit({ activatedAt: true }).extend({
  orderId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/), sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  expectedDeliveryFence: z.number().int().nonnegative(), expiresAt: z.number().int().positive(),
}).strict();
export type AppearanceContinuationGrant = z.infer<typeof appearanceContinuationGrantSchema>;
