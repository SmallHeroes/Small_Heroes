import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { executeQaQualityContinuationCas } from '@/lib/generation-pipeline/order-authority';
import { COVER_CAMERA_RECOVERY, SAVED_PAGE_HOLD_OUTPUT, savedPageHoldSchema, type SavedPageHold } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { engineOrderAuthoritySchema, engineSiteFail, ENGINE_SAVED_PAGE_HELD, ENGINE_SITE_PROTOCOL, type EngineOrderAuthority } from './contract';
import { parseEngineCheckpoint, type EngineCheckpoint } from './durable-worker';
import { ENGINE_INFRA_SCOPE } from './failure-policy';
import { inspectEngineOrderMeter, lockEngineOrder } from './order-meter';
import { loadEngineOrderSnapshot } from './personal-jobs';
import { assertEnginePolicyCurrent, configuredEngineSpendPolicy, engineQaQueueBinding, type EngineQaQueueBinding } from './platform-policy';
import { loadEnginePrivateAsset, readEnginePrivateBytes } from './private-assets';
import type { EnginePrivateStorage } from './private-storage';
import { originalEngineQaQueuePayment } from './qa-fake-payment';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaFakePaymentId, engineQaScope } from './qa-order-policy';
import { qaHeldOperatorCheckpoint } from './qa-storyboard-reviews';
import { readStoryContinuationRecord, storyContinuationLedgerPin } from './story-continuation-record';
import { COVER_CONTINUATION_KIND, COVER_CONTINUATION_PARENT_STEPS, COVER_CONTINUATION_REPLACED_STEPS, COVER_CONTINUATION_STEPS,
  coverContinuationGrantSchema, coverContinuationKey, coverContinuationReplaces, isCoverContinuationStep,
  type CoverContinuationGrant } from './cover-continuation-policy';
import { coverContinuationRecordSchema, readCoverContinuationRecord } from './cover-continuation-record';

const LEDGER_KINDS = ['engine_site_call_claim_v1', 'engine_site_call_result_v1'];

export function configuredCoverContinuationGrant(orderId: string) {
  if (process.env.VERCEL_ENV !== 'preview' || engineQaScope()?.payment !== 'fake') return null;
  const raw = process.env.ENGINE_SITE_QA_COVER_CONTINUATION;
  if (!raw || raw.length > 8192) return null;
  try {
    const grant = coverContinuationGrantSchema.parse(JSON.parse(raw));
    return grant.orderId === orderId && grant.expiresAt > Date.now() ? grant : null;
  } catch { return null; }
}

export function canRedrawHeldCover(hold: SavedPageHold) {
  return hold.pageNumber === 0 && hold.attempts === 2 && hold.reason === 'edit_exhausted' && !!hold.candidateSha &&
    !hold.reviewBudgetExhausted && !hold.correctionBudgetExhausted && !hold.reviewEndedAtOutputLimit &&
    hold.requirements.includes('scene_plan');
}

export function buildCoverContinuationAuthority(parent: EngineOrderAuthority, grant: CoverContinuationGrant,
  dispatch: EngineQaQueueBinding, activatedAt: number) {
  const { orderId, sourceRevision, expectedDeliveryFence: _fence, expiresAt: _expiry, ...binding } = grant;
  const slots = new Map(parent.budget.steps.map(step => [step.id, step.maximumMicroUsd]));
  if (parent.orderId !== orderId || parent.coverContinuation || parent.coverCameraRecoveryPolicy || !parent.storyContinuation ||
      canonicalHash(parent) !== binding.parentAuthoritySha256 || parent.sourceRevision === sourceRevision ||
      parent.policySha256 === dispatch.policySha256 || parent.budget.steps.length !== 121 ||
      COVER_CONTINUATION_REPLACED_STEPS.some(step => !slots.has(step) || binding.historicalSteps.includes(step)) ||
      COVER_CONTINUATION_STEPS.some(step => slots.has(step)))
    engineSiteFail('engine_cover_continuation_parent_changed');
  return engineOrderAuthoritySchema.parse({ ...parent, sourceRevision, policySha256: dispatch.policySha256,
    coverCameraRecoveryPolicy: COVER_CAMERA_RECOVERY, coverContinuation: { ...binding, activatedAt },
    budget: { ...parent.budget, steps: [...parent.budget.steps.filter(slot => !coverContinuationReplaces(slot.id)),
      ...COVER_CONTINUATION_STEPS.map(id => ({ id, maximumMicroUsd: slots.get(id.replace('page_0_2', 'page_0_1')) }))] } });
}

