import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { executeQaQualityContinuationCas } from '@/lib/generation-pipeline/order-authority';
import { authorityDigest, engineOrderAuthoritySchema, engineSiteFail, type EngineOrderAuthority } from './contract';
import { parseEngineCheckpoint, type EngineCheckpoint } from './durable-worker';
import { ENGINE_INFRA_SCOPE } from './failure-policy';
import { engineAbsoluteDeadlineExpired } from './execution-deadlines';
import { engineCallAuthorityDigest, inspectEngineOrderMeter, isCarriedEngineCall, lockEngineOrder, requireRegisteredEngineAuthority } from './order-meter';
import { loadEngineOrderSnapshot } from './personal-jobs';
import { assertEnginePolicyCurrent, configuredEngineSpendPolicy, engineProfileAuthority, engineQaQueueBinding, type EngineQaQueueBinding } from './platform-policy';
import { originalEngineQaQueuePayment } from './qa-fake-payment';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaFakePaymentId, engineQaScope } from './qa-order-policy';
import { qaHeldOperatorCheckpoint } from './qa-storyboard-reviews';
import { storyContinuationLedgerPin } from './story-continuation-record';
import { SAME_ORDER_CONTINUATION, SAME_ORDER_CONTINUATION_KIND, sameOrderContinuationGrantSchema, sameOrderContinuationKey,
  type SameOrderContinuationGrant } from './same-order-continuation-policy';
import { readSameOrderContinuationRecord, sameOrderContinuationRecordSchema } from './same-order-continuation-record';
import type { EnginePrivateStorage } from './private-storage';
import { verifyHeldPageRecheck } from './qa-held-page-recheck';
import { nativePageRecheckStep, pageRecheckMatchesCheckpoint } from './settled-page-recheck-policy';

/** The reviewed grant for one order and one generation, set on the protected QA Preview only (never production, never real payment). */
export function configuredSameOrderContinuationGrant(orderId: string) {
  if (process.env.VERCEL_ENV !== 'preview' || engineQaScope()?.payment !== 'fake') return null;
  const raw = process.env.ENGINE_SITE_QA_SAME_ORDER_CONTINUATION;
  if (!raw || raw.length > 16384) return null;
  try {
    const grant = sameOrderContinuationGrantSchema.parse(JSON.parse(raw));
    return grant.orderId === orderId && grant.expiresAt > Date.now() ? grant : null;
  } catch { return null; }
}

/**
 * The successor: the parent's exact authority (profile, offer, budget slots and caps, every fixed continuation and the earlier chain, all
 * unchanged) on the new source/policy, appending exactly one binding; it takes the deployed profile's opt-in storyboard span capacity and
 * material evidence span ranges.
 */
