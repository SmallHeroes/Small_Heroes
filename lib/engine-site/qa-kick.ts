import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { ENGINE_SITE_PROTOCOL } from './contract';
import { engineSiteCheckoutEnabled } from './offer';
import { startEnginePersonalJob } from './personal-jobs';
import { configuredEngineSpendPolicy, engineQaQueueBinding, type EngineSpendPolicy } from './platform-policy';
import { parseEngineCheckpoint } from './durable-worker';
import { matchesEngineQaQueuePayment } from './qa-fake-payment';
import { mayAcceptSealedQaBook } from './qa-sealed-acceptance';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaScope, isEngineQaOrder } from './qa-order-policy';

const TERMINAL = new Set(['done', 'failed', 'engine_site_accept', 'engine_site_review', 'engine_site_operator', 'engine_site_terminal']);
const STALE_MS = 90_000;
/** Queue mode: no live lease and no job update for this long means the chain stopped (longer than every scheduled delay and redelivery). */
export const ENGINE_QA_QUEUE_STALE_MS = 15 * 60_000;
/** Queue mode: a committed simulated payment whose first wake never created a job. */
export const ENGINE_QA_QUEUE_NO_JOB_MS = 60_000;
/** Queue mode only: a sealed book at accept is runnable (its free acceptance is re-queued); review, operator and terminal rows are not. */
const QUEUE_TERMINAL = new Set(['done', 'failed', 'engine_site_review', 'engine_site_operator', 'engine_site_terminal']);

/**
 * QA Preview stand-in for the production crons (Vercel runs crons on Production only). When the QA parent's own
 * status page polls, recover a simulated payment that committed without a job, or wake a job whose
 * self-chain went quiet (no live lease, no update for 90 s). Only the existing worker can dispatch a paid call.
 */
export async function kickEngineQaOrder(db: PrismaClient, orderId: string, userId: string, wake: (orderId: string) => void, now = Date.now()) {
  const qa = engineQaScope();
  if (!qa || userId !== qa.parentId) return 'not_qa' as const;
  const policy = (() => { try { return configuredEngineSpendPolicy(); } catch { return null; } })();
  if (!policy) return 'idle' as const;
  if (policy.qaWorkerDispatch) return restartStalledQaQueue(db, orderId, qa, policy, now);
  const order = await db.order.findUnique({ where: { id: orderId }, select: {
    id: true, frozenProductVersion: true, userId: true, selectedVoice: true, status: true,
    paymentProvider: true, paymentId: true, paymeTransactionId: true,
    deliveryHoldReason: true, manualReviewRequired: true, wizardSession: { select: { sessionId: true } }, generationJob: true } });
  const sessionId = order?.wizardSession?.sessionId;
  if (order?.frozenProductVersion !== ENGINE_SITE_PROTOCOL || !isEngineQaOrder(qa, order, sessionId)) return 'not_qa' as const;
  if (!['paid', 'generating'].includes(order.status) || order.deliveryHoldReason !== null || order.manualReviewRequired)
    return 'idle' as const;
  const job = order.generationJob;
  if (!job) {
    if (order.status !== 'paid' || order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER ||
        !engineOrderPaymentAccepted(order, sessionId) || !engineSiteCheckoutEnabled()) return 'idle' as const;
    const { recoverEnginePaidJob } = await import('./fulfillment');
    const recovery = await recoverEnginePaidJob(db, orderId,
      id => startEnginePersonalJob(db, id, policy), wake);
    return recovery.status;
  }
  if (!['pending', 'running'].includes(job.status) || TERMINAL.has(job.currentStage ?? '')) return 'idle' as const;
  const leased = job.lockedBy !== null && job.leaseExpiresAt !== null && job.leaseExpiresAt.getTime() > now;
  if (leased || now - job.updatedAt.getTime() < STALE_MS) return 'running' as const;
  wake(orderId);
  return 'woken' as const;
}

/**
 * The operator review screen's read: the same provider-free delivery recovery as the parent's status kick (an approved book on its
 * review hold, or a ready book's pending email), so an approval interrupted in the operator's own tab recovers on its refresh. Queue
 * mode and QA orders only; never generation (paid/generating orders are left to the parent's status kick).
 */
export async function kickEngineQaDelivery(db: PrismaClient, orderId: string, now = Date.now()) {
  const qa = engineQaScope();
  if (!qa) return 'not_qa' as const;
  const policy = (() => { try { return configuredEngineSpendPolicy(); } catch { return null; } })();
  if (!policy?.qaWorkerDispatch) return 'idle' as const;
  const order = await db.order.findUnique({ where: { id: orderId }, select: { status: true } });
  if (order?.status !== 'ready' && order?.status !== 'needs_human_qa') return 'idle' as const;
  return restartStalledQaQueue(db, orderId, qa, policy, now);
}

