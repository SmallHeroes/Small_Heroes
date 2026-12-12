import 'server-only';
import { COVER_CAMERA_RECOVERY, LANDMARK_REVIEW_CATALOGUE, PAGE_DELIVERY_LADDER, PAGE_REDRAW_RECOVERY, SAVED_PAGE_RECOVERY } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { z } from 'zod';
import { canonicalHash } from '@/lib/canonical-json';
import { renderMaximum, IDENTITY_MAXIMUM_MICRO_USD } from '@/scripts/personal-simple-book-reviewed-audition';
import { SOL_PIXEL_REVIEW_SLOT_MICRO_USD } from '@/scripts/personal-simple-book-illustrator';
import { PREPARATION_SLOTS, PREPARATION_STEPS } from '@/lib/personal-wizard/source-preparation-policy';
import { simpleStoryOutputTokens } from '@/lib/personal-wizard/simple-story-engine';
import { SOL_WRITING } from '@/lib/personal-wizard/sol-writing-route';
import { NATIVE_BOOK_FRAMES, NATIVE_BOOK_PAGE_ATTEMPTS } from '@/lib/personal-wizard/native-page-proof';
import { digestSchema, identifierSchema, microUsdSchema, utcSchema, engineSiteFail, STORYBOARD_APPEARANCE_SOURCE, type EngineOrderAuthority } from './contract';
import {LOCAL_INITIAL_REPAIR_RESERVE_MICRO_USD} from './local-trial-recovery-policy';
import { engineQaRequired, engineQaScope } from './qa-order-policy';
import { ENGINE_CURRENT_VERSIONS, ENGINE_AUTHOR_BATCH, ENGINE_HOSTED_RESPONSES_WAIT_POLICY, CUSTOMER_STORYBOARD_REPAIR_STEPS, usesBoundPageRetry, usesCorrectedLocationSpatialDirection, usesTypedCustomerCorrections, type EngineCurrentVersion } from './current-engine-policy';
import { engineImageModelPolicySchema } from './image-model-policy';
import { ENGINE_HOSTED_LOCATIONS_REPAIR, HOSTED_LOCATIONS_REPAIR_STEPS, LOCATIONS_SHEET_DIRECTION_V3, LOCATION_STATE_PLAN_STEP,
  locationsSheetDirectionPolicySchema } from './hosted-locations-policy';
import { ENGINE_HOSTED_SHEET_REPAIR, HOSTED_ENTITIES_REPAIR_STEPS } from './hosted-entities-policy';
import { NARRATION_RETRY_POLICY, NARRATION_RETRY_SLOT } from './narration-retry-policy';
import { ENGINE_RESPONSE_SCHEMA_POLICY } from './response-schema';
import { ENGINE_STORYBOARD_BINDING, ENGINE_BOUND_REVIEW_STEP, ENGINE_BOUND_REPAIR_STEP, ENGINE_BOUND_REPAIR_REVIEW_STEP } from './storyboard-binding-policy';
import { LOCATION_SHEET_PROJECTION_V2 } from '@/lib/personal-wizard/location-sheet-projection';
import { ENTITY_MATERIAL_FUNCTION_V2, STORYBOARD_LOCALIZED_FINDING_V1, STORYBOARD_REFUSAL_RECOVERY_V1, STORYBOARD_REQUIREMENT_SHAPE_V1 } from '@/lib/personal-wizard/engine-continuity-contracts';
import { STORY_COMPARISON_IMPACT_V1 } from '@/lib/personal-wizard/story-comparison-impact';
import { BOOK_RECORD_CONTINUE_V1 } from '@/lib/personal-wizard/book-continue-policy';
import { storyContentRepairPolicySchema, type StoryContentRepairPolicy } from '@/lib/personal-wizard/story-content-repair-policy';
import { ENGINE_STORY_REPAIR_SLOTS } from './story-content-repair-policy';
import { STORY_COMPARISON_OUTPUT_RETRY_POLICY, STORY_COMPARISON_RETRY_SLOT } from './story-comparison-retry-policy';
import { STORYBOARD_REFUSAL_REPAIR_VERSION } from '@/lib/personal-wizard/storyboard-repair';
import { SOURCE_CONCURRENCY_VERSION as ENGINE_SOURCE_CONCURRENCY_POLICY } from '@/lib/personal-wizard/storyboard-source-concurrency';
import { FRAME_REVIEW_MATERIALITY } from './frame-review-materiality';
import { FRAME_CONTINUITY_DRAW_POLICIES } from '@/lib/personal-wizard/frame-continuity-draw-policy';
import { REVIEW_CALIBRATION } from '@/lib/personal-wizard/review-calibration-policy';
import { PAGE_EVIDENCE_RECOVERY } from '@/lib/personal-wizard/page-evidence-recovery-policy';
import { STORYBOARD_REPAIR_CAPACITY, STORYBOARD_SPAN_CAPACITY } from './local-trial-recovery-policy';
import { MATERIAL_EVIDENCE_SPAN_RANGE } from '@/lib/personal-wizard/storyboard-material-function';
import { BOUND_POPULATION_DISTINCTION_RECOVERY } from '@/lib/personal-wizard/storyboard-instance-distinction';
import { REVIEW_ERROR_RECOVERY } from '@/lib/personal-wizard/review-error-recovery-policy';
import { SINGLE_INSTANCE_REVIEW } from '@/lib/personal-wizard/single-instance-policy';

