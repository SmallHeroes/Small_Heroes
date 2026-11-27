import { z } from 'zod';

export const COVER_CONTINUATION = 'engine-site-cover-continuation/v1' as const;
export const COVER_CONTINUATION_KIND = 'engine_site_cover_continuation_v1';
export const coverContinuationKey = (orderId: string) => `engine-site/v1/${orderId}/cover-continuation`;
export const COVER_CONTINUATION_STEPS = ['page_0_2', 'page_0_2_qa', 'page_0_2_identity'] as const;
export const COVER_CONTINUATION_REPLACED_STEPS = [
  'page_0_0_qa2', 'page_0_1_qa2', 'photo_appearance',
] as const;
export const COVER_CONTINUATION_PARENT_STEPS = [
  'page_0_0', 'page_0_0_qa', 'page_0_0_identity', 'page_0_1', 'page_0_1_qa', 'page_0_1_identity',
] as const;
export const coverContinuationReplaces = (step: string) => COVER_CONTINUATION_REPLACED_STEPS.some(id => id === step);
export const isCoverContinuationStep = (step: string) => COVER_CONTINUATION_STEPS.some(id => id === step);

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const stepName = z.string().regex(/^[A-Za-z0-9_-]{1,120}$/);
export const coverContinuationAuthoritySchema = z.object({
  version: z.literal(COVER_CONTINUATION),
  parentAuthoritySha256: hash, parentCheckpointSha256: hash, parentLedgerSha256: hash,
  originalPaymentSha256: hash, parentStoryContinuationSha256: hash,
  preparedSourceSha256: hash, savedPageHoldSha256: hash, approvedReviewSha256: hash,
  historicalSteps: z.array(stepName).min(COVER_CONTINUATION_PARENT_STEPS.length).max(118)
    .refine(steps => steps.every((step, i) => i === 0 || step > steps[i - 1])),
  activatedAt: z.number().int().positive(),
}).strict();
export const coverContinuationGrantSchema = coverContinuationAuthoritySchema.omit({ activatedAt: true }).extend({
  orderId: stepName, sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  expectedDeliveryFence: z.number().int().positive(), expiresAt: z.number().int().positive(),
}).strict();
export type CoverContinuationGrant = z.infer<typeof coverContinuationGrantSchema>;
