import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { executeQaQualityContinuationCas } from '@/lib/generation-pipeline/order-authority';
import { calibrationStoryboardReviewSchema } from '@/lib/personal-wizard/storyboard';
import { authorityDigest, engineOrderAuthoritySchema, engineSiteFail, ENGINE_STORYBOARD_PREPARATION_REFUSED,
  STORYBOARD_APPEARANCE_SOURCE, type EngineOrderAuthority } from './contract';
import { parseEngineCheckpoint, type EngineCheckpoint } from './durable-worker';
import { ENGINE_INFRA_SCOPE } from './failure-policy';
import { engineAbsoluteDeadlineExpired } from './execution-deadlines';
import { inspectEngineOrderMeter, lockEngineOrder, requireRegisteredEngineAuthority } from './order-meter';
import { loadEngineOrderSnapshot } from './personal-jobs';
import { assertEnginePolicyCurrent, configuredEngineSpendPolicy, engineQaQueueBinding, type EngineQaQueueBinding } from './platform-policy';
import { originalEngineQaQueuePayment } from './qa-fake-payment';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaFakePaymentId, engineQaScope } from './qa-order-policy';
import { qaHeldOperatorCheckpoint, readQaSettledOutput } from './qa-storyboard-reviews';
import { ENGINE_BOUND_REVIEW_STEP } from './storyboard-binding-policy';
import { storyContinuationLedgerPin } from './story-continuation-record';
import type { EnginePrivateStorage } from './private-storage';
import { APPEARANCE_CLOSED_SLOTS, APPEARANCE_CONTINUATION_KIND, APPEARANCE_NEW_STEPS, APPEARANCE_PARENT_DIAGNOSIS,
  APPEARANCE_PARENT_STEPS, APPEARANCE_REPLACEMENTS, appearanceContinuationGrantSchema, appearanceContinuationKey,
  type AppearanceContinuationGrant } from './appearance-continuation-policy';
import { appearanceContinuationRecordSchema, readAppearanceContinuationRecord } from './appearance-continuation-record';

export function configuredAppearanceContinuationGrant(orderId: string) {
  if (process.env.VERCEL_ENV !== 'preview' || engineQaScope()?.payment !== 'fake') return null;
  const raw = process.env.ENGINE_SITE_QA_APPEARANCE_CONTINUATION;
  if (!raw || raw.length > 8192) return null;
  try {
    const grant = appearanceContinuationGrantSchema.parse(JSON.parse(raw));
    return grant.orderId === orderId && grant.expiresAt > Date.now() ? grant : null;
  } catch { return null; }
}

export function buildAppearanceContinuationAuthority(parent: EngineOrderAuthority, grant: AppearanceContinuationGrant,
  dispatch: EngineQaQueueBinding, activatedAt: number) {
  const { orderId, sourceRevision, expectedDeliveryFence: _fence, expiresAt: _expiry, ...binding } = grant;
  const slots = new Map(parent.budget.steps.map(slot => [slot.id, slot.maximumMicroUsd]));
  if (parent.orderId !== orderId || parent.appearanceContinuation || parent.storyContinuation || parent.coverContinuation ||
      parent.storyboardAppearanceSource || authorityDigest(parent) !== binding.parentAuthoritySha256 ||
      parent.sourceRevision === sourceRevision || parent.policySha256 === dispatch.policySha256 ||
      parent.budget.steps.length !== 121 || APPEARANCE_CLOSED_SLOTS.some(step => !slots.has(step)) ||
      APPEARANCE_NEW_STEPS.some(step => slots.has(step)))
    engineSiteFail('engine_appearance_continuation_parent_changed');
  return engineOrderAuthoritySchema.parse({ ...parent, sourceRevision, policySha256: dispatch.policySha256,
    storyboardAppearanceSource: STORYBOARD_APPEARANCE_SOURCE, appearanceContinuation: { ...binding, activatedAt },
    budget: { ...parent.budget, steps: [...parent.budget.steps.filter(slot => !APPEARANCE_CLOSED_SLOTS.includes(slot.id)),
      ...Object.entries(APPEARANCE_REPLACEMENTS).map(([base, id]) => ({ id, maximumMicroUsd: slots.get(base) }))] } });
}

export function appearanceHoldMatches(checkpoint: EngineCheckpoint, grant: AppearanceContinuationGrant) {
  return checkpoint.phase === 'operator' && checkpoint.waiting === null && Object.keys(checkpoint.outputs).length === 0 &&
    checkpoint.failure?.chain[0]?.code === ENGINE_STORYBOARD_PREPARATION_REFUSED &&
    checkpoint.failure.chain.some(entry => entry.code === APPEARANCE_PARENT_DIAGNOSIS) &&
    canonicalHash(Object.keys(checkpoint.calls).sort()) === canonicalHash(APPEARANCE_PARENT_STEPS) &&
    Object.values(checkpoint.calls).every(call => call.settled && !!call.resultAssetId) &&
    canonicalHash(checkpoint) === grant.parentCheckpointSha256;
}

