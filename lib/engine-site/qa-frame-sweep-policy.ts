import { z } from 'zod';
import { FRAME_REVIEW_SWEEP } from '@/lib/personal-wizard/frame-review-sweep';
import { FRAME_REVIEW_MODEL } from './frame-review-materiality';

export const QA_FRAME_SWEEP_COMPLETE = 'engine_qa_frame_sweep_complete';
export const QA_FRAME_SWEEP_NATIVE = 'qa_frame_sweep_native';
export const QA_FRAME_SWEEP_BOOK = 'qa_frame_sweep_book';
export const QA_FRAME_SWEEP_RECORD = 'engine_site_qa_frame_sweep_v1';
export const QA_FRAME_SWEEP_REVIEW_FILTERED = 'engine_qa_frame_sweep_review_filtered';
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

export function qaFrameSweepFirstReview(pageNumber: number, step: string) {
  return /^page_[1-8]_0_qa$/.test(step) && qaFrameSweepAllowsStep(pageNumber, step);
}

const tokens = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const filteredResponse = z.object({ id: z.string().regex(/^resp_[A-Za-z0-9_-]+$/), model: z.literal(FRAME_REVIEW_MODEL),
  service_tier: z.literal('default'), status: z.literal('incomplete'), error: z.null(),
  incomplete_details: z.object({ reason: z.literal('content_filter') }), max_output_tokens: tokens.positive(),
  usage: z.object({ input_tokens: tokens, output_tokens: tokens }),
}).refine(raw => raw.usage.output_tokens <= raw.max_output_tokens);

/** Positive raw evidence. A content filter leaves the frame unverified. */
export function qaFrameSweepFilteredResponse(raw: unknown) {
  const parsed = filteredResponse.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
