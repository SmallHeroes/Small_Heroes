import 'server-only';
import { reviewErrorRecoveryFromContext } from '@/lib/personal-wizard/review-error-recovery-policy';
import type { PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { auditionPageReviewSchemaForContext,assessAuditionReview,auditionAnatomyCast,auditionLandmarkTopology,auditionInstanceDistinction } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { sceneRelationsFromContext } from '@/lib/personal-wizard/storyboard-scene-relations';
import { companionScaleFromContext } from '@/lib/personal-wizard/companion-scale';
import type { SavedPage } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { AUDITION_PAGE_LADDER_UNCHANGED, AUDITION_PAGE_REDRAW_UNCHANGED } from '@/lib/personal-wizard/saved-page-recovery-policy';

/** The engine's own unchanged-correction guards: the returned bytes were already drawn, so the attempt earned no review. */
const UNCHANGED_DRAW_GUARDS = new Set<string>(['audition_page_edit_unchanged', 'audition_cover_redraw_unchanged',
  AUDITION_PAGE_REDRAW_UNCHANGED, AUDITION_PAGE_LADDER_UNCHANGED]);
/** The guards whose drawing also refuses the canonical references' bytes (cover camera redraw, the ladder's safe redraw). */
const REFERENCE_BOUND_GUARDS = new Set<string>(['audition_cover_redraw_unchanged', AUDITION_PAGE_LADDER_UNCHANGED]);
import { engineSiteFail } from './contract';
import { enginePictureBookReview } from './current-engine-policy';
import { HOSTED_LOCATIONS_REPAIR_PARENT } from './hosted-locations-policy';
import { HOSTED_ENTITIES_REPAIR_PARENT } from './hosted-entities-policy';
import { createEngineNativeRecipe } from './native-recipe';
import { frameReviewModel, nativeReviewReceiptStep } from './frame-review-materiality';
import { nativePlanningAuthority } from './landmark-review-continuation-record';
import { engineDispatchUnknownSpent, engineRecordedBoundCut, engineUnusableResult,
  recoverableResponseFailure, type EngineRuntime, type EngineProviderResult } from './durable-worker';
import { matchesSettledPageRecheckReceipt, pageRechecksRetainedByFrame, savedPageRecheck } from './settled-page-recheck';
import { sameOrderBoundDepartureFailedWire, sameOrderDispatchUnknown } from './same-order-continuation-policy';
import { assetBytesSha256, loadEnginePrivateAsset, readEnginePrivateBytes, type EnginePrivateAsset } from './private-assets';
import { engineCallAuthorityDigest, hasEngineCallClaim, readEngineCallPending, readEngineCallResult, type EngineCallResult } from './order-meter';
import type { EnginePrivateStorage } from './private-storage';
import type { EngineReaderContext } from './reader';
import { engineResponseText } from './provider-plans';
import { auditionUsageCost } from '@/scripts/personal-simple-book-illustrator';
import { evaluatePageChildResemblanceVision, planPageChildResemblanceVisionRequest, PAGE_CHILD_RESEMBLANCE_MIN_THRESHOLD } from '@/lib/generation-pipeline/page-child-resemblance-vision';
import { callEngineNarration } from './narration';
import { narrationVoice, prepareNarrationWire } from '@/scripts/personal-book-narration';
import type {AdmittedEngineInitialPreparation} from './story-preparation';
import type {AdmittedEngineChildBindingPreparation} from './local-trial-child-binding';
import type {AdmittedEngineLocationRepairPreparation} from './local-trial-location-repair';
import type {AdmittedEngineLocationV2RepairPreparation} from './local-trial-location-repair-v2';
import {checkLocalEntitiesPreparation,localEntitiesPreparedSource,localSettledMedia, localMediaRecovery,type LocalEntitiesPreparation} from './local-current-entities';

export type EngineReplayProgress = {
  has: (step: string) => boolean;
  save: (step: string) => Promise<void>;
};
type EngineAdmissionSnapshot = {
  assets: ReadonlyMap<string, EnginePrivateAsset>;
  results: ReadonlyMap<string, EngineCallResult>;
  claims: ReadonlyMap<string, unknown>;
  progress: EngineReplayProgress;
};

/** Rebuild the entire producer through its real compilers, raw saved provider answers and native resume gates.
 * No grant, lease, provider execute(), key, mutation or replacement answer is available in this runtime. */
export async function admitEngineBookEvidence(db: PrismaClient, storage: EnginePrivateStorage, context: EngineReaderContext,
  onVerified?: (asset: EnginePrivateAsset) => void, snapshot?: EngineAdmissionSnapshot) {
  const checkpoint = context.checkpoint;
  const readJson = async (id: string) => {
    const asset = snapshot ? snapshot.assets.get(id) : await loadEnginePrivateAsset(db, id);
    if (!asset || asset.kind !== 'receipt' || asset.orderId !== context.order.id || asset.ownerId !== checkpoint.ownerId || asset.draftId !== checkpoint.draftId)
      engineSiteFail('engine_readmission_asset_changed');
    return JSON.parse((await readEnginePrivateBytes(storage, asset, onVerified)).toString('utf8'));
  };
  const result = async (step: string): Promise<EngineProviderResult> => {
    const r = snapshot ? snapshot.results.get(step) : await readEngineCallResult(db, checkpoint.authority, step);
    const c = checkpoint.calls[step];
    // storyboard-terminal-departure/v1: the recorded spent, output-cut bound repair (exact step and wire) is admitted only as the worker replays it.
    const cut = !!r && !r.completed && sameOrderBoundDepartureFailedWire(checkpoint.authority.sameOrderContinuations, step) === r.wireSha256 &&
      !r.comparisonOutputLimit && !r.pageReviewOutputLimit && !r.narrationTransientFailure;
    const recheck = savedPageRecheck(checkpoint, step);
    // Only an evidenced transient narration failure has unknown usage; every other admitted record has a known estimate.
    if (!r || (!r.completed && !cut && !recheck && !r.comparisonOutputLimit && !r.pageReviewOutputLimit && !r.narrationTransientFailure) ||
        (r.estimatedMicroUsd === null) !== !!r.narrationTransientFailure ||
        !r.privateResultAssetId || !c?.settled || c.wireSha256 !== r.wireSha256 || c.resultAssetId !== r.privateResultAssetId)
      engineSiteFail('engine_readmission_call_missing');
    const saved = await readJson(r.privateResultAssetId);
    if (canonicalHash(saved) !== r.receiptSha256 || saved.wireSha256 !== r.wireSha256 || saved.completed !== r.completed ||
        saved.result.estimatedMicroUsd !== r.estimatedMicroUsd) engineSiteFail('engine_readmission_receipt_changed');
    if (recheck && !matchesSettledPageRecheckReceipt(recheck, r, saved)) engineSiteFail('engine_readmission_receipt_changed');
    if (!r.completed) {
      // Re-derived from the saved raw receipt and the settled wire; the durable classification must agree exactly.
      const cutoff = recoverableResponseFailure(checkpoint.authority, step, false, saved.result, r.wireSha256);
      if (cutoff.comparisonOutputLimit !== r.comparisonOutputLimit || cutoff.pageReviewOutputLimit !== r.pageReviewOutputLimit ||
          cutoff.narrationTransientFailure !== r.narrationTransientFailure)
        engineSiteFail('engine_readmission_receipt_changed');
      if (cut && !engineRecordedBoundCut(checkpoint.authority, step, r.wireSha256, saved.completed, saved.result))
        engineSiteFail('engine_readmission_receipt_changed');
    }
    return saved.result;
  };
  // dispatch-unknown-spent/v1: the recorded unknown review is admitted only while its claim stands alone (no provider id, no result).
  const unknownOutcome = async (step: string, wireSha256: string) => {
    // The bulk ledger's full validation under the Order lock already refuses late pending/result evidence.
    if (snapshot) {
      if (!snapshot.claims.has(step) || snapshot.results.has(step)) engineSiteFail('engine_readmission_call_missing');
      return;
    }
    if (!await hasEngineCallClaim(db, context.order.id, step) || await readEngineCallResult(db, checkpoint.authority, step) ||
        await readEngineCallPending(db, checkpoint.authority, step, wireSha256)) engineSiteFail('engine_readmission_call_missing');
  };
  return replayEngineRecordedBook(context, { readJson, result, unknownOutcome, progress: snapshot?.progress }, { db, storage });
}

/** The same provider-free producer/raw-review/identity/narration replay for private DB books and
 * explicit local test journals. It neither grants a paid Order nor substitutes a database privacy check. */
export async function replayEngineRecordedBook(context: Pick<EngineReaderContext, 'checkpoint' | 'snapshot' | 'book'>,
  evidence: { readJson: (id: string) => Promise<any>; result: (step: string) => Promise<EngineProviderResult>;
    unknownOutcome?: (step: string, wireSha256: string) => Promise<void>; progress?: EngineReplayProgress },
  privatePhoto?: { db: PrismaClient; storage: EnginePrivateStorage },initialPreparation?:AdmittedEngineInitialPreparation,childBindingPreparation?:AdmittedEngineChildBindingPreparation,locationsRepairPreparation?:AdmittedEngineLocationRepairPreparation,locationsV2RepairPreparation?:AdmittedEngineLocationV2RepairPreparation,entitiesContinuation?:LocalEntitiesPreparation) {
  const checkpoint = structuredClone(context.checkpoint);
  const cover = checkpoint.authority.coverContinuation;
  const landmark = checkpoint.authority.landmarkReviewContinuation;
  const progress = evidence.progress;
  const preparedChecked = progress?.has('preparation') === true;
  const nativeChecked = progress?.has('native') === true;
  checkpoint.phase = entitiesContinuation || cover || landmark || preparedChecked ? 'native' : 'story';
  const denied = (): never => engineSiteFail('engine_readmission_dispatch_forbidden');
  if (!privatePhoto && context.snapshot.appearance.kind !== 'description') engineSiteFail('engine_readmission_private_photo_required');
  const db = privatePhoto?.db ?? new Proxy({}, { get: denied }) as PrismaClient;
  const storage = privatePhoto?.storage ?? { put: denied, read: denied, sign: denied };
  const { readJson, result } = evidence, cached = new Map<string, unknown>();
  const load = async (name: string) => {
    if (cached.has(name)) return cached.get(name);
    const value = checkpoint.outputs[name] ? await readJson(checkpoint.outputs[name]) : null; cached.set(name, value); return value;
  };
  if(entitiesContinuation){
    if(privatePhoto||initialPreparation||childBindingPreparation||locationsRepairPreparation||locationsV2RepairPreparation)
      engineSiteFail('local_entities_readmission_scope');
    checkLocalEntitiesPreparation(entitiesContinuation);
    const prepared=await load('prepared_source');
    if(!prepared)engineSiteFail('engine_readmission_source_missing');
    localEntitiesPreparedSource(entitiesContinuation,checkpoint,context.snapshot,prepared);
  }
  let final: SavedPage[] | null = null;
  const runtime: EngineRuntime = {
    checkpoint, signal: new AbortController().signal, check() {}, result,
    async load(name) {
      if (name === 'prepared_source' && !entitiesContinuation && !cover && !landmark && !preparedChecked) return null;
      if (name === 'native_page_0' && cover) return null;
      // Reconstruct the carried prefix and the recovered frame from their exact archived wires, including the cover's recheck.
      if (landmark && /^native_page_[0-8]$/.test(name)) return null;
      const provedNative = /^native_page_([0-8])$/.exec(name);
      if (provedNative && checkpoint.authority.pageDeliveryPolicy && progress?.has(`native-frame-${provedNative[1]}`)) return load(name);
      // Reconstruct the recovered review from both receipts, starting at the first frame that used a re-ask.
      const frame = checkpoint.authority.savedPageRecoveryPolicy && /^native_page_([0-8])$/.exec(name);
      if (frame && [0, 1].some(attempt => checkpoint.calls[`page_${frame[1]}_${attempt}_qa2`])) return null;
      // Under page-redraw-recovery a second drawing is re-derived from the first attempt's receipts (decision, wire and outcome),
      // keyed by its claim rather than by any stored label, so an absent or changed decision fails before readiness.
      if (frame && checkpoint.authority.pageRedrawRecoveryPolicy && checkpoint.calls[`page_${frame[1]}_1`]) return null;
      return load(name);
    },
    async call(plan) {
      plan.revalidate?.(); const c = checkpoint.calls[plan.call.step];
      if (!plan.admitSaved || canonicalHash(plan.wire) !== plan.call.wireSha256 || c?.wireSha256 !== plan.call.wireSha256)
        engineSiteFail('engine_readmission_wire_changed');
      // dispatch-unknown-spent/v1: the recorded unknown review replays exactly as the worker raises it (its `_qa2` repeat follows); the
      // checkpoint call must still be the record's prepared, unsettled claim, and the evidence source must confirm it stands alone.
      const unknown = sameOrderDispatchUnknown(checkpoint.authority.sameOrderContinuations, plan.call.step);
      if (unknown && unknown.wireSha256 === plan.call.wireSha256) {
        if (c.settled || c.pendingId || c.resultAssetId || !c.preparedBeforeClaim || c.requestAssetId !== unknown.requestAssetId ||
            plan.call.maximumMicroUsd !== unknown.reserveMicroUsd || !evidence.unknownOutcome) engineSiteFail('engine_readmission_call_missing');
        await evidence.unknownOutcome(plan.call.step, plan.call.wireSha256);
        throw engineDispatchUnknownSpent();
      }
      const answer = await result(plan.call.step);
      const recheck = savedPageRecheck(checkpoint, plan.call.step);
      if (recheck) {
        if (answer.usable !== false || answer.responsesOutputLimit !== true) engineSiteFail('engine_readmission_receipt_changed');
        throw engineUnusableResult('engine_worker_saved_result_unusable', answer);
      }
      // The recorded spent, output-cut bound repair replays as its own saved failure, exactly as the worker does (engineRecordedBoundCut).
      if (engineRecordedBoundCut(checkpoint.authority, plan.call.step, plan.call.wireSha256, answer.usable !== false, answer))
        throw engineUnusableResult('engine_worker_saved_result_unusable', answer);
      const cutoff = recoverableResponseFailure(checkpoint.authority, plan.call.step, answer.usable !== false, answer, plan.call.wireSha256);
      if (cutoff.comparisonOutputLimit || cutoff.pageReviewOutputLimit || cutoff.narrationTransientFailure)
        throw engineUnusableResult('engine_worker_saved_result_unusable', answer, !!cutoff.narrationTransientFailure);
      await plan.admitSaved(answer);
      return answer;
    },
    async save(name, value) {
      if (name === 'native_book') {
        const book = value as { pages: SavedPage[]; saved?: Record<string, unknown> };
        const prior = await load(name) as typeof book | null;
        if (!prior || canonicalHash(book.pages) !== canonicalHash(prior.pages)) engineSiteFail('engine_readmission_native_changed');
        if (checkpoint.authority.hostedLocationsRepairPolicy &&
            (!book.saved?.sheet_locations || !prior.saved?.sheet_locations ||
              canonicalHash(book.saved.sheet_locations) !== canonicalHash(prior.saved.sheet_locations)))
          engineSiteFail('engine_readmission_locations_sheet_changed');
        if (checkpoint.authority.hostedSheetRepairPolicy &&
            (!book.saved?.sheet_entities || !prior.saved?.sheet_entities ||
              canonicalHash(book.saved.sheet_entities) !== canonicalHash(prior.saved.sheet_entities)))
          engineSiteFail('engine_readmission_entities_sheet_changed');
        final = book.pages; return;
      }
      const prior = await load(name);
      if (prior !== null && canonicalHash(value) !== canonicalHash(prior)) engineSiteFail('engine_readmission_output_changed');
      if (name === 'prepared_source') {
        if (prior === null) engineSiteFail('engine_readmission_source_missing');
        await progress?.save('preparation');
      }
      const provedNative = /^native_page_([0-8])$/.exec(name);
      if (provedNative && checkpoint.authority.pageDeliveryPolicy) {
        if (prior === null) engineSiteFail('engine_readmission_native_prefix_changed');
        const frameAssetId = checkpoint.outputs[name];
        const marks = Object.values(checkpoint.settledPageRechecks ?? {}).filter(proof => proof.pageAssetId === frameAssetId);
        if (marks.length) {
          const verified = pageRechecksRetainedByFrame(checkpoint, name, value, frameAssetId);
          if (marks.some(mark => !verified.some(({ proof }) => canonicalHash(proof) === canonicalHash(mark))))
            engineSiteFail('engine_readmission_receipt_changed');
        }
        await progress?.save(`native-frame-${provedNative[1]}`);
      }
      if (name === HOSTED_LOCATIONS_REPAIR_PARENT && prior === null) engineSiteFail('engine_readmission_locations_parent_missing');
      // A re-derived frame decision must match its recorded decision; under page-redraw-recovery an unrecorded one fails too.
      if (/^page_retry_[0-8]$/.test(name) && prior === null &&
          (checkpoint.authority.pageRedrawRecoveryPolicy || checkpoint.authority.coverCameraRecoveryPolicy))
        engineSiteFail('engine_readmission_page_retry_missing');
      if (name === HOSTED_ENTITIES_REPAIR_PARENT && prior === null) engineSiteFail('engine_readmission_entities_parent_missing');
    },
    async advance(phase) { checkpoint.phase = phase; },
  };
  if (nativeChecked) {
    final = ((await load('native_book')) as { pages?: SavedPage[] } | null)?.pages ?? null;
  } else {
    await createEngineNativeRecipe({ db, storage, snapshot: context.snapshot,initialPreparation,childBindingPreparation,locationsRepairPreparation,locationsV2RepairPreparation,
    ...(entitiesContinuation&&entitiesContinuation.boundary!=='entities'?{currentLocationsRepair:entitiesContinuation}:{}),
    ...(landmark ? { replayLandmarkFrames: true as const } : {}),
      ...(progress ? { hasVerifiedNativeFrame: (frame: number) => progress.has(`native-frame-${frame}`) } : {}),
      ports: { fetch: denied, openAIKey: denied, anthropicKey: denied, image: denied } })(runtime);
  }
  if (!final || final.length !== 9 || final.some((page, index) => page.pageNumber !== index)) engineSiteFail('engine_readmission_incomplete');
  if (!nativeChecked) await progress?.save('native');
  const prepared = await load('prepared_source') as any, childUrl = `data:image/png;base64,${prepared.childB64}`;
  const texts = [prepared.source.manuscript.title, ...prepared.source.manuscript.pages.map((p: any) => p.text)];
  const voice = narrationVoice(context.snapshot.request.bookOptions.voiceId, context.snapshot.options.voices.map(v => v.id));
  if (context.book.voiceId !== voice.id || context.book.title !== texts[0]) engineSiteFail('engine_readmission_text_changed');
  // The canonical references a page's corrections were bound to: the `references` of the chosen attempt's own bound review context
  // (the same context every attempt of the page was judged in; that review wire is verified in full below).
  const pageReferenceDigests = async (page: SavedPage) => {
    const chosen = page.chosen, chosenStep = chosen.candidate.imageName.replace(/\.png$/, '');
    const qaStep = nativeReviewReceiptStep(`${chosenStep}_${chosen.reviewReask && chosen.reviewReask.recoveryError === undefined ? 'qa2' : 'qa'}`,
      landmark?.pageNumber, checkpoint.authority.frameReviewContinuation?.pageNumber);
    const claim = checkpoint.calls[qaStep];
    if (!claim) engineSiteFail('engine_readmission_call_missing');
    const request = await readJson(claim.requestAssetId);
    let judged: { contextSha?: string; context?: { references?: { imageSha?: unknown }[] } };
    try { judged = JSON.parse(request.wire.body.input[0].content.find((part: any) => part.type === 'input_text').text); }
    catch { engineSiteFail('engine_readmission_review_wire_changed'); }
    if (judged.contextSha !== page.contextSha || !Array.isArray(judged.context?.references)) engineSiteFail('engine_readmission_review_wire_changed');
    return judged.context!.references!.map(ref => ref.imageSha).filter((sha): sha is string => typeof sha === 'string');
  };
  for (const page of final) {
    const proof = `page-${page.pageNumber}`;
    if (progress?.has(proof)) continue;
    if (context.book.pages[page.pageNumber].text !== texts[page.pageNumber] || context.book.pages[page.pageNumber].image.sha256 !== page.chosen.candidate.imageSha)
      engineSiteFail('engine_readmission_reader_changed');
    for (const attempt of page.attempts) {
      if (!attempt.candidate) engineSiteFail('engine_readmission_missing_candidate');
      const step = attempt.candidate.imageName.replace(/\.png$/, '');
      const edit = entitiesContinuation ? localMediaRecovery(entitiesContinuation)?.edit : undefined;
      if (!(new RegExp(`^page_${page.pageNumber}_[0-2]$`)).test(step) &&
          !(edit?.page === page.pageNumber && step === `page_${page.pageNumber}_${edit.redraw?4:3}`)) engineSiteFail('engine_readmission_frame_changed');
      const archived = (step:string) => entitiesContinuation ? localSettledMedia(entitiesContinuation,checkpoint,step) : null;
      const image = archived(step)?.result ?? await result(step), rawImage = image.raw as any, output = image.output as any;
      if (!image.usable || image.model !== (checkpoint.authority.imageModelPolicy?.model ?? 'gpt-image-2') || typeof rawImage.data?.[0]?.b64_json !== 'string' ||
          rawImage.data[0].b64_json !== output.b64 || assetBytesSha256(Buffer.from(output.b64, 'base64')) !== attempt.candidate.imageSha ||
          auditionUsageCost(rawImage.usage, 'image') !== image.estimatedMicroUsd) engineSiteFail('engine_readmission_image_changed');
      const chosenAttempt = canonicalHash(attempt) === canonicalHash(page.chosen);
      if (!attempt.review) {
        // Codex F9: a correction drawing whose bound receipt returned bytes already drawn for this page is recorded unreviewed by the
        // engine's own unchanged guard. It stays counted, buys no review, and can never be the chosen image.
        // Codex F14: the guard compares against the digests bound to THAT correction: earlier drawings, plus the canonical references
        // for the cover camera redraw and the ladder's safe redraw (read from the page's own bound review context).
        const earlier = page.attempts.filter(a => a.attempt < attempt.attempt).map(a => a.candidate?.imageSha);
        const bound = REFERENCE_BOUND_GUARDS.has(attempt.error ?? '') ? [...earlier, ...await pageReferenceDigests(page)] : earlier;
        const unchangedGuard = UNCHANGED_DRAW_GUARDS.has(attempt.error ?? '') && attempt.status === 'unavailable' &&
          bound.includes(attempt.candidate.imageSha) && !checkpoint.calls[`${step}_qa`] && !checkpoint.calls[`${step}_identity`];
        // page-delivery-ladder/v1: a non-chosen attempt whose bought review never became usable is re-derived by the engine replay above
        // from its own wire-bound receipts; the delivered page's chosen image keeps the complete review and identity evidence below.
        const unusableReview = !!checkpoint.authority.pageDeliveryPolicy && attempt.status === 'review_unusable' && !!checkpoint.calls[`${step}_qa`];
        if (chosenAttempt || !(unchangedGuard || unusableReview)) engineSiteFail('engine_readmission_call_missing');
        continue;
      }
      // An unusable semantic recheck is replayed above, but the attempt still carries its original valid assessment.
      const acceptedRecheck = attempt.reviewReask && attempt.reviewReask.recoveryError === undefined;
      const plannedStep = `${step}_${acceptedRecheck ? 'qa2' : 'qa'}`;
      const qaStep = nativeReviewReceiptStep(plannedStep, landmark?.pageNumber, checkpoint.authority.frameReviewContinuation?.pageNumber);
      const oldQa = archived(qaStep);
      const qa = oldQa?.result ?? await result(qaStep), rawQa = qa.raw as any;
      const claim = checkpoint.calls[qaStep], request = oldQa?.request ?? await readJson(claim.requestAssetId);
      const expectedReviewWire = oldQa ? oldQa.request.call.wireSha256 : claim.wireSha256;
      if ((!oldQa && request.authoritySha256 !== engineCallAuthorityDigest(checkpoint.authority, qaStep)) || request.call?.step !== qaStep ||
          canonicalHash(request.wire) !== expectedReviewWire || request.call.wireSha256 !== expectedReviewWire)
        engineSiteFail('engine_readmission_review_wire_changed');
      const content = request.wire?.body?.input?.[0]?.content;
      let judged: any;
      try { judged = JSON.parse(content.find((part: any) => part.type === 'input_text').text); }
      catch { engineSiteFail('engine_readmission_review_wire_changed'); }
      if (judged.contextSha !== page.contextSha || judged.candidateSha !== attempt.candidate.imageSha)
        engineSiteFail('engine_readmission_review_wire_changed');
      const reviewSchema = auditionPageReviewSchemaForContext(judged.context);
      let parsedRaw: unknown, parsedOutput: unknown;
      try { parsedRaw = reviewSchema.parse(JSON.parse(engineResponseText(rawQa))); parsedOutput = reviewSchema.parse(qa.output); }
      catch { engineSiteFail('engine_readmission_review_changed'); }
      const expectedModel = frameReviewModel(plannedStep, nativePlanningAuthority(checkpoint, qaStep).frameReviewMateriality);
      if (!qa.usable || rawQa.model !== expectedModel || rawQa.service_tier !== 'default' || rawQa.status !== 'completed' ||
          canonicalHash(parsedRaw) !== canonicalHash(attempt.review) ||
          canonicalHash(parsedOutput) !== canonicalHash(attempt.review) || auditionUsageCost(rawQa.usage, 'sol') !== qa.estimatedMicroUsd)
        engineSiteFail('engine_readmission_review_changed');
      let assessment:ReturnType<typeof assessAuditionReview>['assessment'];
      try {assessment=assessAuditionReview(parsedRaw,attempt.candidate.imageSha,judged.contextSha,judged.context.requirementIds??[],
        judged.context.checks?.uniqueLandmarks??[],auditionLandmarkTopology(judged.context),auditionAnatomyCast(judged.context),
        auditionInstanceDistinction(judged.context),companionScaleFromContext(judged.context),
        enginePictureBookReview(checkpoint.authority),sceneRelationsFromContext(judged.context),checkpoint.authority.savedPageRecoveryPolicy,
        reviewErrorRecoveryFromContext(judged.context)).assessment;}
      catch{engineSiteFail('engine_readmission_assessment_changed');}
      if(canonicalHash(assessment)!==canonicalHash(attempt.assessment))engineSiteFail('engine_readmission_assessment_changed');
      if (attempt.status === 'identity_unusable') {
        // page-delivery-ladder/v1 only: a non-chosen attempt whose measurement was unusable (the engine re-derived it from receipts).
        if (!checkpoint.authority.pageDeliveryPolicy || chosenAttempt || !checkpoint.calls[`${step}_identity`])
          engineSiteFail('engine_readmission_identity_changed');
        continue;
      }
      if (assessment.safetyBlocked || assessment.invalidCitations) continue;
      const identityStep = `${step}_identity`, oldIdentity = archived(identityStep);
      const measured = oldIdentity?.result ?? await result(identityStep), raw = measured.raw as any;
      const candidateUrl = `data:image/png;base64,${output.b64}`;
      const body = planPageChildResemblanceVisionRequest(childUrl, candidateUrl, 'gpt-4o');
      const wire = { version: 'engine-site-identity/v1', step: identityStep,
        authoritySha256: oldIdentity?.request.authoritySha256 ?? engineCallAuthorityDigest(checkpoint.authority, identityStep), body, maxRetries: 0 };
      if (canonicalHash(wire) !== (oldIdentity?.request.call.wireSha256 ?? checkpoint.calls[identityStep].wireSha256))
        engineSiteFail('engine_readmission_identity_wire_changed');
      const projected = await evaluatePageChildResemblanceVision({ referenceImageUrl: childUrl, candidateImageUrl: candidateUrl, threshold: PAGE_CHILD_RESEMBLANCE_MIN_THRESHOLD,
        model: 'gpt-4o', maxRetries: 0, apiKey: 'SAVED_RESPONSE_REPLAY', fetchImpl: async () => new Response(JSON.stringify(raw), { status: 200 }) });
      if (!measured.usable || canonicalHash(projected) !== canonicalHash(attempt.identity) || canonicalHash(projected) !== canonicalHash(measured.output) ||
          auditionUsageCost({ input_tokens: raw.usage?.prompt_tokens, output_tokens: raw.usage?.completion_tokens }, 'identity') !== measured.estimatedMicroUsd)
        engineSiteFail('engine_readmission_identity_changed');
    }
    const answer = await callEngineNarration(runtime, checkpoint.authority,
      prepareNarrationWire(page.pageNumber, texts[page.pageNumber], voice), { key: denied, fetch: denied }), output = answer.output as any;
    if (output.audioSha256 !== context.book.pages[page.pageNumber].audio.sha256) engineSiteFail('engine_readmission_audio_changed');
    await progress?.save(proof);
  }
  return final;
}