export const ENGINE_RECIPE_VERSION = 'engine-site-native-production/v1';
export const ENGINE_QA_QUEUE_DISPATCH = 'vercel-qa-queue/v1' as const;
export const engineSpendPolicySchema = z.object({
  version: z.literal('engine-site-spend-policy/v1'), sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  maximumMicroUsd: microUsdSchema.refine(n => n > 0), maximumCalls: z.number().int().min(1).max(1000),
  approvalReference: identifierSchema, approvedBy: identifierSchema, approvedAt: utcSchema,
  /** A distinct explicit spend activation, never implied by the checkout flag or a proposed cap. */
  paidProviderActivation: z.literal('owner_approved_live_personal_orders'),
  qaWorkerDispatch: z.literal(ENGINE_QA_QUEUE_DISPATCH).optional(),
  /** Optional: run new orders on the current engine bundle with this exact image model. Absent: historical recipe. */
  engineProfile: z.object({
    version: z.enum(ENGINE_CURRENT_VERSIONS), imageModelPolicy: engineImageModelPolicySchema,
    hostedResponsesWaitPolicy: z.literal(ENGINE_HOSTED_RESPONSES_WAIT_POLICY).optional(),
    hostedLocationsRepairPolicy: z.literal(ENGINE_HOSTED_LOCATIONS_REPAIR).optional(),
    locationsSheetDirectionPolicy: locationsSheetDirectionPolicySchema.optional(),
    hostedSheetRepairPolicy: z.literal(ENGINE_HOSTED_SHEET_REPAIR).optional(),
    materialFunctionPolicy: z.literal(ENTITY_MATERIAL_FUNCTION_V2).optional(),
    storyComparisonPolicy: z.literal(STORY_COMPARISON_IMPACT_V1).optional(),
    storyContentRepairPolicy: storyContentRepairPolicySchema.optional(),
    storyComparisonOutputRetryPolicy: z.literal(STORY_COMPARISON_OUTPUT_RETRY_POLICY).optional(),
    savedPageRecoveryPolicy: z.literal(SAVED_PAGE_RECOVERY).optional(),
    pageRedrawRecoveryPolicy: z.literal(PAGE_REDRAW_RECOVERY).optional(),
    coverCameraRecoveryPolicy: z.literal(COVER_CAMERA_RECOVERY).optional(),
    narrationRetryPolicy: z.literal(NARRATION_RETRY_POLICY).optional(),
    storyboardRequirementShapePolicy: z.literal(STORYBOARD_REQUIREMENT_SHAPE_V1).optional(),
    storyboardRefusalRepairPolicy: z.literal(STORYBOARD_REFUSAL_REPAIR_VERSION).optional(),
    storyboardRefusalRecoveryPolicy: z.literal(STORYBOARD_REFUSAL_RECOVERY_V1).optional(),
    storyboardLocalizedFindingPolicy: z.literal(STORYBOARD_LOCALIZED_FINDING_V1).optional(),
    bookContinuationPolicy: z.literal(BOOK_RECORD_CONTINUE_V1).optional(),
    storyboardAppearanceSource: z.literal(STORYBOARD_APPEARANCE_SOURCE).optional(),
    landmarkReviewCatalogue: z.literal(LANDMARK_REVIEW_CATALOGUE).optional(),
    frameReviewMateriality: z.literal(FRAME_REVIEW_MATERIALITY).optional(),
    frameContinuityDrawPolicy: z.enum(FRAME_CONTINUITY_DRAW_POLICIES).optional(),
    reviewCalibrationPolicy: z.literal(REVIEW_CALIBRATION).optional(),
    reviewErrorRecoveryPolicy: z.literal(REVIEW_ERROR_RECOVERY).optional(),
    singleInstanceReviewPolicy: z.literal(SINGLE_INSTANCE_REVIEW).optional(),
    pageDeliveryPolicy: z.literal(PAGE_DELIVERY_LADDER).optional(),
    pageEvidenceRecoveryPolicy: z.literal(PAGE_EVIDENCE_RECOVERY).optional(),
    storyboardRepairCapacityPolicy: z.literal(STORYBOARD_REPAIR_CAPACITY).optional(),
    storyboardSpanCapacityPolicy: z.literal(STORYBOARD_SPAN_CAPACITY).optional(),
    materialEvidenceSpanPolicy: z.literal(MATERIAL_EVIDENCE_SPAN_RANGE).optional(),
    boundPopulationDistinctionPolicy: z.literal(BOUND_POPULATION_DISTINCTION_RECOVERY).optional(),
  }).strict().optional(),
}).strict();
export type EngineSpendPolicy = z.infer<typeof engineSpendPolicySchema>;
/** Exact authority fields a policy's profile adds to every new order (the profile names its own bundle version). */
export function engineProfileAuthority(policy: EngineSpendPolicy) {
  if (!policy.engineProfile) return {};
  const { hostedResponsesWaitPolicy, hostedLocationsRepairPolicy, locationsSheetDirectionPolicy, hostedSheetRepairPolicy, materialFunctionPolicy, storyComparisonPolicy, storyContentRepairPolicy,
    storyComparisonOutputRetryPolicy, savedPageRecoveryPolicy, pageRedrawRecoveryPolicy, narrationRetryPolicy,
    storyboardRequirementShapePolicy, storyboardRefusalRepairPolicy, storyboardRefusalRecoveryPolicy, storyboardLocalizedFindingPolicy, bookContinuationPolicy, storyboardAppearanceSource, coverCameraRecoveryPolicy,
    landmarkReviewCatalogue, frameReviewMateriality, frameContinuityDrawPolicy, reviewCalibrationPolicy, reviewErrorRecoveryPolicy, singleInstanceReviewPolicy,
    pageDeliveryPolicy, pageEvidenceRecoveryPolicy, storyboardRepairCapacityPolicy, storyboardSpanCapacityPolicy, materialEvidenceSpanPolicy,
    boundPopulationDistinctionPolicy } = policy.engineProfile;
  return { currentEngine: policy.engineProfile.version, authorTransport: ENGINE_AUTHOR_BATCH,
    responseSchemaPolicy: ENGINE_RESPONSE_SCHEMA_POLICY, storyboardBindingPolicy: ENGINE_STORYBOARD_BINDING,
    locationSheetPolicy: LOCATION_SHEET_PROJECTION_V2, storyboardConcurrencyPolicy: ENGINE_SOURCE_CONCURRENCY_POLICY,
    imageModelPolicy: { ...policy.engineProfile.imageModelPolicy },
    ...(hostedResponsesWaitPolicy ? { hostedResponsesWaitPolicy } : {}),
    ...(hostedLocationsRepairPolicy ? { hostedLocationsRepairPolicy } : {}),
    ...(locationsSheetDirectionPolicy ? { locationsSheetDirectionPolicy } : {}),
    ...(hostedSheetRepairPolicy ? { hostedSheetRepairPolicy } : {}),
    ...(materialFunctionPolicy ? { materialFunctionPolicy } : {}),
    ...(storyComparisonPolicy ? { storyComparisonPolicy } : {}),
    ...(storyContentRepairPolicy ? { storyContentRepairPolicy } : {}),
    ...(storyComparisonOutputRetryPolicy ? { storyComparisonOutputRetryPolicy } : {}),
    ...(savedPageRecoveryPolicy ? { savedPageRecoveryPolicy } : {}),
    ...(pageRedrawRecoveryPolicy ? { pageRedrawRecoveryPolicy } : {}),
    ...(coverCameraRecoveryPolicy ? { coverCameraRecoveryPolicy } : {}),
    ...(narrationRetryPolicy ? { narrationRetryPolicy } : {}),
    ...(storyboardRequirementShapePolicy ? { storyboardRequirementShapePolicy } : {}),
    ...(storyboardRefusalRepairPolicy ? { storyboardRefusalRepairPolicy } : {}),
    ...(storyboardRefusalRecoveryPolicy ? { storyboardRefusalRecoveryPolicy } : {}),
    ...(storyboardLocalizedFindingPolicy ? { storyboardLocalizedFindingPolicy } : {}),
    ...(bookContinuationPolicy ? { bookContinuationPolicy } : {}),
    ...(storyboardAppearanceSource ? { storyboardAppearanceSource } : {}),
    ...(landmarkReviewCatalogue ? { landmarkReviewCatalogue } : {}),
    ...(frameReviewMateriality ? { frameReviewMateriality } : {}),
    ...(frameContinuityDrawPolicy ? { frameContinuityDrawPolicy } : {}),
    ...(reviewCalibrationPolicy ? { reviewCalibrationPolicy } : {}),
    ...(reviewErrorRecoveryPolicy ? { reviewErrorRecoveryPolicy } : {}),
    ...(singleInstanceReviewPolicy ? { singleInstanceReviewPolicy } : {}),
    ...(pageDeliveryPolicy ? { pageDeliveryPolicy } : {}),
    ...(pageEvidenceRecoveryPolicy ? { pageEvidenceRecoveryPolicy } : {}),
    ...(storyboardRepairCapacityPolicy ? { storyboardRepairCapacityPolicy } : {}),
    ...(storyboardSpanCapacityPolicy ? { storyboardSpanCapacityPolicy } : {}),
    ...(materialEvidenceSpanPolicy ? { materialEvidenceSpanPolicy } : {}),
    ...(boundPopulationDistinctionPolicy ? { boundPopulationDistinctionPolicy } : {}) } as const;
}
/** `currentEngine`: the bundle's slots (`true` is v1). The typed correction bundles replace the legacy prep_storyboard_0 pair. */
export function engineRecipeSteps(options?: { initialStoryboardRecovery?: true; currentEngine?: true | EngineCurrentVersion;
  hostedLocationsRepairPolicy?: typeof ENGINE_HOSTED_LOCATIONS_REPAIR; storyContentRepairPolicy?: StoryContentRepairPolicy;
  storyComparisonOutputRetryPolicy?: typeof STORY_COMPARISON_OUTPUT_RETRY_POLICY; hostedSheetRepairPolicy?: typeof ENGINE_HOSTED_SHEET_REPAIR;
  narrationRetryPolicy?: typeof NARRATION_RETRY_POLICY; locationsSheetDirectionPolicy?: z.infer<typeof locationsSheetDirectionPolicySchema>;
  pageDeliveryPolicy?: typeof PAGE_DELIVERY_LADDER }) {
  const steps: { id: string; maximumMicroUsd: number }[] = [];
  const add = (id: string, maximumMicroUsd: number) => steps.push({ id, maximumMicroUsd });
  const boundRepair = usesTypedCustomerCorrections({ purpose: 'customer',
    currentEngine: typeof options?.currentEngine === 'string' ? options.currentEngine : undefined });
  for (const stage of ['author', 'editor'] as const) {
    const tokens = simpleStoryOutputTokens(8);
    add(`story_${stage}`, stage === 'author' ? Math.ceil((104_000 * 4 + tokens * 20) * 1.1)
      : Math.max(SOL_WRITING.minimumReserveMicroUsd, Math.ceil((104_000 * 2 + tokens * 10) * 1.1)));
  }
  for (const stage of ['final_review', 'comparison']) {
    add(`story_${stage}`, Math.max(SOL_WRITING.minimumReserveMicroUsd, Math.ceil((104_000 * 2 + 16_000 * 10) * 1.1)));
    add(`story_${stage}_citation`, Math.max(SOL_WRITING.minimumReserveMicroUsd, Math.ceil((104_000 * 2 + 16_000 * 10) * 1.1)));
  }
  if (options?.storyContentRepairPolicy)
    for (const step of ENGINE_STORY_REPAIR_SLOTS) add(step.id, step.maximumMicroUsd);
  if (options?.storyComparisonOutputRetryPolicy)
    add(STORY_COMPARISON_RETRY_SLOT.id, STORY_COMPARISON_RETRY_SLOT.maximumMicroUsd);
  // The bound repair uses the slots previously reserved for the legacy prep re-plan.
  PREPARATION_STEPS.forEach((id, i) => { if (!(boundRepair && i < 2)) add(id, PREPARATION_SLOTS[i]); });
  if (options?.hostedLocationsRepairPolicy)
    for (const step of HOSTED_LOCATIONS_REPAIR_STEPS) add(step.id, step.maximumMicroUsd);
  if (options?.hostedSheetRepairPolicy)
    for (const step of HOSTED_ENTITIES_REPAIR_STEPS) add(step.id, step.maximumMicroUsd);
  if(options?.initialStoryboardRecovery){add('initial_storyboard_repair_1',LOCAL_INITIAL_REPAIR_RESERVE_MICRO_USD);add('initial_storyboard_repair_1_review',PREPARATION_SLOTS[1]);}
  if(options?.currentEngine){
    for(const step of CUSTOMER_STORYBOARD_REPAIR_STEPS){add(step,LOCAL_INITIAL_REPAIR_RESERVE_MICRO_USD);add(`${step}_review`,PREPARATION_SLOTS[1]);}
    add(ENGINE_BOUND_REVIEW_STEP,PREPARATION_SLOTS[1]);
    if(boundRepair){add(ENGINE_BOUND_REPAIR_STEP,LOCAL_INITIAL_REPAIR_RESERVE_MICRO_USD);add(ENGINE_BOUND_REPAIR_REVIEW_STEP,PREPARATION_SLOTS[1]);}
  }
  for (const name of ['reference_child', 'reference_child_repair']) {
    add(name, renderMaximum('x'.repeat(32_768), 4));
    add(`${name}_style_qa`, SOL_PIXEL_REVIEW_SLOT_MICRO_USD); add(`${name}_qa`, SOL_PIXEL_REVIEW_SLOT_MICRO_USD);
    add(`${name}_identity`, IDENTITY_MAXIMUM_MICRO_USD);
  }
  add('photo_appearance', SOL_PIXEL_REVIEW_SLOT_MICRO_USD);
  add('initial_storyboard', PREPARATION_SLOTS[0]); add('initial_storyboard_review', PREPARATION_SLOTS[1]);
  const pageAttempts = usesBoundPageRetry({ currentEngine: typeof options?.currentEngine === 'string' ? options.currentEngine : undefined }) ? 2 : NATIVE_BOOK_PAGE_ATTEMPTS;
  for (const page of NATIVE_BOOK_FRAMES) {
    for (let attempt = 0; attempt < pageAttempts; attempt += 1) {
      const stem = `page_${page}_${attempt}`;
      add(stem, renderMaximum('x'.repeat(96_000), 4));
      add(`${stem}_qa`, SOL_PIXEL_REVIEW_SLOT_MICRO_USD); add(`${stem}_qa2`, SOL_PIXEL_REVIEW_SLOT_MICRO_USD);
      add(`${stem}_identity`, IDENTITY_MAXIMUM_MICRO_USD);
    }
    // page-delivery-ladder/v1: the one safe redraw of a page with nothing deliverable (its third drawing, same slot sizes).
    if (options?.pageDeliveryPolicy) {
      const stem = `page_${page}_${pageAttempts}`;
      add(stem, renderMaximum('x'.repeat(96_000), 4));
      add(`${stem}_qa`, SOL_PIXEL_REVIEW_SLOT_MICRO_USD); add(`${stem}_qa2`, SOL_PIXEL_REVIEW_SLOT_MICRO_USD);
      add(`${stem}_identity`, IDENTITY_MAXIMUM_MICRO_USD);
    }
    // Current narration accounting rule:100 microUSD/character, x2 reserve, <=5000 characters per frame.
    add(`narration_${page}`, 1_000_000);
  }
  if (options?.narrationRetryPolicy) add(NARRATION_RETRY_SLOT.id, NARRATION_RETRY_SLOT.maximumMicroUsd);
  if (options?.locationsSheetDirectionPolicy === LOCATIONS_SHEET_DIRECTION_V3) add(LOCATION_STATE_PLAN_STEP.id, LOCATION_STATE_PLAN_STEP.maximumMicroUsd);
  return steps;
}
export const engineOrderSteps = (policy: EngineSpendPolicy) => engineRecipeSteps(policy.engineProfile ? {
  currentEngine: policy.engineProfile.version, hostedLocationsRepairPolicy: policy.engineProfile.hostedLocationsRepairPolicy,
  hostedSheetRepairPolicy: policy.engineProfile.hostedSheetRepairPolicy,
  narrationRetryPolicy: policy.engineProfile.narrationRetryPolicy,
  storyContentRepairPolicy: policy.engineProfile.storyContentRepairPolicy,
  storyComparisonOutputRetryPolicy: policy.engineProfile.storyComparisonOutputRetryPolicy,
  locationsSheetDirectionPolicy: policy.engineProfile.locationsSheetDirectionPolicy,
  pageDeliveryPolicy: policy.engineProfile.pageDeliveryPolicy,
} : undefined);
export const enginePolicyDigest = (policy: EngineSpendPolicy) => canonicalHash({ recipe: ENGINE_RECIPE_VERSION, policy, steps: engineOrderSteps(policy) });
export function configuredEngineSpendPolicy(env: Readonly<Record<string, string | undefined>> = process.env) {
  const qa = engineQaRequired(env) ? engineQaScope(env) : undefined;
  if (qa === null) engineSiteFail('engine_qa_order_scope_required');
  if (env.ENGINE_SITE_WORKER_ENABLED !== 'true' || env.ENGINE_SITE_PROVIDERS_ENABLED !== 'true') engineSiteFail('engine_runtime_disabled');
  let raw: unknown; try { raw = JSON.parse(env.ENGINE_SITE_SPEND_POLICY ?? ''); } catch { engineSiteFail('engine_spend_policy_required'); }
  const policy = engineSpendPolicySchema.parse(raw);
  if (policy.engineProfile?.hostedResponsesWaitPolicy && qa?.payment !== 'fake')
    engineSiteFail('engine_hosted_wait_qa_scope_required');
  if (policy.qaWorkerDispatch && (qa?.payment !== 'fake' || !policy.engineProfile || env.VERCEL_ENV !== 'preview' ||
      !/^dpl_[A-Za-z0-9]+$/.test(env.VERCEL_DEPLOYMENT_ID ?? '') || !env.GENERATION_SECRET?.trim()))
    engineSiteFail('engine_qa_queue_scope_required');
  if (policy.engineProfile?.materialFunctionPolicy && !policy.qaWorkerDispatch)
    engineSiteFail('engine_material_function_qa_scope_required');
  if (policy.engineProfile?.storyComparisonPolicy && !policy.qaWorkerDispatch)
    engineSiteFail('engine_story_comparison_qa_scope_required');
  if (policy.engineProfile?.storyComparisonOutputRetryPolicy && (!policy.qaWorkerDispatch ||
      policy.engineProfile.storyComparisonPolicy !== STORY_COMPARISON_IMPACT_V1 || engineOrderSteps(policy).length > policy.maximumCalls ||
      STORY_COMPARISON_RETRY_SLOT.maximumMicroUsd > policy.maximumMicroUsd))
    engineSiteFail('engine_story_comparison_retry_scope_required');
  if (policy.engineProfile?.storyContentRepairPolicy && (!policy.qaWorkerDispatch ||
      policy.engineProfile.storyComparisonPolicy !== STORY_COMPARISON_IMPACT_V1 || engineOrderSteps(policy).length > policy.maximumCalls))
    engineSiteFail('engine_story_content_repair_scope_required');
  if (policy.engineProfile?.savedPageRecoveryPolicy && (!policy.qaWorkerDispatch ||
      !usesBoundPageRetry({ currentEngine: policy.engineProfile.version })))
    engineSiteFail('engine_saved_page_recovery_scope_required');
  if (policy.engineProfile?.pageRedrawRecoveryPolicy && (!policy.qaWorkerDispatch || !policy.engineProfile.savedPageRecoveryPolicy))
    engineSiteFail('engine_page_redraw_scope_required');
  if (policy.engineProfile?.coverCameraRecoveryPolicy && (!policy.qaWorkerDispatch || !policy.engineProfile.savedPageRecoveryPolicy))
    engineSiteFail('engine_cover_camera_scope_required');
  if (policy.engineProfile?.narrationRetryPolicy && (!policy.qaWorkerDispatch || engineOrderSteps(policy).length > policy.maximumCalls))
    engineSiteFail('engine_narration_retry_scope_required');
  if (policy.engineProfile?.storyboardRequirementShapePolicy && !policy.qaWorkerDispatch)
    engineSiteFail('engine_requirement_shape_qa_scope_required');
  if (policy.engineProfile?.storyboardRefusalRepairPolicy && !policy.qaWorkerDispatch)
    engineSiteFail('engine_refusal_repair_qa_scope_required');
  if (policy.engineProfile?.storyboardRefusalRecoveryPolicy && !policy.qaWorkerDispatch)
    engineSiteFail('engine_refusal_recovery_qa_scope_required');
  if (policy.engineProfile?.bookContinuationPolicy && !policy.qaWorkerDispatch)
    engineSiteFail('engine_book_continuation_qa_scope_required');
  if (policy.engineProfile?.bookContinuationPolicy && !policy.engineProfile.pageDeliveryPolicy)
    engineSiteFail('engine_book_continuation_delivery_ladder_required');
  if (policy.engineProfile?.storyboardLocalizedFindingPolicy && !policy.qaWorkerDispatch)
    engineSiteFail('engine_localized_finding_qa_scope_required');
  if (policy.engineProfile?.storyboardAppearanceSource && !policy.qaWorkerDispatch)
    engineSiteFail('engine_appearance_source_qa_scope_required');
  if (policy.engineProfile?.landmarkReviewCatalogue && (!policy.qaWorkerDispatch || !policy.engineProfile.savedPageRecoveryPolicy))
    engineSiteFail('engine_landmark_review_catalogue_scope_required');
  if (policy.engineProfile?.frameReviewMateriality && (!policy.qaWorkerDispatch || !policy.engineProfile.savedPageRecoveryPolicy))
    engineSiteFail('engine_frame_review_materiality_scope_required');
  if (policy.engineProfile?.frameContinuityDrawPolicy && (!policy.qaWorkerDispatch || !policy.engineProfile.savedPageRecoveryPolicy))
    engineSiteFail('engine_frame_continuity_draw_scope_required');
  if (policy.engineProfile?.reviewCalibrationPolicy && (!policy.qaWorkerDispatch || !policy.engineProfile.savedPageRecoveryPolicy))
    engineSiteFail('engine_review_calibration_scope_required');
  if (policy.engineProfile?.reviewErrorRecoveryPolicy && (!policy.qaWorkerDispatch || !policy.engineProfile.savedPageRecoveryPolicy))
    engineSiteFail('engine_review_error_recovery_scope_required');
  // Codex HOLD 396D8EC1 P2: a duplicate suspicion is reported only by the ladder's residual report, so the opt-in requires the ladder.
  if (policy.engineProfile?.singleInstanceReviewPolicy && (!policy.qaWorkerDispatch || !policy.engineProfile.savedPageRecoveryPolicy ||
      !policy.engineProfile.pageDeliveryPolicy))
    engineSiteFail('engine_single_instance_review_scope_required');
  if (policy.engineProfile?.pageDeliveryPolicy && (!policy.qaWorkerDispatch || !policy.engineProfile.savedPageRecoveryPolicy ||
      !policy.engineProfile.pageRedrawRecoveryPolicy || engineOrderSteps(policy).length > policy.maximumCalls))
    engineSiteFail('engine_page_delivery_scope_required');
  if (policy.engineProfile?.pageEvidenceRecoveryPolicy && (!policy.qaWorkerDispatch || !policy.engineProfile.pageDeliveryPolicy))
    engineSiteFail('engine_page_evidence_scope_required');
  if (policy.engineProfile?.hostedLocationsRepairPolicy && (!policy.qaWorkerDispatch ||
      !usesCorrectedLocationSpatialDirection({ currentEngine: policy.engineProfile.version })))
    engineSiteFail('engine_hosted_locations_repair_scope');
  if (policy.engineProfile?.locationsSheetDirectionPolicy && (!policy.qaWorkerDispatch || !policy.engineProfile.hostedLocationsRepairPolicy))
    engineSiteFail('engine_locations_sheet_direction_scope');
  if (policy.engineProfile?.locationsSheetDirectionPolicy === LOCATIONS_SHEET_DIRECTION_V3 && (qa?.payment !== 'fake' ||
      engineOrderSteps(policy).length > policy.maximumCalls || policy.maximumMicroUsd < LOCATION_STATE_PLAN_STEP.maximumMicroUsd))
    engineSiteFail('engine_locations_opening_state_scope');
  if (policy.engineProfile?.hostedSheetRepairPolicy && (!policy.qaWorkerDispatch || engineOrderSteps(policy).length > policy.maximumCalls ||
      HOSTED_ENTITIES_REPAIR_STEPS.reduce((total, step) => total + step.maximumMicroUsd, 0) > policy.maximumMicroUsd))
    engineSiteFail('engine_hosted_sheet_repair_scope');
  const deployed = env.VERCEL_GIT_COMMIT_SHA ?? env.ENGINE_SITE_SOURCE_REVISION;
  if (deployed !== policy.sourceRevision) engineSiteFail('engine_runtime_revision_mismatch');
  return policy;
}
export type EngineQaQueueBinding = { version: typeof ENGINE_QA_QUEUE_DISPATCH; deploymentId: string; policySha256: string };

