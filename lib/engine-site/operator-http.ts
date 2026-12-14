import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import type { EngineReaderPorts } from './reader-http';
import { engineOperatorIds, engineQaCanReadFrameSweep, loadEngineReaderBook } from './reader';
import { engineHttpGuard, readEngineJson } from './order-http';
import { engineFulfillmentEnabled, decideEngineBook, type EngineFulfillmentPorts, ENGINE_BOOK_SCOPE } from './fulfillment';
import { readEngineLaunchPolicy, changeEngineLaunchPolicy } from './launch-policy';
import { readEngineOperatorHistory } from './operator-review-store';
import { operatorDecisionDigest, policyDigest } from './delivery-gate';
import { identifierSchema, digestSchema, ENGINE_SAVED_PAGE_HELD, ENGINE_STORYBOARD_HELD, ENGINE_STORYBOARD_PREPARATION_REFUSED,
  ENGINE_STORY_READING_HELD } from './contract';
import { readQaStoryboardReviews } from './qa-storyboard-reviews';
import { readQaStoryReadings } from './qa-story-readings';
import { readQaSavedPageHold } from './qa-saved-page';
import { readEngineInfrastructureReview,decideEngineInfrastructure,infrastructureActionSchema } from './infrastructure-review';
import {listEngineOperatorNotices} from './operator-notices';
import {assertEnginePrivateDatabase} from './private-assets';
import {clearEnginePaymentProofRefusal,dismissEnginePaymentNotice,paymentNoticeDismissSchema} from './payment-proof-alert';
import { activateEngineStoryContinuation, configuredStoryContinuationGrant } from './story-continuation';
import { readStoryContinuationRecord } from './story-continuation-record';
import { engineQaScope } from './qa-order-policy';
import { activateEngineCoverContinuation, canRedrawHeldCover, configuredCoverContinuationGrant } from './cover-continuation';
import { readCoverContinuationRecord } from './cover-continuation-record';
import { activateEngineAppearanceContinuation, appearanceHoldMatches, configuredAppearanceContinuationGrant } from './appearance-continuation';
import { readAppearanceContinuationRecord } from './appearance-continuation-record';
import { activateEngineStoryReviewContinuation, configuredStoryReviewContinuationGrant, storyReviewHoldMatches } from './story-review-continuation';
import { readStoryReviewContinuationRecord } from './story-review-continuation-record';
import { STORY_REVIEW_PARENT_HOLD } from './story-review-continuation-policy';
import { activateEngineStoryboardContinuation, configuredStoryboardContinuationGrant, storyboardHoldMatches } from './storyboard-continuation';
import { readStoryboardContinuationRecord } from './storyboard-continuation-record';
import { STORYBOARD_PARENT_HOLD } from './storyboard-continuation-policy';
import { activateEngineStoryboardRepairContinuation, configuredStoryboardRepairContinuationGrant, storyboardRepairHoldMatches } from './storyboard-repair-continuation';
import { readStoryboardRepairContinuationRecord } from './storyboard-repair-continuation-record';
import { STORYBOARD_REPAIR_PARENT_HOLD } from './storyboard-repair-continuation-policy';
import { activateEngineSameOrderContinuation, configuredSameOrderContinuationGrant, sameOrderHoldMatches } from './same-order-continuation';
import { readSameOrderContinuationRecord } from './same-order-continuation-record';
import { activateEngineLandmarkReviewContinuation, canRecoverLandmarkReview, configuredLandmarkReviewContinuationGrant,
  landmarkReviewHoldMatches } from './landmark-review-continuation';
import { readLandmarkReviewContinuationRecord } from './landmark-review-continuation-record';
import { activateEngineFrameReviewContinuation, canRecheckHeldFrame, configuredFrameReviewContinuationGrant,
  frameReviewHoldMatches } from './frame-review-continuation';
