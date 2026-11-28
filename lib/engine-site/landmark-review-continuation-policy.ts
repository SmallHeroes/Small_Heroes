import { z } from 'zod';

export const LANDMARK_REVIEW_CONTINUATION = 'engine-site-landmark-review-continuation/v1' as const;
export const LANDMARK_REVIEW_CONTINUATION_KIND = 'engine_site_landmark_review_continuation_v1';
export const landmarkReviewContinuationKey = (orderId: string) => `engine-site/v1/${orderId}/landmark-review-continuation`;
export const LANDMARK_REVIEW_RETIRED_STEP = 'page_0_1_qa2';
export const landmarkReviewSuccessorStep = (page: number) => `catalogue_page_${page}_qa`;
export const landmarkReviewReceiptStep = (step: string, recoveredPage?: number) =>
  recoveredPage !== undefined && step === `page_${recoveredPage}_0_qa` ? landmarkReviewSuccessorStep(recoveredPage) : step;

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/);
export const landmarkReviewContinuationAuthoritySchema = z.object({
  version: z.literal(LANDMARK_REVIEW_CONTINUATION),
  pageNumber: z.number().int().min(1).max(8), candidateSha: sha, parentContextSha: sha,
  parentAuthoritySha256: sha, parentCheckpointSha256: sha, parentLedgerSha256: sha, originalPaymentSha256: sha,
  preparedSourceSha256: sha, savedPageHoldSha256: sha, approvedReviewSha256: sha,
  historicalSteps: z.array(identifier).min(3).max(120).refine(steps => steps.every((step, i) => i === 0 || step > steps[i - 1])),
  activatedAt: z.number().int().positive(),
}).strict();
export const landmarkReviewContinuationGrantSchema = landmarkReviewContinuationAuthoritySchema.omit({ activatedAt: true }).extend({
  orderId: identifier, sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  expectedDeliveryFence: z.number().int().nonnegative(), expiresAt: z.number().int().positive(),
}).strict();
export type LandmarkReviewContinuationGrant = z.infer<typeof landmarkReviewContinuationGrantSchema>;
