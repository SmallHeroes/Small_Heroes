import 'server-only';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { authorityDigest, engineOrderAuthoritySchema, engineSiteFail } from './contract';
import { STORYBOARD_CONTINUATION_KIND, storyboardContinuationKey } from './storyboard-continuation-policy';

export const storyboardContinuationRecordSchema = z.object({
  authority: engineOrderAuthoritySchema, parentCheckpoint: z.object({ authority: engineOrderAuthoritySchema }).passthrough(),
  actorId: z.string().min(1), grantSha256: z.string().regex(/^[a-f0-9]{64}$/), deliveryFence: z.number().int().positive(),
  dispatch: z.object({ version: z.literal('vercel-qa-queue/v1'), deploymentId: z.string().regex(/^dpl_[A-Za-z0-9]+$/),
    policySha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
}).strict();

/** The append-only successor receipt, re-validated on every read (kind, payload hash, parent binding, dispatch). */
export async function readStoryboardContinuationRecord(db: Pick<Prisma.TransactionClient, 'atomicOperationReceipt'>, orderId: string) {
  const row = await db.atomicOperationReceipt.findUnique({ where: { operationKey: storyboardContinuationKey(orderId) } });
  if (!row) return null;
  const parsed = z.object({ value: storyboardContinuationRecordSchema }).strict().safeParse(row.result);
  if (!parsed.success) engineSiteFail('engine_storyboard_continuation_record_changed');
  const record = parsed.data.value, binding = record.authority.storyboardContinuation, parent = record.parentCheckpoint.authority;
  // The successor keeps the parent's own story-review binding (if any) unchanged; it composes with no other continuation.
  if (!binding || row.kind !== STORYBOARD_CONTINUATION_KIND || row.orderId !== orderId || record.authority.orderId !== orderId ||
      row.payloadHash !== hashOperationPayload(record) || record.dispatch.policySha256 !== record.authority.policySha256 ||
      parent.orderId !== orderId || parent.storyboardContinuation || parent.appearanceContinuation || parent.storyContinuation ||
      parent.coverContinuation || authorityDigest(parent) !== binding.parentAuthoritySha256 ||
      canonicalHash(parent.storyReviewContinuation ?? null) !== canonicalHash(record.authority.storyReviewContinuation ?? null) ||
      canonicalHash(record.parentCheckpoint) !== binding.parentCheckpointSha256)
    engineSiteFail('engine_storyboard_continuation_record_changed');
  return record;
}
