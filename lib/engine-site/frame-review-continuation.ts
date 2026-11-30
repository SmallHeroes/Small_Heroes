import 'server-only';
import { reviewErrorRecoveryFromContext } from '@/lib/personal-wizard/review-error-recovery-policy';
import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { canonicalHash } from '@/lib/canonical-json';
import { previewQualityContextSha } from '@/lib/local-preview-quality';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { executeQaQualityContinuationCas } from '@/lib/generation-pipeline/order-authority';
import { assessAuditionReview, auditionAnatomyCast, auditionInstanceDistinction, auditionLandmarkTopology,
  auditionPageReviewSchemaForContext, identityPassed, type AuditionLandmark } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { companionScaleFromContext } from '@/lib/personal-wizard/companion-scale';
import { sceneRelationsFromContext } from '@/lib/personal-wizard/storyboard-scene-relations';
import { LANDMARK_REVIEW_CONTINUATION_HOLD_OUTPUT, savedPageHoldSchema, type SavedPageHold } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { NATIVE_BOOK_REVIEW_REASKS } from '@/lib/personal-wizard/native-page-proof';
import { auditionUsageCost } from '@/scripts/personal-simple-book-illustrator';
import { authorityDigest, engineOrderAuthoritySchema, engineSiteFail, ENGINE_SAVED_PAGE_HELD, type EngineOrderAuthority } from './contract';
import { enginePictureBookReview } from './current-engine-policy';
import { parseEngineCheckpoint, type EngineCheckpoint, type EngineProviderResult } from './durable-worker';
import { engineAbsoluteDeadlineExpired } from './execution-deadlines';
import { ENGINE_INFRA_SCOPE } from './failure-policy';
import { engineCallAuthorityDigest, inspectEngineOrderMeter, lockEngineOrder, requireRegisteredEngineAuthority } from './order-meter';
import { loadEngineOrderSnapshot } from './personal-jobs';
import { assertEnginePolicyCurrent, configuredEngineSpendPolicy, engineQaQueueBinding, type EngineQaQueueBinding } from './platform-policy';
import { assetBytesSha256, loadEnginePrivateAsset, readEnginePrivateBytes } from './private-assets';
import type { EnginePrivateStorage } from './private-storage';
import { engineResponseText } from './provider-plans';
import { originalEngineQaQueuePayment } from './qa-fake-payment';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaFakePaymentId, engineQaScope } from './qa-order-policy';
import { qaHeldOperatorCheckpoint, readQaSettledOutput, readQaSettledResult } from './qa-storyboard-reviews';
import { storyContinuationLedgerPin } from './story-continuation-record';
import { landmarkReviewSuccessorStep } from './landmark-review-continuation-policy';
import { landmarkReviewContinuationRecordSchema } from './landmark-review-continuation-record';
import { FRAME_REVIEW_CONTINUATION_KIND, FRAME_REVIEW_HOLD_OUTPUT, FRAME_REVIEW_MATERIALITY, FRAME_REVIEW_RETIRED_STEP,
  frameReviewContinuationGrantSchema, frameReviewContinuationKey, frameReviewSuccessorStep, type FrameReviewContinuationGrant } from './frame-review-materiality';
import { readFrameReviewContinuationRecord } from './frame-review-continuation-record';

const unavailable = 'engine_frame_review_continuation_unavailable';
const holdChanged = 'engine_frame_review_continuation_hold_changed';
const evidenceChanged = 'engine_frame_review_continuation_evidence_changed';

export function configuredFrameReviewContinuationGrant(orderId: string) {
  if (process.env.VERCEL_ENV !== 'preview' || engineQaScope()?.payment !== 'fake') return null;
  const raw = process.env.ENGINE_SITE_QA_FRAME_REVIEW_CONTINUATION;
  if (!raw || raw.length > 8192) return null;
  try {
    const grant = frameReviewContinuationGrantSchema.parse(JSON.parse(raw));
    return grant.orderId === orderId && grant.expiresAt > Date.now() ? grant : null;
  } catch { return null; }
}

