import 'server-only';
import { COVER_CAMERA_RECOVERY, LANDMARK_REVIEW_CATALOGUE, PAGE_DELIVERY_LADDER, PAGE_REDRAW_RECOVERY, SAVED_PAGE_RECOVERY } from '@/lib/personal-wizard/saved-page-recovery-policy';

import { z } from 'zod';
import { canonicalHash } from '@/lib/canonical-json';
import { ENGINE_SITE_LAUNCH_OFFER } from './offer-definition';
import { ENGINE_RESPONSE_SCHEMA_POLICY } from './response-schema';
import { ENGINE_STORYBOARD_BINDING } from './storyboard-binding-policy';
import { locationSheetPolicySchema, LOCATION_SHEET_PROJECTION_V2 } from '@/lib/personal-wizard/location-sheet-projection';
import { ENGINE_CURRENT_VERSIONS, ENGINE_AUTHOR_BATCH, ENGINE_HOSTED_RESPONSES_WAIT_POLICY, usesBoundPageRetry, usesCorrectedLocationSpatialDirection } from './current-engine-policy';
import { ENGINE_HOSTED_LOCATIONS_REPAIR, HOSTED_LOCATIONS_REPAIR_STEPS, LOCATIONS_SHEET_DIRECTION_V3, LOCATION_STATE_PLAN_STEP,
  locationsSheetDirectionPolicySchema } from './hosted-locations-policy';
import { ENGINE_HOSTED_SHEET_REPAIR, HOSTED_ENTITIES_REPAIR_STEPS } from './hosted-entities-policy';
import { NARRATION_RETRY_POLICY, NARRATION_RETRY_SLOT } from './narration-retry-policy';
import { engineImageModelPolicySchema } from './image-model-policy';
import {localAttemptExtensionPolicySchema} from './local-attempt-extension-policy';
import { ENTITY_MATERIAL_FUNCTION_V2, STORYBOARD_LOCALIZED_FINDING_V1, STORYBOARD_REFUSAL_RECOVERY_V1, STORYBOARD_REQUIREMENT_SHAPE_V1 } from '@/lib/personal-wizard/engine-continuity-contracts';
import { SOURCE_CONCURRENCY_VERSION } from '@/lib/personal-wizard/storyboard-source-concurrency';
import { STORY_COMPARISON_IMPACT_V1 } from '@/lib/personal-wizard/story-comparison-impact';
import { storyContentRepairPolicySchema } from '@/lib/personal-wizard/story-content-repair-policy';
import { STORY_CONTENT_REPAIR_RANGE_POLICY } from '@/lib/personal-wizard/story-content-repair-policy';
import { HISTORICAL_STORY_STEPS, STORY_CONTINUATION_STEPS, storyContinuationAuthoritySchema } from './story-continuation-policy';
import { COVER_CONTINUATION_PARENT_STEPS, COVER_CONTINUATION_STEPS, coverContinuationAuthoritySchema,
  coverContinuationReplaces, isCoverContinuationStep } from './cover-continuation-policy';
import { ENGINE_STORY_REPAIR_SLOTS } from './story-content-repair-policy';
import { STORY_COMPARISON_OUTPUT_RETRY_POLICY, STORY_COMPARISON_RETRY_SLOT } from './story-comparison-retry-policy';
import { STORYBOARD_REFUSAL_REPAIR_VERSION } from '@/lib/personal-wizard/storyboard-repair';
import { appearanceContinuationAuthoritySchema, APPEARANCE_CLOSED_SLOTS, APPEARANCE_PARENT_STEPS,
  APPEARANCE_REPLACEMENTS, APPEARANCE_NEW_STEPS } from './appearance-continuation-policy';
import { storyReviewContinuationAuthoritySchema } from './story-review-continuation-policy';
import { storyboardContinuationAuthoritySchema } from './storyboard-continuation-policy';
import { storyboardRepairContinuationAuthoritySchema } from './storyboard-repair-continuation-policy';
import { STORYBOARD_REPAIR_CAPACITY, STORYBOARD_SPAN_CAPACITY } from './local-trial-recovery-policy';
import { sameOrderContinuationBindingSchema } from './same-order-continuation-policy';
import { MATERIAL_EVIDENCE_SPAN_RANGE } from '@/lib/personal-wizard/storyboard-material-function';
import { BOUND_POPULATION_DISTINCTION_RECOVERY } from '@/lib/personal-wizard/storyboard-instance-distinction';
import { LANDMARK_REVIEW_RETIRED_STEP, landmarkReviewContinuationAuthoritySchema, landmarkReviewSuccessorStep } from './landmark-review-continuation-policy';
import { FRAME_REVIEW_MATERIALITY, FRAME_REVIEW_RETIRED_STEP, frameReviewContinuationAuthoritySchema,
  frameReviewSuccessorStep, isFrameReviewSuccessorStep } from './frame-review-materiality';
import { QA_FRAME_SWEEP_COMPLETE, qaFrameSweepAllowsStep, qaFrameSweepAuthoritySchema } from './qa-frame-sweep-policy';
import { FRAME_CONTINUITY_DRAW_POLICIES } from '@/lib/personal-wizard/frame-continuity-draw-policy';
import { REVIEW_CALIBRATION } from '@/lib/personal-wizard/review-calibration-policy';
import { PAGE_EVIDENCE_RECOVERY } from '@/lib/personal-wizard/page-evidence-recovery-policy';
import { REVIEW_ERROR_RECOVERY } from '@/lib/personal-wizard/review-error-recovery-policy';
import { SINGLE_INSTANCE_REVIEW } from '@/lib/personal-wizard/single-instance-policy';
import { QA_FRAME_REPAIR_COMPLETE, qaFrameRepairAllowsStep, qaFrameRepairAuthoritySchema, qaFrameRepairTargetSteps } from './qa-frame-repair-policy';

