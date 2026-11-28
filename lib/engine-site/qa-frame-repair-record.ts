import 'server-only';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { authorityDigest, engineSiteFail, type EngineOrderAuthority } from './contract';
import { landmarkReviewContinuationRecordSchema } from './landmark-review-continuation-record';
import { QA_FRAME_REPAIR_RECORD, qaFrameRepairKey, qaFrameRepairSlots } from './qa-frame-repair-policy';

export function qaFrameRepairRebasedAuthorityMatches(authority: EngineOrderAuthority, parent: EngineOrderAuthority) {
  const { qaFrameRepair, sourceRevision, policySha256, budget, ...fixed } = authority;
  const { sourceRevision: oldRevision, policySha256: oldPolicy, budget: originalBudget, ...original } = parent;
  const steps = qaFrameRepair && qaFrameRepairSlots(originalBudget.steps, qaFrameRepair);
  return !!steps && !parent.qaFrameRepair && !!parent.qaFrameSweep &&
    authorityDigest(parent) === qaFrameRepair.parentAuthoritySha256 &&
    canonicalHash(fixed) === canonicalHash(original) && canonicalHash(budget) === canonicalHash({ ...originalBudget, steps });
}

export async function readQaFrameRepairRecord(db: Pick<Prisma.TransactionClient, 'atomicOperationReceipt'>, orderId: string) {
  const row = await db.atomicOperationReceipt.findUnique({ where: { operationKey: qaFrameRepairKey(orderId) } });
  if (!row) return null;
  const parsed = z.object({ value: landmarkReviewContinuationRecordSchema }).strict().safeParse(row.result);
  if (!parsed.success) engineSiteFail('engine_qa_frame_repair_record_changed');
  const record = parsed.data.value, repair = record.authority.qaFrameRepair;
  if (!repair || !qaFrameRepairRebasedAuthorityMatches(record.authority, record.parentCheckpoint.authority) ||
      row.kind !== QA_FRAME_REPAIR_RECORD || row.orderId !== orderId || record.authority.orderId !== orderId ||
      record.dispatch.policySha256 !== record.authority.policySha256 || row.payloadHash !== hashOperationPayload(record) ||
      repair.parentCheckpointSha256 !== canonicalHash(record.parentCheckpoint)) engineSiteFail('engine_qa_frame_repair_record_changed');
  return record;
}