export function buildFrameReviewContinuationAuthority(parent: EngineOrderAuthority, grant: FrameReviewContinuationGrant,
  dispatch: EngineQaQueueBinding, activatedAt: number) {
  const { orderId, sourceRevision, expectedDeliveryFence: _fence, expiresAt: _expiry, ...binding } = grant;
  const retired = parent.budget.steps.find(slot => slot.id === FRAME_REVIEW_RETIRED_STEP);
  const review = parent.budget.steps.find(slot => slot.id === `page_${binding.pageNumber}_1_qa`);
  if (parent.orderId !== orderId || parent.landmarkReviewContinuation?.pageNumber !== binding.pageNumber ||
      parent.landmarkReviewContinuation.candidateSha === binding.candidateSha || parent.frameReviewContinuation || parent.frameReviewMateriality ||
      authorityDigest(parent) !== binding.parentAuthoritySha256 || parent.sourceRevision === sourceRevision ||
      parent.policySha256 === dispatch.policySha256 || !retired || retired.maximumMicroUsd !== review?.maximumMicroUsd ||
      binding.historicalSteps.includes(retired.id)) engineSiteFail('engine_frame_review_continuation_parent_changed');
  return engineOrderAuthoritySchema.parse({ ...parent, sourceRevision, policySha256: dispatch.policySha256,
    frameReviewMateriality: FRAME_REVIEW_MATERIALITY, frameReviewContinuation: { ...binding, activatedAt },
    budget: { ...parent.budget, steps: [...parent.budget.steps.filter(slot => slot.id !== retired.id),
      { id: frameReviewSuccessorStep(binding.pageNumber), maximumMicroUsd: retired.maximumMicroUsd }] } });
}

export function canRecheckHeldFrame(hold: SavedPageHold, grant: FrameReviewContinuationGrant) {
  return hold.pageNumber === grant.pageNumber && hold.attempts === 2 && hold.reason === 'edit_exhausted' &&
    !hold.rechecked && !hold.reviewEndedAtOutputLimit && !hold.reviewBudgetExhausted && !hold.correctionBudgetExhausted &&
    hold.candidateSha === grant.candidateSha && hold.requirements.length === 1 && hold.requirements[0] === grant.requirement &&
    canonicalHash(hold) === grant.savedPageHoldSha256;
}

export function frameReviewHoldMatches(cp: EngineCheckpoint, grant: FrameReviewContinuationGrant) {
  const { landmarkReviewContinuation: parent } = cp.authority, page = grant.pageNumber;
  if (cp.phase !== 'operator' || cp.waiting !== null || parent?.pageNumber !== page || cp.authority.frameReviewContinuation ||
      cp.failure?.chain[0]?.code !== ENGINE_SAVED_PAGE_HELD || !cp.outputs.prepared_source ||
      !cp.outputs[LANDMARK_REVIEW_CONTINUATION_HOLD_OUTPUT] || cp.outputs[FRAME_REVIEW_HOLD_OUTPUT] || !cp.outputs[`page_retry_${page}`] ||
      canonicalHash(cp) !== grant.parentCheckpointSha256 || canonicalHash(Object.keys(cp.calls).sort()) !== canonicalHash(grant.historicalSteps) ||
      !Object.values(cp.calls).every(call => call.settled && !!call.resultAssetId)) return false;
  const frames = Object.keys(cp.outputs).filter(key => /^native_page_/.test(key)).sort();
  const targetCalls = Object.keys(cp.calls).filter(step => Number(/^(?:catalogue_)?page_([0-8])_/.exec(step)?.[1]) >= page).sort();
  const first = `page_${page}_0`, second = `page_${page}_1`;
  return canonicalHash(frames) === canonicalHash(Array.from({ length: page }, (_, n) => `native_page_${n}`)) &&
    canonicalHash(targetCalls) === canonicalHash([landmarkReviewSuccessorStep(page), first, first + '_identity', first + '_qa', first + '_qa2',
      second, second + '_identity', second + '_qa']);
}

