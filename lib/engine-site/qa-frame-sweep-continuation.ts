import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { executeQaQualityContinuationCas } from '@/lib/generation-pipeline/order-authority';
import { authorityDigest, engineOrderAuthoritySchema, ENGINE_SAVED_PAGE_HELD, engineSiteFail, type EngineOrderAuthority } from './contract';
import { parseEngineCheckpoint, type EngineCheckpoint } from './durable-worker';
import { engineAbsoluteDeadlineExpired } from './execution-deadlines';
import { ENGINE_INFRA_SCOPE } from './failure-policy';
import { FRAME_REVIEW_HOLD_OUTPUT } from './frame-review-materiality';
import { landmarkReviewContinuationRecordSchema } from './landmark-review-continuation-record';
import { inspectEngineOrderMeter, lockEngineOrder, requireRegisteredEngineAuthority } from './order-meter';
import { loadEngineOrderSnapshot } from './personal-jobs';
import { assertEnginePolicyCurrent, configuredEngineSpendPolicy, engineQaQueueBinding, type EngineQaQueueBinding } from './platform-policy';
import type { EnginePrivateStorage } from './private-storage';
import { originalEngineQaQueuePayment } from './qa-fake-payment';
import { QA_FRAME_SWEEP_RECORD, qaFrameSweepAllowsStep, qaFrameSweepGrantSchema, qaFrameSweepKey, type QaFrameSweepGrant } from './qa-frame-sweep-policy';
import { readQaFrameSweepRecord } from './qa-frame-sweep-record';
import { ENGINE_QA_VOICE, engineOrderPaymentAccepted, engineQaFakePaymentId, engineQaScope } from './qa-order-policy';
import { readQaSavedPageHold } from './qa-saved-page';
import { qaHeldOperatorCheckpoint } from './qa-storyboard-reviews';
import { storyContinuationLedgerPin } from './story-continuation-record';

const unavailable = 'engine_qa_frame_sweep_unavailable';
const changed = 'engine_qa_frame_sweep_parent_changed';
export function configuredQaFrameSweepGrant(orderId: string) {
  if (process.env.VERCEL_ENV !== 'preview' || engineQaScope()?.payment !== 'fake') return null;
  const raw = process.env.ENGINE_SITE_QA_FRAME_SWEEP;
  if (!raw || raw.length > 8192) return null;
  try {
    const grant = qaFrameSweepGrantSchema.parse(JSON.parse(raw));
    return grant.orderId === orderId && grant.expiresAt > Date.now() ? grant : null;
  } catch { return null; }
}

export function qaFrameSweepCanUseHold(hold: NonNullable<Awaited<ReturnType<typeof readQaSavedPageHold>>>, grant: QaFrameSweepGrant) {
  return hold.reason === 'edit_exhausted' && hold.attempts === 2 && hold.pageNumber === grant.pageNumber &&
    hold.candidateSha === grant.candidateSha && canonicalHash(hold) === grant.holdSha256;
}

export function qaFrameSweepHoldMatches(checkpoint: EngineCheckpoint, grant: QaFrameSweepGrant) {
  const history = Object.keys(checkpoint.calls).sort();
  return checkpoint.phase === 'operator' && !checkpoint.waiting && !checkpoint.authority.qaFrameSweep &&
    checkpoint.authority.orderId === grant.orderId && !!checkpoint.authority.frameReviewContinuation &&
    checkpoint.authority.frameReviewContinuation.pageNumber < grant.pageNumber && !!checkpoint.outputs[FRAME_REVIEW_HOLD_OUTPUT] &&
    Object.keys(checkpoint.outputs).filter(k => /^native_page_\d$/.test(k)).length === grant.pageNumber &&
    Array.from({ length: grant.pageNumber }, (_, page) => !!checkpoint.outputs[`native_page_${page}`]).every(Boolean) &&
    canonicalHash(checkpoint) === grant.parentCheckpointSha256 && authorityDigest(checkpoint.authority) === grant.parentAuthoritySha256 &&
    canonicalHash(history) === canonicalHash(grant.historicalSteps) &&
    history.every(step => checkpoint.calls[step].settled && !!checkpoint.calls[step].resultAssetId);
}