export function buildSameOrderContinuationAuthority(parent: EngineOrderAuthority, grant: SameOrderContinuationGrant,
  dispatch: EngineQaQueueBinding, activatedAt: number, profile: Readonly<Record<string, unknown>>) {
  const { orderId, sourceRevision, expectedDeliveryFence: _fence, expiresAt: _expiry, parentSteps, ...binding } = grant;
  const slots = new Set(parent.budget.steps.map(slot => slot.id)), chain = parent.sameOrderContinuations ?? [];
  // dispatch-unknown-spent/v1: the one claimed-but-unknown step was bought by the parent too, so the parent owns it beside its settled calls.
  const unknown = binding.dispatchUnknown?.step, bought = unknown ? [...parentSteps, unknown].sort() : [...parentSteps];
  if (parent.orderId !== orderId || parent.appearanceContinuation || parent.storyContinuation || parent.coverContinuation ||
      parent.landmarkReviewContinuation || parent.frameReviewContinuation || parent.qaFrameSweep || parent.qaFrameRepair ||
      !parent.currentEngine || authorityDigest(parent) !== binding.parentAuthoritySha256 || binding.generation !== chain.length + 1 ||
      parent.sourceRevision === sourceRevision || parent.policySha256 === dispatch.policySha256 ||
      (unknown !== undefined && (parentSteps.includes(unknown) || !slots.has(`${unknown}2`) || parentSteps.includes(`${unknown}2`))) ||
      (binding.settledPageRecheck && (!parent.savedPageRecoveryPolicy || !parent.pageDeliveryPolicy ||
        !parentSteps.includes(binding.settledPageRecheck.step))) ||
      binding.ownedSteps.some(step => !slots.has(step) || !bought.includes(step)) ||
      canonicalHash(bought.filter(step => !isCarriedEngineCall(parent, step))) !== canonicalHash(binding.ownedSteps))
    engineSiteFail('engine_same_order_continuation_parent_changed');
  return engineOrderAuthoritySchema.parse({ ...parent, sourceRevision, policySha256: dispatch.policySha256,
    ...(profile.storyboardSpanCapacityPolicy ? { storyboardSpanCapacityPolicy: profile.storyboardSpanCapacityPolicy } : {}),
    // material-evidence-span-range/v1: a compile-only option of the successor's own claims (carried calls keep their buyers' wires).
    ...(profile.materialEvidenceSpanPolicy ? { materialEvidenceSpanPolicy: profile.materialEvidenceSpanPolicy } : {}),
    ...(profile.boundPopulationDistinctionPolicy ? { boundPopulationDistinctionPolicy: profile.boundPopulationDistinctionPolicy } : {}),
    sameOrderContinuations: [...chain, { ...binding, version: SAME_ORDER_CONTINUATION, activatedAt }] });
}

/** The exact parked parent and its immutable set of bought steps. */
export function sameOrderHoldMatches(checkpoint: EngineCheckpoint, grant: SameOrderContinuationGrant) {
  const unknown = grant.dispatchUnknown;
  if (unknown) {
    // dispatch-unknown-spent/v1: a native (page-stage) parent keeps its bound outputs; every call but the one unknown review is settled
    // with a result, and that one is exactly the record's claim: prepared before its claim, never settled, no provider id, its request asset.
    const call = checkpoint.calls[unknown.step];
    const settledSteps = Object.keys(checkpoint.calls).filter(step => step !== unknown.step).sort();
    return checkpoint.phase === 'operator' && checkpoint.waiting === null && checkpoint.recovery?.resumePhase === 'native' &&
      (checkpoint.authority.sameOrderContinuations?.length ?? 0) === grant.generation - 1 &&
      canonicalHash(settledSteps) === canonicalHash(grant.parentSteps) &&
      settledSteps.every(step => checkpoint.calls[step].settled && !!checkpoint.calls[step].resultAssetId) &&
      !!call && call.preparedBeforeClaim === true && call.settled === false && !call.pendingId && !call.resultAssetId &&
      call.wireSha256 === unknown.wireSha256 && call.requestAssetId === unknown.requestAssetId &&
      !checkpoint.calls[`${unknown.step}2`] && canonicalHash(checkpoint) === grant.parentCheckpointSha256;
  }
  const recheck = grant.settledPageRecheck;
  if (recheck) {
    const frame = Number(nativePageRecheckStep(recheck.step)?.[1]);
    const calls = Object.entries(checkpoint.calls);
    const prepared = calls.filter(([step]) => !grant.parentSteps.includes(step));
    return checkpoint.phase === 'operator' && checkpoint.waiting === null && checkpoint.recovery?.resumePhase === 'native' &&
      (checkpoint.authority.sameOrderContinuations?.length ?? 0) === grant.generation - 1 &&
      pageRecheckMatchesCheckpoint(checkpoint, recheck) && grant.parentSteps.includes(recheck.step) &&
      Array.from({ length: frame + 1 }, (_, page) => checkpoint.outputs[`native_page_${page}`]).every(Boolean) &&
      calls.length === grant.parentSteps.length + prepared.length &&
      grant.parentSteps.every(step => checkpoint.calls[step]?.settled && !!checkpoint.calls[step].resultAssetId) &&
      prepared.length <= 1 && prepared.every(([step, call]) => step === `page_${frame + 1}_0` && frame < 8 &&
        call.preparedBeforeClaim && !call.settled && !call.pendingId && !call.resultAssetId && call.polls === 0) &&
      canonicalHash(checkpoint) === grant.parentCheckpointSha256;
  }
  return checkpoint.phase === 'operator' && checkpoint.waiting === null && Object.keys(checkpoint.outputs).length === 0 &&
    (checkpoint.authority.sameOrderContinuations?.length ?? 0) === grant.generation - 1 &&
    canonicalHash(Object.keys(checkpoint.calls).sort()) === canonicalHash(grant.parentSteps) &&
    Object.values(checkpoint.calls).every(call => call.settled && !!call.resultAssetId) &&
    canonicalHash(checkpoint) === grant.parentCheckpointSha256;
}