import { readFrameReviewContinuationRecord } from './frame-review-continuation-record';
import { parseEngineCheckpoint } from './durable-worker';
import { activateQaFrameSweep, configuredQaFrameSweepGrant, qaFrameSweepCanUseHold, qaFrameSweepHoldMatches } from './qa-frame-sweep-continuation';
import { readQaFrameSweepRecord } from './qa-frame-sweep-record';
import { QA_FRAME_SWEEP_COMPLETE } from './qa-frame-sweep-policy';
import { QA_FRAME_REPAIR_COMPLETE } from './qa-frame-repair-policy';
import { activateQaFrameRepair, configuredQaFrameRepairGrant, qaFrameRepairParentMatches } from './qa-frame-repair-continuation';
import { readQaFrameRepairRecord } from './qa-frame-repair-record';
import { readBookDeferredFindings, readBookStoryboardDeferred } from './book-deferred-findings';
import { kickEngineQaDelivery } from './qa-kick';
const continuationActions = {
  continue_story: activateEngineStoryContinuation, continue_cover: activateEngineCoverContinuation,
  continue_appearance: activateEngineAppearanceContinuation,
  continue_story_review: activateEngineStoryReviewContinuation,
  continue_storyboard: activateEngineStoryboardContinuation,
  continue_storyboard_repair: activateEngineStoryboardRepairContinuation,
  continue_same_order: activateEngineSameOrderContinuation,
  continue_landmark_review: activateEngineLandmarkReviewContinuation,
  continue_frame_review: activateEngineFrameReviewContinuation,
  collect_illustration_diagnostics: activateQaFrameSweep,
  repair_illustration_targets: activateQaFrameRepair,
} as const;
const continuationCommand = z.object({ action: z.enum(['continue_story', 'continue_cover', 'continue_appearance', 'continue_story_review', 'continue_storyboard', 'continue_storyboard_repair', 'continue_same_order', 'continue_landmark_review', 'continue_frame_review', 'collect_illustration_diagnostics', 'repair_illustration_targets']) }).strict();
const decisionSchema = z.object({ expectedBookSha256: digestSchema, expectedPreviousDecisionSha256: digestSchema.nullable(),
  expectedPolicySha256: digestSchema, idempotencyKey: identifierSchema, decision: z.enum(['approve', 'reject']), reason: z.string().trim().min(1).max(500) }).strict();
const policyCommand = z.object({ idempotencyKey: identifierSchema, expectedPolicySha256: digestSchema, mode: z.enum(['required', 'off']),
  reason: z.string().trim().min(1).max(500) }).strict();
