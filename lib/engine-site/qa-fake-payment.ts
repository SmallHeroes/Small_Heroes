import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import type { EngineQaQueueBinding } from './platform-policy';
import { engineSiteFail, ENGINE_SITE_PROTOCOL } from './contract';
import { engineSiteCheckoutPricing } from './offer';
import { assertEnginePrivateDatabase } from './private-assets';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaFakePaymentId, engineQaScope, isEngineQaOrder } from './qa-order-policy';
import { readStoryContinuationRecord } from './story-continuation-record';
import { readCoverContinuationRecord } from './cover-continuation-record';
import { readAppearanceContinuationRecord } from './appearance-continuation-record';
import { readStoryReviewContinuationRecord } from './story-review-continuation-record';
import { readStoryboardContinuationRecord } from './storyboard-continuation-record';
import { readStoryboardRepairContinuationRecord } from './storyboard-repair-continuation-record';
import { latestSameOrderGeneration, readSameOrderContinuationRecord } from './same-order-continuation-record';
import { readLandmarkReviewContinuationRecord } from './landmark-review-continuation-record';
import { readFrameReviewContinuationRecord } from './frame-review-continuation-record';
import { readQaFrameSweepRecord } from './qa-frame-sweep-record';
import { readQaFrameRepairRecord } from './qa-frame-repair-record';

const QUEUE_PAYMENT_KIND = 'engine_site_qa_queue_payment_v1';
const queuePaymentKey = (orderId: string) => `engine-site/v1/${orderId}/qa-queue-payment`;
const queuePaymentHash = (orderId: string, dispatch: EngineQaQueueBinding) => canonicalHash({ orderId, dispatch });

export async function originalEngineQaQueuePayment(db: Pick<PrismaClient, 'atomicOperationReceipt'>, orderId: string) {
  const row = await db.atomicOperationReceipt.findUnique({ where: { operationKey: queuePaymentKey(orderId) } });
  if (!row || row.orderId !== orderId || row.kind !== QUEUE_PAYMENT_KIND) return null;
  const binding = row.result as EngineQaQueueBinding | null;
  if (!binding || binding.version !== 'vercel-qa-queue/v1' || !/^dpl_[A-Za-z0-9]+$/.test(binding.deploymentId) ||
      !/^[a-f0-9]{64}$/.test(binding.policySha256) || row.payloadHash !== queuePaymentHash(orderId, binding)) return null;
  return binding;
}

export async function matchesEngineQaQueuePayment(db: Pick<PrismaClient, 'atomicOperationReceipt'>, orderId: string, dispatch: EngineQaQueueBinding | null) {
  const repair = await readQaFrameRepairRecord(db, orderId);
  if (repair) {
    if (!dispatch || canonicalHash(repair.dispatch) !== canonicalHash(dispatch)) return false;
    const payment = await originalEngineQaQueuePayment(db, orderId);
    return !!payment && canonicalHash(payment) === repair.authority.qaFrameRepair!.originalPaymentSha256;
  }
  const sweep = await readQaFrameSweepRecord(db, orderId);
  if (sweep) {
    if (!dispatch || canonicalHash(sweep.dispatch) !== canonicalHash(dispatch)) return false;
    const payment = await originalEngineQaQueuePayment(db, orderId);
    return !!payment && canonicalHash(payment) === sweep.authority.qaFrameSweep!.originalPaymentSha256;
  }
  const frameReview = await readFrameReviewContinuationRecord(db, orderId);
  if (frameReview) {
    if (!dispatch || canonicalHash(frameReview.dispatch) !== canonicalHash(dispatch)) return false;
    const payment = await originalEngineQaQueuePayment(db, orderId);
    return !!payment && canonicalHash(payment) === frameReview.authority.frameReviewContinuation!.originalPaymentSha256;
  }
  const catalogue = await readLandmarkReviewContinuationRecord(db, orderId);
  if (catalogue) {
    if (!dispatch || canonicalHash(catalogue.dispatch) !== canonicalHash(dispatch)) return false;
    const payment = await originalEngineQaQueuePayment(db, orderId);
    return !!payment && canonicalHash(payment) === catalogue.authority.landmarkReviewContinuation!.originalPaymentSha256;
  }
  // same-order chain (published after every fixed successor it inherits): only the newest generation's dispatch runs the order.
  const generation = await latestSameOrderGeneration(db, orderId);
  if (generation) {
    const record = await readSameOrderContinuationRecord(db, orderId, generation);
    if (!record || !dispatch || canonicalHash(record.dispatch) !== canonicalHash(dispatch)) return false;
    const payment = await originalEngineQaQueuePayment(db, orderId);
    return !!payment && canonicalHash(payment) === record.authority.sameOrderContinuations![generation - 1].originalPaymentSha256;
  }
  // storyboard-repair successor (published after the storyboard successor it inherits): only its own dispatch runs the order.
  const storyboardRepair = await readStoryboardRepairContinuationRecord(db, orderId);
  if (storyboardRepair) {
    if (!dispatch || canonicalHash(storyboardRepair.dispatch) !== canonicalHash(dispatch)) return false;
    const payment = await originalEngineQaQueuePayment(db, orderId);
    return !!payment && canonicalHash(payment) === storyboardRepair.authority.storyboardRepairContinuation!.originalPaymentSha256;
  }
  // storyboard successor (published after any story-review successor): only its own dispatch may run the order, on the original payment.
  const storyboard = await readStoryboardContinuationRecord(db, orderId);
  if (storyboard) {
    if (!dispatch || canonicalHash(storyboard.dispatch) !== canonicalHash(dispatch)) return false;
    const payment = await originalEngineQaQueuePayment(db, orderId);
    return !!payment && canonicalHash(payment) === storyboard.authority.storyboardContinuation!.originalPaymentSha256;
  }
  // story-review successor: only the dispatch its receipt names may run the order, on the original queue payment.
  const storyReview = await readStoryReviewContinuationRecord(db, orderId);
  if (storyReview) {
    if (!dispatch || canonicalHash(storyReview.dispatch) !== canonicalHash(dispatch)) return false;
    const payment = await originalEngineQaQueuePayment(db, orderId);
    return !!payment && canonicalHash(payment) === storyReview.authority.storyReviewContinuation!.originalPaymentSha256;
  }
  const appearance = await readAppearanceContinuationRecord(db, orderId);
  if (appearance) {
    if (!dispatch || canonicalHash(appearance.dispatch) !== canonicalHash(dispatch)) return false;
    const payment = await originalEngineQaQueuePayment(db, orderId);
    return !!payment && canonicalHash(payment) === appearance.authority.appearanceContinuation!.originalPaymentSha256;
  }
  const cover = await readCoverContinuationRecord(db, orderId);
  if (cover) {
    if (!dispatch || canonicalHash(cover.dispatch) !== canonicalHash(dispatch)) return false;
    const [story, payment] = await Promise.all([readStoryContinuationRecord(db, orderId), originalEngineQaQueuePayment(db, orderId)]);
    const binding = cover.authority.coverContinuation!;
    return !!story && !!payment && canonicalHash(story) === binding.parentStoryContinuationSha256 &&
      canonicalHash(payment) === binding.originalPaymentSha256;
  }
  const receipt = await db.atomicOperationReceipt.findUnique({ where: { operationKey: queuePaymentKey(orderId) } });
  if (!dispatch) return receipt === null;
  if (receipt?.orderId === orderId && receipt.kind === QUEUE_PAYMENT_KIND &&
      receipt.payloadHash === queuePaymentHash(orderId, dispatch) && canonicalHash(receipt.result) === canonicalHash(dispatch)) return true;
  const continuation = await readStoryContinuationRecord(db, orderId);
  if (!continuation || canonicalHash(continuation.dispatch) !== canonicalHash(dispatch)) return false;
  const original = await originalEngineQaQueuePayment(db, orderId);
  return original !== null && canonicalHash(original) === continuation.authority.storyContinuation?.originalPaymentSha256;
}