const reviewInputSchema = z.object({
  candidateSha: z.string().length(64), contextSha: z.string().length(64),
  context: z.object({ requirementIds: z.array(z.string()), checks: z.object({ uniqueLandmarks: z.array(z.custom<AuditionLandmark>()) }).passthrough(),
    packet: z.object({ pageNumber: z.number(), moment: z.object({ requirements: z.array(z.object({ kind: z.string() }).passthrough()) }).passthrough() }).passthrough(),
  }).passthrough(),
}).passthrough();

/** Authenticate the private request for either settled review, with both the public step and its ledger alias. */
export function heldFrameReviewInput(cp: EngineCheckpoint, step: string, plannedStep: string, request: any, candidateSha: string): unknown {
  const call = cp.calls[step], wire = request?.wire, body = wire?.body, content = body?.input?.[0]?.content;
  const imageUrl = content?.[1]?.image_url, dataPrefix = 'data:image/png;base64,';
  const historicAuthority = engineCallAuthorityDigest(cp.authority, step);
  if (!call?.settled || request?.call?.step !== step || request.call.wireSha256 !== call.wireSha256 ||
      request.authoritySha256 !== historicAuthority || wire?.authoritySha256 !== historicAuthority || wire.step !== plannedStep ||
      canonicalHash(wire) !== call.wireSha256 || body.model !== 'gpt-6.1-sol' || body.reasoning?.effort !== 'medium' ||
      body.service_tier !== 'default' || content?.[0]?.type !== 'input_text' || typeof content[0].text !== 'string' ||
      content?.[1]?.type !== 'input_image' || typeof imageUrl !== 'string' || !imageUrl.startsWith(dataPrefix) ||
      assetBytesSha256(Buffer.from(imageUrl.slice(dataPrefix.length), 'base64')) !== candidateSha) engineSiteFail(evidenceChanged);
  return JSON.parse(content[0].text);
}

/** Prove eligibility from the old verdict. The old result can never qualify the pixels under the new rule. */
export function verifyHeldFrameReview(input: unknown, answer: EngineProviderResult, authority: EngineOrderAuthority,
  pin: Pick<FrameReviewContinuationGrant, 'candidateSha' | 'parentContextSha' | 'pageNumber' | 'requirement'>) {
  const checked = reviewInputSchema.parse(input), context = (input as typeof checked).context;
  const { candidateSha, contextSha } = checked, raw = answer.raw as any;
  const requirement = context.packet.moment.requirements[Number(pin.requirement.split(':')[1])];
  if (candidateSha !== pin.candidateSha || contextSha !== pin.parentContextSha || previewQualityContextSha(context) !== contextSha ||
      context.packet.pageNumber !== pin.pageNumber || requirement?.kind !== 'show' || !context.requirementIds.includes(pin.requirement) ||
      !answer.usable || raw?.model !== 'gpt-6.1-sol' || raw.status !== 'completed' || raw.service_tier !== 'default' ||
      answer.estimatedMicroUsd === null || auditionUsageCost(raw.usage, 'sol') !== answer.estimatedMicroUsd) engineSiteFail(evidenceChanged);
  let decoded: unknown;
  try { decoded = JSON.parse(engineResponseText(raw)); } catch { engineSiteFail(evidenceChanged); }
  const parsed = auditionPageReviewSchemaForContext(context).safeParse(decoded);
  if (!parsed.success || parsed.data.candidateSha !== candidateSha || parsed.data.contextSha !== contextSha ||
      canonicalHash(parsed.data) !== canonicalHash(answer.output)) engineSiteFail(evidenceChanged);
  const review = parsed.data;
  const { assessment } = assessAuditionReview(review, candidateSha, contextSha, context.requirementIds, context.checks.uniqueLandmarks,
    auditionLandmarkTopology(context), auditionAnatomyCast(context), auditionInstanceDistinction(context), companionScaleFromContext(context),
    enginePictureBookReview(authority), sceneRelationsFromContext(context), authority.savedPageRecoveryPolicy, reviewErrorRecoveryFromContext(context));
  const findings = assessment.findings.filter(finding => finding.impact !== 'detail');
  if (assessment.safetyBlocked || assessment.invalidCitations || findings.length !== 1 || findings[0].category !== 'props' ||
      findings[0].impact !== 'story' || findings[0].verdict !== 'defect' || !findings[0].bound || findings[0].requirement !== pin.requirement)
    engineSiteFail(evidenceChanged);
}

