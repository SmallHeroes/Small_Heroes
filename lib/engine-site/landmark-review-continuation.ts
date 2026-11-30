import 'server-only';
import { reviewErrorRecoveryFromContext } from '@/lib/personal-wizard/review-error-recovery-policy';
import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { canonicalHash } from '@/lib/canonical-json';
import { previewQualityContextSha } from '@/lib/local-preview-quality';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { executeQaQualityContinuationCas } from '@/lib/generation-pipeline/order-authority';
import { assessAuditionReview, auditionAnatomyCast, auditionInstanceDistinction, auditionLandmarkTopology,
  auditionPageReviewSchemaForContext, bindLandmarkReviewCatalogue, type AuditionLandmark } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { companionScaleFromContext } from '@/lib/personal-wizard/companion-scale';
import { sceneRelationsFromContext } from '@/lib/personal-wizard/storyboard-scene-relations';
import { LANDMARK_REVIEW_CATALOGUE, SAVED_PAGE_HOLD_OUTPUT, savedPageHoldSchema, type SavedPageHold } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { authorityDigest, engineOrderAuthoritySchema, engineSiteFail, ENGINE_SAVED_PAGE_HELD, type EngineOrderAuthority } from './contract';
import { enginePictureBookReview } from './current-engine-policy';
import { parseEngineCheckpoint, type EngineCheckpoint } from './durable-worker';
import { engineAbsoluteDeadlineExpired } from './execution-deadlines';
import { ENGINE_INFRA_SCOPE } from './failure-policy';
import { inspectEngineOrderMeter, lockEngineOrder, requireRegisteredEngineAuthority } from './order-meter';
import { loadEngineOrderSnapshot } from './personal-jobs';
import { assertEnginePolicyCurrent, configuredEngineSpendPolicy, engineQaQueueBinding, type EngineQaQueueBinding } from './platform-policy';
import { loadEnginePrivateAsset, readEnginePrivateBytes } from './private-assets';
import type { EnginePrivateStorage } from './private-storage';
import { originalEngineQaQueuePayment } from './qa-fake-payment';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaFakePaymentId, engineQaScope } from './qa-order-policy';
import { qaHeldOperatorCheckpoint, readQaSettledOutput } from './qa-storyboard-reviews';
import { storyContinuationLedgerPin } from './story-continuation-record';
import { LANDMARK_REVIEW_CONTINUATION_KIND, LANDMARK_REVIEW_RETIRED_STEP, landmarkReviewContinuationGrantSchema,
  landmarkReviewContinuationKey, landmarkReviewSuccessorStep, type LandmarkReviewContinuationGrant } from './landmark-review-continuation-policy';
import { landmarkReviewContinuationRecordSchema, readLandmarkReviewContinuationRecord } from './landmark-review-continuation-record';

const refusal = 'engine_landmark_review_continuation_evidence_changed';

export function configuredLandmarkReviewContinuationGrant(orderId: string) {
  if (process.env.VERCEL_ENV !== 'preview' || engineQaScope()?.payment !== 'fake') return null;
  const raw = process.env.ENGINE_SITE_QA_LANDMARK_REVIEW_CONTINUATION;
  if (!raw || raw.length > 8192) return null;
  try {
    const grant = landmarkReviewContinuationGrantSchema.parse(JSON.parse(raw));
    return grant.orderId === orderId && grant.expiresAt > Date.now() ? grant : null;
  } catch { return null; }
}

