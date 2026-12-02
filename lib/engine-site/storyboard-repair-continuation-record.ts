import 'server-only';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { authorityDigest, engineOrderAuthoritySchema, engineSiteFail } from './contract';
import { STORYBOARD_REPAIR_CONTINUATION_KIND, storyboardRepairContinuationKey } from './storyboard-repair-continuation-policy';

export const storyboardRepairContinuationRecordSchema = z.object({
  authority: engineOrderAuthoritySchema, parentCheckpoint: z.object({ authority: engineOrderAuthoritySchema }).passthrough(),
  actorId: z.string().min(1), grantSha256: z.string().regex(/^[a-f0-9]{64}$/), deliveryFence: z.number().int().positive(),
  dispatch: z.object({ version: z.literal('vercel-qa-queue/v1'), deploymentId: z.string().regex(/^dpl_[A-Za-z0-9]+$/),
    policySha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
}).strict();

/**
 * The append-only successor receipt, re-validated on every read. The parent is the held storyboard successor: its storyboard binding (and the
 * story-review binding it kept) are inherited unchanged, never replaced.
 */
export async function readStoryboardRepairContinuationRecord(db: Pick<Prisma.TransactionClient, 'atomicOperationReceipt'>, orderId: string) {
  const row = await db.atomicOperationReceipt.findUnique({ where: { operationKey: storyboardRepairContinuationKey(orderId) } });
  if (!row) return null;
  const parsed = z.object({ value: storyboardRepairContinuationRecordSchema }).strict().safeParse(row.result);
  if (!parsed.success) engineSiteFail('engine_storyboard_repair_continuation_record_changed');
  const record = parsed.data.value, binding = record.authority.storyboardRepairContinuation, parent = record.parentCheckpoint.authority;
  if (!binding || row.kind !== STORYBOARD_REPAIR_CONTINUATION_KIND || row.orderId !== orderId || record.authority.orderId !== orderId ||
      row.payloadHash !== hashOperationPayload(record) || record.dispatch.policySha256 !== record.authority.policySha256 ||
      parent.orderId !== orderId || parent.storyboardRepairContinuation || !parent.storyboardContinuation || parent.appearanceContinuation ||
      parent.storyContinuation || parent.coverContinuation || authorityDigest(parent) !== binding.parentAuthoritySha256 ||
      canonicalHash(parent.storyboardContinuation) !== canonicalHash(record.authority.storyboardContinuation ?? null) ||
      canonicalHash(parent.storyReviewContinuation ?? null) !== canonicalHash(record.authority.storyReviewContinuation ?? null) ||
      canonicalHash(record.parentCheckpoint) !== binding.parentCheckpointSha256)
    engineSiteFail('engine_storyboard_repair_continuation_record_changed');
  return record;
}
