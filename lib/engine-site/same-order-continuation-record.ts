import 'server-only';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { authorityDigest, engineOrderAuthoritySchema, engineSiteFail } from './contract';
import { SAME_ORDER_CONTINUATION_KIND, sameOrderContinuationKey } from './same-order-continuation-policy';

export const sameOrderContinuationRecordSchema = z.object({
  authority: engineOrderAuthoritySchema, parentCheckpoint: z.object({ authority: engineOrderAuthoritySchema }).passthrough(),
  actorId: z.string().min(1), grantSha256: z.string().regex(/^[a-f0-9]{64}$/), deliveryFence: z.number().int().positive(),
  dispatch: z.object({ version: z.literal('vercel-qa-queue/v1'), deploymentId: z.string().regex(/^dpl_[A-Za-z0-9]+$/),
    policySha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
}).strict();

/**
 * One generation's append-only receipt, re-validated on every read: its authority appends exactly one binding (this generation) to its
 * parent's, and keeps every other continuation of the parent byte-identical (fixed bindings and the earlier chain).
 */
export async function readSameOrderContinuationRecord(db: Pick<Prisma.TransactionClient, 'atomicOperationReceipt'>, orderId: string, generation: number) {
  const row = await db.atomicOperationReceipt.findUnique({ where: { operationKey: sameOrderContinuationKey(orderId, generation) } });
  if (!row) return null;
  const parsed = z.object({ value: sameOrderContinuationRecordSchema }).strict().safeParse(row.result);
  if (!parsed.success) engineSiteFail('engine_same_order_continuation_record_changed');
  const record = parsed.data.value, chain = record.authority.sameOrderContinuations ?? [], parent = record.parentCheckpoint.authority;
  const binding = chain[chain.length - 1], before = parent.sameOrderContinuations ?? [];
  const inherited = (a: typeof parent) => ({ storyReview: a.storyReviewContinuation ?? null, storyboard: a.storyboardContinuation ?? null,
    storyboardRepair: a.storyboardRepairContinuation ?? null, earlier: a.sameOrderContinuations ?? [] });
  if (!binding || binding.generation !== generation || chain.length !== generation || before.length !== generation - 1 ||
      row.kind !== SAME_ORDER_CONTINUATION_KIND || row.orderId !== orderId || record.authority.orderId !== orderId || parent.orderId !== orderId ||
      row.payloadHash !== hashOperationPayload(record) || record.dispatch.policySha256 !== record.authority.policySha256 ||
      authorityDigest(parent) !== binding.parentAuthoritySha256 || canonicalHash(record.parentCheckpoint) !== binding.parentCheckpointSha256 ||
      canonicalHash({ ...inherited(record.authority), earlier: chain.slice(0, -1) }) !== canonicalHash(inherited(parent)) ||
      parent.appearanceContinuation || parent.storyContinuation || parent.coverContinuation)
    engineSiteFail('engine_same_order_continuation_record_changed');
  return record;
}

/** The newest published generation of this order (0 when none), walking the append-only keys. */
export async function latestSameOrderGeneration(db: Pick<Prisma.TransactionClient, 'atomicOperationReceipt'>, orderId: string) {
  let generation = 0;
  while (generation < 20 && await db.atomicOperationReceipt.findUnique({ where: { operationKey: sameOrderContinuationKey(orderId, generation + 1) },
    select: { operationKey: true } })) generation++;
  return generation;
}
