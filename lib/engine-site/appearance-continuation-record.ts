import 'server-only';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { authorityDigest, engineOrderAuthoritySchema, engineSiteFail } from './contract';
import { APPEARANCE_CONTINUATION_KIND, appearanceContinuationKey } from './appearance-continuation-policy';

export const appearanceContinuationRecordSchema = z.object({
  authority: engineOrderAuthoritySchema, parentCheckpoint: z.object({ authority: engineOrderAuthoritySchema }).passthrough(),
  actorId: z.string().min(1), grantSha256: z.string().regex(/^[a-f0-9]{64}$/), deliveryFence: z.number().int().positive(),
  dispatch: z.object({ version: z.literal('vercel-qa-queue/v1'), deploymentId: z.string().regex(/^dpl_[A-Za-z0-9]+$/),
    policySha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
}).strict();

export async function readAppearanceContinuationRecord(db: Pick<Prisma.TransactionClient, 'atomicOperationReceipt'>, orderId: string) {
  const row = await db.atomicOperationReceipt.findUnique({ where: { operationKey: appearanceContinuationKey(orderId) } });
  if (!row) return null;
  const parsed = z.object({ value: appearanceContinuationRecordSchema }).strict().safeParse(row.result);
  if (!parsed.success) engineSiteFail('engine_appearance_continuation_record_changed');
  const record = parsed.data.value, binding = record.authority.appearanceContinuation, parent = record.parentCheckpoint.authority;
  if (!binding || row.kind !== APPEARANCE_CONTINUATION_KIND || row.orderId !== orderId || record.authority.orderId !== orderId ||
      row.payloadHash !== hashOperationPayload(record) || record.dispatch.policySha256 !== record.authority.policySha256 ||
      parent.orderId !== orderId || parent.appearanceContinuation || parent.storyContinuation || parent.coverContinuation ||
      authorityDigest(parent) !== binding.parentAuthoritySha256 ||
      canonicalHash(record.parentCheckpoint) !== binding.parentCheckpointSha256)
    engineSiteFail('engine_appearance_continuation_record_changed');
  return record;
}
