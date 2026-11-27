import 'server-only';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { authorityDigest, engineOrderAuthoritySchema, engineSiteFail } from './contract';
import type { EngineCheckpoint } from './durable-worker';
import { COVER_CONTINUATION_KIND, coverContinuationKey } from './cover-continuation-policy';

export const coverContinuationRecordSchema = z.object({
  authority: engineOrderAuthoritySchema, parentCheckpoint: z.object({ authority: engineOrderAuthoritySchema }).passthrough(),
  actorId: z.string().min(1), grantSha256: z.string().regex(/^[a-f0-9]{64}$/),
  deliveryFence: z.number().int().positive(), dispatch: z.object({ version: z.literal('vercel-qa-queue/v1'),
    deploymentId: z.string().regex(/^dpl_[A-Za-z0-9]+$/), policySha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
}).strict();

export async function readCoverContinuationRecord(db: Pick<Prisma.TransactionClient, 'atomicOperationReceipt'>, orderId: string) {
  const row = await db.atomicOperationReceipt.findUnique({ where: { operationKey: coverContinuationKey(orderId) } });
  if (!row) return null;
  const parsed = z.object({ value: coverContinuationRecordSchema }).strict().safeParse(row.result);
  if (!parsed.success) engineSiteFail('engine_cover_continuation_record_changed');
  const record = parsed.data.value, binding = record.authority.coverContinuation, parent = record.parentCheckpoint.authority;
  if (!binding || row.kind !== COVER_CONTINUATION_KIND || row.orderId !== orderId || record.authority.orderId !== orderId ||
      row.payloadHash !== hashOperationPayload(record) || record.dispatch.policySha256 !== record.authority.policySha256 ||
      parent.orderId !== orderId || parent.coverContinuation || authorityDigest(parent) !== binding.parentAuthoritySha256 ||
      canonicalHash(record.parentCheckpoint) !== binding.parentCheckpointSha256)
    engineSiteFail('engine_cover_continuation_record_changed');
  return record;
}

/** Saved calls reconstruct their original wire. Newly admitted calls plan with the successor. */
export function coverPlanningAuthority(checkpoint: EngineCheckpoint, step: string) {
  if (!checkpoint.authority.coverContinuation?.historicalSteps.includes(step)) return checkpoint.authority;
  if (!checkpoint.coverParentAuthority) engineSiteFail('engine_cover_continuation_parent_changed');
  return checkpoint.coverParentAuthority;
}
