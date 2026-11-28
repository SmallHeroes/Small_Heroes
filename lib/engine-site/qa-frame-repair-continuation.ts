import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { executeQaQualityContinuationCas } from '@/lib/generation-pipeline/order-authority';
import { authorityDigest, engineOrderAuthoritySchema, engineSiteFail, type EngineOrderAuthority } from './contract';
import { parseEngineCheckpoint, type EngineCheckpoint } from './durable-worker';
import { ENGINE_ORDER_ABSOLUTE_DEADLINE_MS, engineAbsoluteDeadlineExpired } from './execution-deadlines';
import { ENGINE_INFRA_SCOPE } from './failure-policy';
import { landmarkReviewContinuationRecordSchema } from './landmark-review-continuation-record';
import { validateQaFrameSweepBook } from './materialize';
import { inspectEngineOrderMeter, lockEngineOrder, requireRegisteredEngineAuthority } from './order-meter';
import { loadEngineOrderSnapshot } from './personal-jobs';
import { assertEnginePolicyCurrent, configuredEngineSpendPolicy, engineQaQueueBinding, type EngineQaQueueBinding } from './platform-policy';
import { loadEnginePrivateAsset, readEnginePrivateBytes } from './private-assets';
import type { EnginePrivateStorage } from './private-storage';
import { originalEngineQaQueuePayment } from './qa-fake-payment';
import { validateQaFrameRepairTargets } from './qa-frame-repair-frames';
import { QA_FRAME_REPAIR_RECORD, qaFrameRepairGrantSchema, qaFrameRepairKey, qaFrameRepairSlots, qaFrameRepairTargetSteps, type QaFrameRepairGrant } from './qa-frame-repair-policy';
import { readQaFrameRepairRecord } from './qa-frame-repair-record';
import { QA_FRAME_SWEEP_BOOK, QA_FRAME_SWEEP_COMPLETE } from './qa-frame-sweep-policy';
import { ENGINE_QA_VOICE, engineOrderPaymentAccepted, engineQaFakePaymentId, engineQaScope } from './qa-order-policy';
import { qaHeldOperatorCheckpoint } from './qa-storyboard-reviews';
import { storyContinuationLedgerPin } from './story-continuation-record';

const unavailable = 'engine_qa_frame_repair_unavailable';
const changed = 'engine_qa_frame_repair_parent_changed';

export function configuredQaFrameRepairGrant(orderId: string) {
  const raw = process.env.ENGINE_SITE_QA_FRAME_REPAIR;
  if (process.env.VERCEL_ENV !== 'preview' || engineQaScope()?.payment !== 'fake' || !raw || raw.length > 8192) return null;
  try {
    const grant = qaFrameRepairGrantSchema.parse(JSON.parse(raw));
    return grant.orderId === orderId && grant.expiresAt > Date.now() ? grant : null;
  } catch { return null; }
}

export function qaFrameRepairParentMatches(checkpoint: EngineCheckpoint, grant: QaFrameRepairGrant) {
  return checkpoint.phase === 'operator' && !checkpoint.waiting && !checkpoint.authority.qaFrameRepair &&
    checkpoint.authority.orderId === grant.orderId && !!checkpoint.authority.qaFrameSweep && !!checkpoint.outputs[QA_FRAME_SWEEP_BOOK] &&
    authorityDigest(checkpoint.authority) === grant.parentAuthoritySha256 && canonicalHash(checkpoint) === grant.parentCheckpointSha256 &&
    canonicalHash(Object.keys(checkpoint.calls).sort()) === canonicalHash(grant.historicalSteps) &&
    Object.values(checkpoint.calls).every(call => call.settled && !!call.resultAssetId);
}

export function buildQaFrameRepairAuthority(parent: EngineOrderAuthority, grant: QaFrameRepairGrant, dispatch: EngineQaQueueBinding, at: number) {
  const { orderId, sourceRevision, expectedDeliveryFence, approvedReviewSha256, expiresAt, ...binding } = grant;
  const steps = qaFrameRepairSlots(parent.budget.steps, binding);
  if (!steps || parent.orderId !== orderId || parent.qaFrameRepair || !parent.qaFrameSweep ||
      parent.qaFrameSweep.originalPaymentSha256 !== binding.originalPaymentSha256 || authorityDigest(parent) !== grant.parentAuthoritySha256 || at >= expiresAt)
    engineSiteFail(changed);
  return engineOrderAuthoritySchema.parse({ ...parent, sourceRevision, policySha256: dispatch.policySha256,
    budget: { ...parent.budget, steps }, qaFrameRepair: { ...binding, activatedAt: at } });
}