import { BOOK_RECORD_CONTINUE_V1 } from '@/lib/personal-wizard/book-continue-policy';

export const ENGINE_SITE_PROTOCOL = 'engine-site/v1' as const;
export const STORYBOARD_APPEARANCE_SOURCE = 'storyboard-appearance-source/v1' as const;
export const ENGINE_STORYBOARD_HELD = 'engine_storyboard_held' as const;
/** A saved story reading holds the text: replaying the same receipts reaches the same decision. */
export const ENGINE_STORY_READING_HELD = 'engine_story_reading_held' as const;
/** A saved story reading answer cannot be admitted (binding, schema or evidence after its one citation correction). */
export const ENGINE_STORY_READING_INVALID = 'engine_story_reading_invalid' as const;
/** A deterministic refusal while preparing or admitting the scoped content repair. */
export const ENGINE_STORY_CONTENT_REPAIR_REFUSED = 'engine_story_content_repair_refused' as const;
export const ENGINE_STORY_COMPARISON_RETRY_HELD = 'engine_story_comparison_retry_held' as const;
export const ENGINE_SAVED_PAGE_HELD = 'engine_illustration_page_held' as const;
/**
 * The shared storyboard driver or compiler refused the order's saved planner answer or the engine's planned review input before any
 * review call (failure-policy recognizes it; the stop diagnosis keeps the exact refusal). Replaying the receipts reaches it again.
 */
export const ENGINE_STORYBOARD_PREPARATION_REFUSED = 'engine_storyboard_preparation_refused' as const;
/** The story writer refused the order's saved author or editor answer (its schema, hard checks or compile); a replay refuses again. */
export const ENGINE_STORY_PREPARATION_REFUSED = 'engine_story_preparation_refused' as const;
/**
 * A storyboard stage's complete provider request, built from the order's saved results before any reservation, is over one of its effective
 * size fences (the provider body, the repair wire or the route's input ceiling; the cause names which). The same receipts build the same
 * request on every replay, so it is a hold of that stage, never an infrastructure retry (story-preparation engineStoryboardRequest).
 */
export const ENGINE_STORYBOARD_PACKET_LIMIT = 'engine_storyboard_packet_limit' as const;
/**
 * Quality decisions made from saved provider results. They go to the operator on their first occurrence, never through the
 * infrastructure retry counter, and an operator resume cannot replay them. The value is the operator case domain.
 */
const ENGINE_QUALITY_HOLDS: Readonly<Record<string, 'storyboard' | 'story' | 'illustration'>> = Object.freeze({
  [ENGINE_STORYBOARD_HELD]: 'storyboard', [ENGINE_STORY_READING_HELD]: 'story', [ENGINE_STORY_READING_INVALID]: 'story',
  [ENGINE_STORYBOARD_PREPARATION_REFUSED]: 'storyboard', [ENGINE_STORY_PREPARATION_REFUSED]: 'story',
  [ENGINE_STORY_CONTENT_REPAIR_REFUSED]: 'story', [ENGINE_STORY_COMPARISON_RETRY_HELD]: 'story',
  [ENGINE_STORYBOARD_PACKET_LIMIT]: 'storyboard',
  [ENGINE_SAVED_PAGE_HELD]: 'illustration',
  [QA_FRAME_SWEEP_COMPLETE]: 'illustration',
  [QA_FRAME_REPAIR_COMPLETE]: 'illustration',
});
export function engineQualityHoldDomain(code: string | null | undefined) {
  return code && Object.prototype.hasOwnProperty.call(ENGINE_QUALITY_HOLDS, code) ? ENGINE_QUALITY_HOLDS[code] : undefined;
}
export const ENGINE_SITE_FRAMES = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8]);
export const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const identifierSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/);
export const utcSchema = z.string().datetime({ precision: 3 });
export const microUsdSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
/** MEDIUM is a future typed value; the launch policy below never selects it. */
export const engineImageQualitySchema = z.enum(['low', 'medium']);

