import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { send } from '@vercel/queue';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { canonicalHash } from '@/lib/canonical-json';
import { ENGINE_SITE_PROTOCOL } from './contract';
import { parseEngineCheckpoint } from './durable-worker';
import { ENGINE_ORDER_ABSOLUTE_DEADLINE_MS, engineAbsoluteDeadlineExpired } from './execution-deadlines';
import { engineRecoveryKey, recordEngineInfrastructureFault } from './failure-policy';
import { engineFulfillmentEnabled, engineQaBookEmailRetryDelay, engineSiteOrigin, failEngineOrder, reconcileEngineBook, recoverEnginePaidJob } from './fulfillment';

import { productionEnginePrivateStorage } from './private-storage';
import { mayAcceptSealedQaBook } from './qa-sealed-acceptance';
import { reconcileEngineGeneration } from './generation-backstop';
import { engineSiteCheckoutEnabled } from './offer';
import { startEnginePersonalJob } from './personal-jobs';
import { configuredEngineSpendPolicy, ENGINE_QA_QUEUE_DISPATCH, engineQaQueueBinding, type EngineQaQueueBinding, type EngineSpendPolicy } from './platform-policy';
import { runQueuedQaPersonalWorker } from './production-worker';
import { matchesEngineQaQueuePayment } from './qa-fake-payment';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaScope } from './qa-order-policy';
import { sendBookReadyEmail } from '@/backend/lib/email';

export const ENGINE_QA_QUEUE_TOPIC = 'engine-qa-book-v1';
/** Must equal the queue route's region in vercel.json (a test pins the two together). */
export const ENGINE_QA_QUEUE_REGION = 'iad1';
const POLL_SECONDS = 15;
const BACKOFF_SECONDS = 30;
const MAX_SECONDS = ENGINE_ORDER_ABSOLUTE_DEADLINE_MS / 1000;

const wakeSchema = z.object({
  version: z.literal(ENGINE_QA_QUEUE_DISPATCH),
  deploymentId: z.string().regex(/^dpl_[A-Za-z0-9]+$/),
  policySha256: z.string().regex(/^[a-f0-9]{64}$/),
  orderId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/),
  hop: z.number().int().min(0).max(MAX_SECONDS),
  /** A restart of a stopped chain (operator resume or a stalled-order kick): a distinct idempotency key, the same order fences. */
  epoch: z.number().int().positive().optional(),
  acceptanceOnly: z.literal(true).optional(),
}).strict();
type Wake = z.infer<typeof wakeSchema>;
const signedWakeSchema = z.object({ wake: wakeSchema, mac: z.string().regex(/^[a-f0-9]{64}$/) }).strict();

function mac(wake: Wake) {
  return createHmac('sha256', process.env.GENERATION_SECRET!.trim()).update(canonicalHash(wake)).digest();
}

async function publish(wake: Wake, delaySeconds: number) {
  await send(ENGINE_QA_QUEUE_TOPIC, { wake, mac: mac(wake).toString('hex') }, {
    idempotencyKey: canonicalHash(wake), delaySeconds, retentionSeconds: MAX_SECONDS + 3600,
    // engine-qa-queue-region/v1: every publisher (the fra1 payment, status and reconcile routes, and the iad1 consumer's own successor
    // wakes) sends to the consumer's single region, so messages and idempotency keys live in one regional store (QA P2-2).
    region: ENGINE_QA_QUEUE_REGION,
  });
}

export function enqueueEngineQaOrder(orderId: string, binding: EngineQaQueueBinding, epoch?: number) {
  return publish(wakeSchema.parse({ ...binding, orderId, hop: 0, ...(epoch !== undefined ? { epoch } : {}) }), 0);
}

export function enqueueSealedQaAcceptance(orderId: string, binding: EngineQaQueueBinding, epoch: number) {
  return publish(wakeSchema.parse({ ...binding, orderId, hop: 0, epoch, acceptanceOnly: true }), 0);
}

/**
 * qa-book-email-self-send/v3: Preview has no outbox cron, so a ready QA book's pending email retries through this queue. Every
 * publisher (reconcile outside a wake, a wake that handled the book, the parent's status kick) publishes the same wake for one pending
 * state: hop 0, epoch = the moment the row is next due. One state, one queue idempotency key; nothing forks.
 */
export async function enqueueEngineQaEmailRetry(db: PrismaClient, orderId: string) {
  const binding = engineQaQueueBinding(configuredEngineSpendPolicy());
  const pending = binding ? await engineQaBookEmailRetryDelay(db, orderId) : null;
  if (!binding || !pending) return false;
  await publish(wakeSchema.parse({ ...binding, orderId, hop: 0, epoch: pending.dueMs }), pending.seconds);
  return true;
}