/** Every authority a checkpoint carries (its own and each continuation parent it keeps). */
export const checkpointAuthorities = (cp: EngineCheckpoint) => [cp.authority, cp.storyReviewParentAuthority, cp.storyboardParentAuthority,
  cp.storyboardRepairParentAuthority, ...(cp.sameOrderParentAuthorities ?? [])].filter((a): a is EngineOrderAuthority => !!a);

export async function activateEngineSameOrderContinuation(db: PrismaClient, storage: () => EnginePrivateStorage, orderId: string, actorId: string, origin: string) {
  const qa = engineQaScope(), grant = configuredSameOrderContinuationGrant(orderId);
  if (!grant || qa?.payment !== 'fake' || qa.parentId !== actorId || qa.origin !== origin) engineSiteFail('engine_same_order_continuation_unavailable');
  const policy = configuredEngineSpendPolicy(), dispatch = engineQaQueueBinding(policy), profile = engineProfileAuthority(policy) as Record<string, unknown>;
  if (!dispatch || grant.sourceRevision !== policy.sourceRevision || policy.maximumCalls !== 157 || policy.maximumMicroUsd !== 12_000_000)
    engineSiteFail('engine_same_order_continuation_unavailable');
  const grantSha256 = canonicalHash(grant), operationKey = sameOrderContinuationKey(orderId, grant.generation);
  const duplicate = async (tx: Pick<Prisma.TransactionClient, 'atomicOperationReceipt' | 'order' | 'generationJob'>) => {
    const saved = await readSameOrderContinuationRecord(tx, orderId, grant.generation);
    if (!saved) return null;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (saved.actorId !== actorId || saved.grantSha256 !== grantSha256 || canonicalHash(saved.dispatch) !== canonicalHash(dispatch) ||
        authorityDigest(parseEngineCheckpoint(job?.pipelineCache).authority) !== authorityDigest(saved.authority))
      engineSiteFail('engine_same_order_continuation_already_used');
    return { orderId, dispatch, epoch: saved.authority.sameOrderContinuations![grant.generation - 1].activatedAt,
      runnable: order.status === 'generating' && order.deliveryHoldReason === null && !order.manualReviewRequired };
  };
  const already = await duplicate(db);
  if (already) return already;

  const held = await qaHeldOperatorCheckpoint(db, orderId, actorId, origin, [grant.parentHold]);
  if (!held || !sameOrderHoldMatches(held, grant)) engineSiteFail('engine_same_order_continuation_hold_changed');
  const loaded = await loadEngineOrderSnapshot(db, orderId);
  if (held.snapshotSha256 !== loaded.inputSha256 || loaded.order.deliveryFenceVersion !== grant.expectedDeliveryFence ||
      engineAbsoluteDeadlineExpired(loaded.order.createdAt))
    engineSiteFail('engine_same_order_continuation_hold_changed');
  const planned = buildSameOrderContinuationAuthority(held.authority, grant, dispatch, Date.now(), profile);
  assertEnginePolicyCurrent(planned);
  const recheck = grant.settledPageRecheck ? await verifyHeldPageRecheck(db, storage, held, grant.settledPageRecheck) : undefined;
  // The registered parent's ledger stays intact. The planned chain can reconcile only its named, verified settlement.
  const meter = await inspectEngineOrderMeter(db, held.authority, { departureChain: planned.sameOrderContinuations, activationRecheck: recheck });
  const unknown = grant.dispatchUnknown;
  if (meter.blocked || meter.failedCalls - meter.settledPageRecheckFailures !== (grant.boundDeparture ? 1 : 0) ||
      (recheck && meter.settledPageRecheckFailures === 0) || meter.pendingCalls || meter.unknownCalls ||
      meter.logicalCalls !== grant.parentSteps.length + (unknown ? 1 : 0) || meter.accountedMicroUsd >= policy.maximumMicroUsd)
    engineSiteFail('engine_same_order_continuation_budget');

  return db.$transaction(async tx => {
    await lockEngineOrder(tx, orderId);
    const replay = await duplicate(tx);
    if (replay) return replay;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { wizardSession: true } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (!job) engineSiteFail('engine_same_order_continuation_hold_changed');
    const current = parseEngineCheckpoint(job.pipelineCache), now = Date.now();
    if (grant.expiresAt <= now || engineAbsoluteDeadlineExpired(order.createdAt, now) ||
        job.lockedBy && job.leaseExpiresAt && job.leaseExpiresAt.getTime() > now ||
        job.currentStage !== 'engine_site_operator' || order.status !== 'needs_human_qa' ||
        order.deliveryHoldReason !== 'engine_site_hold:infrastructure' || order.lastError !== grant.parentHold ||
        !order.manualReviewRequired || order.deliveryFenceVersion !== grant.expectedDeliveryFence ||
        order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER || !engineOrderPaymentAccepted(order, order.wizardSession?.sessionId) ||
        !sameOrderHoldMatches(current, grant) ||
        canonicalHash(order.wizardSession?.data ?? null) !== canonicalHash(loaded.order.wizardSession?.data ?? null))
      engineSiteFail('engine_same_order_continuation_hold_changed');
    await requireRegisteredEngineAuthority(tx, current.authority);
    // The original queue payment was made under the authority that bought the order's first call (the story author).
    const payment = await originalEngineQaQueuePayment(tx, orderId), first = engineCallAuthorityDigest(current.authority, 'story_author');
    const buyer = checkpointAuthorities(current).find(a => authorityDigest(a) === first);
    if (!payment || !buyer || canonicalHash(payment) !== grant.originalPaymentSha256 || payment.policySha256 !== buyer.policySha256)
      engineSiteFail('engine_same_order_continuation_parent_changed');
    // Exactly the claim/settlement rows of the parent's settled calls (no other slot was ever claimed).
    const rows = await tx.atomicOperationReceipt.findMany({ where: { orderId, kind: { in: ['engine_site_call_claim_v1', 'engine_site_call_result_v1'] } } });
    if (rows.length !== 2 * grant.parentSteps.length + (unknown ? 1 : 0) || storyContinuationLedgerPin(rows) !== grant.parentLedgerSha256)
      engineSiteFail('engine_same_order_continuation_parent_ledger_changed');
    if (unknown) {
      // dispatch-unknown-spent/v1, under the Order lock: the ONE unpaired claim is exactly the record's (key, payload, reserve), no result and
      // no provider id (pending row) exist for it, and its `_qa2` successor was never claimed. A late pending id or result stops activation:
      // the existing polling/settlement path must re-evaluate the original evidence instead.
      const key = (step: string, part: string) => `engine-site/v1/${orderId}/call/${step}/${part}`;
      const settled = new Set(rows.filter(r => r.kind === 'engine_site_call_result_v1').map(r => r.operationKey.split('/').slice(-2)[0]));
      const unpaired = rows.filter(r => r.kind === 'engine_site_call_claim_v1' && !settled.has(r.operationKey.split('/').slice(-2)[0]));
      const claim = unpaired.length === 1 ? (unpaired[0].result as { value?: { step?: string; wireSha256?: string; maximumMicroUsd?: number } } | null)?.value : undefined;
      if (unpaired.length !== 1 || unpaired[0].operationKey !== key(unknown.step, 'claim') || unpaired[0].payloadHash !== unknown.claimPayloadHash ||
          claim?.step !== unknown.step || claim.wireSha256 !== unknown.wireSha256 || claim.maximumMicroUsd !== unknown.reserveMicroUsd ||
          await tx.atomicOperationReceipt.findUnique({ where: { operationKey: key(unknown.step, 'pending') } }) ||
          await tx.atomicOperationReceipt.findUnique({ where: { operationKey: key(unknown.step, 'result') } }) ||
          await tx.atomicOperationReceipt.findUnique({ where: { operationKey: key(`${unknown.step}2`, 'claim') } }))
        engineSiteFail('engine_same_order_dispatch_unknown_changed');
    }
    if (await tx.deliveryOutbox.findFirst({ where: { orderId } }) || await tx.exceptionCase.findFirst({ where: { orderId, status: 'refund_pending' } }))
      engineSiteFail('engine_same_order_continuation_external_action');
    const authority = buildSameOrderContinuationAuthority(current.authority, grant, dispatch, now, profile);
    assertEnginePolicyCurrent(authority);
    const record = sameOrderContinuationRecordSchema.parse({ authority, parentCheckpoint: current, actorId, grantSha256,
      deliveryFence: order.deliveryFenceVersion + 1, dispatch });
    await tx.atomicOperationReceipt.create({ data: { operationKey, orderId, kind: SAME_ORDER_CONTINUATION_KIND,
      payloadHash: hashOperationPayload(record), result: { value: record } as unknown as Prisma.InputJsonValue } });
    const exception = await tx.exceptionCase.findUnique({ where: { activeKey: `${orderId}:${ENGINE_INFRA_SCOPE}` } });
    if (exception) {
      if (exception.status !== 'open' || exception.actionAttemptedAt) engineSiteFail('engine_same_order_continuation_external_action');
      const metadata = { operationKey, parentHold: grant.parentHold, continuationSha256: canonicalHash(record), operatorRequired: false };
      const moved = await tx.exceptionCase.updateMany({ where: { id: exception.id, status: 'open',
        claimVersion: exception.claimVersion, actionAttemptedAt: null }, data: { status: 'resolved', activeKey: null, nextActionAt: null,
        leaseExpiresAt: null, claimVersion: { increment: 1 }, resolution: metadata } });
      if (moved.count !== 1) engineSiteFail('engine_same_order_continuation_external_action');
      await tx.exceptionCaseAudit.createMany({ data: [{ eventKey: canonicalHash({ operationKey }), caseId: exception.id, fromStatus: 'open',
        toStatus: 'resolved', actor: actorId, reason: 'same_order_continuation_activated', metadata, createdAt: new Date(now) }] });
    }
    // Native parents resume with the same outputs. A prepared request with no ledger row will be compiled under the new authority.
    const successor: EngineCheckpoint = { ...current, authority, sameOrderParentAuthorities: [...(current.sameOrderParentAuthorities ?? []), current.authority],
      phase: unknown || recheck ? 'native' : 'story', progressAt: now, recovery: undefined, failure: undefined,
      ...(recheck ? {
        calls: Object.fromEntries(grant.parentSteps.map(step => [step, current.calls[step]])),
        settledPageRechecks: { ...current.settledPageRechecks, [recheck.step]: recheck },
      } : {}) };
    await tx.generationJob.update({ where: { orderId }, data: { status: 'pending', currentStage: `engine_site_${successor.phase}`,
      lockedBy: null, leaseExpiresAt: null, retryable: true, lastError: null, failedAt: null,
      pipelineCache: { engineSite: successor } as unknown as Prisma.InputJsonValue } });
    if (await executeQaQualityContinuationCas(tx, { orderId, ownerId: actorId, qualityHold: grant.parentHold,
      deliveryFence: grant.expectedDeliveryFence, inputVersion: order.inputVersion, paymentId: engineQaFakePaymentId(orderId) }) !== 1)
      engineSiteFail('engine_same_order_continuation_hold_changed');
    return { orderId, dispatch, epoch: now, runnable: true };
  });
}