/**
 * QA-only simulated payment. Exists only inside a valid fake-payment QA scope (staging Preview, isolated database,
 * staging access gate, QA parent). It marks ONE fictional QA order paid exactly once; no PayMe call, no money,
 * no refund liability. The book then runs on the same engine, meter and gates as a paid customer order.
 */
export async function confirmEngineQaFakePayment(db: PrismaClient, orderId: string, parentId: string, dispatch: EngineQaQueueBinding | null = null) {
  const qa = engineQaScope();
  if (!qa || qa.payment !== 'fake') engineSiteFail('engine_qa_fake_payment_unavailable');
  if (parentId !== qa.parentId) engineSiteFail('engine_qa_parent_required');
  await assertEnginePrivateDatabase(db);
  return db.$transaction(async tx => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE`;
    if (rows.length !== 1) engineSiteFail('engine_order_missing');
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { wizardSession: { select: { sessionId: true } } } });
    if (order.frozenProductVersion !== ENGINE_SITE_PROTOCOL || !engineSiteCheckoutPricing(order) ||
        !isEngineQaOrder(qa, order, order.wizardSession?.sessionId)) engineSiteFail('engine_qa_order_scope_required');
    const paymentId = engineQaFakePaymentId(order.id);
    if (order.paymentProvider === ENGINE_QA_FAKE_PROVIDER && engineOrderPaymentAccepted(order, order.wizardSession?.sessionId) &&
        ['paid', 'generating', 'ready', 'needs_human_qa', 'failed'].includes(order.status)) {
      // Retrying a failed enqueue cannot attach a new deployment/authority to an existing payment.
      if (dispatch ? canonicalHash(await originalEngineQaQueuePayment(tx, orderId)) !== canonicalHash(dispatch) :
          !await matchesEngineQaQueuePayment(tx, orderId, null)) engineSiteFail('engine_qa_queue_payment_binding');
      return { status: 'already_paid' as const, orderId };
    }
    if (!['draft', 'pending_payment'].includes(order.status) || order.paymentProvider !== null && order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER ||
        order.paymeTransactionId !== null || order.paymentId !== null && order.paymentId !== paymentId) engineSiteFail('engine_qa_fake_payment_state');
    if (dispatch) await tx.atomicOperationReceipt.create({ data: {
      operationKey: queuePaymentKey(orderId), orderId, kind: QUEUE_PAYMENT_KIND,
      payloadHash: queuePaymentHash(orderId, dispatch), result: dispatch,
    } });
    await tx.order.update({ where: { id: orderId }, data: { status: 'paid', paymentProvider: ENGINE_QA_FAKE_PROVIDER, paymentId,
      checkoutAttemptToken: null, checkoutAttemptAt: null } });
    return { status: 'paid' as const, orderId };
  });
}