export async function activateEngineFrameReviewContinuation(db: PrismaClient, storage: () => EnginePrivateStorage,
  orderId: string, actorId: string, origin: string) {
  const qa = engineQaScope(), grant = configuredFrameReviewContinuationGrant(orderId);
  if (!grant || qa?.payment !== 'fake' || qa.parentId !== actorId || qa.origin !== origin) engineSiteFail(unavailable);
  const policy = configuredEngineSpendPolicy(), dispatch = engineQaQueueBinding(policy);
  if (!dispatch || grant.sourceRevision !== policy.sourceRevision || policy.maximumCalls !== 121 || policy.maximumMicroUsd !== 12_000_000 ||
      policy.engineProfile?.frameReviewMateriality !== FRAME_REVIEW_MATERIALITY) engineSiteFail(unavailable);
  const grantSha256 = canonicalHash(grant), operationKey = frameReviewContinuationKey(orderId);
  const duplicate = async (tx: Pick<Prisma.TransactionClient, 'atomicOperationReceipt' | 'order' | 'generationJob'>) => {
    const saved = await readFrameReviewContinuationRecord(tx, orderId);
    if (!saved) return null;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (saved.actorId !== actorId || saved.grantSha256 !== grantSha256 || canonicalHash(saved.dispatch) !== canonicalHash(dispatch) ||
        order.deliveryFenceVersion !== saved.deliveryFence || authorityDigest(parseEngineCheckpoint(job?.pipelineCache).authority) !== authorityDigest(saved.authority))
      engineSiteFail('engine_frame_review_continuation_already_used');
    return { orderId, dispatch, epoch: saved.authority.frameReviewContinuation!.activatedAt,
      runnable: order.status === 'generating' && order.deliveryHoldReason === null && !order.manualReviewRequired };
  };
  const already = await duplicate(db);
  if (already) return already;
  const held = await qaHeldOperatorCheckpoint(db, orderId, actorId, origin, [ENGINE_SAVED_PAGE_HELD]);
  if (!held || !frameReviewHoldMatches(held, grant)) engineSiteFail(holdChanged);
  const loaded = await loadEngineOrderSnapshot(db, orderId);
  if (held.snapshotSha256 !== loaded.inputSha256 || loaded.order.deliveryFenceVersion !== grant.expectedDeliveryFence ||
      engineAbsoluteDeadlineExpired(loaded.order.createdAt)) engineSiteFail(holdChanged);
  const read = async (id: string) => {
    const asset = await loadEnginePrivateAsset(db, id);
    if (asset.orderId !== orderId || asset.ownerId !== actorId || asset.draftId !== held.draftId || asset.kind !== 'receipt' ||
        asset.contentType !== 'application/json') engineSiteFail(evidenceChanged);
    return JSON.parse((await readEnginePrivateBytes(storage(), asset)).toString('utf8'));
  };
  const hold = savedPageHoldSchema.parse(await read(held.outputs[LANDMARK_REVIEW_CONTINUATION_HOLD_OUTPUT]));
  if (!canRecheckHeldFrame(hold, grant)) engineSiteFail(evidenceChanged);
  const stem = `page_${grant.pageNumber}_1`, step = stem + '_qa', call = held.calls[step];
  const firstCandidateSha = held.authority.landmarkReviewContinuation!.candidateSha;
  const firstStep = landmarkReviewSuccessorStep(grant.pageNumber), firstPlannedStep = `page_${grant.pageNumber}_0_qa`;
  const [firstRequest, firstReview] = await Promise.all([
    read(held.calls[firstStep].requestAssetId), readQaSettledResult(db, storage, orderId, held, firstStep),
  ]);
  if (!firstReview) engineSiteFail(evidenceChanged);
  verifyHeldFrameReview(heldFrameReviewInput(held, firstStep, firstPlannedStep, firstRequest, firstCandidateSha),
    firstReview, held.authority, { ...grant, candidateSha: firstCandidateSha });
  const [request, retry] = await Promise.all([
    read(call.requestAssetId),
    read(held.outputs[`page_retry_${grant.pageNumber}`]),
  ]);
  // Each settled-result lookup locks the same Order row. Start them in order so the
  // pooler's transaction deadline does not run while a sibling read holds the lock.
  const review = await readQaSettledResult(db, storage, orderId, held, step);
  const draw = await readQaSettledOutput(db, storage, orderId, held, stem);
  const identity = await readQaSettledOutput(db, storage, orderId, held, stem + '_identity');
  const image = z.object({ imageSha: z.literal(grant.candidateSha), b64: z.string().min(1) }).passthrough().parse(draw);
  if (!review || firstCandidateSha === grant.candidateSha || assetBytesSha256(Buffer.from(image.b64, 'base64')) !== grant.candidateSha ||
      !identityPassed(identity as Parameters<typeof identityPassed>[0]) ||
      retry?.contextSha !== grant.parentContextSha || retry.parentImageSha !== firstCandidateSha ||
      retry.decision?.action !== 'edit_once' || canonicalHash(retry.decision.requirements ?? null) !== canonicalHash([grant.requirement]))
    engineSiteFail(evidenceChanged);
  verifyHeldFrameReview(heldFrameReviewInput(held, step, step, request, grant.candidateSha), review, held.authority, grant);

  const planned = buildFrameReviewContinuationAuthority(held.authority, grant, dispatch, Date.now());
  assertEnginePolicyCurrent(planned);
  const meter = await inspectEngineOrderMeter(db, held.authority);
  const reserve = planned.budget.steps.find(slot => slot.id === frameReviewSuccessorStep(grant.pageNumber))!.maximumMicroUsd;
  if (meter.blocked || meter.failedCalls || meter.logicalCalls !== grant.historicalSteps.length ||
      meter.logicalCalls + 1 > policy.maximumCalls || meter.accountedMicroUsd + reserve > policy.maximumMicroUsd ||
      grant.historicalSteps.filter(key => /^page_[0-8]_[0-2]_qa2$/.test(key)).length >= NATIVE_BOOK_REVIEW_REASKS)
    engineSiteFail('engine_frame_review_continuation_budget');

  return db.$transaction(async tx => {
    await lockEngineOrder(tx, orderId);
    const replay = await duplicate(tx);
    if (replay) return replay;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { wizardSession: true } });
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (!job) engineSiteFail(holdChanged);
    const current = parseEngineCheckpoint(job.pipelineCache), now = Date.now();
    if (grant.expiresAt <= now || engineAbsoluteDeadlineExpired(order.createdAt, now) ||
        job.lockedBy && job.leaseExpiresAt && job.leaseExpiresAt.getTime() > now ||
        job.currentStage !== 'engine_site_operator' || order.status !== 'needs_human_qa' ||
        order.deliveryHoldReason !== 'engine_site_hold:infrastructure' || order.lastError !== ENGINE_SAVED_PAGE_HELD ||
        !order.manualReviewRequired || order.deliveryFenceVersion !== grant.expectedDeliveryFence || current.ownerId !== actorId ||
        order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER || !engineOrderPaymentAccepted(order, order.wizardSession?.sessionId) ||
        !frameReviewHoldMatches(current, grant) || canonicalHash(order.wizardSession?.data ?? null) !== canonicalHash(loaded.order.wizardSession?.data ?? null))
      engineSiteFail(holdChanged);
    await requireRegisteredEngineAuthority(tx, current.authority);
    const payment = await originalEngineQaQueuePayment(tx, orderId);
    if (!payment || canonicalHash(payment) !== grant.originalPaymentSha256 ||
        current.authority.landmarkReviewContinuation?.originalPaymentSha256 !== grant.originalPaymentSha256) engineSiteFail(evidenceChanged);
    const rows = await tx.atomicOperationReceipt.findMany({ where: { orderId, kind: { in: ['engine_site_call_claim_v1', 'engine_site_call_result_v1'] } } });
    if (rows.length !== 2 * grant.historicalSteps.length || storyContinuationLedgerPin(rows) !== grant.parentLedgerSha256)
      engineSiteFail('engine_frame_review_continuation_parent_ledger_changed');
    if (await tx.deliveryOutbox.findFirst({ where: { orderId } }) || await tx.exceptionCase.findFirst({ where: { orderId, status: 'refund_pending' } }))
      engineSiteFail('engine_frame_review_continuation_external_action');
    const authority = buildFrameReviewContinuationAuthority(current.authority, grant, dispatch, now);
    assertEnginePolicyCurrent(authority);
    const record = landmarkReviewContinuationRecordSchema.parse({ authority, parentCheckpoint: current, actorId, grantSha256,
      deliveryFence: order.deliveryFenceVersion + 1, dispatch });
    await tx.atomicOperationReceipt.create({ data: { operationKey, orderId, kind: FRAME_REVIEW_CONTINUATION_KIND,
      payloadHash: hashOperationPayload(record), result: { value: record } as unknown as Prisma.InputJsonValue } });
    const exception = await tx.exceptionCase.findUnique({ where: { activeKey: `${orderId}:${ENGINE_INFRA_SCOPE}` } });
    if (exception) {
      if (exception.status !== 'open' || exception.actionAttemptedAt) engineSiteFail('engine_frame_review_continuation_external_action');
      const metadata = { operationKey, parentHold: ENGINE_SAVED_PAGE_HELD, continuationSha256: canonicalHash(record), operatorRequired: false };
      const moved = await tx.exceptionCase.updateMany({ where: { id: exception.id, status: 'open', claimVersion: exception.claimVersion, actionAttemptedAt: null },
        data: { status: 'resolved', activeKey: null, nextActionAt: null, leaseExpiresAt: null, claimVersion: { increment: 1 }, resolution: metadata } });
      if (moved.count !== 1) engineSiteFail('engine_frame_review_continuation_external_action');
      await tx.exceptionCaseAudit.createMany({ data: [{ eventKey: canonicalHash({ operationKey }), caseId: exception.id, fromStatus: 'open',
        toStatus: 'resolved', actor: actorId, reason: 'frame_review_continuation_activated', metadata, createdAt: new Date(now) }] });
    }
    const successor: EngineCheckpoint = { ...current, authority, frameReviewParentAuthority: current.authority,
      phase: 'native', progressAt: now, recovery: undefined, failure: undefined };
    await tx.generationJob.update({ where: { orderId }, data: { status: 'pending', currentStage: 'engine_site_native',
      lockedBy: null, leaseExpiresAt: null, retryable: true, lastError: null, failedAt: null,
      pipelineCache: { engineSite: successor } as unknown as Prisma.InputJsonValue } });
    if (await executeQaQualityContinuationCas(tx, { orderId, ownerId: actorId, qualityHold: ENGINE_SAVED_PAGE_HELD,
      deliveryFence: grant.expectedDeliveryFence, inputVersion: order.inputVersion, paymentId: engineQaFakePaymentId(orderId) }) !== 1)
      engineSiteFail(holdChanged);
    return { orderId, dispatch, epoch: now, runnable: true };
  });
}
