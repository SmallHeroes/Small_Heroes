import 'server-only';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { authorityDigest, engineOrderAuthoritySchema, engineSiteFail } from './contract';
import type { EngineCheckpoint } from './durable-worker';
import { LANDMARK_REVIEW_CONTINUATION_KIND, landmarkReviewContinuationKey } from './landmark-review-continuation-policy';
import { sameOrderOwner } from './same-order-continuation-policy';

export const landmarkReviewContinuationRecordSchema = z.object({
  authority: engineOrderAuthoritySchema, parentCheckpoint: z.object({ authority: engineOrderAuthoritySchema }).passthrough(),
  actorId: z.string().min(1), grantSha256: z.string().regex(/^[a-f0-9]{64}$/), deliveryFence: z.number().int().positive(),
  dispatch: z.object({ version: z.literal('vercel-qa-queue/v1'), deploymentId: z.string().regex(/^dpl_[A-Za-z0-9]+$/),
    policySha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
}).strict();

export async function readLandmarkReviewContinuationRecord(db: Pick<Prisma.TransactionClient, 'atomicOperationReceipt'>, orderId: string) {
  const row = await db.atomicOperationReceipt.findUnique({ where: { operationKey: landmarkReviewContinuationKey(orderId) } });
  if (!row) return null;
  const parsed = z.object({ value: landmarkReviewContinuationRecordSchema }).strict().safeParse(row.result);
  if (!parsed.success) engineSiteFail('engine_landmark_review_continuation_record_changed');
  const record = parsed.data.value, binding = record.authority.landmarkReviewContinuation, parent = record.parentCheckpoint.authority;
  if (!binding || row.kind !== LANDMARK_REVIEW_CONTINUATION_KIND || row.orderId !== orderId || record.authority.orderId !== orderId ||
      row.payloadHash !== hashOperationPayload(record) || record.dispatch.policySha256 !== record.authority.policySha256 ||
      parent.orderId !== orderId || parent.landmarkReviewContinuation || parent.landmarkReviewCatalogue || parent.coverContinuation || parent.storyContinuation ||
      authorityDigest(parent) !== binding.parentAuthoritySha256 ||
      canonicalHash(record.parentCheckpoint) !== binding.parentCheckpointSha256)
    engineSiteFail('engine_landmark_review_continuation_record_changed');
  return record;
}

/** Render/review wire construction for a carried receipt stays on the authority that paid it. */
export function nativePlanningAuthority(checkpoint: EngineCheckpoint, step: string) {
  if (checkpoint.authority.landmarkReviewContinuation?.historicalSteps.includes(step)) {
    if (!checkpoint.landmarkReviewParentAuthority) engineSiteFail('engine_landmark_review_continuation_parent_changed');
    return checkpoint.landmarkReviewParentAuthority;
  }
  if (checkpoint.authority.coverContinuation?.historicalSteps.includes(step)) {
    if (!checkpoint.coverParentAuthority) engineSiteFail('engine_cover_continuation_parent_changed');
    return checkpoint.coverParentAuthority;
  }
  if (checkpoint.authority.frameReviewContinuation?.historicalSteps.includes(step)) {
    if (!checkpoint.frameReviewParentAuthority) engineSiteFail('engine_frame_review_continuation_parent_changed');
    return checkpoint.frameReviewParentAuthority;
  }
  if (checkpoint.authority.qaFrameSweep?.historicalSteps.includes(step)) {
    if (!checkpoint.qaFrameSweepParentAuthority) engineSiteFail('engine_qa_frame_sweep_parent_changed');
    return checkpoint.qaFrameSweepParentAuthority;
  }
  if (checkpoint.authority.qaFrameRepair?.historicalSteps.includes(step)) {
    if (!checkpoint.qaFrameRepairParentAuthority) engineSiteFail('engine_qa_frame_repair_parent_changed');
    return checkpoint.qaFrameRepairParentAuthority;
  }
  // The generic same-order chain: a step a generation's parent bought stays on that parent's authority (its exact digest).
  const owner = sameOrderOwner(checkpoint.authority.sameOrderContinuations, step);
  if (owner) {
    const parent = checkpoint.sameOrderParentAuthorities?.[owner.generation - 1];
    if (!parent || authorityDigest(parent) !== owner.parentAuthoritySha256) engineSiteFail('engine_same_order_continuation_parent_changed');
    return parent;
  }
  return checkpoint.authority;
}