export function buildQaFrameSweepAuthority(parent: EngineOrderAuthority, grant: QaFrameSweepGrant,
  dispatch: EngineQaQueueBinding, activatedAt: number) {
  const { orderId, sourceRevision, expectedDeliveryFence, approvedReviewSha256, expiresAt, ...binding } = grant;
  if (parent.orderId !== orderId || parent.qaFrameSweep || !parent.frameReviewContinuation ||
      parent.frameReviewContinuation.originalPaymentSha256 !== binding.originalPaymentSha256 ||
      authorityDigest(parent) !== binding.parentAuthoritySha256 || activatedAt >= expiresAt)
    engineSiteFail(changed);
  return engineOrderAuthoritySchema.parse({ ...parent, sourceRevision, policySha256: dispatch.policySha256,
    qaFrameSweep: { ...binding, activatedAt } });
}

export async function activateQaFrameSweep(db: PrismaClient, storage: () => EnginePrivateStorage, orderId: string, actorId: string, origin: string) {
  const qa = engineQaScope(), grant = configuredQaFrameSweepGrant(orderId);
  if (!grant || qa?.payment !== 'fake' || qa.parentId !== actorId || qa.origin !== origin) engineSiteFail(unavailable);
  const policy = configuredEngineSpendPolicy(), dispatch = engineQaQueueBinding(policy);
  if (!dispatch || grant.sourceRevision !== policy.sourceRevision || policy.maximumCalls !== 121 || policy.maximumMicroUsd !== 12_000_000)
    engineSiteFail(unavailable);
  const operationKey = qaFrameSweepKey(orderId), grantSha256 = canonicalHash(grant);
  const replay = async (client: Pick<Prisma.TransactionClient, 'atomicOperationReceipt' | 'order' | 'generationJob'>) => {
    const record = await readQaFrameSweepRecord(client, orderId);
    if (!record) return null;
    const order = await client.order.findUniqueOrThrow({ where: { id: orderId } });
    const job = await client.generationJob.findUnique({ where: { orderId } });
    if (record.actorId !== actorId || record.grantSha256 !== grantSha256 || canonicalHash(record.dispatch) !== canonicalHash(dispatch) ||
        order.deliveryFenceVersion !== record.deliveryFence || !job ||
        authorityDigest(parseEngineCheckpoint(job.pipelineCache).authority) !== authorityDigest(record.authority))
      engineSiteFail(changed);
    return { orderId, dispatch, epoch: record.authority.qaFrameSweep!.activatedAt,
      runnable: order.status === 'generating' && order.deliveryHoldReason === null && !order.manualReviewRequired };
  };
  const already = await replay(db);
  if (already) return already;
  const parent = await qaHeldOperatorCheckpoint(db, orderId, actorId, origin, [ENGINE_SAVED_PAGE_HELD]);
  const hold = await readQaSavedPageHold(db, storage, orderId, actorId, origin);
  if (!parent || !hold || !qaFrameSweepCanUseHold(hold, grant) || !qaFrameSweepHoldMatches(parent, grant)) engineSiteFail(changed);
  const loaded = await loadEngineOrderSnapshot(db, orderId);
  if (loaded.inputSha256 !== parent.snapshotSha256 || loaded.snapshot.request.bookOptions.voiceId !== ENGINE_QA_VOICE ||
      loaded.order.deliveryFenceVersion !== grant.expectedDeliveryFence || engineAbsoluteDeadlineExpired(loaded.order.createdAt))
    engineSiteFail(changed);
  const metered = await inspectEngineOrderMeter(db, parent.authority);
  const prospective = parent.authority.budget.steps.filter(slot => qaFrameSweepAllowsStep(grant.pageNumber, slot.id));
  const visualCalls = 3 * (8 - grant.pageNumber);
  if (metered.blocked || metered.failedCalls || metered.logicalCalls !== grant.historicalSteps.length ||
      metered.logicalCalls + visualCalls + 9 > policy.maximumCalls ||
      metered.accountedMicroUsd + Math.max(...prospective.map(slot => slot.maximumMicroUsd)) > policy.maximumMicroUsd)
    engineSiteFail('engine_qa_frame_sweep_budget');

  return db.$transaction(async tx => {
    await lockEngineOrder(tx, orderId);
    const duplicate = await replay(tx);
    if (duplicate) return duplicate;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { wizardSession: true } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (!job) engineSiteFail(changed);
    const current = parseEngineCheckpoint(job.pipelineCache), now = Date.now();
    if (grant.expiresAt <= now || engineAbsoluteDeadlineExpired(order.createdAt, now) || order.userId !== actorId ||
        order.paymentProvider !== 'qa_fake' || !engineOrderPaymentAccepted(order, order.wizardSession?.sessionId) ||
        order.status !== 'needs_human_qa' || !order.manualReviewRequired || order.deliveryHoldReason !== 'engine_site_hold:infrastructure' ||
        order.lastError !== ENGINE_SAVED_PAGE_HELD || order.deliveryFenceVersion !== grant.expectedDeliveryFence ||
        job.currentStage !== 'engine_site_operator' || job.lockedBy && job.leaseExpiresAt && job.leaseExpiresAt.getTime() > now ||
        !qaFrameSweepHoldMatches(current, grant) || canonicalHash(order.wizardSession?.data ?? null) !== canonicalHash(loaded.order.wizardSession?.data ?? null))
      engineSiteFail(changed);
    await requireRegisteredEngineAuthority(tx, current.authority);
    const payment = await originalEngineQaQueuePayment(tx, orderId);
    if (!payment || canonicalHash(payment) !== grant.originalPaymentSha256) engineSiteFail(changed);
    const rows = await tx.atomicOperationReceipt.findMany({ where: { orderId, kind: { in: ['engine_site_call_claim_v1', 'engine_site_call_result_v1'] } } });
    if (rows.length !== grant.historicalSteps.length * 2 || storyContinuationLedgerPin(rows) !== grant.parentLedgerSha256)
      engineSiteFail('engine_qa_frame_sweep_history_changed');
    if (await tx.deliveryOutbox.findFirst({ where: { orderId } }) || await tx.exceptionCase.findFirst({ where: { orderId, status: 'refund_pending' } }))
      engineSiteFail('engine_qa_frame_sweep_external_action');
    const authority = buildQaFrameSweepAuthority(current.authority, grant, dispatch, now);
    assertEnginePolicyCurrent(authority);
    const record = landmarkReviewContinuationRecordSchema.parse({ authority, parentCheckpoint: current, actorId, grantSha256,
      deliveryFence: order.deliveryFenceVersion + 1, dispatch });
    await tx.atomicOperationReceipt.create({ data: { operationKey, orderId, kind: QA_FRAME_SWEEP_RECORD,
      payloadHash: hashOperationPayload(record), result: { value: record } as unknown as Prisma.InputJsonValue } });
    const infra = await tx.exceptionCase.findUnique({ where: { activeKey: `${orderId}:${ENGINE_INFRA_SCOPE}` } });
    if (infra) {
      if (infra.status !== 'open' || infra.actionAttemptedAt) engineSiteFail('engine_qa_frame_sweep_external_action');
      const metadata = { operationKey, parentHold: ENGINE_SAVED_PAGE_HELD, continuationSha256: canonicalHash(record), operatorRequired: false };
      const moved = await tx.exceptionCase.updateMany({ where: { id: infra.id, status: 'open', claimVersion: infra.claimVersion, actionAttemptedAt: null },
        data: { status: 'resolved', activeKey: null, nextActionAt: null, leaseExpiresAt: null, claimVersion: { increment: 1 }, resolution: metadata } });
      if (moved.count !== 1) engineSiteFail('engine_qa_frame_sweep_external_action');
      await tx.exceptionCaseAudit.createMany({ data: [{ eventKey: canonicalHash({ operationKey }), caseId: infra.id, fromStatus: 'open',
        toStatus: 'resolved', actor: actorId, reason: 'qa_frame_sweep_activated', metadata, createdAt: new Date(now) }] });
    }
    const successor: EngineCheckpoint = { ...current, authority, qaFrameSweepParentAuthority: current.authority,
      phase: 'native', progressAt: now, recovery: undefined, failure: undefined };
    await tx.generationJob.update({ where: { orderId }, data: { status: 'pending', currentStage: 'engine_site_native',
      lockedBy: null, leaseExpiresAt: null, retryable: true, lastError: null, failedAt: null,
      pipelineCache: { engineSite: successor } as unknown as Prisma.InputJsonValue } });
    if (await executeQaQualityContinuationCas(tx, { orderId, ownerId: actorId, qualityHold: ENGINE_SAVED_PAGE_HELD,
      deliveryFence: grant.expectedDeliveryFence, inputVersion: order.inputVersion, paymentId: engineQaFakePaymentId(orderId) }) !== 1)
      engineSiteFail(changed);
    return { orderId, dispatch, epoch: now, runnable: true };
  });
}