export async function activateEngineAppearanceContinuation(db: PrismaClient, storage: () => EnginePrivateStorage,
  orderId: string, actorId: string, origin: string) {
  const qa = engineQaScope(), grant = configuredAppearanceContinuationGrant(orderId);
  if (!grant || qa?.payment !== 'fake' || qa.parentId !== actorId || qa.origin !== origin)
    engineSiteFail('engine_appearance_continuation_unavailable');
  const policy = configuredEngineSpendPolicy(), dispatch = engineQaQueueBinding(policy);
  if (!dispatch || grant.sourceRevision !== policy.sourceRevision || policy.maximumCalls !== 121 ||
      policy.maximumMicroUsd !== 12_000_000 || policy.engineProfile?.storyboardAppearanceSource !== STORYBOARD_APPEARANCE_SOURCE)
    engineSiteFail('engine_appearance_continuation_unavailable');
  const grantSha256 = canonicalHash(grant), operationKey = appearanceContinuationKey(orderId);
  const duplicate = async (tx: Pick<Prisma.TransactionClient, 'atomicOperationReceipt' | 'order' | 'generationJob'>) => {
    const saved = await readAppearanceContinuationRecord(tx, orderId);
    if (!saved) return null;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (saved.actorId !== actorId || saved.grantSha256 !== grantSha256 ||
        canonicalHash(saved.dispatch) !== canonicalHash(dispatch) ||
        authorityDigest(parseEngineCheckpoint(job?.pipelineCache).authority) !== authorityDigest(saved.authority))
      engineSiteFail('engine_appearance_continuation_already_used');
    return { orderId, dispatch, epoch: saved.authority.appearanceContinuation!.activatedAt,
      runnable: order.status === 'generating' && order.deliveryHoldReason === null && !order.manualReviewRequired };
  };
  const already = await duplicate(db);
  if (already) return already;

  const held = await qaHeldOperatorCheckpoint(db, orderId, actorId, origin, [ENGINE_STORYBOARD_PREPARATION_REFUSED]);
  if (!held || !appearanceHoldMatches(held, grant)) engineSiteFail('engine_appearance_continuation_hold_changed');
  const loaded = await loadEngineOrderSnapshot(db, orderId);
  if (loaded.snapshot.appearance.kind !== 'description' || held.snapshotSha256 !== loaded.inputSha256 ||
      loaded.order.deliveryFenceVersion !== grant.expectedDeliveryFence || engineAbsoluteDeadlineExpired(loaded.order.createdAt))
    engineSiteFail('engine_appearance_continuation_hold_changed');
  // The reviewed grant binds this exact raw judgment. It does not turn an identity hold into an accepted bound board.
  const raw = calibrationStoryboardReviewSchema.parse(await readQaSettledOutput(db, storage, orderId, held, ENGINE_BOUND_REVIEW_STEP));
  const checks = [...raw.bookChecks, ...raw.frames.flatMap(frame => frame.checks)];
  if (canonicalHash(raw) !== grant.boundReviewSha256 || !checks.some(check => check.verdict !== 'supported' &&
      check.issues.some(issue => issue.impact === 'identity' && issue.ref === 'cast:child' && issue.basis === 'contradiction')))
    engineSiteFail('engine_appearance_continuation_evidence_changed');
  const planned = buildAppearanceContinuationAuthority(held.authority, grant, dispatch, Date.now());
  assertEnginePolicyCurrent(planned);
  const meter = await inspectEngineOrderMeter(db, held.authority);
  const reserve = planned.budget.steps.filter(slot => APPEARANCE_NEW_STEPS.includes(slot.id))
    .reduce((sum, slot) => sum + slot.maximumMicroUsd, 0);
  if (meter.blocked || meter.failedCalls || meter.logicalCalls !== APPEARANCE_PARENT_STEPS.length ||
      meter.logicalCalls + APPEARANCE_NEW_STEPS.length > policy.maximumCalls ||
      meter.accountedMicroUsd + reserve > policy.maximumMicroUsd)
    engineSiteFail('engine_appearance_continuation_budget');

  return db.$transaction(async tx => {
    await lockEngineOrder(tx, orderId);
    const replay = await duplicate(tx);
    if (replay) return replay;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { wizardSession: true } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (!job) engineSiteFail('engine_appearance_continuation_hold_changed');
    const current = parseEngineCheckpoint(job.pipelineCache), now = Date.now();
    if (grant.expiresAt <= now || engineAbsoluteDeadlineExpired(order.createdAt, now) ||
        job.lockedBy && job.leaseExpiresAt && job.leaseExpiresAt.getTime() > now ||
        job.currentStage !== 'engine_site_operator' || order.status !== 'needs_human_qa' ||
        order.deliveryHoldReason !== 'engine_site_hold:infrastructure' || order.lastError !== ENGINE_STORYBOARD_PREPARATION_REFUSED ||
        !order.manualReviewRequired || order.deliveryFenceVersion !== grant.expectedDeliveryFence ||
        order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER || !engineOrderPaymentAccepted(order, order.wizardSession?.sessionId) ||
        !appearanceHoldMatches(current, grant) ||
        canonicalHash(order.wizardSession?.data ?? null) !== canonicalHash(loaded.order.wizardSession?.data ?? null))
      engineSiteFail('engine_appearance_continuation_hold_changed');
    await requireRegisteredEngineAuthority(tx, current.authority);
    const payment = await originalEngineQaQueuePayment(tx, orderId);
    if (!payment || canonicalHash(payment) !== grant.originalPaymentSha256 || payment.policySha256 !== current.authority.policySha256)
      engineSiteFail('engine_appearance_continuation_parent_changed');
    const rows = await tx.atomicOperationReceipt.findMany({ where: { orderId, kind: { in: ['engine_site_call_claim_v1', 'engine_site_call_result_v1'] } } });
    if (rows.length !== 2 * APPEARANCE_PARENT_STEPS.length || storyContinuationLedgerPin(rows) !== grant.parentLedgerSha256)
      engineSiteFail('engine_appearance_continuation_parent_ledger_changed');
    if (await tx.deliveryOutbox.findFirst({ where: { orderId } }) || await tx.exceptionCase.findFirst({ where: { orderId, status: 'refund_pending' } }))
      engineSiteFail('engine_appearance_continuation_external_action');
    const authority = buildAppearanceContinuationAuthority(current.authority, grant, dispatch, now);
    assertEnginePolicyCurrent(authority);
    const record = appearanceContinuationRecordSchema.parse({ authority, parentCheckpoint: current, actorId, grantSha256,
      deliveryFence: order.deliveryFenceVersion + 1, dispatch });
    await tx.atomicOperationReceipt.create({ data: { operationKey, orderId, kind: APPEARANCE_CONTINUATION_KIND,
      payloadHash: hashOperationPayload(record), result: { value: record } as unknown as Prisma.InputJsonValue } });
    const exception = await tx.exceptionCase.findUnique({ where: { activeKey: `${orderId}:${ENGINE_INFRA_SCOPE}` } });
    if (exception) {
      if (exception.status !== 'open' || exception.actionAttemptedAt) engineSiteFail('engine_appearance_continuation_external_action');
      const metadata = { operationKey, parentHold: ENGINE_STORYBOARD_PREPARATION_REFUSED, continuationSha256: canonicalHash(record), operatorRequired: false };
      const moved = await tx.exceptionCase.updateMany({ where: { id: exception.id, status: 'open',
        claimVersion: exception.claimVersion, actionAttemptedAt: null }, data: { status: 'resolved', activeKey: null, nextActionAt: null,
        leaseExpiresAt: null, claimVersion: { increment: 1 }, resolution: metadata } });
      if (moved.count !== 1) engineSiteFail('engine_appearance_continuation_external_action');
      await tx.exceptionCaseAudit.createMany({ data: [{ eventKey: canonicalHash({ operationKey }), caseId: exception.id, fromStatus: 'open',
        toStatus: 'resolved', actor: actorId, reason: 'appearance_continuation_activated', metadata, createdAt: new Date(now) }] });
    }
    const successor: EngineCheckpoint = { ...current, authority, appearanceParentAuthority: current.authority,
      phase: 'story', progressAt: now, recovery: undefined, failure: undefined };
    await tx.generationJob.update({ where: { orderId }, data: { status: 'pending', currentStage: 'engine_site_story',
      lockedBy: null, leaseExpiresAt: null, retryable: true, lastError: null, failedAt: null,
      pipelineCache: { engineSite: successor } as unknown as Prisma.InputJsonValue } });
    if (await executeQaQualityContinuationCas(tx, { orderId, ownerId: actorId, qualityHold: ENGINE_STORYBOARD_PREPARATION_REFUSED,
      deliveryFence: grant.expectedDeliveryFence, inputVersion: order.inputVersion, paymentId: engineQaFakePaymentId(orderId) }) !== 1)
      engineSiteFail('engine_appearance_continuation_hold_changed');
    return { orderId, dispatch, epoch: now, runnable: true };
  });
}