export type EngineOperatorPorts = EngineReaderPorts & { fulfillment: () => EngineFulfillmentPorts; fulfillmentEnabled?: boolean };
async function actor(req: NextRequest, ports: EngineOperatorPorts) {
  if (!(ports.fulfillmentEnabled ?? engineFulfillmentEnabled())) return null;
  const user = await ports.parent(req); return user && (ports.operatorIds ?? engineOperatorIds()).includes(user.id) ? user.id : null;
}
const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
export async function handleEngineOperator(req: NextRequest, orderId: string | null, ports: EngineOperatorPorts) {
  const actorId = await actor(req, ports); if (!actorId) return NextResponse.json({ error: 'not_found' }, { status: 404, headers });
  if (req.method === 'POST') { const denied = engineHttpGuard(req, 'engine-site-operator'); if (denied) return denied; }
  try {
    if(req.method==='GET'&&req.nextUrl.searchParams.get('view')==='cases') {
      await assertEnginePrivateDatabase(ports.db);
      const closed=await ports.db.$queryRaw<Array<{id:string}>>`SELECT DISTINCT o.id FROM "Order" o JOIN "ExceptionCase" e ON e."orderId"=o.id WHERE o."frozenProductVersion"='engine-site/v1' AND o.status::text NOT IN ('draft','pending_payment') AND e.scope LIKE 'engine_site_payment_proof/%' AND e."activeKey" IS NOT NULL LIMIT 100`;
      for(const row of closed)await clearEnginePaymentProofRefusal(ports.db,row.id,'');
      return NextResponse.json({cases:await listEngineOperatorNotices(ports.db,orderId)},{headers});
    }
    if (!orderId) {
      const policy = req.method === 'POST' ? await changeEngineLaunchPolicy(ports.db, policyCommand.parse(await readEngineJson(req, 8192)), actorId)
        : await readEngineLaunchPolicy(ports.db);
      return NextResponse.json({ policy, policySha256: policyDigest(policy) }, { headers });
    }
    if (req.method === 'POST') {
      const body=await readEngineJson(req,8192);
      if (body && typeof body === 'object' && 'action' in body && typeof body.action === 'string' &&
          Object.prototype.hasOwnProperty.call(continuationActions, body.action)) {
        const { action } = continuationCommand.parse(body);
        const activate = continuationActions[action];
        const started = await activate(ports.db, ports.storage, orderId, actorId, req.nextUrl.origin);
        if (started.runnable) {
          const { enqueueEngineQaOrder } = await import('./qa-queue');
          try { await enqueueEngineQaOrder(orderId, started.dispatch, started.epoch); }
          catch { return NextResponse.json({ error: 'engine_qa_queue_unavailable' }, { status: 503, headers }); }
        }
        return NextResponse.json({ status: 'continuation_recorded', next: `/personal/orders/${encodeURIComponent(orderId)}` }, { headers });
      }
      if(body&&typeof body==='object'&&'action' in body&&body.action==='dismiss_payment_notice'){
        await assertEnginePrivateDatabase(ports.db);return NextResponse.json(await dismissEnginePaymentNotice(ports.db,orderId,paymentNoticeDismissSchema.parse(body),actorId),{headers});}
      if(body&&typeof body==='object'&&'action' in body)return NextResponse.json(await decideEngineInfrastructure(ports.db,orderId,
        infrastructureActionSchema.parse(body),actorId),{headers});
      return NextResponse.json(await decideEngineBook(ports.db, orderId,decisionSchema.parse(body), actorId, ports.fulfillment()), { headers });
    }
    await clearEnginePaymentProofRefusal(ports.db,orderId,'');
    const paymentCases=(await listEngineOperatorNotices(ports.db,orderId)).filter(notice=>notice.domain==='payment');
    const infrastructure=await readEngineInfrastructureReview(ports.db,orderId);
    if (infrastructure) {
      if ((infrastructure.code === QA_FRAME_SWEEP_COMPLETE || infrastructure.code === QA_FRAME_REPAIR_COMPLETE) && engineQaCanReadFrameSweep(actorId, req.nextUrl.origin)) {
        const diagnostic = await loadEngineReaderBook(ports.db, ports.storage(), orderId, true);
        if (!diagnostic.diagnostic) throw Error('Missing frame diagnostics');
        const path = encodeURIComponent(orderId), assets = `/api/engine-site/v1/books/${path}/assets`;
        const repair = infrastructure.code === QA_FRAME_SWEEP_COMPLETE ? configuredQaFrameRepairGrant(orderId) : null;
        const repairAvailable = !!repair && qaFrameRepairParentMatches(diagnostic.checkpoint, repair) && !await readQaFrameRepairRecord(ports.db, orderId);
        return NextResponse.json({ kind: 'frame_diagnostic', title: diagnostic.book.title,
          previewUrl: `/personal/book/${path}?preview=1`,
          pdfUrl: `${assets}/${diagnostic.book.pdf.assetId}?preview=1`,
          ...(repairAvailable ? { repairAvailable: true } : {}),
          ...(diagnostic.repairReviews ? { repairReviews: diagnostic.repairReviews } : {}),
          pages: diagnostic.diagnostic.map(row => ({ ...row,
            imageUrl: row.withheld ? null : `${assets}/${diagnostic.book.pages[row.pageNumber].image.assetId}?preview=1` })),
        }, { headers });
      }
      const storyboardReviews = infrastructure.code === ENGINE_STORYBOARD_HELD || infrastructure.code === ENGINE_STORYBOARD_PREPARATION_REFUSED
        ? await readQaStoryboardReviews(ports.db, ports.storage, orderId, actorId, req.nextUrl.origin).catch(() => undefined)
        : undefined;
      const storyReadings = infrastructure.qualityHoldDomain === 'story'
        ? await readQaStoryReadings(ports.db, ports.storage, orderId, actorId, req.nextUrl.origin).catch(() => undefined)
        : undefined;
      const pageHold = infrastructure.qualityHoldDomain === 'illustration'
        ? await readQaSavedPageHold(ports.db, ports.storage, orderId, actorId, req.nextUrl.origin).catch(() => undefined)
        : undefined;
      const qa = engineQaScope();
      const grant = infrastructure.code === ENGINE_STORY_READING_HELD && actorId === qa?.parentId &&
        req.nextUrl.origin === qa.origin ? configuredStoryContinuationGrant(orderId) : null;
      const storyContinuationScope = grant && !await readStoryContinuationRecord(ports.db, orderId) ? grant.scope : undefined;
      const coverGrant = infrastructure.code === ENGINE_SAVED_PAGE_HELD && actorId === qa?.parentId && req.nextUrl.origin === qa.origin
        ? configuredCoverContinuationGrant(orderId) : null;
      const coverContinuationAvailable = coverGrant && pageHold && canRedrawHeldCover(pageHold) &&
        !await readCoverContinuationRecord(ports.db, orderId) ? true : undefined;
      const appearanceGrant = infrastructure.code === ENGINE_STORYBOARD_PREPARATION_REFUSED && actorId === qa?.parentId &&
        req.nextUrl.origin === qa.origin ? configuredAppearanceContinuationGrant(orderId) : null;
      let appearanceContinuationAvailable: true | undefined;
      if (appearanceGrant && !await readAppearanceContinuationRecord(ports.db, orderId)) {
        const job = await ports.db.generationJob.findUnique({ where: { orderId } });
        if (job && appearanceHoldMatches(parseEngineCheckpoint(job.pipelineCache), appearanceGrant)) appearanceContinuationAvailable = true;
      }
      const storyReviewGrant = infrastructure.code === STORY_REVIEW_PARENT_HOLD && actorId === qa?.parentId &&
        req.nextUrl.origin === qa.origin ? configuredStoryReviewContinuationGrant(orderId) : null;
      let storyReviewContinuationAvailable: true | undefined;
      if (storyReviewGrant && !await readStoryReviewContinuationRecord(ports.db, orderId)) {
        const job = await ports.db.generationJob.findUnique({ where: { orderId } });
        if (job && storyReviewHoldMatches(parseEngineCheckpoint(job.pipelineCache), storyReviewGrant)) storyReviewContinuationAvailable = true;
      }
      const storyboardGrant = infrastructure.code === STORYBOARD_PARENT_HOLD && actorId === qa?.parentId &&
        req.nextUrl.origin === qa.origin ? configuredStoryboardContinuationGrant(orderId) : null;
      let storyboardContinuationAvailable: true | undefined;
      if (storyboardGrant && !await readStoryboardContinuationRecord(ports.db, orderId)) {
        const job = await ports.db.generationJob.findUnique({ where: { orderId } });
        if (job && storyboardHoldMatches(parseEngineCheckpoint(job.pipelineCache), storyboardGrant)) storyboardContinuationAvailable = true;
      }
      const storyboardRepairGrant = infrastructure.code === STORYBOARD_REPAIR_PARENT_HOLD && actorId === qa?.parentId &&
        req.nextUrl.origin === qa.origin ? configuredStoryboardRepairContinuationGrant(orderId) : null;
      let storyboardRepairContinuationAvailable: true | undefined;
      if (storyboardRepairGrant && !await readStoryboardRepairContinuationRecord(ports.db, orderId)) {
        const job = await ports.db.generationJob.findUnique({ where: { orderId } });
        if (job && storyboardRepairHoldMatches(parseEngineCheckpoint(job.pipelineCache), storyboardRepairGrant)) storyboardRepairContinuationAvailable = true;
      }
      // The generic chain: offered only for the grant's own observed hold, generation and exact parent (one use).
      const sameOrderGrant = actorId === qa?.parentId && req.nextUrl.origin === qa.origin ? configuredSameOrderContinuationGrant(orderId) : null;
      let sameOrderContinuationAvailable: true | undefined;
      if (sameOrderGrant && infrastructure.code === sameOrderGrant.parentHold &&
          !await readSameOrderContinuationRecord(ports.db, orderId, sameOrderGrant.generation)) {
        const job = await ports.db.generationJob.findUnique({ where: { orderId } });
        if (job && sameOrderHoldMatches(parseEngineCheckpoint(job.pipelineCache), sameOrderGrant)) sameOrderContinuationAvailable = true;
      }
      const landmarkGrant = pageHold && infrastructure.code === ENGINE_SAVED_PAGE_HELD && actorId === qa?.parentId && req.nextUrl.origin === qa.origin
        ? configuredLandmarkReviewContinuationGrant(orderId) : null;
      let landmarkReviewContinuationAvailable: true | undefined;
      if (landmarkGrant && pageHold && canRecoverLandmarkReview(pageHold, landmarkGrant) &&
          !await readLandmarkReviewContinuationRecord(ports.db, orderId)) {
        const job = await ports.db.generationJob.findUnique({ where: { orderId } });
        if (job && landmarkReviewHoldMatches(parseEngineCheckpoint(job.pipelineCache), landmarkGrant)) landmarkReviewContinuationAvailable = true;
      }
      const frameGrant = pageHold && infrastructure.code === ENGINE_SAVED_PAGE_HELD && actorId === qa?.parentId && req.nextUrl.origin === qa.origin
        ? configuredFrameReviewContinuationGrant(orderId) : null;
      let frameReviewContinuationAvailable: true | undefined;
      if (frameGrant && pageHold && canRecheckHeldFrame(pageHold, frameGrant) && !await readFrameReviewContinuationRecord(ports.db, orderId)) {
        const job = await ports.db.generationJob.findUnique({ where: { orderId } });
        if (job && frameReviewHoldMatches(parseEngineCheckpoint(job.pipelineCache), frameGrant)) frameReviewContinuationAvailable = true;
      }
      const sweepGrant = pageHold && infrastructure.code === ENGINE_SAVED_PAGE_HELD &&
        engineQaCanReadFrameSweep(actorId, req.nextUrl.origin) ? configuredQaFrameSweepGrant(orderId) : null;
      let frameSweepAvailable: true | undefined;
      if (sweepGrant && pageHold && qaFrameSweepCanUseHold(pageHold, sweepGrant) && !await readQaFrameSweepRecord(ports.db, orderId)) {
        const job = await ports.db.generationJob.findUnique({ where: { orderId } });
        if (job && qaFrameSweepHoldMatches(parseEngineCheckpoint(job.pipelineCache), sweepGrant)) frameSweepAvailable = true;
      }
      return NextResponse.json({ ...infrastructure, paymentCases, storyboardReviews, storyReadings, pageHold, storyContinuationScope,
        coverContinuationAvailable, appearanceContinuationAvailable, storyReviewContinuationAvailable, storyboardContinuationAvailable, storyboardRepairContinuationAvailable, sameOrderContinuationAvailable, landmarkReviewContinuationAvailable, frameReviewContinuationAvailable, frameSweepAvailable }, { headers });
    }
    let context:Awaited<ReturnType<typeof loadEngineReaderBook>>;
    try{context=await loadEngineReaderBook(ports.db,ports.storage(),orderId);}catch(error){if(paymentCases.length)return NextResponse.json({kind:'payment_proof',orderId,cases:paymentCases},{headers});throw error;}
    const policy = await readEngineLaunchPolicy(ports.db);
    const history = await readEngineOperatorHistory(ports.db, context.checkpoint.authority), previous = history[history.length - 1];
    const readiness = await ports.db.bookReadiness.findUnique({ where: { orderId_scope: { orderId, scope: ENGINE_BOOK_SCOPE } } });
    const deferredFindings = await readBookDeferredFindings(ports.db, ports.storage(), orderId, context.checkpoint,
      new Map(context.book.pages.map(p => [p.pageNumber, p.image.sha256])));
    const storyboardDeferred = await readBookStoryboardDeferred(ports.db, ports.storage(), orderId, context.checkpoint,
      context.book.manifest.storyboardSha256);
    // qa-book-email-self-send: the review screen's refresh recovers an approval interrupted in this tab (QA queue Preview only).
    await kickEngineQaDelivery(ports.db, orderId).catch(() => null);
    return NextResponse.json({ kind:'book',paymentCases,orderId, bookSha256: context.bookSha256, policy, policySha256: policyDigest(policy), deferredFindings, storyboardDeferred,
      previousDecisionSha256: previous ? operatorDecisionDigest(previous) : null, history,
      readiness: readiness?.status ?? 'pending', holdReason: context.order.deliveryHoldReason,
      previewUrl: `/personal/book/${encodeURIComponent(orderId)}?preview=1`,
      pdfUrl: `/api/engine-site/v1/books/${encodeURIComponent(orderId)}/assets/${context.book.pdf.assetId}?preview=1` }, { headers });
  } catch { return NextResponse.json({ error: 'engine_operator_conflict_or_unavailable' }, { status: 409, headers }); }
}