export function buildLandmarkReviewContinuationAuthority(parent: EngineOrderAuthority, grant: LandmarkReviewContinuationGrant,
  dispatch: EngineQaQueueBinding, activatedAt: number) {
  const { orderId, sourceRevision, expectedDeliveryFence: _fence, expiresAt: _expiry, ...binding } = grant;
  const retired = parent.budget.steps.find(slot => slot.id === LANDMARK_REVIEW_RETIRED_STEP);
  const review = parent.budget.steps.find(slot => slot.id === `page_${binding.pageNumber}_0_qa`);
  if (parent.orderId !== orderId || parent.landmarkReviewContinuation || parent.landmarkReviewCatalogue ||
      parent.coverContinuation || parent.storyContinuation || !parent.savedPageRecoveryPolicy ||
      authorityDigest(parent) !== binding.parentAuthoritySha256 || parent.sourceRevision === sourceRevision ||
      parent.policySha256 === dispatch.policySha256 || parent.budget.steps.length !== 121 || !retired ||
      retired.maximumMicroUsd !== review?.maximumMicroUsd || binding.historicalSteps.includes(retired.id))
    engineSiteFail('engine_landmark_review_continuation_parent_changed');
  return engineOrderAuthoritySchema.parse({ ...parent, sourceRevision, policySha256: dispatch.policySha256,
    landmarkReviewCatalogue: LANDMARK_REVIEW_CATALOGUE, landmarkReviewContinuation: { ...binding, activatedAt },
    budget: { ...parent.budget, steps: [...parent.budget.steps.filter(slot => slot.id !== retired.id),
      { id: landmarkReviewSuccessorStep(binding.pageNumber), maximumMicroUsd: retired.maximumMicroUsd }] } });
}

export function canRecoverLandmarkReview(hold: SavedPageHold, grant: LandmarkReviewContinuationGrant) {
  return hold.pageNumber === grant.pageNumber && hold.attempts === 1 && hold.reason === 'unusable_evidence' &&
    hold.rechecked && !hold.reviewEndedAtOutputLimit && !hold.reviewBudgetExhausted && !hold.correctionBudgetExhausted &&
    hold.candidateSha === grant.candidateSha && canonicalHash(hold) === grant.savedPageHoldSha256;
}

export function landmarkReviewHoldMatches(cp: EngineCheckpoint, grant: LandmarkReviewContinuationGrant) {
  if (cp.phase !== 'operator' || cp.waiting !== null || cp.authority.landmarkReviewContinuation ||
      cp.failure?.chain[0]?.code !== ENGINE_SAVED_PAGE_HELD || !cp.outputs.prepared_source || !cp.outputs[SAVED_PAGE_HOLD_OUTPUT] ||
      cp.outputs[`page_retry_${grant.pageNumber}`] || canonicalHash(cp) !== grant.parentCheckpointSha256 ||
      canonicalHash(Object.keys(cp.calls).sort()) !== canonicalHash(grant.historicalSteps) ||
      !Object.values(cp.calls).every(call => call.settled && !!call.resultAssetId)) return false;
  const savedPages = Object.keys(cp.outputs).filter(key => /^native_page_/.test(key)).sort();
  const targetCalls = Object.keys(cp.calls).filter(step => Number(/^page_([0-8])_/.exec(step)?.[1]) >= grant.pageNumber).sort();
  const base = `page_${grant.pageNumber}_0`;
  return canonicalHash(savedPages) === canonicalHash(Array.from({ length: grant.pageNumber }, (_, n) => `native_page_${n}`)) &&
    canonicalHash(targetCalls) === canonicalHash([base, base + '_qa', base + '_qa2']);
}

const reviewRequestText = z.object({ candidateSha: z.string().length(64), contextSha: z.string().length(64),
  context: z.object({ requirementIds: z.array(z.string()), checks: z.object({ uniqueLandmarks: z.array(z.custom<AuditionLandmark>()),
    instances: z.object({ entities: z.array(z.object({ id: z.string(), kind: z.string(), distinction: z.string().nullable() }).passthrough()) }).passthrough(),
  }).passthrough() }).passthrough() }).passthrough();

