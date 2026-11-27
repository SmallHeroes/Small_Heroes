import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { executeQaQualityContinuationCas } from '@/lib/generation-pipeline/order-authority';
import { STORY_CONTENT_REPAIR_RANGE_POLICY } from '@/lib/personal-wizard/story-content-repair-policy';
import { engineOrderAuthoritySchema, engineSiteFail, ENGINE_SITE_PROTOCOL, ENGINE_STORY_READING_HELD, type EngineOrderAuthority } from './contract';
import { parseEngineCheckpoint, type EngineCheckpoint, type EngineRuntime } from './durable-worker';
import { ENGINE_INFRA_SCOPE } from './failure-policy';
import { inspectEngineOrderMeter, lockEngineOrder } from './order-meter';
import { loadEngineOrderSnapshot } from './personal-jobs';
import { assertEnginePolicyCurrent, configuredEngineSpendPolicy, engineQaQueueBinding, type EngineQaQueueBinding } from './platform-policy';
import type { EnginePrivateStorage } from './private-storage';
import type { EngineProviderPorts } from './provider-plans';
import { originalEngineQaQueuePayment } from './qa-fake-payment';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaFakePaymentId, engineQaScope } from './qa-order-policy';
import { qaHeldOperatorCheckpoint, readQaSettledResult } from './qa-storyboard-reviews';
import { HISTORICAL_STORY_STEPS, STORY_CONTINUATION_KIND, STORY_CONTINUATION_STEPS,
  storyContinuationGrantSchema, storyContinuationKey, type StoryContinuationGrant } from './story-continuation-policy';
import { readStoryContinuationRecord, storyContinuationLedgerPin, storyContinuationRecordSchema } from './story-continuation-record';
import { planHeldStoryContinuation } from './story-preparation';

const denied = (): never => engineSiteFail('engine_story_continuation_preflight_provider_denied');
const offlinePorts: EngineProviderPorts = { fetch: async () => denied(), openAIKey: denied, anthropicKey: denied };
const LEDGER_KINDS = ['engine_site_call_claim_v1', 'engine_site_call_result_v1'];

export function configuredStoryContinuationGrant(orderId: string) {
  if (process.env.VERCEL_ENV !== 'preview' || engineQaScope()?.payment !== 'fake') return null;
  const raw = process.env.ENGINE_SITE_QA_STORY_CONTINUATION;
  if (!raw || raw.length > 8192) return null;
  try {
    const grant = storyContinuationGrantSchema.parse(JSON.parse(raw));
    return grant.orderId === orderId && grant.expiresAt > Date.now() ? grant : null;
  } catch { return null; }
}

export function buildStoryContinuationAuthority(parent: EngineOrderAuthority, grant: StoryContinuationGrant, dispatch: EngineQaQueueBinding, activatedAt: number) {
  const { orderId, sourceRevision, expectedDeliveryFence: _fence, expiresAt: _expiry, ...binding } = grant;
  if (parent.orderId !== orderId || parent.storyContinuation || canonicalHash(parent) !== binding.parentAuthoritySha256 ||
      parent.sourceRevision === sourceRevision || parent.policySha256 === dispatch.policySha256)
    engineSiteFail('engine_story_continuation_parent_changed');
  return engineOrderAuthoritySchema.parse({ ...parent, sourceRevision, policySha256: dispatch.policySha256,
    storyContentRepairPolicy: STORY_CONTENT_REPAIR_RANGE_POLICY, storyComparisonOutputRetryPolicy: undefined,
    storyContinuation: { ...binding, activatedAt }, budget: { ...parent.budget,
      steps: [...parent.budget.steps.filter(slot => !slot.id.startsWith('story_') || HISTORICAL_STORY_STEPS.includes(slot.id)),
        ...STORY_CONTINUATION_STEPS] } });
}

function readOnlyRuntime(db: PrismaClient, storage: () => EnginePrivateStorage, orderId: string, checkpoint: EngineCheckpoint): EngineRuntime {
  return { checkpoint, signal: new AbortController().signal, check() {},
    async result(step) { return await readQaSettledResult(db, storage, orderId, checkpoint, step) ?? denied(); },
    call: async () => denied(), load: async () => denied(), save: async () => denied(), advance: async () => denied() };
}

