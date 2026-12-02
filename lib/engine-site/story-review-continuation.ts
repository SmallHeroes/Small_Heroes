import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { executeQaQualityContinuationCas } from '@/lib/generation-pipeline/order-authority';
import { authorityDigest, engineOrderAuthoritySchema, engineSiteFail, type EngineOrderAuthority } from './contract';
import { parseEngineCheckpoint, type EngineCheckpoint } from './durable-worker';
import { ENGINE_INFRA_SCOPE } from './failure-policy';
import { engineAbsoluteDeadlineExpired } from './execution-deadlines';
import { inspectEngineOrderMeter, lockEngineOrder, requireRegisteredEngineAuthority } from './order-meter';
import { loadEngineOrderSnapshot } from './personal-jobs';
import { assertEnginePolicyCurrent, configuredEngineSpendPolicy, engineQaQueueBinding, type EngineQaQueueBinding } from './platform-policy';
import { originalEngineQaQueuePayment } from './qa-fake-payment';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaFakePaymentId, engineQaScope } from './qa-order-policy';
import { qaHeldOperatorCheckpoint } from './qa-storyboard-reviews';
import { storyContinuationLedgerPin } from './story-continuation-record';
import { STORY_REVIEW_CONTINUATION, STORY_REVIEW_CONTINUATION_KIND, STORY_REVIEW_PARENT_HOLD, STORY_REVIEW_PARENT_STEPS,
  storyReviewContinuationGrantSchema, storyReviewContinuationKey, type StoryReviewContinuationGrant } from './story-review-continuation-policy';
import { readStoryReviewContinuationRecord, storyReviewContinuationRecordSchema } from './story-review-continuation-record';

/** The reviewed grant for one order, set on the protected QA Preview only (never production, never real payment). */
export function configuredStoryReviewContinuationGrant(orderId: string) {
  if (process.env.VERCEL_ENV !== 'preview' || engineQaScope()?.payment !== 'fake') return null;
  const raw = process.env.ENGINE_SITE_QA_STORY_REVIEW_CONTINUATION;
  if (!raw || raw.length > 8192) return null;
  try {
    const grant = storyReviewContinuationGrantSchema.parse(JSON.parse(raw));
    return grant.orderId === orderId && grant.expiresAt > Date.now() ? grant : null;
  } catch { return null; }
}

/** The successor: the parent's exact authority (profile, offer, budget slots and caps) on the new source/policy, with the binding. */
export function buildStoryReviewContinuationAuthority(parent: EngineOrderAuthority, grant: StoryReviewContinuationGrant,
  dispatch: EngineQaQueueBinding, activatedAt: number) {
  const { orderId, sourceRevision, expectedDeliveryFence: _fence, expiresAt: _expiry, ...binding } = grant;
  const slots = new Set(parent.budget.steps.map(slot => slot.id));
  if (parent.orderId !== orderId || parent.storyReviewContinuation || parent.appearanceContinuation || parent.storyContinuation ||
      parent.coverContinuation || parent.landmarkReviewContinuation || parent.frameReviewContinuation || parent.qaFrameSweep ||
      parent.qaFrameRepair || !parent.currentEngine || authorityDigest(parent) !== binding.parentAuthoritySha256 ||
      parent.sourceRevision === sourceRevision || parent.policySha256 === dispatch.policySha256 ||
      STORY_REVIEW_PARENT_STEPS.some(step => !slots.has(step)))
    engineSiteFail('engine_story_review_continuation_parent_changed');
  return engineOrderAuthoritySchema.parse({ ...parent, sourceRevision, policySha256: dispatch.policySha256,
    storyReviewContinuation: { ...binding, version: STORY_REVIEW_CONTINUATION, historicalSteps: [...STORY_REVIEW_PARENT_STEPS], activatedAt } });
}

/** The exact parked parent: operator phase, no outputs, exactly the two settled story calls, the grant's checkpoint hash. */
export function storyReviewHoldMatches(checkpoint: EngineCheckpoint, grant: StoryReviewContinuationGrant) {
  return checkpoint.phase === 'operator' && checkpoint.waiting === null && Object.keys(checkpoint.outputs).length === 0 &&
    !checkpoint.authority.storyReviewContinuation &&
    canonicalHash(Object.keys(checkpoint.calls).sort()) === canonicalHash([...STORY_REVIEW_PARENT_STEPS].sort()) &&
    Object.values(checkpoint.calls).every(call => call.settled && !!call.resultAssetId) &&
    canonicalHash(checkpoint) === grant.parentCheckpointSha256;
}