/** Server-owned policy, NOT a browser order payload or spend permission by itself. No default cap. */
export const engineOrderAuthoritySchema = z.object({
  version: z.literal(ENGINE_SITE_PROTOCOL),
  orderId: identifierSchema,
  requestSha256: digestSchema,
  optionsSha256: digestSchema,
  offer: z.object({ id: identifierSchema, revisionSha256: digestSchema }).strict(),
  engine: z.literal('native-cde-book/v1'),
  /** New explicitly bound local-test wires only; absent preserves historical authorities and receipts. */
  responseSchemaPolicy: z.literal(ENGINE_RESPONSE_SCHEMA_POLICY).optional(),
  /** Explicit mechanical accepted-world child binding; absent retains historical producer/wire semantics. */
  storyboardBindingPolicy: z.literal(ENGINE_STORYBOARD_BINDING).optional(),
  locationSheetPolicy: locationSheetPolicySchema.optional(),
  imageModelPolicy: engineImageModelPolicySchema.optional(),
  storyboardAttemptExtension: localAttemptExtensionPolicySchema.optional(),
  /** Prospective source-supported temporal interpretation. No old grant is upgraded or spend allowance added. */
  storyboardConcurrencyPolicy:z.literal(SOURCE_CONCURRENCY_VERSION).optional(),
  /** Opt-in local-test lifecycle only. Absent keeps all historical authority/wire bytes. */
  responsesQueuePolicy:z.literal('bounded-responses-queue/v1').optional(),
  /** Hosted customer bundle of the current proven policies; requires every member below. Absent: historical recipe. */
  currentEngine: z.enum(ENGINE_CURRENT_VERSIONS).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation. */
  hostedResponsesWaitPolicy: z.literal(ENGINE_HOSTED_RESPONSES_WAIT_POLICY).optional(),
  hostedLocationsRepairPolicy: z.literal(ENGINE_HOSTED_LOCATIONS_REPAIR).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation. Absent: the historical locations-sheet prompt and correction. */
  locationsSheetDirectionPolicy: locationsSheetDirectionPolicySchema.optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation. Absent: one props/supporting-cast sheet attempt. */
  hostedSheetRepairPolicy: z.literal(ENGINE_HOSTED_SHEET_REPAIR).optional(),
  materialFunctionPolicy: z.literal(ENTITY_MATERIAL_FUNCTION_V2).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation. Absent: the historical comparison wire and rule. */
  storyComparisonPolicy: z.literal(STORY_COMPARISON_IMPACT_V1).optional(),
  /** Prospective QA orders reserve one editor and fresh evidence under the same order meter. */
  storyContentRepairPolicy: storyContentRepairPolicySchema.optional(),
  storyContinuation: storyContinuationAuthoritySchema.optional(),
  coverContinuation: coverContinuationAuthoritySchema.optional(),
  appearanceContinuation: appearanceContinuationAuthoritySchema.optional(),
  /** QA same-order successor after a deterministic stop between the settled story editor and the readings (story-review-continuation). */
  storyReviewContinuation: storyReviewContinuationAuthoritySchema.optional(),
  /** QA same-order successor after a deterministic storyboard-preparation stop that followed a fully settled story (storyboard-continuation). */
  storyboardContinuation: storyboardContinuationAuthoritySchema.optional(),
  /** QA same-order successor after the first planner answer settled and its repair request was refused by a size fence (storyboard-repair-continuation). */
  storyboardRepairContinuation: storyboardRepairContinuationAuthoritySchema.optional(),
  /** Opt-in (current engine): storyboard repair requests are measured by the provider text fence and the slot reserve (storyboard-repair-capacity/v1). */
  storyboardRepairCapacityPolicy: z.literal(STORYBOARD_REPAIR_CAPACITY).optional(),
  /** Opt-in (hosted customer current engine): one capacity for every storyboard-stage request, on the compact transmitted payload (storyboard-span-capacity/v1). */
  storyboardSpanCapacityPolicy: z.literal(STORYBOARD_SPAN_CAPACITY).optional(),
  /** Opt-in (hosted customer current engine): compile-only material evidence sentence ranges (material-evidence-span-range/v1). */
  materialEvidenceSpanPolicy: z.literal(MATERIAL_EVIDENCE_SPAN_RANGE).optional(),
  boundPopulationDistinctionPolicy: z.literal(BOUND_POPULATION_DISTINCTION_RECOVERY).optional(),
  /** Append-only QA same-order successors after the fixed continuations above, one entry per generation (same-order-continuation). */
  sameOrderContinuations: z.array(sameOrderContinuationBindingSchema).min(1).optional(),
  landmarkReviewContinuation: landmarkReviewContinuationAuthoritySchema.optional(),
  landmarkReviewCatalogue: z.literal(LANDMARK_REVIEW_CATALOGUE).optional(),
  frameReviewMateriality: z.literal(FRAME_REVIEW_MATERIALITY).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation, on saved-page recovery only. Absent: the historical page draw. */
  frameContinuityDrawPolicy: z.enum(FRAME_CONTINUITY_DRAW_POLICIES).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation, on saved-page recovery only. Absent: the historical review. */
  reviewCalibrationPolicy: z.literal(REVIEW_CALIBRATION).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation, on saved-page recovery only. Absent: the historical re-ask. */
  reviewErrorRecoveryPolicy: z.literal(REVIEW_ERROR_RECOVERY).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation, on saved-page recovery only. Absent: the historical page draw and review. */
  singleInstanceReviewPolicy: z.literal(SINGLE_INSTANCE_REVIEW).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation, on page redraw only. Absent: a held page parks the order. */
  pageDeliveryPolicy: z.literal(PAGE_DELIVERY_LADDER).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation, on the delivery ladder only. Absent: doubt can buy a redraw. */
  pageEvidenceRecoveryPolicy: z.literal(PAGE_EVIDENCE_RECOVERY).optional(),
  frameReviewContinuation: frameReviewContinuationAuthoritySchema.optional(),
  qaFrameSweep: qaFrameSweepAuthoritySchema.optional(),
  qaFrameRepair: qaFrameRepairAuthoritySchema.optional(),
  storyComparisonOutputRetryPolicy: z.literal(STORY_COMPARISON_OUTPUT_RETRY_POLICY).optional(),
  savedPageRecoveryPolicy: z.literal(SAVED_PAGE_RECOVERY).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation, on saved-page recovery only. Absent: such holds park. */
  pageRedrawRecoveryPolicy: z.literal(PAGE_REDRAW_RECOVERY).optional(),
  coverCameraRecoveryPolicy: z.literal(COVER_CAMERA_RECOVERY).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation. Absent: a failed narration page has no repeat. */
  narrationRetryPolicy: z.literal(NARRATION_RETRY_POLICY).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation. Absent: the historical flat planner requirement wire. */
  storyboardRequirementShapePolicy: z.literal(STORYBOARD_REQUIREMENT_SHAPE_V1).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation. Absent: a refused planner answer stops for the operator. */
  storyboardRefusalRepairPolicy: z.literal(STORYBOARD_REFUSAL_REPAIR_VERSION).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation. Absent: a restated end-of-page relation refuses the storyboard. */
  storyboardRefusalRecoveryPolicy: z.literal(STORYBOARD_REFUSAL_RECOVERY_V1).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation. Absent: any blocking storyboard finding holds the book (storyboard-localized-finding/v1). */
  storyboardLocalizedFindingPolicy: z.literal(STORYBOARD_LOCALIZED_FINDING_V1).optional(),
  /** Explicitly selected by the hosted QA spend policy at order creation. Absent: every quality hold stops the book (book-record-continue/v1). */
  bookContinuationPolicy: z.literal(BOOK_RECORD_CONTINUE_V1).optional(),
  /** Include a description-only child's order-bound appearance in the storyboard planner and reviewer. */
  storyboardAppearanceSource: z.literal(STORYBOARD_APPEARANCE_SOURCE).optional(),
  /** Opus author through Message Batches (polled across invocations). Only within the current customer bundle. */
  authorTransport: z.literal(ENGINE_AUTHOR_BATCH).optional(),
  sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  policySha256: digestSchema,
  purpose: z.enum(['customer', 'test']),
  imageQuality: engineImageQualitySchema,
  narrativePages: z.literal(8),
  entitlements: z.object({ narration: z.boolean(), pdf: z.boolean() }).strict(),
  budget: z.object({
    maximumMicroUsd: microUsdSchema.refine(value => value > 0),
    maximumCalls: z.number().int().min(1).max(1000),
    approvalReference: identifierSchema,
    approvedBy: identifierSchema,
    approvedAt: utcSchema,
    /** Stable logical slots from the server's versioned stage plan, including permitted corrections. */
    steps: z.array(z.object({
      id: identifierSchema,
      maximumMicroUsd: microUsdSchema.refine(value => value > 0),
    }).strict()).min(1).max(1000),
  }).strict(),
}).strict().superRefine((value, ctx) => {
  const current = value.currentEngine !== undefined;
  if (current && (value.purpose !== 'customer' || value.responseSchemaPolicy !== ENGINE_RESPONSE_SCHEMA_POLICY ||
      value.storyboardBindingPolicy !== ENGINE_STORYBOARD_BINDING || value.locationSheetPolicy !== LOCATION_SHEET_PROJECTION_V2 ||
      !value.imageModelPolicy || value.storyboardConcurrencyPolicy !== SOURCE_CONCURRENCY_VERSION || value.authorTransport !== ENGINE_AUTHOR_BATCH ||
      value.storyboardAttemptExtension !== undefined || value.responsesQueuePolicy !== undefined))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['currentEngine'], message: 'current_engine_bundle_incomplete' });
  if (value.authorTransport !== undefined && !current)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['authorTransport'], message: 'author_transport_current_engine_only' });
  if (value.materialFunctionPolicy !== undefined && !current)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['materialFunctionPolicy'], message: 'material_function_current_engine_only' });
  if (value.storyComparisonPolicy !== undefined && !current)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyComparisonPolicy'], message: 'story_comparison_current_engine_only' });
  if (value.storyContentRepairPolicy && (!current || value.storyComparisonPolicy !== STORY_COMPARISON_IMPACT_V1 ||
      value.budget.maximumCalls < value.budget.steps.length || (value.storyContinuation ? STORY_CONTINUATION_STEPS : ENGINE_STORY_REPAIR_SLOTS).some(step =>
        !(value.appearanceContinuation && APPEARANCE_CLOSED_SLOTS.includes(step.id)) &&
        !value.budget.steps.some(slot => slot.id === step.id && slot.maximumMicroUsd === step.maximumMicroUsd))))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyContentRepairPolicy'], message: 'story_content_repair_bundle_incomplete' });
  if (value.storyContinuation && (!current || value.storyContentRepairPolicy !== STORY_CONTENT_REPAIR_RANGE_POLICY ||
      value.storyComparisonOutputRetryPolicy !== undefined || value.budget.maximumCalls !== 121 || value.budget.maximumMicroUsd !== 12_000_000 ||
      value.storyContinuation.scope.firstPage >= value.storyContinuation.scope.lastPage || value.storyContinuation.scope.lastPage > value.narrativePages ||
      HISTORICAL_STORY_STEPS.some(step => !value.budget.steps.some(slot => slot.id === step)) ||
      value.budget.steps.some(slot => slot.id.startsWith('story_') && !HISTORICAL_STORY_STEPS.includes(slot.id) &&
        !STORY_CONTINUATION_STEPS.some(step => step.id === slot.id))))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyContinuation'], message: 'story_continuation_bundle_incomplete' });
  if (!value.storyContinuation && value.budget.steps.some(slot => STORY_CONTINUATION_STEPS.some(step => step.id === slot.id)))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyContinuation'], message: 'story_continuation_slots_unbound' });
  const comparisonRetrySlot = value.budget.steps.find(slot => slot.id === STORY_COMPARISON_RETRY_SLOT.id);
  if (value.storyComparisonOutputRetryPolicy
    ? !current || value.storyComparisonPolicy !== STORY_COMPARISON_IMPACT_V1 || value.budget.maximumCalls < value.budget.steps.length ||
      comparisonRetrySlot?.maximumMicroUsd !== STORY_COMPARISON_RETRY_SLOT.maximumMicroUsd
    : comparisonRetrySlot !== undefined)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyComparisonOutputRetryPolicy'], message: 'story_comparison_retry_bundle_incomplete' });
  if (value.savedPageRecoveryPolicy && !usesBoundPageRetry(value))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['savedPageRecoveryPolicy'], message: 'saved_page_recovery_requires_bound_pages' });
  if (value.landmarkReviewCatalogue && (!current || !value.savedPageRecoveryPolicy))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['landmarkReviewCatalogue'], message: 'landmark_review_catalogue_bundle_incomplete' });
  const catalogueSlots = value.budget.steps.filter(slot => /^catalogue_page_[1-8]_qa$/.test(slot.id));
  if (value.landmarkReviewContinuation) {
    const { pageNumber, historicalSteps } = value.landmarkReviewContinuation;
    const stem = `page_${pageNumber}_0`;
    const first = value.budget.steps.find(slot => slot.id === stem + '_qa');
    if (!value.landmarkReviewCatalogue || value.storyContinuation || value.coverContinuation ||
        value.budget.maximumCalls !== 121 || value.budget.maximumMicroUsd !== 12_000_000 || value.budget.steps.length !== 121 ||
        !first || catalogueSlots.length !== 1 || catalogueSlots[0].id !== landmarkReviewSuccessorStep(pageNumber) ||
        catalogueSlots[0].maximumMicroUsd !== first.maximumMicroUsd ||
        value.budget.steps.some(slot => slot.id === LANDMARK_REVIEW_RETIRED_STEP) ||
        historicalSteps.some(step => !value.budget.steps.some(slot => slot.id === step) || /^catalogue_page_/.test(step)) ||
        [stem, stem + '_qa', stem + '_qa2'].some(step => !historicalSteps.includes(step)))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['landmarkReviewContinuation'], message: 'landmark_review_continuation_bundle_incomplete' });
  } else if (catalogueSlots.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['landmarkReviewContinuation'], message: 'landmark_review_continuation_slots_unbound' });
  }
  if (value.frameReviewMateriality && (!current || !value.savedPageRecoveryPolicy))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['frameReviewMateriality'], message: 'frame_review_materiality_bundle_incomplete' });
  if (value.frameContinuityDrawPolicy && (!current || !value.savedPageRecoveryPolicy))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['frameContinuityDrawPolicy'], message: 'frame_continuity_draw_bundle_incomplete' });
  if (value.reviewCalibrationPolicy && (!current || !value.savedPageRecoveryPolicy))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reviewCalibrationPolicy'], message: 'review_calibration_bundle_incomplete' });
  if (value.reviewErrorRecoveryPolicy && (!current || !value.savedPageRecoveryPolicy))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reviewErrorRecoveryPolicy'], message: 'review_error_recovery_bundle_incomplete' });
  // single-instance-review/v1 adds no slot; the QA frame sweep and frame repair keep their historical page contexts.
  if (value.singleInstanceReviewPolicy && (!current || value.savedPageRecoveryPolicy !== SAVED_PAGE_RECOVERY || value.qaFrameSweep || value.qaFrameRepair))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['singleInstanceReviewPolicy'], message: 'single_instance_review_bundle_incomplete' });
  // The ladder's third drawing has its own reserved slots; the QA operator continuations keep their park-and-resume contract.
  if (value.pageDeliveryPolicy && (!current || value.savedPageRecoveryPolicy !== SAVED_PAGE_RECOVERY || !value.pageRedrawRecoveryPolicy ||
      value.coverContinuation || value.landmarkReviewContinuation || value.frameReviewContinuation || value.qaFrameSweep || value.qaFrameRepair ||
      [0, 1, 2, 3, 4, 5, 6, 7, 8].some(page => ['', '_qa', '_qa2', '_identity'].some(suffix => !value.budget.steps.some(slot => slot.id === `page_${page}_2${suffix}`))) ||
      value.budget.maximumCalls < value.budget.steps.length))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pageDeliveryPolicy'], message: 'page_delivery_bundle_incomplete' });
  // page-evidence-recovery/v1 changes only the ladder's recovery decisions: it adds no slot and needs the ladder's own bundle.
  if (value.pageEvidenceRecoveryPolicy && value.pageDeliveryPolicy !== PAGE_DELIVERY_LADDER)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pageEvidenceRecoveryPolicy'], message: 'page_evidence_recovery_bundle_incomplete' });
  const frameReviewSlots = value.budget.steps.filter(slot => isFrameReviewSuccessorStep(slot.id));
  if (value.frameReviewContinuation) {
    const { pageNumber, historicalSteps, originalPaymentSha256 } = value.frameReviewContinuation;
    const landmark = value.landmarkReviewContinuation;
    const edit = `page_${pageNumber}_1`, previousReview = value.budget.steps.find(slot => slot.id === edit + '_qa');
    if (!value.frameReviewMateriality || !landmark || landmark.pageNumber !== pageNumber ||
        originalPaymentSha256 !== landmark.originalPaymentSha256 || !previousReview || frameReviewSlots.length !== 1 ||
        frameReviewSlots[0].id !== frameReviewSuccessorStep(pageNumber) || frameReviewSlots[0].maximumMicroUsd !== previousReview.maximumMicroUsd ||
        value.budget.steps.some(slot => slot.id === FRAME_REVIEW_RETIRED_STEP) ||
        historicalSteps.some(step => isFrameReviewSuccessorStep(step) || !value.budget.steps.some(slot => slot.id === step)) ||
        [...landmark.historicalSteps, landmarkReviewSuccessorStep(pageNumber), edit, edit + '_qa', edit + '_identity']
          .some(step => !historicalSteps.includes(step)))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['frameReviewContinuation'], message: 'frame_review_continuation_bundle_incomplete' });
  } else if (frameReviewSlots.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['frameReviewContinuation'], message: 'frame_review_continuation_slots_unbound' });
  }
  if (value.qaFrameSweep) {
    const sweep = value.qaFrameSweep, parent = value.frameReviewContinuation;
    const historical = new Set(sweep.historicalSteps);
    const consumedPage = [0, 1].flatMap(a => ['', '_qa', '_identity'].map(suffix => `page_${sweep.pageNumber}_${a}${suffix}`));
    if (!parent || sweep.pageNumber <= parent.pageNumber || parent.originalPaymentSha256 !== sweep.originalPaymentSha256 ||
        sweep.activatedAt < parent.activatedAt || !value.entitlements.narration || !value.entitlements.pdf ||
        ![...parent.historicalSteps, frameReviewSuccessorStep(parent.pageNumber), ...consumedPage].every(id => historical.has(id)) ||
        sweep.historicalSteps.some(id => qaFrameSweepAllowsStep(sweep.pageNumber, id) ||
          !value.budget.steps.some(slot => slot.id === id)))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['qaFrameSweep'], message: 'qa_frame_sweep_bundle_incomplete' });
  }
  if (value.qaFrameRepair) {
    const repair = value.qaFrameRepair, sweep = value.qaFrameSweep;
    const historical = new Set(repair.historicalSteps), budget = new Set(value.budget.steps.map(slot => slot.id));
    if (!sweep || repair.activatedAt < sweep.activatedAt || repair.originalPaymentSha256 !== sweep.originalPaymentSha256 ||
        sweep.historicalSteps.some(step => !historical.has(step)) || repair.historicalSteps.some(step => !budget.has(step) || qaFrameRepairAllowsStep(repair, step)) ||
        repair.targets.flatMap(qaFrameRepairTargetSteps).some(step => !budget.has(step)))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['qaFrameRepair'], message: 'qa_frame_repair_bundle_incomplete' });
  }
  const narrationRetrySlot = value.budget.steps.find(slot => slot.id === NARRATION_RETRY_SLOT.id);
  if (value.narrationRetryPolicy
    ? !current || value.budget.maximumCalls < value.budget.steps.length || narrationRetrySlot?.maximumMicroUsd !== NARRATION_RETRY_SLOT.maximumMicroUsd
    : narrationRetrySlot !== undefined)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['narrationRetryPolicy'], message: 'narration_retry_bundle_incomplete' });
  if (value.pageRedrawRecoveryPolicy && value.savedPageRecoveryPolicy !== SAVED_PAGE_RECOVERY)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pageRedrawRecoveryPolicy'], message: 'page_redraw_requires_saved_page_recovery' });
  if (value.coverCameraRecoveryPolicy && value.savedPageRecoveryPolicy !== SAVED_PAGE_RECOVERY)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['coverCameraRecoveryPolicy'], message: 'cover_camera_requires_saved_page_recovery' });
  if (value.coverContinuation) {
    const steps = new Map(value.budget.steps.map(step => [step.id, step.maximumMicroUsd]));
    const history = new Set(value.coverContinuation.historicalSteps);
    if (!value.storyContinuation || !value.coverCameraRecoveryPolicy || value.budget.steps.length !== 121 ||
        value.budget.steps.some(slot => coverContinuationReplaces(slot.id)) ||
        [...history].some(step => !steps.has(step) || isCoverContinuationStep(step)) ||
        [...HISTORICAL_STORY_STEPS, ...COVER_CONTINUATION_PARENT_STEPS].some(step => !history.has(step)) ||
        COVER_CONTINUATION_STEPS.some(step => !steps.has(step) || steps.get(step) !== steps.get(step.replace('page_0_2', 'page_0_1'))))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['coverContinuation'], message: 'cover_continuation_bundle_incomplete' });
  }
  if (value.storyboardRequirementShapePolicy !== undefined && !current)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyboardRequirementShapePolicy'], message: 'requirement_shape_current_engine_only' });
  if (value.storyboardRefusalRepairPolicy !== undefined && !current)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyboardRefusalRepairPolicy'], message: 'refusal_repair_current_engine_only' });
  if (value.storyboardRefusalRecoveryPolicy !== undefined && !current)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyboardRefusalRecoveryPolicy'], message: 'refusal_recovery_current_engine_only' });
  // The page floor lives on the delivery ladder: continuation without it would still park pages and stop on a held sheet.
  if (value.bookContinuationPolicy !== undefined && (!current || !value.pageDeliveryPolicy))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['bookContinuationPolicy'], message: 'book_continuation_current_engine_only' });
  if (value.storyboardLocalizedFindingPolicy !== undefined && (!current || !value.storyboardBindingPolicy || !value.storyboardConcurrencyPolicy))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyboardLocalizedFindingPolicy'], message: 'localized_finding_current_engine_only' });
  if (value.storyboardAppearanceSource !== undefined && !current)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyboardAppearanceSource'], message: 'appearance_source_current_engine_only' });
  // The story-review successor keeps the parent's exact slots and composes with no other continuation.
  if (value.storyReviewContinuation && (!current || value.appearanceContinuation || value.storyContinuation || value.coverContinuation ||
      value.landmarkReviewContinuation || value.frameReviewContinuation || value.qaFrameSweep || value.qaFrameRepair ||
      value.storyReviewContinuation.historicalSteps.some(step => !value.budget.steps.some(slot => slot.id === step)) ||
      value.budget.maximumCalls < value.budget.steps.length))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyReviewContinuation'], message: 'story_review_continuation_bundle_incomplete' });
  // The storyboard successor keeps the parent's exact slots; it composes only with the parent's own story-review binding, whose carried
  // steps are a subset of its own (those keep their original authority).
  // The span capacity's scope. Its authoritative guards are the size and reserve checks of each actually assembled request; the whole-span
  // preflight (storyboardSpanPreflight) is diagnostic only and never a stop of its own.
  if (value.boundPopulationDistinctionPolicy !== undefined && (!current || !value.storyboardBindingPolicy || value.purpose !== 'customer'))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['boundPopulationDistinctionPolicy'], message: 'bound_population_distinction_scope' });
  if (value.materialEvidenceSpanPolicy !== undefined && (!current || value.purpose !== 'customer' || !value.materialFunctionPolicy))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['materialEvidenceSpanPolicy'], message: 'material_evidence_spans_scope' });
  if (value.storyboardSpanCapacityPolicy !== undefined && (!current || !value.responseSchemaPolicy || value.purpose !== 'customer'))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyboardSpanCapacityPolicy'], message: 'storyboard_span_capacity_scope' });
  // Same-order chain: generations 1..n in order, each owning steps of this order's budget that no other binding carries.
  if (value.sameOrderContinuations) {
    const chain = value.sameOrderContinuations, owned = chain.flatMap(b => b.ownedSteps);
    const fixed = new Set<string>([...(value.storyReviewContinuation?.historicalSteps ?? []), ...(value.storyboardContinuation?.historicalSteps ?? []),
      ...(value.storyboardRepairContinuation?.historicalSteps ?? [])]);
    if (!current || value.purpose !== 'customer' || chain.some((b, i) => b.generation !== i + 1) || new Set(owned).size !== owned.length ||
        owned.some(step => fixed.has(step) || !value.budget.steps.some(slot => slot.id === step)) || value.appearanceContinuation ||
        value.storyContinuation || value.coverContinuation || value.landmarkReviewContinuation || value.frameReviewContinuation ||
        value.qaFrameSweep || value.qaFrameRepair)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['sameOrderContinuations'], message: 'same_order_continuation_chain_invalid' });
  }
  if (value.storyboardRepairCapacityPolicy !== undefined && (!current || !value.responseSchemaPolicy || value.purpose !== 'customer'))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyboardRepairCapacityPolicy'], message: 'repair_capacity_current_engine_only' });
  // The storyboard-repair successor inherits its parent's storyboard binding (and a story-review binding that one kept), whose carried steps
  // are a subset of its own, and adds the measured repair capacity; it composes with no other continuation.
  if (value.storyboardRepairContinuation && (!current || !value.storyboardContinuation || value.storyboardRepairCapacityPolicy !== STORYBOARD_REPAIR_CAPACITY ||
      value.storyboardContinuation.historicalSteps.some(step => !(value.storyboardRepairContinuation!.historicalSteps as readonly string[]).includes(step)) ||
      value.storyboardRepairContinuation.historicalSteps.some(step => !value.budget.steps.some(slot => slot.id === step))))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyboardRepairContinuation'], message: 'storyboard_repair_continuation_bundle_incomplete' });
  if (value.storyboardContinuation && (!current || value.appearanceContinuation || value.storyContinuation || value.coverContinuation ||
      value.landmarkReviewContinuation || value.frameReviewContinuation || value.qaFrameSweep || value.qaFrameRepair ||
      value.storyboardContinuation.historicalSteps.some(step => !value.budget.steps.some(slot => slot.id === step)) ||
      value.storyReviewContinuation?.historicalSteps.some(step => !(value.storyboardContinuation!.historicalSteps as readonly string[]).includes(step)) ||
      value.budget.maximumCalls < value.budget.steps.length))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyboardContinuation'], message: 'storyboard_continuation_bundle_incomplete' });
  if (value.appearanceContinuation) {
    const slots = new Map(value.budget.steps.map(slot => [slot.id, slot.maximumMicroUsd]));
    if (!current || !value.storyboardAppearanceSource || value.storyContinuation || value.coverContinuation ||
        value.budget.maximumCalls !== 121 || value.budget.maximumMicroUsd !== 12_000_000 || value.budget.steps.length !== 121 ||
        APPEARANCE_CLOSED_SLOTS.some(step => slots.has(step)) || APPEARANCE_PARENT_STEPS.some(step => !slots.has(step)) ||
        Object.entries(APPEARANCE_REPLACEMENTS).some(([base, next]) => !slots.has(next) || slots.get(base) !== slots.get(next)))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['appearanceContinuation'], message: 'appearance_continuation_bundle_incomplete' });
  } else if (value.budget.steps.some(slot => APPEARANCE_NEW_STEPS.includes(slot.id))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['appearanceContinuation'], message: 'appearance_continuation_slots_unbound' });
  }
  if (value.hostedResponsesWaitPolicy !== undefined && !current)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['hostedResponsesWaitPolicy'], message: 'hosted_wait_current_engine_only' });
  if (value.hostedLocationsRepairPolicy && (!current || !usesCorrectedLocationSpatialDirection(value) ||
      HOSTED_LOCATIONS_REPAIR_STEPS.some(step => !value.budget.steps.some(slot =>
        slot.id === step.id && slot.maximumMicroUsd === step.maximumMicroUsd))))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['hostedLocationsRepairPolicy'], message: 'hosted_locations_repair_bundle_incomplete' });
  // Ownership shapes the hosted locations sheet and its one focused edit; it never applies without that bundle.
  if (value.locationsSheetDirectionPolicy && !value.hostedLocationsRepairPolicy)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['locationsSheetDirectionPolicy'], message: 'locations_sheet_direction_requires_hosted_locations_repair' });
  const locationsOpening = value.budget.steps.find(step => step.id === LOCATION_STATE_PLAN_STEP.id);
  if (value.locationsSheetDirectionPolicy === LOCATIONS_SHEET_DIRECTION_V3
    ? locationsOpening?.maximumMicroUsd !== LOCATION_STATE_PLAN_STEP.maximumMicroUsd || value.budget.steps.length > value.budget.maximumCalls
    : locationsOpening !== undefined)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['locationsSheetDirectionPolicy'], message: 'locations_opening_state_allowance' });
  if (value.hostedSheetRepairPolicy && (!current || value.budget.maximumCalls < value.budget.steps.length ||
      HOSTED_ENTITIES_REPAIR_STEPS.some(step => !value.budget.steps.some(slot =>
        slot.id === step.id && slot.maximumMicroUsd === step.maximumMicroUsd))))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['hostedSheetRepairPolicy'], message: 'hosted_sheet_repair_bundle_incomplete' });
  if(value.responsesQueuePolicy!==undefined&&(value.purpose!=='test'||value.responseSchemaPolicy===undefined))ctx.addIssue({code:z.ZodIssueCode.custom,path:['responsesQueuePolicy'],message:'queue_policy_current_test_only'});
  if(value.storyboardConcurrencyPolicy!==undefined&&((value.purpose!=='test'&&!current)||value.responseSchemaPolicy===undefined))ctx.addIssue({code:z.ZodIssueCode.custom,path:['storyboardConcurrencyPolicy'],message:'concurrency_policy_current_test_only'});
  if(value.storyboardAttemptExtension && (value.purpose!=='test'||!value.imageModelPolicy||!value.responseSchemaPolicy||!value.storyboardBindingPolicy||!value.locationSheetPolicy)) {
    ctx.addIssue({code:z.ZodIssueCode.custom,path:['storyboardAttemptExtension'],message:'attempt_extension_current_test_only'});
  }
  if(value.storyboardAttemptExtension?.maxAttempts===5&&value.storyboardConcurrencyPolicy===undefined)ctx.addIssue({code:z.ZodIssueCode.custom,path:['storyboardAttemptExtension'],message:'concurrency_extension_policy_required'});
  if (value.imageModelPolicy !== undefined && value.purpose !== 'test' && !current) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['imageModelPolicy'], message: 'image_model_policy_test_only' });
  }
  if (value.responseSchemaPolicy !== undefined && value.purpose !== 'test' && !current) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['responseSchemaPolicy'], message: 'schema_policy_test_only' });
  }
  if(value.storyboardBindingPolicy!==undefined&&value.purpose!=='test'&&!current){
    ctx.addIssue({code:z.ZodIssueCode.custom,path:['storyboardBindingPolicy'],message:'storyboard_binding_test_only'});
  }
  if(value.locationSheetPolicy!==undefined&&value.purpose!=='test'&&!current){
    ctx.addIssue({code:z.ZodIssueCode.custom,path:['locationSheetPolicy'],message:'location_sheet_policy_test_only'});
  }
  if (value.imageQuality !== ENGINE_SITE_LAUNCH_OFFER.imageQuality) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['imageQuality'], message: 'launch_quality_mismatch' });
  }
  if (new Set(value.budget.steps.map(step => step.id)).size !== value.budget.steps.length ||
      value.budget.steps.some(step => step.maximumMicroUsd > value.budget.maximumMicroUsd)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['budget', 'steps'], message: 'invalid_step_allowance' });
  }
});
export type EngineOrderAuthority = z.infer<typeof engineOrderAuthoritySchema>;