/** Diagnose the old evidence under the old contract. Neither old answer is eligible to qualify the image. */
export function verifyLandmarkCatalogueRefusals(input: unknown, reviews: readonly unknown[], authority: EngineOrderAuthority,
  pins: Pick<LandmarkReviewContinuationGrant, 'candidateSha' | 'parentContextSha' | 'pageNumber'>) {
  const checked = reviewRequestText.parse(input);
  // The context digest binds the original member order used to build the paid wire.
  const { candidateSha, contextSha } = checked, context = (input as typeof checked).context;
  if (candidateSha !== pins.candidateSha || contextSha !== pins.parentContextSha || previewQualityContextSha(context) !== contextSha ||
      (context.packet as { pageNumber?: number } | undefined)?.pageNumber !== pins.pageNumber ||
      context.landmarkReviewCatalogue !== undefined || !auditionInstanceDistinction(context) || reviews.length !== 2)
    engineSiteFail(refusal);
  const landmarks = context.checks.uniqueLandmarks;
  const aligned = bindLandmarkReviewCatalogue(landmarks, context.checks.instances.entities);
  const missing = new Set(aligned.filter((l, i) => l.features.length > landmarks[i].features.length).map(l => l.id));
  if (!missing.size) engineSiteFail(refusal);
  for (const raw of reviews) {
    const old = auditionPageReviewSchemaForContext(context).parse(raw);
    if (old.candidateSha !== candidateSha || old.contextSha !== contextSha ||
        old.checks.some(check => check.category === 'safety' && check.verdict !== 'pass')) engineSiteFail(refusal);
    const inventory = z.object({ landmarks: z.array(z.object({ landmarkId: z.string(),
      candidates: z.array(z.object({ association: z.string() }).passthrough()) }).passthrough()) }).passthrough()
      .parse('landmarkInventory' in old ? old.landmarkInventory : null);
    if (!inventory.landmarks.some(row => missing.has(row.landmarkId) && row.candidates.some(c => c.association === 'set_dressing')))
      engineSiteFail(refusal);
    try {
      assessAuditionReview(raw, candidateSha, contextSha, context.requirementIds, landmarks, auditionLandmarkTopology(context),
        auditionAnatomyCast(context), auditionInstanceDistinction(context), companionScaleFromContext(context),
        enginePictureBookReview(authority), sceneRelationsFromContext(context), authority.savedPageRecoveryPolicy,
        reviewErrorRecoveryFromContext(context));
    } catch (error) {
      if (error instanceof Error && 'code' in error &&
          ['audition_review_landmark_inventory', 'audition_review_landmark_topology'].includes(String(error.code))) continue;
      throw error;
    }
    engineSiteFail(refusal);
  }
  return aligned;
}