export function engineQaQueueBinding(policy: EngineSpendPolicy, env: Readonly<Record<string, string | undefined>> = process.env): EngineQaQueueBinding | null {
  return policy.qaWorkerDispatch ? {
    version: policy.qaWorkerDispatch, deploymentId: env.VERCEL_DEPLOYMENT_ID!, policySha256: enginePolicyDigest(policy),
  } : null;
}

export function assertEnginePolicyCurrent(authority: EngineOrderAuthority, env: Readonly<Record<string, string | undefined>> = process.env) {
  const policy = configuredEngineSpendPolicy(env);
  if (authority.policySha256 !== enginePolicyDigest(policy) || authority.sourceRevision !== policy.sourceRevision)
    engineSiteFail('engine_runtime_policy_changed');
  const profile = engineProfileAuthority(policy) as Record<string, unknown>;
  if (authority.coverCameraRecoveryPolicy !== profile.coverCameraRecoveryPolicy) engineSiteFail('engine_runtime_policy_changed');
  if (authority.frameReviewMateriality !== profile.frameReviewMateriality) engineSiteFail('engine_runtime_policy_changed');
  if (authority.frameContinuityDrawPolicy !== profile.frameContinuityDrawPolicy) engineSiteFail('engine_runtime_policy_changed');
  if (authority.reviewCalibrationPolicy !== profile.reviewCalibrationPolicy) engineSiteFail('engine_runtime_policy_changed');
  if (authority.reviewErrorRecoveryPolicy !== profile.reviewErrorRecoveryPolicy) engineSiteFail('engine_runtime_policy_changed');
  if (authority.singleInstanceReviewPolicy !== profile.singleInstanceReviewPolicy) engineSiteFail('engine_runtime_policy_changed');
  if (authority.pageDeliveryPolicy !== profile.pageDeliveryPolicy) engineSiteFail('engine_runtime_policy_changed');
  if (authority.pageEvidenceRecoveryPolicy !== profile.pageEvidenceRecoveryPolicy) engineSiteFail('engine_runtime_policy_changed');
  if (authority.storyboardRepairCapacityPolicy !== profile.storyboardRepairCapacityPolicy) engineSiteFail('engine_runtime_policy_changed');
  if (authority.storyboardSpanCapacityPolicy !== profile.storyboardSpanCapacityPolicy) engineSiteFail('engine_runtime_policy_changed');
  if (authority.materialEvidenceSpanPolicy !== profile.materialEvidenceSpanPolicy ||
      authority.boundPopulationDistinctionPolicy !== profile.boundPopulationDistinctionPolicy) engineSiteFail('engine_runtime_policy_changed');
  for (const key of ['currentEngine', 'authorTransport', 'responseSchemaPolicy', 'storyboardBindingPolicy', 'locationSheetPolicy', 'storyboardConcurrencyPolicy', 'imageModelPolicy', 'hostedResponsesWaitPolicy', 'hostedLocationsRepairPolicy', 'locationsSheetDirectionPolicy', 'hostedSheetRepairPolicy', 'materialFunctionPolicy', 'storyComparisonPolicy', 'storyContentRepairPolicy', 'storyComparisonOutputRetryPolicy', 'savedPageRecoveryPolicy', 'pageRedrawRecoveryPolicy', 'narrationRetryPolicy', 'storyboardRequirementShapePolicy', 'storyboardRefusalRepairPolicy', 'storyboardRefusalRecoveryPolicy', 'storyboardLocalizedFindingPolicy', 'bookContinuationPolicy', 'storyboardAppearanceSource', 'landmarkReviewCatalogue'] as const)
    if (canonicalHash(authority[key] ?? null) !== canonicalHash(profile[key] ?? null)) engineSiteFail('engine_runtime_policy_changed');
  digestSchema.parse(authority.policySha256);
}