export async function activateQaFrameRepair(db: PrismaClient, storage: () => EnginePrivateStorage, orderId: string, actorId: string, origin: string) {
  const qa = engineQaScope(), grant = configuredQaFrameRepairGrant(orderId);
  if (!grant || qa?.payment !== 'fake' || qa.parentId !== actorId || qa.origin !== origin) engineSiteFail(unavailable);
  const policy = configuredEngineSpendPolicy(), dispatch = engineQaQueueBinding(policy);
  if (!dispatch || grant.sourceRevision !== policy.sourceRevision || policy.maximumCalls !== 121 || policy.maximumMicroUsd !== 12_000_000)
    engineSiteFail(unavailable);
  const operationKey = qaFrameRepairKey(orderId), grantSha256 = canonicalHash(grant);
  const replay = async (client: Pick<Prisma.TransactionClient, 'atomicOperationReceipt' | 'order' | 'generationJob'>) => {
    const record = await readQaFrameRepairRecord(client, orderId);
    if (!record) return null;
    const order = await client.order.findUniqueOrThrow({ where: { id: orderId } }), job = await client.generationJob.findUnique({ where: { orderId } });
    if (record.actorId !== actorId || record.grantSha256 !== grantSha256 || canonicalHash(record.dispatch) !== canonicalHash(dispatch) ||
        order.deliveryFenceVersion !== record.deliveryFence || !job ||
        authorityDigest(parseEngineCheckpoint(job.pipelineCache).authority) !== authorityDigest(record.authority)) engineSiteFail(changed);
    return { orderId, dispatch, epoch: record.authority.qaFrameRepair!.activatedAt,
      runnable: order.status === 'generating' && order.deliveryHoldReason === null && !order.manualReviewRequired };
  };
  const prior = await replay(db); if (prior) return prior;
  const parent = await qaHeldOperatorCheckpoint(db, orderId, actorId, origin, [QA_FRAME_SWEEP_COMPLETE]);
  if (!parent || !qaFrameRepairParentMatches(parent, grant)) engineSiteFail(changed);
  const loaded = await loadEngineOrderSnapshot(db, orderId);
  if (loaded.inputSha256 !== parent.snapshotSha256 || loaded.snapshot.request.bookOptions.voiceId !== ENGINE_QA_VOICE ||
      loaded.order.deliveryFenceVersion !== grant.expectedDeliveryFence || engineAbsoluteDeadlineExpired(loaded.order.createdAt) ||
      grant.expiresAt > loaded.order.createdAt.getTime() + ENGINE_ORDER_ABSOLUTE_DEADLINE_MS) engineSiteFail(changed);
  const asset = await loadEnginePrivateAsset(db, parent.outputs[QA_FRAME_SWEEP_BOOK]);
  if (asset.ownerId !== parent.ownerId || asset.draftId !== parent.draftId || asset.orderId !== orderId || asset.kind !== 'receipt') engineSiteFail(changed);
  const original = JSON.parse((await readEnginePrivateBytes(storage(), asset)).toString('utf8'));
  if (canonicalHash(original) !== grant.parentBookSha256 || !validateQaFrameRepairTargets(grant, validateQaFrameSweepBook({ checkpoint: parent }, original).report))
    engineSiteFail(changed);
  const example = buildQaFrameRepairAuthority(parent.authority, grant, dispatch, Date.now());
  const meter = await inspectEngineOrderMeter(db, parent.authority), prospective = grant.targets.flatMap(qaFrameRepairTargetSteps);
  const reserve = prospective.reduce((sum, step) => sum + example.budget.steps.find(slot => slot.id === step)!.maximumMicroUsd, 0);
  if (meter.blocked || meter.failedCalls || meter.logicalCalls !== grant.historicalSteps.length ||
      meter.logicalCalls + prospective.length > policy.maximumCalls || meter.accountedMicroUsd + reserve > policy.maximumMicroUsd)
    engineSiteFail('engine_qa_frame_repair_budget');

  return db.$transaction(async tx => {
    await lockEngineOrder(tx, orderId);
    const duplicate = await replay(tx); if (duplicate) return duplicate;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { wizardSession: true } });
    const job = await tx.generationJob.findUnique({ where: { orderId } }), now = Date.now();
    if (!job) engineSiteFail(changed);
    const current = parseEngineCheckpoint(job.pipelineCache);
    if (grant.expiresAt <= now || engineAbsoluteDeadlineExpired(order.createdAt, now) || order.userId !== actorId ||
        order.paymentProvider !== 'qa_fake' || !engineOrderPaymentAccepted(order, order.wizardSession?.sessionId) ||
        order.status !== 'needs_human_qa' || !order.manualReviewRequired || order.deliveryHoldReason !== 'engine_site_hold:infrastructure' ||
        order.lastError !== QA_FRAME_SWEEP_COMPLETE || order.deliveryFenceVersion !== grant.expectedDeliveryFence ||
        job.currentStage !== 'engine_site_operator' || job.lockedBy && job.leaseExpiresAt && job.leaseExpiresAt.getTime() > now ||
        !qaFrameRepairParentMatches(current, grant) || canonicalHash(order.wizardSession?.data ?? null) !== canonicalHash(loaded.order.wizardSession?.data ?? null))
      engineSiteFail(changed);
    await requireRegisteredEngineAuthority(tx, current.authority);
    const payment = await originalEngineQaQueuePayment(tx, orderId);
    if (!payment || canonicalHash(payment) !== grant.originalPaymentSha256) engineSiteFail(changed);
    const rows = await tx.atomicOperationReceipt.findMany({ where: { orderId, kind: { in: ['engine_site_call_claim_v1', 'engine_site_call_result_v1'] } } });
    if (rows.length !== grant.historicalSteps.length * 2 || storyContinuationLedgerPin(rows) !== grant.parentLedgerSha256) engineSiteFail(changed);
    if (await tx.deliveryOutbox.findFirst({ where: { orderId } }) || await tx.exceptionCase.findFirst({ where: { orderId, status: 'refund_pending' } }))
      engineSiteFail(changed);
    const authority = buildQaFrameRepairAuthority(current.authority, grant, dispatch, now);
    assertEnginePolicyCurrent(authority);
    const record = landmarkReviewContinuationRecordSchema.parse({ authority, parentCheckpoint: current, actorId, grantSha256,
      deliveryFence: order.deliveryFenceVersion + 1, dispatch });
    await tx.atomicOperationReceipt.create({ data: { operationKey, orderId, kind: QA_FRAME_REPAIR_RECORD,
      payloadHash: hashOperationPayload(record), result: { value: record } as unknown as Prisma.InputJsonValue } });
    const caseRow = await tx.exceptionCase.findUnique({ where: { activeKey: `${orderId}:${ENGINE_INFRA_SCOPE}` } });
    if (caseRow) {
      if (caseRow.status !== 'open' || caseRow.actionAttemptedAt) engineSiteFail(changed);
      const metadata = { operationKey, parentHold: QA_FRAME_SWEEP_COMPLETE, continuationSha256: canonicalHash(record) };
      const updated = await tx.exceptionCase.updateMany({ where: { id: caseRow.id, status: 'open', claimVersion: caseRow.claimVersion, actionAttemptedAt: null },
        data: { status: 'resolved', activeKey: null, nextActionAt: null, leaseExpiresAt: null, claimVersion: { increment: 1 }, resolution: metadata } });
      if (updated.count !== 1) engineSiteFail(changed);
      await tx.exceptionCaseAudit.createMany({ data: [{ eventKey: canonicalHash({ operationKey }), caseId: caseRow.id, fromStatus: 'open', toStatus: 'resolved',
        actor: actorId, reason: 'qa_frame_repair_activated', metadata, createdAt: new Date(now) }] });
    }
    const successor: EngineCheckpoint = { ...current, authority, qaFrameRepairParentAuthority: current.authority,
      phase: 'native', progressAt: now, recovery: undefined, failure: undefined };
    await tx.generationJob.update({ where: { orderId }, data: { status: 'pending', currentStage: 'engine_site_native',
      lockedBy: null, leaseExpiresAt: null, retryable: true, lastError: null, failedAt: null, pipelineCache: { engineSite: successor } as unknown as Prisma.InputJsonValue } });
    if (await executeQaQualityContinuationCas(tx, { orderId, ownerId: actorId, qualityHold: QA_FRAME_SWEEP_COMPLETE,
      deliveryFence: grant.expectedDeliveryFence, inputVersion: order.inputVersion, paymentId: engineQaFakePaymentId(orderId) }) !== 1) engineSiteFail(changed);
    return { orderId, dispatch, epoch: now, runnable: true };
  });
}