export async function activateEngineLandmarkReviewContinuation(db: PrismaClient, storage: () => EnginePrivateStorage,
  orderId: string, actorId: string, origin: string) {
  const qa = engineQaScope(), grant = configuredLandmarkReviewContinuationGrant(orderId);
  if (!grant || qa?.payment !== 'fake' || qa.parentId !== actorId || qa.origin !== origin)
    engineSiteFail('engine_landmark_review_continuation_unavailable');
  const policy = configuredEngineSpendPolicy(), dispatch = engineQaQueueBinding(policy);
  if (!dispatch || grant.sourceRevision !== policy.sourceRevision || policy.maximumCalls !== 121 ||
      policy.maximumMicroUsd !== 12_000_000 || policy.engineProfile?.landmarkReviewCatalogue !== LANDMARK_REVIEW_CATALOGUE)
    engineSiteFail('engine_landmark_review_continuation_unavailable');
  const grantSha256 = canonicalHash(grant), operationKey = landmarkReviewContinuationKey(orderId);
  const duplicate = async (tx: Pick<Prisma.TransactionClient, 'atomicOperationReceipt' | 'order' | 'generationJob'>) => {
    const saved = await readLandmarkReviewContinuationRecord(tx, orderId);
    if (!saved) return null;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (saved.actorId !== actorId || saved.grantSha256 !== grantSha256 ||
        canonicalHash(saved.dispatch) !== canonicalHash(dispatch) ||
        authorityDigest(parseEngineCheckpoint(job?.pipelineCache).authority) !== authorityDigest(saved.authority))
      engineSiteFail('engine_landmark_review_continuation_already_used');
    return { orderId, dispatch, epoch: saved.authority.landmarkReviewContinuation!.activatedAt,
      runnable: order.status === 'generating' && order.deliveryHoldReason === null && !order.manualReviewRequired };
  };
  const already = await duplicate(db);
  if (already) return already;
  const held = await qaHeldOperatorCheckpoint(db, orderId, actorId, origin, [ENGINE_SAVED_PAGE_HELD]);
  if (!held || !landmarkReviewHoldMatches(held, grant)) engineSiteFail('engine_landmark_review_continuation_hold_changed');
  const loaded = await loadEngineOrderSnapshot(db, orderId);
  if (held.snapshotSha256 !== loaded.inputSha256 || loaded.order.deliveryFenceVersion !== grant.expectedDeliveryFence ||
      engineAbsoluteDeadlineExpired(loaded.order.createdAt)) engineSiteFail('engine_landmark_review_continuation_hold_changed');
  const read = async (id: string) => {
    const asset = await loadEnginePrivateAsset(db, id);
    if (asset.orderId !== orderId || asset.ownerId !== actorId || asset.draftId !== held.draftId ||
        asset.kind !== 'receipt' || asset.contentType !== 'application/json') engineSiteFail(refusal);
    return JSON.parse((await readEnginePrivateBytes(storage(), asset)).toString('utf8'));
  };
  const hold = savedPageHoldSchema.parse(await read(held.outputs[SAVED_PAGE_HOLD_OUTPUT]));
  if (!canRecoverLandmarkReview(hold, grant) || canonicalHash(await read(held.outputs.prepared_source)) !== grant.preparedSourceSha256)
    engineSiteFail(refusal);
  const cover = z.object({ pageNumber: z.literal(0), status: z.literal('qa_supported'), chosen: z.object({
    candidate: z.object({ imageName: z.string().regex(/^page_0_[01]\.png$/), imageSha: z.string().length(64) }).passthrough(),
  }).passthrough() }).passthrough().parse(await read(held.outputs.native_page_0));
  const coverStep = cover.chosen.candidate.imageName.replace(/\.png$/, '');
  z.object({ imageSha: z.literal(cover.chosen.candidate.imageSha) }).passthrough()
    .parse(await readQaSettledOutput(db, storage, orderId, held, coverStep));
  const stem = `page_${grant.pageNumber}_0`, reviewSteps = [stem + '_qa', stem + '_qa2'];
  const draw = z.object({ imageSha: z.literal(grant.candidateSha) }).passthrough().parse(await readQaSettledOutput(db, storage, orderId, held, stem));
  const savedReviews = [];
  let input: unknown;
  for (const step of reviewSteps) {
    const call = held.calls[step], request = await read(call.requestAssetId);
    if (request.call?.step !== step || request.call?.wireSha256 !== call.wireSha256 ||
        canonicalHash(request.wire) !== call.wireSha256) engineSiteFail(refusal);
    const text = request.wire.body?.input?.[0]?.content?.[0]?.text;
    if (typeof text !== 'string') engineSiteFail(refusal);
    const decoded = JSON.parse(text);
    if (input && canonicalHash(input) !== canonicalHash(decoded)) engineSiteFail(refusal);
    input = decoded;
    savedReviews.push(await readQaSettledOutput(db, storage, orderId, held, step));
  }
  verifyLandmarkCatalogueRefusals(input, savedReviews, held.authority, { ...grant, candidateSha: draw.imageSha });
  const planned = buildLandmarkReviewContinuationAuthority(held.authority, grant, dispatch, Date.now());
  assertEnginePolicyCurrent(planned);
  const meter = await inspectEngineOrderMeter(db, held.authority);
  const reserve = planned.budget.steps.find(slot => slot.id === landmarkReviewSuccessorStep(grant.pageNumber))!.maximumMicroUsd;
  if (meter.blocked || meter.failedCalls || meter.logicalCalls !== grant.historicalSteps.length ||
      meter.logicalCalls + 1 > policy.maximumCalls || meter.accountedMicroUsd + reserve > policy.maximumMicroUsd)
    engineSiteFail('engine_landmark_review_continuation_budget');

  return db.$transaction(async tx => {
    await lockEngineOrder(tx, orderId);
    const replay = await duplicate(tx);
    if (replay) return replay;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { wizardSession: true } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (!job) engineSiteFail('engine_landmark_review_continuation_hold_changed');
    const current = parseEngineCheckpoint(job.pipelineCache), now = Date.now();
    if (grant.expiresAt <= now || engineAbsoluteDeadlineExpired(order.createdAt, now) ||
        job.lockedBy && job.leaseExpiresAt && job.leaseExpiresAt.getTime() > now ||
        job.currentStage !== 'engine_site_operator' || order.status !== 'needs_human_qa' ||
        order.deliveryHoldReason !== 'engine_site_hold:infrastructure' || order.lastError !== ENGINE_SAVED_PAGE_HELD ||
        !order.manualReviewRequired || order.deliveryFenceVersion !== grant.expectedDeliveryFence ||
        order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER || !engineOrderPaymentAccepted(order, order.wizardSession?.sessionId) ||
        !landmarkReviewHoldMatches(current, grant) ||
        canonicalHash(order.wizardSession?.data ?? null) !== canonicalHash(loaded.order.wizardSession?.data ?? null))
      engineSiteFail('engine_landmark_review_continuation_hold_changed');
    await requireRegisteredEngineAuthority(tx, current.authority);
    const payment = await originalEngineQaQueuePayment(tx, orderId);
    if (!payment || canonicalHash(payment) !== grant.originalPaymentSha256 ||
        (current.authority.appearanceContinuation?.originalPaymentSha256 ?? canonicalHash(payment)) !== grant.originalPaymentSha256 ||
        (!current.authority.appearanceContinuation && payment.policySha256 !== current.authority.policySha256))
      engineSiteFail('engine_landmark_review_continuation_parent_changed');
    const rows = await tx.atomicOperationReceipt.findMany({ where: { orderId, kind: { in: ['engine_site_call_claim_v1', 'engine_site_call_result_v1'] } } });
    if (rows.length !== 2 * grant.historicalSteps.length || storyContinuationLedgerPin(rows) !== grant.parentLedgerSha256)
      engineSiteFail('engine_landmark_review_continuation_parent_ledger_changed');
    if (await tx.deliveryOutbox.findFirst({ where: { orderId } }) || await tx.exceptionCase.findFirst({ where: { orderId, status: 'refund_pending' } }))
      engineSiteFail('engine_landmark_review_continuation_external_action');
    const authority = buildLandmarkReviewContinuationAuthority(current.authority, grant, dispatch, now);
    assertEnginePolicyCurrent(authority);
    const record = landmarkReviewContinuationRecordSchema.parse({ authority, parentCheckpoint: current, actorId, grantSha256,
      deliveryFence: order.deliveryFenceVersion + 1, dispatch });
    await tx.atomicOperationReceipt.create({ data: { operationKey, orderId, kind: LANDMARK_REVIEW_CONTINUATION_KIND,
      payloadHash: hashOperationPayload(record), result: { value: record } as unknown as Prisma.InputJsonValue } });
    const exception = await tx.exceptionCase.findUnique({ where: { activeKey: `${orderId}:${ENGINE_INFRA_SCOPE}` } });
    if (exception) {
      if (exception.status !== 'open' || exception.actionAttemptedAt) engineSiteFail('engine_landmark_review_continuation_external_action');
      const metadata = { operationKey, parentHold: ENGINE_SAVED_PAGE_HELD, continuationSha256: canonicalHash(record), operatorRequired: false };
      const moved = await tx.exceptionCase.updateMany({ where: { id: exception.id, status: 'open',
        claimVersion: exception.claimVersion, actionAttemptedAt: null }, data: { status: 'resolved', activeKey: null, nextActionAt: null,
        leaseExpiresAt: null, claimVersion: { increment: 1 }, resolution: metadata } });
      if (moved.count !== 1) engineSiteFail('engine_landmark_review_continuation_external_action');
      await tx.exceptionCaseAudit.createMany({ data: [{ eventKey: canonicalHash({ operationKey }), caseId: exception.id, fromStatus: 'open',
        toStatus: 'resolved', actor: actorId, reason: 'landmark_review_continuation_activated', metadata, createdAt: new Date(now) }] });
    }
    const successor: EngineCheckpoint = { ...current, authority, landmarkReviewParentAuthority: current.authority,
      phase: 'native', progressAt: now, recovery: undefined, failure: undefined };
    await tx.generationJob.update({ where: { orderId }, data: { status: 'pending', currentStage: 'engine_site_native',
      lockedBy: null, leaseExpiresAt: null, retryable: true, lastError: null, failedAt: null,
      pipelineCache: { engineSite: successor } as unknown as Prisma.InputJsonValue } });
    if (await executeQaQualityContinuationCas(tx, { orderId, ownerId: actorId, qualityHold: ENGINE_SAVED_PAGE_HELD,
      deliveryFence: grant.expectedDeliveryFence, inputVersion: order.inputVersion, paymentId: engineQaFakePaymentId(orderId) }) !== 1)
      engineSiteFail('engine_landmark_review_continuation_hold_changed');
    return { orderId, dispatch, epoch: now, runnable: true };
  });
}