function coverHoldMatches(c: EngineCheckpoint, grant: CoverContinuationGrant) {
  return c.phase === 'operator' && c.waiting === null && !c.authority.coverContinuation &&
    !!c.authority.storyContinuation && !!c.outputs.prepared_source && !!c.outputs[SAVED_PAGE_HOLD_OUTPUT] && !!c.outputs.page_retry_0 &&
    !Object.keys(c.outputs).some(name => /^(native_|reader_|materialized_book)/.test(name)) &&
    COVER_CONTINUATION_PARENT_STEPS.every(step => !!c.calls[step]) &&
    !Object.keys(c.calls).some(step => coverContinuationReplaces(step) || isCoverContinuationStep(step) || /^page_[1-8]_/.test(step)) &&
    Object.values(c.calls).every(call => call.settled && !!call.resultAssetId) &&
    canonicalHash(Object.keys(c.calls).sort()) === canonicalHash(grant.historicalSteps) && canonicalHash(c) === grant.parentCheckpointSha256;
}

/** One append-only activation for an authenticated, held fictional QA order. */
export async function activateEngineCoverContinuation(db: PrismaClient, storage: () => EnginePrivateStorage,
  orderId: string, actorId: string, origin: string) {
  const qa = engineQaScope(), grant = configuredCoverContinuationGrant(orderId);
  if (!grant || qa?.payment !== 'fake' || qa.parentId !== actorId || origin !== qa.origin)
    engineSiteFail('engine_cover_continuation_unavailable');
  const policy = configuredEngineSpendPolicy(), dispatch = engineQaQueueBinding(policy);
  if (!dispatch || grant.sourceRevision !== policy.sourceRevision || policy.maximumCalls !== 121 || policy.maximumMicroUsd !== 12_000_000)
    engineSiteFail('engine_cover_continuation_unavailable');
  const grantSha256 = canonicalHash(grant);
  const operationKey = coverContinuationKey(orderId);
  const duplicate = async (tx: Pick<Prisma.TransactionClient, 'atomicOperationReceipt' | 'order' | 'generationJob'>) => {
    const saved = await readCoverContinuationRecord(tx, orderId);
    if (!saved) return null;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (saved.actorId !== actorId || saved.grantSha256 !== grantSha256 ||
        canonicalHash(saved.dispatch) !== canonicalHash(dispatch) ||
        canonicalHash(parseEngineCheckpoint(job?.pipelineCache).authority) !== canonicalHash(saved.authority))
      engineSiteFail('engine_cover_continuation_already_used');
    return { orderId, dispatch, epoch: saved.authority.coverContinuation!.activatedAt,
      runnable: order.status === 'generating' && order.deliveryHoldReason === null && !order.manualReviewRequired };
  };
  const already = await duplicate(db);
  if (already) return already;

  const checkpoint = await qaHeldOperatorCheckpoint(db, orderId, actorId, origin, [ENGINE_SAVED_PAGE_HELD]);
  if (!checkpoint || !coverHoldMatches(checkpoint, grant)) engineSiteFail('engine_cover_continuation_hold_changed');
  const loaded = await loadEngineOrderSnapshot(db, orderId);
  if (loaded.snapshot.appearance.kind !== 'description' || loaded.inputSha256 !== checkpoint.snapshotSha256 ||
      loaded.order.deliveryFenceVersion !== grant.expectedDeliveryFence)
    engineSiteFail('engine_cover_continuation_hold_changed');
  const read = async (name: string) => {
    const asset = await loadEnginePrivateAsset(db, checkpoint.outputs[name]);
    if (asset.orderId !== orderId || asset.ownerId !== actorId || asset.draftId !== checkpoint.draftId ||
        asset.kind !== 'receipt' || asset.contentType !== 'application/json')
      engineSiteFail('engine_cover_continuation_evidence_changed');
    return JSON.parse((await readEnginePrivateBytes(storage(), asset)).toString('utf8'));
  };
  const hold = savedPageHoldSchema.parse(await read(SAVED_PAGE_HOLD_OUTPUT));
  if (!canRedrawHeldCover(hold) || canonicalHash(hold) !== grant.savedPageHoldSha256 ||
      canonicalHash(await read('prepared_source')) !== grant.preparedSourceSha256)
    engineSiteFail('engine_cover_continuation_evidence_changed');
  const estimate = buildCoverContinuationAuthority(checkpoint.authority, grant, dispatch, Date.now());
  assertEnginePolicyCurrent(estimate);
  const meter = await inspectEngineOrderMeter(db, checkpoint.authority);
  const reserve = estimate.budget.steps.filter(slot => isCoverContinuationStep(slot.id)).reduce((sum, slot) => sum + slot.maximumMicroUsd, 0);
  if (meter.blocked || meter.failedCalls || meter.logicalCalls !== grant.historicalSteps.length ||
      meter.logicalCalls + COVER_CONTINUATION_STEPS.length > policy.maximumCalls ||
      meter.accountedMicroUsd + reserve > policy.maximumMicroUsd)
    engineSiteFail('engine_cover_continuation_budget');

  return db.$transaction(async tx => {
    await lockEngineOrder(tx, orderId);
    const replay = await duplicate(tx);
    if (replay) return replay;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { wizardSession: true } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (!job) engineSiteFail('engine_cover_continuation_hold_changed');
    const current = parseEngineCheckpoint(job.pipelineCache), now = Date.now();
    if (grant.expiresAt <= now || job.lockedBy && job.leaseExpiresAt && job.leaseExpiresAt.getTime() > now ||
        job.currentStage !== 'engine_site_operator' || order.status !== 'needs_human_qa' ||
        order.deliveryHoldReason !== 'engine_site_hold:infrastructure' || order.lastError !== ENGINE_SAVED_PAGE_HELD ||
        !order.manualReviewRequired || order.deliveryFenceVersion !== grant.expectedDeliveryFence ||
        order.frozenProductVersion !== ENGINE_SITE_PROTOCOL || order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER ||
        !engineOrderPaymentAccepted(order, order.wizardSession?.sessionId) || !coverHoldMatches(current, grant) ||
        canonicalHash(order.wizardSession?.data ?? null) !== canonicalHash(loaded.order.wizardSession?.data ?? null))
      engineSiteFail('engine_cover_continuation_hold_changed');
    const story = await readStoryContinuationRecord(tx, orderId), payment = await originalEngineQaQueuePayment(tx, orderId);
    if (!story || !payment || canonicalHash(payment) !== grant.originalPaymentSha256 ||
        canonicalHash(story) !== grant.parentStoryContinuationSha256 || canonicalHash(story.authority) !== grant.parentAuthoritySha256 ||
        story.authority.storyContinuation?.originalPaymentSha256 !== grant.originalPaymentSha256)
      engineSiteFail('engine_cover_continuation_parent_changed');
    const rows = await tx.atomicOperationReceipt.findMany({ where: { orderId, kind: { in: LEDGER_KINDS } } });
    if (rows.length !== 2 * grant.historicalSteps.length || storyContinuationLedgerPin(rows) !== grant.parentLedgerSha256)
      engineSiteFail('engine_cover_continuation_parent_ledger_changed');
    if (await tx.deliveryOutbox.findFirst({ where: { orderId } }) || await tx.exceptionCase.findFirst({ where: { orderId, status: 'refund_pending' } }))
      engineSiteFail('engine_cover_continuation_external_action');
    const authority = buildCoverContinuationAuthority(current.authority, grant, dispatch, now);
    assertEnginePolicyCurrent(authority);
    const record = coverContinuationRecordSchema.parse({ authority, parentCheckpoint: current, actorId, grantSha256,
      deliveryFence: order.deliveryFenceVersion + 1, dispatch });
    await tx.atomicOperationReceipt.create({ data: { operationKey, orderId, kind: COVER_CONTINUATION_KIND,
      payloadHash: hashOperationPayload(record), result: { value: record } as unknown as Prisma.InputJsonValue } });
    const exception = await tx.exceptionCase.findUnique({ where: { activeKey: `${orderId}:${ENGINE_INFRA_SCOPE}` } });
    if (exception) {
      if (exception.status !== 'open' || exception.actionAttemptedAt) engineSiteFail('engine_cover_continuation_external_action');
      const metadata = { operationKey, parentHold: ENGINE_SAVED_PAGE_HELD, continuationSha256: canonicalHash(record), operatorRequired: false };
      const moved = await tx.exceptionCase.updateMany({ where: { id: exception.id, status: 'open',
        claimVersion: exception.claimVersion, actionAttemptedAt: null }, data: { status: 'resolved', activeKey: null,
        nextActionAt: null, leaseExpiresAt: null, claimVersion: { increment: 1 }, resolution: metadata } });
      if (moved.count !== 1) engineSiteFail('engine_cover_continuation_external_action');
      await tx.exceptionCaseAudit.createMany({ data: [{ eventKey: canonicalHash({ operationKey }), caseId: exception.id,
        fromStatus: 'open', toStatus: 'resolved', actor: actorId, reason: 'cover_continuation_activated', metadata, createdAt: new Date(now) }] });
    }
    const successor: EngineCheckpoint = { ...current, authority, coverParentAuthority: current.authority,
      phase: 'native', progressAt: now, waiting: null, recovery: undefined, failure: undefined };
    await tx.generationJob.update({ where: { orderId }, data: { status: 'pending', currentStage: 'engine_site_native',
      lockedBy: null, leaseExpiresAt: null, retryable: true, lastError: null, failedAt: null,
      pipelineCache: { engineSite: successor } as unknown as Prisma.InputJsonValue } });
    if (await executeQaQualityContinuationCas(tx, { orderId, ownerId: actorId, qualityHold: ENGINE_SAVED_PAGE_HELD,
      deliveryFence: grant.expectedDeliveryFence, inputVersion: order.inputVersion, paymentId: engineQaFakePaymentId(orderId) }) !== 1)
      engineSiteFail('engine_cover_continuation_hold_changed');
    return { orderId, dispatch, epoch: now, runnable: true };
  });
}