/**
 * Queue mode has no Preview cron. A runnable order whose chain stopped (a lost first wake, a dropped successor) gets one new wake per
 * stalled state: its epoch is the stalled row's last update, so repeated polls of the same stall share one idempotency key. The wake
 * passes every ordinary queue fence (deployment, policy digest, payment binding, lease, meter); only the existing worker calls providers.
 */
async function restartStalledQaQueue(db: PrismaClient, orderId: string, qa: NonNullable<ReturnType<typeof engineQaScope>>,
  policy: EngineSpendPolicy, now: number) {
  const binding = engineQaQueueBinding(policy);
  if (!binding) return 'idle' as const;
  const order = await db.order.findUnique({ where: { id: orderId }, select: {
    id: true, frozenProductVersion: true, userId: true, selectedVoice: true, status: true,
    paymentProvider: true, paymentId: true, paymeTransactionId: true,
    deliveryHoldReason: true, manualReviewRequired: true, wizardSession: { select: { sessionId: true } }, generationJob: true } });
  const sessionId = order?.wizardSession?.sessionId;
  if (order?.frozenProductVersion !== ENGINE_SITE_PROTOCOL || !isEngineQaOrder(qa, order, sessionId)) return 'not_qa' as const;
  // qa-book-email-self-send/v3: a ready book whose email is still pending re-publishes its one retry wake (same key as any earlier
  // publisher of that pending state, so a live chain is not duplicated; a lost publish is recreated).
  if (order.status === 'ready') {
    if (order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER || !engineOrderPaymentAccepted(order, sessionId)) return 'idle' as const;
    const { enqueueEngineQaEmailRetry } = await import('./qa-queue');
    return await enqueueEngineQaEmailRetry(db, orderId) ? 'enqueued' as const : 'idle' as const;
  }
  // An approved book still on its operator-review hold (its approval's reconcile faulted or the request died after the commit): one
  // provider-free reconcile wake, keyed by the approval, so every poll of the same state shares one idempotency key.
  if (order.status === 'needs_human_qa' && order.deliveryHoldReason === 'engine_site_hold:operator_review') {
    if (order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER || !engineOrderPaymentAccepted(order, sessionId)) return 'idle' as const;
    const { enqueueEngineQaReconcileRetry, latestQaApprovalAt } = await import('./qa-queue');
    if (await latestQaApprovalAt(db, orderId) === null) return 'idle' as const;
    return await enqueueEngineQaReconcileRetry(db, orderId) ? 'enqueued' as const : 'idle' as const;
  }
  if (!['paid', 'generating'].includes(order.status) || order.deliveryHoldReason !== null || order.manualReviewRequired ||
      order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER || !engineOrderPaymentAccepted(order, sessionId)) return 'idle' as const;
  const job = order.generationJob;
  let epoch: number;
  if (!job) {
    // The queue-bound payment receipt is the moment its first wake was due.
    const paid = await db.atomicOperationReceipt.findFirst({ where: { orderId, kind: 'engine_site_qa_queue_payment_v1' } });
    const paidAt = paid?.createdAt?.getTime();
    if (order.status !== 'paid' || !paidAt || now - paidAt < ENGINE_QA_QUEUE_NO_JOB_MS) return 'running' as const;
    epoch = paidAt;
  } else {
    if (!['pending', 'running'].includes(job.status) || QUEUE_TERMINAL.has(job.currentStage ?? '')) return 'idle' as const;
    // A sealed book waits for free acceptance (production-worker.ts). Only that runnable checkpoint, never another accept-stage row.
    if (job.currentStage === 'engine_site_accept') {
      let checkpoint: ReturnType<typeof parseEngineCheckpoint>;
      try { checkpoint = parseEngineCheckpoint(job.pipelineCache); } catch { return 'idle' as const; }
      if (checkpoint.phase !== 'accept' || !checkpoint.outputs.materialized_book) return 'idle' as const;
    }
    const leased = job.lockedBy !== null && job.leaseExpiresAt !== null && job.leaseExpiresAt.getTime() > now;
    if (leased || now - job.updatedAt.getTime() < ENGINE_QA_QUEUE_STALE_MS) return 'running' as const;
    epoch = job.updatedAt.getTime();
  }
  // The callback runs only an order whose durable payment receipt names this deployment and policy: never publish one it will drop.
  const { enqueueEngineQaOrder, enqueueSealedQaAcceptance } = await import('./qa-queue');
  if (!await matchesEngineQaQueuePayment(db, orderId, binding)) {
    if (!await mayAcceptSealedQaBook(db, orderId, now)) return 'deployment_changed' as const;
    await enqueueSealedQaAcceptance(orderId, binding, epoch);
  } else {
    await enqueueEngineQaOrder(orderId, binding, epoch);
  }
  return 'enqueued' as const;
}
