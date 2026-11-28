import 'server-only';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { authorityDigest, engineSiteFail, type EngineOrderAuthority } from './contract';
import { landmarkReviewContinuationRecordSchema } from './landmark-review-continuation-record';
import { QA_FRAME_SWEEP_RECORD, qaFrameSweepKey } from './qa-frame-sweep-policy';

export function qaFrameSweepRebasedAuthorityMatches(authority: EngineOrderAuthority, parent: EngineOrderAuthority) {
  const { qaFrameSweep, sourceRevision, policySha256, ...fixed } = authority;
  const { sourceRevision: oldRevision, policySha256: oldPolicy, ...original } = parent;
  return !!qaFrameSweep && !parent.qaFrameSweep && canonicalHash(fixed) === canonicalHash(original);
}

export async function readQaFrameSweepRecord(db: Pick<Prisma.TransactionClient, 'atomicOperationReceipt'>, orderId: string) {
  const row = await db.atomicOperationReceipt.findUnique({ where: { operationKey: qaFrameSweepKey(orderId) } });
  if (!row) return null;
  const parsed = z.object({ value: landmarkReviewContinuationRecordSchema }).strict().safeParse(row.result);
  if (!parsed.success) engineSiteFail('engine_qa_frame_sweep_record_changed');
  const record = parsed.data.value;
  const parent = record.parentCheckpoint.authority, sweep = record.authority.qaFrameSweep;
  if (!sweep || !qaFrameSweepRebasedAuthorityMatches(record.authority, parent) || !parent.frameReviewContinuation ||
      row.kind !== QA_FRAME_SWEEP_RECORD || row.orderId !== orderId || record.authority.orderId !== orderId ||
      record.dispatch.policySha256 !== record.authority.policySha256 || row.payloadHash !== hashOperationPayload(record) ||
      sweep.parentAuthoritySha256 !== authorityDigest(parent) || sweep.parentCheckpointSha256 !== canonicalHash(record.parentCheckpoint))
    engineSiteFail('engine_qa_frame_sweep_record_changed');
  return record;
}
