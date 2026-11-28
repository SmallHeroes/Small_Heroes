import { z } from 'zod';
import { landmarkReviewReceiptStep } from './landmark-review-continuation-policy';

export const FRAME_REVIEW_MATERIALITY = 'frame-review-materiality/v1' as const;
export const FRAME_REVIEW_MODEL = 'gpt-6.2-sol' as const;
export const FRAME_REVIEW_HOLD_OUTPUT = 'frame_review_continuation_hold' as const;

export const FRAME_REVIEW_MATERIALITY_INSTRUCTION = `
FRAME REVIEW MATERIALITY (frame-review-materiality/v1)
For a story, continuity or size finding, require a readable consequence: an essential action, cause, reveal, identity, or spatial relationship is contradicted or unclear. Report such a defect with its evidence and bound requirement. A small difference from the described relative size, position, or staging is a detail when the same actors, prop, interaction and consequence still read clearly. Consider perspective, pose and naturally variable silhouettes. Do not demand pixel equality or turn harmless drift into a blocker because a precise phrase occurs in the plan. Record a real minor difference as detail, with a brief reason. Keep genuinely wrong objects, consequential scale, action, safety, cast identity and critical anatomy under their existing checks. Uncertainty about a critical requirement remains unresolved. Review the complete image against its source and references.`;

export const isFrameReviewStep = (step: string) => /^page_[0-8]_[0-4]_qa2?$/.test(step);
export const frameReviewModel = (step: string, policy?: typeof FRAME_REVIEW_MATERIALITY) =>
  isFrameReviewStep(step) && policy === FRAME_REVIEW_MATERIALITY ? FRAME_REVIEW_MODEL : 'gpt-6.1-sol';

export const FRAME_REVIEW_CONTINUATION_KIND = 'engine_site_frame_review_continuation_v1';
export const frameReviewContinuationKey = (orderId: string) => `engine-site/v1/${orderId}/frame-review-continuation`;
export const FRAME_REVIEW_RETIRED_STEP = 'page_0_1_qa';
export const frameReviewSuccessorStep = (page: number) => `material_page_${page}_qa`;
export const isFrameReviewSuccessorStep = (step: string) => /^material_page_[1-8]_qa$/.test(step);
export function nativeReviewReceiptStep(step: string, cataloguePage?: number, materialityPage?: number) {
  if (materialityPage !== undefined && step === `page_${materialityPage}_1_qa`) return frameReviewSuccessorStep(materialityPage);
  return landmarkReviewReceiptStep(step, cataloguePage);
}

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/);
export const frameReviewContinuationAuthoritySchema = z.object({
  version: z.literal(FRAME_REVIEW_MATERIALITY),
  pageNumber: z.number().int().min(1).max(8), candidateSha: sha, parentContextSha: sha,
  parentAuthoritySha256: sha, parentCheckpointSha256: sha, parentLedgerSha256: sha, originalPaymentSha256: sha,
  savedPageHoldSha256: sha, approvedReviewSha256: sha,
  requirement: z.string().regex(/^moment_requirement:(0|[1-9][0-9]?)$/),
  historicalSteps: z.array(identifier).min(3).max(120).refine(steps => steps.every((step, i) => i === 0 || step > steps[i - 1])),
  activatedAt: z.number().int().positive(),
}).strict();
export const frameReviewContinuationGrantSchema = frameReviewContinuationAuthoritySchema.omit({ activatedAt: true }).extend({
  orderId: identifier, sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  expectedDeliveryFence: z.number().int().nonnegative(), expiresAt: z.number().int().positive(),
}).strict();
export type FrameReviewContinuationGrant = z.infer<typeof frameReviewContinuationGrantSchema>;