/** The time of the order's latest operator decision when it is an approval, else null. Reconcile re-validates the full history. */
export async function latestQaApprovalAt(db: PrismaClient, orderId: string) {
  const rows = await db.atomicOperationReceipt.findMany({ where: { orderId, kind: 'engine_site_operator_review_v1' },
    select: { result: true, createdAt: true } });
  let latest: { sequence: number; decision: unknown; at: number } | null = null;
  for (const row of rows) {
    const decision = (row.result as { value?: { decision?: { sequence?: unknown; decision?: unknown } } } | null)?.value?.decision;
    if (typeof decision?.sequence !== 'number') continue;
    if (!latest || decision.sequence > latest.sequence) latest = { sequence: decision.sequence, decision: decision.decision, at: row.createdAt.getTime() };
  }
  return latest?.decision === 'approve' ? latest.at : null;
}

/**
 * An approval (or another reconcile outside a wake) that ended on a transient fault: one wake that reruns reconcile when the fault's
 * retry is due. Only a qa_fake order; the wake runs the provider-free reconcile branch below, bounded by ENGINE_INFRA_MAX_FAILURES
 * (the third fault parks the order on an infrastructure hold, which that branch does not run).
 */
export async function enqueueEngineQaReconcileRetry(db: PrismaClient, orderId: string) {
  const binding = engineQaQueueBinding(configuredEngineSpendPolicy());
  if (!binding) return false;
  const order = await db.order.findUnique({ where: { id: orderId }, select: { paymentProvider: true } });
  if (order?.paymentProvider !== ENGINE_QA_FAKE_PROVIDER) return false;
  const fault = await db.wizardSession.findUnique({ where: { sessionId: engineRecoveryKey(orderId, 'fulfillment') } });
  const nextAt = (fault?.data as { nextAt?: number } | null)?.nextAt, now = Date.now();
  // Every root of one approved book's reconcile chain (the approval's own follow-up, any status or review kick) is keyed by that
  // approval, so publishers never fork it; it is due when the pending fault's retry is (or now). Without an approval: the fault's time.
  const pendingAt = typeof nextAt === 'number' && nextAt > now ? nextAt : null;
  const approvedAt = await latestQaApprovalAt(db, orderId);
  const epoch = approvedAt ?? pendingAt ?? now + BACKOFF_SECONDS * 1000;
  const dueAt = pendingAt ?? (approvedAt !== null ? now : epoch);
  await publish(wakeSchema.parse({ ...binding, orderId, hop: 0, epoch }), Math.max(1, Math.ceil((dueAt - now) / 1000) + 1));
  return true;
}

/** Inside a wake: publish the pending email's retry before this wake acks (a publish failure redelivers the wake). A wake that
 * arrived before its row was due (same pending state) continues its own chain on the next hop instead of reusing a spent key. */
async function continueQaBookEmail(db: PrismaClient, wake: Wake, binding: EngineQaQueueBinding): Promise<null> {
  const pending = await engineQaBookEmailRetryDelay(db, wake.orderId);
  if (!pending) return null;
  const sameState = wake.epoch === pending.dueMs && !wake.acceptanceOnly;
  await publish(wakeSchema.parse({ ...binding, orderId: wake.orderId, hop: sameState ? wake.hop + 1 : 0, epoch: pending.dueMs }), pending.seconds);
  return null;
}

const qaEmailPorts = () => ({ storage: productionEnginePrivateStorage(), origin: engineSiteOrigin(), acceptanceBudgetMs: 160_000,
  sendBookEmail: sendBookReadyEmail, emailRetry: 'caller' as const });