const pageSchema = z.object({
  pageNumber: z.number().int().min(0).max(8),
  textSha256: digestSchema,
  imageSha256: digestSchema,
  audioSha256: digestSchema.nullable(),
}).strict();

/** Hashes of the actual ordered, final reader assets. No URLs, names, secrets or approval flags. */
export const engineBookManifestSchema = z.object({
  version: z.literal('engine-site-book/v1'),
  orderId: identifierSchema,
  authoritySha256: digestSchema,
  sourceSha256: digestSchema,
  storyboardSha256: digestSchema,
  imageQuality: engineImageQualitySchema,
  pages: z.array(pageSchema).length(9),
  pdfSha256: digestSchema.nullable(),
}).strict().superRefine((value, ctx) => {
  if (value.pages.some((page, index) => page.pageNumber !== index)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['pages'], message: 'ordered_frame_coverage' });
  }
});
export type EngineBookManifest = z.infer<typeof engineBookManifestSchema>;

export class EngineSiteError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'EngineSiteError'; }
}
export function engineSiteFail(code: string): never { throw new EngineSiteError(code); }
export const authorityDigest = (authority: EngineOrderAuthority) => canonicalHash(engineOrderAuthoritySchema.parse(authority));

/** Recheck on load. A paid offer may not lose its narration/PDF or borrow another order's assets. */
export function boundBookManifest(authority: EngineOrderAuthority, input: unknown): EngineBookManifest {
  const admitted = engineOrderAuthoritySchema.parse(authority);
  const book = engineBookManifestSchema.parse(input);
  if (book.orderId !== admitted.orderId || book.authoritySha256 !== authorityDigest(admitted) ||
      book.imageQuality !== admitted.imageQuality) engineSiteFail('book_authority_mismatch');
  if (admitted.entitlements.narration && book.pages.some(page => page.audioSha256 === null)) {
    engineSiteFail('book_narration_incomplete');
  }
  if (admitted.entitlements.pdf && book.pdfSha256 === null) engineSiteFail('book_pdf_incomplete');
  return book;
}
export const bookDigest = (manifest: EngineBookManifest) => canonicalHash(engineBookManifestSchema.parse(manifest));
