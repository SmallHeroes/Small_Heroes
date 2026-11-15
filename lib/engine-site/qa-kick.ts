import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { ENGINE_SITE_PROTOCOL } from './contract';
import { engineSiteCheckoutEnabled } from './offer';
import { startEnginePersonalJob } from './personal-jobs';
import { configuredEngineSpendPolicy } from './platform-policy';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaScope, isEngineQaOrder } from './qa-order-policy';

const TERMINAL = new Set(['done', 'failed', 'engine_site_accept', 'engine_site_review', 'engine_site_operator', 'engine_site_terminal']);
const STALE_MS = 90_000;

/**
 * QA Preview stand-in for the production crons (Vercel runs crons on Production only). When the QA parent's own
 * status page polls, recover a simulated payment that committed without a job, or wake a job whose
 * self-chain went quiet (no live lease, no update for 90 s). Only the existing worker can dispatch a paid call.
 */
export async function kickEngineQaOrder(db: PrismaClient, orderId: string, userId: string, wake: (orderId: string) => void, now = Date.now()) {
  const qa = engineQaScope();
  if (!qa || userId !== qa.parentId) return 'not_qa' as const;
  const policy = (() => { try { return configuredEngineSpendPolicy(); } catch { return null; } })();
  if (!policy || policy.qaWorkerDispatch) return 'idle' as const;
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