async function nextDelay(db: PrismaClient, wake: Wake, policy: EngineSpendPolicy, binding: EngineQaQueueBinding): Promise<number | null> {
  // A redelivered acceptance wake whose book already committed ready is no longer sealed-acceptable; it continues as that book's email
  // wake below (the ready branch) and runs nothing else.
  if (wake.acceptanceOnly && engineFulfillmentEnabled() && await mayAcceptSealedQaBook(db, wake.orderId)) {
    // qa-book-email-self-send (reconcile gates the sender to the fake-payment Preview); this wake owns the email's retry.
    const result = await reconcileEngineBook(db, wake.orderId, qaEmailPorts());
    if (result.status === 'acceptance_pending') return 2;
    if (result.status === 'ready' || result.status === 'delivery_in_progress') return continueQaBookEmail(db, wake, binding);
    return ['retry_scheduled', 'busy'].includes(result.status) ? BACKOFF_SECONDS : null;
  }
  const order = await db.order.findUnique({ where: { id: wake.orderId }, include: {
    wizardSession: { select: { sessionId: true } }, generationJob: true,
  } });
  if (!order || order.frozenProductVersion !== ENGINE_SITE_PROTOCOL || order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER ||
      !engineOrderPaymentAccepted(order, order.wizardSession?.sessionId)) return null;
  // qa-book-email-self-send/v3: a ready book's email. Free (no generation provider), so it is not pinned to the deployment that took
  // the payment: a replacement Preview that accepted a sealed book also delivers it. Reconcile is the cron's rebind path (a row a
  // transient send-time fault blocked is rescheduled), then one scoped drain; the retry wake is published before this wake acks.
  // An approved book still on its own review hold (its approval's reconcile hit a transient fault) reruns the same provider-free
  // reconcile; without an approval reconcile only re-reports operator_review and the chain ends.
  if (order.status === 'ready' || order.status === 'needs_human_qa' && order.deliveryHoldReason === 'engine_site_hold:operator_review') {
    if (!engineFulfillmentEnabled()) return null;
    const result = await reconcileEngineBook(db, order.id, qaEmailPorts());
    if (result.status === 'acceptance_pending') return 2;
    if (result.status === 'retry_scheduled' || result.status === 'busy') return BACKOFF_SECONDS;
    return continueQaBookEmail(db, wake, binding);
  }
  if (wake.acceptanceOnly || !await matchesEngineQaQueuePayment(db, order.id, binding)) return null;

  const id = order.id, job = order.generationJob;
  const checkpoint = job ? parseEngineCheckpoint(job.pipelineCache) : null;
  if (checkpoint && (checkpoint.authority.orderId !== id || checkpoint.authority.policySha256 !== binding.policySha256 ||
      checkpoint.authority.sourceRevision !== policy.sourceRevision)) return null;

  const runnable = ['paid', 'generating'].includes(order.status) && order.deliveryHoldReason === null && !order.manualReviewRequired;
  // A delivery lost after the terminal checkpoint should still finalize this order once.
  const terminalUnfinalized = checkpoint?.phase === 'held' && order.deliveryHoldReason === 'engine_site_hold:worker_failed';
  // A live lease means a worker is still inside its invocation. Wait for it only while this chain has work left after it: a runnable
  // order, or a terminal checkpoint to finalize once. A committed operator park (any other non-runnable order) ends the chain now,
  // even before the worker's separate lease release.
  if (job?.lockedBy && job.leaseExpiresAt && job.leaseExpiresAt.getTime() > Date.now()) return runnable || terminalUnfinalized ? POLL_SECONDS : null;
  if (terminalUnfinalized) {
    await failEngineOrder(db, id, order.lastError ?? 'engine_worker_failed');
    return null;
  }
  if (!runnable) return null;
  if (!job) {
    if (engineAbsoluteDeadlineExpired(order.createdAt)) {
      await failEngineOrder(db, id, 'engine_generation_deadline');
      return null;
    }
    if (!engineSiteCheckoutEnabled()) return null;
    const recovered = await recoverEnginePaidJob(db, id, orderId => startEnginePersonalJob(db, orderId, policy), () => {});
    return recovered.status === 'job_recovered' ? 2 :
      ['retry_scheduled', 'busy'].includes(recovered.status) ? BACKOFF_SECONDS : null;
  }

  if (checkpoint?.phase !== 'accept') {
    const gate = await reconcileEngineGeneration(db, id, new Date(), policy.sourceRevision);
    if (gate.status === 'long') {
      const fault = await recordEngineInfrastructureFault(db, id, 'qa_queue_executor', Error('engine_qa_queue_unexpected_long_step'));
      return ['retry_scheduled', 'busy'].includes(fault.status) ? BACKOFF_SECONDS : null;
    }
    if (gate.status === 'busy' || gate.status === 'retry_scheduled') return BACKOFF_SECONDS;
    if (gate.status !== 'dispatch') return null;
  } else if (engineAbsoluteDeadlineExpired(new Date(checkpoint.authority.coverContinuation?.activatedAt ??
      checkpoint.authority.storyContinuation?.activatedAt ?? job.createdAt.getTime()))) {
    const fault = await recordEngineInfrastructureFault(db, id, 'fulfillment', Error('engine_qa_queue_acceptance_deadline'));
    return ['retry_scheduled', 'busy'].includes(fault.status) ? BACKOFF_SECONDS : null;
  }

  const result = await runQueuedQaPersonalWorker(db, id);
  // A book that just became ready may have a pending email (the worker's reconcile leaves its retry to this wake).
  if (result.kind === 'progress') return result.phase === 'accept' || result.phase === 'done' ? continueQaBookEmail(db, wake, binding) : 2;
  if (result.kind === 'pending' || result.kind === 'busy') return POLL_SECONDS;
  // A committed terminal failure or operator park ends this chain; only an uncommitted hold (failed write, lost fence) retries.
  if (result.kind === 'held') return result.terminalWritten || result.operatorParked ? null : BACKOFF_SECONDS;
  // The runnable stage may now be the long-executor park. The backstop reports it on the next delivery.
  return result.kind === 'long_step_required' ? BACKOFF_SECONDS : null;
}

/** Ack the current wake only after its successor is durably enqueued. The DB owns paid-call deduplication. */
export async function handleEngineQaQueueWake(db: PrismaClient, payload: unknown) {
  const parsed = signedWakeSchema.safeParse(payload);
  if (!parsed.success || engineQaScope()?.payment !== 'fake') return;
  let policy: EngineSpendPolicy;
  try { policy = configuredEngineSpendPolicy(); } catch { return; }
  const binding = engineQaQueueBinding(policy);
  const { wake, mac: signature } = parsed.data;
  if (!binding || wake.deploymentId !== binding.deploymentId || wake.policySha256 !== binding.policySha256 ||
      !timingSafeEqual(mac(wake), Buffer.from(signature, 'hex'))) return;

  const delay = await nextDelay(db, wake, policy, binding);
  if (delay !== null) await publish(wakeSchema.parse({ ...wake, hop: wake.hop + 1 }), delay);
}
