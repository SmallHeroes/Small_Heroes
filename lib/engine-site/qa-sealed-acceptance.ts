import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { authorityDigest, digestSchema, ENGINE_SITE_PROTOCOL, identifierSchema } from './contract';
import { parseEngineCheckpoint } from './durable-worker';
import { engineOrderPaymentAccepted, engineQaScope, ENGINE_QA_FAKE_PROVIDER } from './qa-order-policy';
import { matchesEngineQaQueuePayment } from './qa-fake-payment';
import { engineAbsoluteDeadlineExpired } from './execution-deadlines';
import { ENGINE_INFRA_SCOPE } from './failure-policy';

const grantSchema = z.object({
  orderId: identifierSchema,
  authoritySha256: digestSchema,
  materializedAssetId: z.string().uuid(),
  previousDispatch: z.object({
    version: z.literal('vercel-qa-queue/v1'),
    deploymentId: z.string().regex(/^dpl_[A-Za-z0-9]+$/),
    policySha256: digestSchema,
  }).strict(),
}).strict();

/** An old Preview's paid work stays pinned there. A new Preview may audit one already sealed QA book. */
export async function mayAcceptSealedQaBook(db: PrismaClient, orderId: string, now = Date.now(), resumeFulfillmentHold = false) {
  if (engineQaScope()?.payment !== 'fake' || !process.env.ENGINE_SITE_QA_SEALED_ACCEPTANCE) return false;
  let grant: z.infer<typeof grantSchema>;
  try { grant = grantSchema.parse(JSON.parse(process.env.ENGINE_SITE_QA_SEALED_ACCEPTANCE)); } catch { return false; }
  if (grant.orderId !== orderId) return false;
  const order = await db.order.findUnique({ where: { id: orderId }, include: {
    generationJob: true, wizardSession: { select: { sessionId: true } },
  } });
  const job = order?.generationJob;
  if (!order || order.frozenProductVersion !== ENGINE_SITE_PROTOCOL || order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER ||
      !engineOrderPaymentAccepted(order, order.wizardSession?.sessionId) || !job || job.status !== 'running' ||
      (job.lockedBy && job.leaseExpiresAt && job.leaseExpiresAt.getTime() > now) ||
      engineAbsoluteDeadlineExpired(job.createdAt, now)) return false;
  if (resumeFulfillmentHold) {
    if (order.status !== 'needs_human_qa' || order.deliveryHoldReason !== 'engine_site_hold:infrastructure' ||
        !order.manualReviewRequired || job.currentStage !== 'engine_site_operator') return false;
    const fault = await db.exceptionCase.findUnique({ where: { activeKey: orderId + ':' + ENGINE_INFRA_SCOPE } });
    if (fault?.status !== 'open' || (fault.resolution as { domain?: string } | null)?.domain !== 'fulfillment') return false;
  } else if (order.status !== 'generating' || order.deliveryHoldReason !== null || order.manualReviewRequired ||
      job.currentStage !== 'engine_site_accept') return false;
  let checkpoint;
  try { checkpoint = parseEngineCheckpoint(job.pipelineCache); } catch { return false; }
  return checkpoint.phase === 'accept' && !checkpoint.waiting && !checkpoint.authority.qaFrameSweep && !checkpoint.authority.qaFrameRepair &&
    checkpoint.authority.orderId === orderId && checkpoint.ownerId === order.userId &&
    checkpoint.outputs.materialized_book === grant.materializedAssetId && authorityDigest(checkpoint.authority) === grant.authoritySha256 &&
    checkpoint.authority.policySha256 === grant.previousDispatch.policySha256 &&
    await matchesEngineQaQueuePayment(db, orderId, grant.previousDispatch);
}
