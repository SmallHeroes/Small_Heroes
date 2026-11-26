import 'server-only';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { engineOrderAuthoritySchema, engineSiteFail } from './contract';
import { STORY_CONTINUATION_KIND, storyContinuationKey } from './story-continuation-policy';

export const storyContinuationRecordSchema = z.object({
  authority: engineOrderAuthoritySchema, parentCheckpoint: z.unknown(), actorId: z.string().min(1),
  grantSha256: z.string().regex(/^[a-f0-9]{64}$/),
  deliveryFence: z.number().int().positive(), dispatch: z.object({ version: z.literal('vercel-qa-queue/v1'),
    deploymentId: z.string().regex(/^dpl_[A-Za-z0-9]+$/), policySha256: z.string().length(64) }).strict(),
}).strict();

export async function readStoryContinuationRecord(db: Pick<Prisma.TransactionClient, 'atomicOperationReceipt'>, orderId: string) {
  const row = await db.atomicOperationReceipt.findUnique({ where: { operationKey: storyContinuationKey(orderId) } });
  if (!row) return null;
  const parsed = z.object({ value: storyContinuationRecordSchema }).strict().safeParse(row.result);
  if (!parsed.success) engineSiteFail('engine_story_continuation_record_changed');
  const record = parsed.data.value, binding = record.authority.storyContinuation;
  if (!binding || row.kind !== STORY_CONTINUATION_KIND || row.orderId !== orderId || record.authority.orderId !== orderId ||
      row.payloadHash !== hashOperationPayload(record) || record.dispatch.policySha256 !== record.authority.policySha256 ||
      !record.parentCheckpoint || canonicalHash(record.parentCheckpoint) !== binding.parentCheckpointSha256)
    engineSiteFail('engine_story_continuation_record_changed');
  return record;
}

export function storyContinuationLedgerPin(rows: readonly { operationKey: string; kind: string; payloadHash: string; result: unknown }[]) {
  return canonicalHash(rows.map(row => ({ operationKey: row.operationKey, kind: row.kind,
    payloadHash: row.payloadHash, result: row.result })).sort((a, b) => a.operationKey.localeCompare(b.operationKey)));
}
