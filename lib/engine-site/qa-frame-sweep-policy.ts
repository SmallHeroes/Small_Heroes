import { z } from 'zod';
import { FRAME_REVIEW_SWEEP } from '@/lib/personal-wizard/frame-review-sweep';

export const QA_FRAME_SWEEP_COMPLETE = 'engine_qa_frame_sweep_complete';
export const QA_FRAME_SWEEP_NATIVE = 'qa_frame_sweep_native';
export const QA_FRAME_SWEEP_BOOK = 'qa_frame_sweep_book';
export const QA_FRAME_SWEEP_RECORD = 'engine_site_qa_frame_sweep_v1';
export const qaFrameSweepKey = (orderId: string) => `engine-site/v1/${orderId}/qa-frame-sweep`;
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/);
export const qaFrameSweepAuthoritySchema = z.object({
  version: z.literal(FRAME_REVIEW_SWEEP),
  pageNumber: z.number().int().min(1).max(8), candidateSha: sha, holdSha256: sha,
  parentAuthoritySha256: sha, parentCheckpointSha256: sha, parentLedgerSha256: sha, originalPaymentSha256: sha,
  historicalSteps: z.array(id).min(3).max(120).refine(steps => steps.every((step, i) => !i || step > steps[i - 1])),
  activatedAt: z.number().int().positive(),
}).strict();
export const qaFrameSweepGrantSchema = qaFrameSweepAuthoritySchema.omit({ activatedAt: true }).extend({
  orderId: id, sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  approvedReviewSha256: sha, expectedDeliveryFence: z.number().int().nonnegative(), expiresAt: z.number().int().positive(),
}).strict();
export type QaFrameSweepGrant = z.infer<typeof qaFrameSweepGrantSchema>;

/** The survey spends only existing missing first-attempt slots and the original Dad narration plan. */
export function qaFrameSweepAllowsStep(pageNumber: number, step: string) {
  const page = /^page_([1-8])_0(?:_qa|_identity)?$/.exec(step);
  return page ? Number(page[1]) > pageNumber : /^narration_(?:[0-8]|retry)$/.test(step);
}