export async function activateEngineStoryReviewContinuation(db: PrismaClient, _storage: unknown,
  orderId: string, actorId: string, origin: string) {
  const qa = engineQaScope(), grant = configuredStoryReviewContinuationGrant(orderId);
  if (!grant || qa?.payment !== 'fake' || qa.parentId !== actorId || qa.origin !== origin)
    engineSiteFail('engine_story_review_continuation_unavailable');
  const policy = configuredEngineSpendPolicy(), dispatch = engineQaQueueBinding(policy);
  if (!dispatch || grant.sourceRevision !== policy.sourceRevision || policy.maximumCalls !== 157 || policy.maximumMicroUsd !== 12_000_000)
    engineSiteFail('engine_story_review_continuation_unavailable');
  const grantSha256 = canonicalHash(grant), operationKey = storyReviewContinuationKey(orderId);
  const duplicate = async (tx: Pick<Prisma.TransactionClient, 'atomicOperationReceipt' | 'order' | 'generationJob'>) => {
    const saved = await readStoryReviewContinuationRecord(tx, orderId);
    if (!saved) return null;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (saved.actorId !== actorId || saved.grantSha256 !== grantSha256 || canonicalHash(saved.dispatch) !== canonicalHash(dispatch) ||
        authorityDigest(parseEngineCheckpoint(job?.pipelineCache).authority) !== authorityDigest(saved.authority))
      engineSiteFail('engine_story_review_continuation_already_used');
    return { orderId, dispatch, epoch: saved.authority.storyReviewContinuation!.activatedAt,
      runnable: order.status === 'generating' && order.deliveryHoldReason === null && !order.manualReviewRequired };
  };
  const already = await duplicate(db);
  if (already) return already;

  const held = await qaHeldOperatorCheckpoint(db, orderId, actorId, origin, [STORY_REVIEW_PARENT_HOLD]);
  if (!held || !storyReviewHoldMatches(held, grant)) engineSiteFail('engine_story_review_continuation_hold_changed');
  const loaded = await loadEngineOrderSnapshot(db, orderId);
  if (held.snapshotSha256 !== loaded.inputSha256 || loaded.order.deliveryFenceVersion !== grant.expectedDeliveryFence ||
      engineAbsoluteDeadlineExpired(loaded.order.createdAt))
    engineSiteFail('engine_story_review_continuation_hold_changed');
  const planned = buildStoryReviewContinuationAuthority(held.authority, grant, dispatch, Date.now());
  assertEnginePolicyCurrent(planned);
  // Live budget: exactly the two settled parent calls, nothing pending/failed, and room for the remaining slots under the same caps.
  const meter = await inspectEngineOrderMeter(db, held.authority);
  if (meter.blocked || meter.failedCalls || meter.pendingCalls || meter.unknownCalls || meter.logicalCalls !== STORY_REVIEW_PARENT_STEPS.length ||
      meter.accountedMicroUsd >= policy.maximumMicroUsd)
    engineSiteFail('engine_story_review_continuation_budget');

  return db.$transaction(async tx => {
    await lockEngineOrder(tx, orderId);
    const replay = await duplicate(tx);
    if (replay) return replay;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { wizardSession: true } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (!job) engineSiteFail('engine_story_review_continuation_hold_changed');
    const current = parseEngineCheckpoint(job.pipelineCache), now = Date.now();
    if (grant.expiresAt <= now || engineAbsoluteDeadlineExpired(order.createdAt, now) ||
        job.lockedBy && job.leaseExpiresAt && job.leaseExpiresAt.getTime() > now ||
        job.currentStage !== 'engine_site_operator' || order.status !== 'needs_human_qa' ||
        order.deliveryHoldReason !== 'engine_site_hold:infrastructure' || order.lastError !== STORY_REVIEW_PARENT_HOLD ||
        !order.manualReviewRequired || order.deliveryFenceVersion !== grant.expectedDeliveryFence ||
        order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER || !engineOrderPaymentAccepted(order, order.wizardSession?.sessionId) ||
        !storyReviewHoldMatches(current, grant) ||
        canonicalHash(order.wizardSession?.data ?? null) !== canonicalHash(loaded.order.wizardSession?.data ?? null))
      engineSiteFail('engine_story_review_continuation_hold_changed');
    await requireRegisteredEngineAuthority(tx, current.authority);
    const payment = await originalEngineQaQueuePayment(tx, orderId);
    if (!payment || canonicalHash(payment) !== grant.originalPaymentSha256 || payment.policySha256 !== current.authority.policySha256)
      engineSiteFail('engine_story_review_continuation_parent_changed');
    // Exactly the four claim/settlement rows of the two parent calls (no later slot was ever claimed).
    const rows = await tx.atomicOperationReceipt.findMany({ where: { orderId, kind: { in: ['engine_site_call_claim_v1', 'engine_site_call_result_v1'] } } });
    if (rows.length !== 2 * STORY_REVIEW_PARENT_STEPS.length || storyContinuationLedgerPin(rows) !== grant.parentLedgerSha256)
      engineSiteFail('engine_story_review_continuation_parent_ledger_changed');
    if (await tx.deliveryOutbox.findFirst({ where: { orderId } }) || await tx.exceptionCase.findFirst({ where: { orderId, status: 'refund_pending' } }))
      engineSiteFail('engine_story_review_continuation_external_action');
    const authority = buildStoryReviewContinuationAuthority(current.authority, grant, dispatch, now);
    assertEnginePolicyCurrent(authority);
    const record = storyReviewContinuationRecordSchema.parse({ authority, parentCheckpoint: current, actorId, grantSha256,
      deliveryFence: order.deliveryFenceVersion + 1, dispatch });
    await tx.atomicOperationReceipt.create({ data: { operationKey, orderId, kind: STORY_REVIEW_CONTINUATION_KIND,
      payloadHash: hashOperationPayload(record), result: { value: record } as unknown as Prisma.InputJsonValue } });
    const exception = await tx.exceptionCase.findUnique({ where: { activeKey: `${orderId}:${ENGINE_INFRA_SCOPE}` } });
    if (exception) {
      if (exception.status !== 'open' || exception.actionAttemptedAt) engineSiteFail('engine_story_review_continuation_external_action');
      const metadata = { operationKey, parentHold: STORY_REVIEW_PARENT_HOLD, continuationSha256: canonicalHash(record), operatorRequired: false };
      const moved = await tx.exceptionCase.updateMany({ where: { id: exception.id, status: 'open',
        claimVersion: exception.claimVersion, actionAttemptedAt: null }, data: { status: 'resolved', activeKey: null, nextActionAt: null,
        leaseExpiresAt: null, claimVersion: { increment: 1 }, resolution: metadata } });
      if (moved.count !== 1) engineSiteFail('engine_story_review_continuation_external_action');
      await tx.exceptionCaseAudit.createMany({ data: [{ eventKey: canonicalHash({ operationKey }), caseId: exception.id, fromStatus: 'open',
        toStatus: 'resolved', actor: actorId, reason: 'story_review_continuation_activated', metadata, createdAt: new Date(now) }] });
    }
    const successor: EngineCheckpoint = { ...current, authority, storyReviewParentAuthority: current.authority,
      phase: 'story', progressAt: now, recovery: undefined, failure: undefined };
    await tx.generationJob.update({ where: { orderId }, data: { status: 'pending', currentStage: 'engine_site_story',
      lockedBy: null, leaseExpiresAt: null, retryable: true, lastError: null, failedAt: null,
      pipelineCache: { engineSite: successor } as unknown as Prisma.InputJsonValue } });
    if (await executeQaQualityContinuationCas(tx, { orderId, ownerId: actorId, qualityHold: STORY_REVIEW_PARENT_HOLD,
      deliveryFence: grant.expectedDeliveryFence, inputVersion: order.inputVersion, paymentId: engineQaFakePaymentId(orderId) }) !== 1)
      engineSiteFail('engine_story_review_continuation_hold_changed');
    return { orderId, dispatch, epoch: now, runnable: true };
  });
}
