import 'server-only';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { authorityDigest, engineSiteFail } from './contract';
import { FRAME_REVIEW_CONTINUATION_KIND, frameReviewContinuationKey } from './frame-review-materiality';
import { landmarkReviewContinuationRecordSchema } from './landmark-review-continuation-record';

export async function readFrameReviewContinuationRecord(db: Pick<Prisma.TransactionClient, 'atomicOperationReceipt'>, orderId: string) {
  const row = await db.atomicOperationReceipt.findUnique({ where: { operationKey: frameReviewContinuationKey(orderId) } });
  if (!row) return null;
  const parsed = z.object({ value: landmarkReviewContinuationRecordSchema }).strict().safeParse(row.result);
  if (!parsed.success) engineSiteFail('engine_frame_review_continuation_record_changed');
  const record = parsed.data.value, binding = record.authority.frameReviewContinuation, parent = record.parentCheckpoint.authority;
  if (!binding || row.kind !== FRAME_REVIEW_CONTINUATION_KIND || row.orderId !== orderId || record.authority.orderId !== orderId ||
      row.payloadHash !== hashOperationPayload(record) || record.dispatch.policySha256 !== record.authority.policySha256 ||
      parent.orderId !== orderId || !parent.landmarkReviewContinuation || parent.frameReviewContinuation || parent.frameReviewMateriality ||
      authorityDigest(parent) !== binding.parentAuthoritySha256 || canonicalHash(record.parentCheckpoint) !== binding.parentCheckpointSha256)
    engineSiteFail('engine_frame_review_continuation_record_changed');
  return record;
}