function originalHoldMatches(checkpoint: EngineCheckpoint, grant: StoryContinuationGrant) {
  return checkpoint.phase === 'operator' && !checkpoint.authority.storyContinuation && checkpoint.waiting === null &&
    Object.keys(checkpoint.outputs).length === 0 && Object.keys(checkpoint.calls).length === HISTORICAL_STORY_STEPS.length &&
    HISTORICAL_STORY_STEPS.every(step => checkpoint.calls[step]?.settled && checkpoint.calls[step]?.resultAssetId) &&
    canonicalHash(checkpoint) === grant.parentCheckpointSha256;
}

/** Append-only activation for a single named held fictional QA order. Provider work remains with the metered queue worker. */
export async function activateEngineStoryContinuation(db: PrismaClient, storage: () => EnginePrivateStorage,
  orderId: string, actorId: string, origin: string) {
  const qa = engineQaScope(), grant = configuredStoryContinuationGrant(orderId);
  if (!grant || qa?.payment !== 'fake' || qa.parentId !== actorId || origin !== qa.origin)
    engineSiteFail('engine_story_continuation_unavailable');
  const policy = configuredEngineSpendPolicy(), dispatch = engineQaQueueBinding(policy);
  if (!dispatch || grant.sourceRevision !== policy.sourceRevision || policy.maximumCalls !== 121 || policy.maximumMicroUsd !== 12_000_000)
    engineSiteFail('engine_story_continuation_unavailable');

  const duplicate = async (tx: Pick<Prisma.TransactionClient, 'atomicOperationReceipt' | 'order' | 'generationJob'>) => {
    const saved = await readStoryContinuationRecord(tx, orderId);
    if (!saved) return null;
    const binding = saved.authority.storyContinuation!;
    if (saved.actorId !== actorId || saved.grantSha256 !== canonicalHash(grant) ||
        canonicalHash(saved.dispatch) !== canonicalHash(dispatch))
      engineSiteFail('engine_story_continuation_already_used');
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    const checkpoint = parseEngineCheckpoint(job?.pipelineCache);
    if (canonicalHash(checkpoint.authority) !== canonicalHash(saved.authority)) engineSiteFail('engine_story_continuation_record_changed');
    return { orderId, dispatch, epoch: binding.activatedAt, runnable: order.status === 'generating' && order.deliveryHoldReason === null };
  };
  const already = await duplicate(db);
  if (already) return already;

  const checkpoint = await qaHeldOperatorCheckpoint(db, orderId, actorId, origin, [ENGINE_STORY_READING_HELD]);
  if (!checkpoint || !originalHoldMatches(checkpoint, grant)) engineSiteFail('engine_story_continuation_hold_changed');
  const loaded = await loadEngineOrderSnapshot(db, orderId);
  const oldPayment = await originalEngineQaQueuePayment(db, orderId);
  if (!oldPayment || oldPayment.policySha256 !== checkpoint.authority.policySha256 || canonicalHash(oldPayment) !== grant.originalPaymentSha256 ||
      loaded.inputSha256 !== checkpoint.snapshotSha256 || loaded.order.deliveryFenceVersion !== grant.expectedDeliveryFence)
    engineSiteFail('engine_story_continuation_hold_changed');
  const meter = await inspectEngineOrderMeter(db, checkpoint.authority);
  const reserve = STORY_CONTINUATION_STEPS.reduce((sum, slot) => sum + slot.maximumMicroUsd, 0);
  if (meter.blocked || meter.logicalCalls !== HISTORICAL_STORY_STEPS.length || meter.accountedMicroUsd + reserve > policy.maximumMicroUsd)
    engineSiteFail('engine_story_continuation_budget');
  const dry = await planHeldStoryContinuation(readOnlyRuntime(db, storage, orderId, checkpoint), loaded.snapshot, offlinePorts, grant.scope);
  if (dry.sourceSha256 !== grant.targetSourceSha256 || dry.inputSha256 !== grant.editorInputSha256)
    engineSiteFail('engine_story_continuation_plan_changed');

  return db.$transaction(async tx => {
    await lockEngineOrder(tx, orderId);
    const replay = await duplicate(tx);
    if (replay) return replay;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { wizardSession: true } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (!job) engineSiteFail('engine_story_continuation_hold_changed');
    const current = parseEngineCheckpoint(job.pipelineCache), now = Date.now();
    if (grant.expiresAt <= now || job.lockedBy && job.leaseExpiresAt && job.leaseExpiresAt.getTime() > now ||
        job.currentStage !== 'engine_site_operator' || order.status !== 'needs_human_qa' ||
        order.deliveryHoldReason !== 'engine_site_hold:infrastructure' || order.lastError !== ENGINE_STORY_READING_HELD ||
        !order.manualReviewRequired || order.deliveryFenceVersion !== grant.expectedDeliveryFence ||
        order.frozenProductVersion !== ENGINE_SITE_PROTOCOL || order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER ||
        !engineOrderPaymentAccepted(order, order.wizardSession?.sessionId) || !originalHoldMatches(current, grant) ||
        canonicalHash(order.wizardSession?.data ?? null) !== canonicalHash(loaded.order.wizardSession?.data ?? null) ||
        canonicalHash(await originalEngineQaQueuePayment(tx, orderId)) !== grant.originalPaymentSha256)
      engineSiteFail('engine_story_continuation_hold_changed');
    const receipts = await tx.atomicOperationReceipt.findMany({ where: { orderId, kind: { in: LEDGER_KINDS } } });
    if (receipts.length !== 2 * HISTORICAL_STORY_STEPS.length || storyContinuationLedgerPin(receipts) !== grant.parentLedgerSha256)
      engineSiteFail('engine_story_continuation_parent_ledger_changed');
    if (await tx.deliveryOutbox.findFirst({ where: { orderId } }) || await tx.exceptionCase.findFirst({ where: { orderId, status: 'refund_pending' } }))
      engineSiteFail('engine_story_continuation_external_action');
    const authority = buildStoryContinuationAuthority(current.authority, grant, dispatch, now);
    assertEnginePolicyCurrent(authority);
    const record = storyContinuationRecordSchema.parse({ authority, parentCheckpoint: current, actorId, grantSha256: canonicalHash(grant),
      deliveryFence: order.deliveryFenceVersion + 1, dispatch });
    const operationKey = storyContinuationKey(orderId);
    await tx.atomicOperationReceipt.create({ data: { operationKey, orderId, kind: STORY_CONTINUATION_KIND,
      payloadHash: hashOperationPayload(record), result: { value: record } as unknown as Prisma.InputJsonValue } });
    const exception = await tx.exceptionCase.findUnique({ where: { activeKey: `${orderId}:${ENGINE_INFRA_SCOPE}` } });
    if (exception) {
      if (exception.status !== 'open' || exception.actionAttemptedAt) engineSiteFail('engine_story_continuation_external_action');
      const metadata = { operationKey, parentHold: ENGINE_STORY_READING_HELD, continuationSha256: canonicalHash(record), operatorRequired: false };
      const moved = await tx.exceptionCase.updateMany({ where: { id: exception.id, status: 'open',
        claimVersion: exception.claimVersion, actionAttemptedAt: null }, data: { status: 'resolved', activeKey: null,
        nextActionAt: null, leaseExpiresAt: null, claimVersion: { increment: 1 }, resolution: metadata } });
      if (moved.count !== 1) engineSiteFail('engine_story_continuation_external_action');
      await tx.exceptionCaseAudit.createMany({ data: [{ eventKey: canonicalHash({ operationKey }), caseId: exception.id,
        fromStatus: 'open', toStatus: 'resolved', actor: actorId, reason: 'story_continuation_activated', metadata, createdAt: new Date(now) }] });
    }
    const successor: EngineCheckpoint = { version: current.version, authority, storyParentAuthority: current.authority,
      ownerId: current.ownerId, draftId: current.draftId, snapshotSha256: current.snapshotSha256,
      phase: 'story', progressAt: now, waiting: null, calls: current.calls, outputs: {} };
    await tx.generationJob.update({ where: { orderId }, data: { status: 'pending', currentStage: 'engine_site_story',
      lockedBy: null, leaseExpiresAt: null, retryable: true, lastError: null, failedAt: null,
      pipelineCache: { engineSite: successor } as unknown as Prisma.InputJsonValue } });
    if (await executeQaQualityContinuationCas(tx, { orderId, ownerId: actorId, qualityHold: ENGINE_STORY_READING_HELD,
      deliveryFence: grant.expectedDeliveryFence, inputVersion: order.inputVersion,
      paymentId: engineQaFakePaymentId(orderId) }) !== 1)
      engineSiteFail('engine_story_continuation_hold_changed');
    return { orderId, dispatch, epoch: now, runnable: true };
  });
}
