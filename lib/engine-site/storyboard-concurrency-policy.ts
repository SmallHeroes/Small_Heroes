import 'server-only';
import { ENTITY_MATERIAL_FUNCTION_V2, STORYBOARD_LOCALIZED_FINDING_V1, STORYBOARD_REFUSAL_RECOVERY_V1, STORYBOARD_REQUIREMENT_SHAPE_V1, type LocalizedFindingPolicy, type MaterialFunctionPolicy, type RefusalRecoveryPolicy, type RequirementShapePolicy } from '@/lib/personal-wizard/engine-continuity-contracts';
import { PREPARATION_CONTRACTS } from '@/lib/personal-wizard/source-preparation-contracts';
import { SOURCE_CONCURRENCY_VERSION } from '@/lib/personal-wizard/storyboard-source-concurrency';
import { companionScaleConfigured } from '@/lib/personal-wizard/companion-scale-authority';
import { MATERIAL_EVIDENCE_SPAN_RANGE } from '@/lib/personal-wizard/storyboard-material-function';
import { BOUND_POPULATION_DISTINCTION_RECOVERY } from '@/lib/personal-wizard/storyboard-instance-distinction';
import { ENGINE_CURRENT_CUSTOMER_V10, ENGINE_CURRENT_CUSTOMER_V11, isCurrentCustomerEngine } from './current-engine-policy';

/**
 * The hosted storyboard contracts of ONE order: enginePreparationContracts, with the companion-scale contract recorded as UNCONFIGURED
 * when the order's companion was offered in the order's own frozen Wizard menu (render-qualified: complete reference sheets and visual
 * description at order time) but has no approved numeric standing range, on a hosted customer order (purpose=customer). The planner, review and native pages then continue from the
 * companion's approved visual references with no quantitative scale; no number is invented. An approved range keeps the strict scale
 * contract, and a companion the menu did not offer keeps failing closed (companion_scale_unavailable). Shared by initial preparation,
 * binding and native re-admission, so every stage compiles the same source.
 */
type CompileAuthority = { materialEvidenceSpanPolicy?: string; boundPopulationDistinctionPolicy?: string };
const optionalBoardCompileFlags = (authority: CompileAuthority | undefined) => ({
  ...(authority?.materialEvidenceSpanPolicy === MATERIAL_EVIDENCE_SPAN_RANGE ? { materialEvidenceSpans: true as const } : {}),
  ...(authority?.boundPopulationDistinctionPolicy === BOUND_POPULATION_DISTINCTION_RECOVERY ? { boundPopulationDistinctions: true as const } : {}),
});

export function engineStoryboardContracts(authority: Parameters<typeof enginePreparationContracts>[0] & CompileAuthority,
  snapshot: { request?: { companion?: { id?: string } }; options?: { companions?: readonly { id: string }[] } }) {
  const contracts = engineStoryboardScaleContracts(authority, snapshot);
  // The optional compile flags do not enter the planner input. A board changes only when the compiler uses one.
  return { ...contracts, ...optionalBoardCompileFlags(authority) };
}
function engineStoryboardScaleContracts(authority: Parameters<typeof enginePreparationContracts>[0],
  snapshot: { request?: { companion?: { id?: string } }; options?: { companions?: readonly { id: string }[] } }) {
  const contracts = enginePreparationContracts(authority), id = snapshot.request?.companion?.id;
  // Anything not positively a hosted customer order's offered companion without a range keeps the exact strict contract; local and
  // explicit test trials (purpose=test) stay strict, so a missing range there still refuses before any paid call.
  if (authority.purpose !== 'customer' || !('companionScale' in contracts.engineContinuity) || typeof id !== 'string' || companionScaleConfigured(id) ||
      !snapshot.options?.companions?.some(c => c.id === id))
    return contracts;
  const { companionScale: _unconfigured, ...engineContinuity } = contracts.engineContinuity;
  return { ...contracts, engineContinuity };
}
/** Whether this order's quantitative companion scale is unconfigured (see engineStoryboardContracts). */
export const engineCompanionScaleUnconfigured = (authority: Parameters<typeof enginePreparationContracts>[0],
  snapshot: Parameters<typeof engineStoryboardContracts>[1]) =>
  'companionScale' in enginePreparationContracts(authority).engineContinuity && !('companionScale' in engineStoryboardScaleContracts(authority, snapshot).engineContinuity);
/** The board recompile flags of the hosted engine (binding, native readmission), with the authority's compile-only material evidence ranges. */
export const engineBoardCompileFlags = (authority: CompileAuthority | undefined) => ({
  selfCheckNames: true as const, stagingFields: true as const, selfCheckSourceSpans: true as const,
  ...optionalBoardCompileFlags(authority) });

/** Explicit prospective TEST authority only. Old authorities return the exact old recipe object. */
export const ENGINE_SOURCE_CONCURRENCY_POLICY=SOURCE_CONCURRENCY_VERSION;
export function enginePreparationContracts(authority:{purpose:string;storyboardConcurrencyPolicy?:typeof ENGINE_SOURCE_CONCURRENCY_POLICY;
  currentEngine?:string;materialFunctionPolicy?:MaterialFunctionPolicy;storyboardRequirementShapePolicy?:RequirementShapePolicy;
  storyboardRefusalRecoveryPolicy?:RefusalRecoveryPolicy;storyboardLocalizedFindingPolicy?:LocalizedFindingPolicy}){
  const { materialFunctionPolicy, storyboardRequirementShapePolicy: requirementShape, storyboardRefusalRecoveryPolicy: refusalRecovery,
    storyboardLocalizedFindingPolicy: localizedFinding } = authority;
  if (materialFunctionPolicy !== undefined && (materialFunctionPolicy !== ENTITY_MATERIAL_FUNCTION_V2 ||
      !isCurrentCustomerEngine(authority) || authority.storyboardConcurrencyPolicy !== ENGINE_SOURCE_CONCURRENCY_POLICY))
    throw Error('engine_material_function_policy');
  // The requirement shape is prospective, current-engine only: its contract version enters the source, so an older order never gains it.
  if (requirementShape !== undefined && (requirementShape !== STORYBOARD_REQUIREMENT_SHAPE_V1 ||
      !isCurrentCustomerEngine(authority) || authority.storyboardConcurrencyPolicy !== ENGINE_SOURCE_CONCURRENCY_POLICY))
    throw Error('engine_requirement_shape_policy');
  // storyboard-refusal-recovery/v1 is prospective, current-engine only: its contract version enters the source, so an older order never gains it.
  if (refusalRecovery !== undefined && (refusalRecovery !== STORYBOARD_REFUSAL_RECOVERY_V1 ||
      !isCurrentCustomerEngine(authority) || authority.storyboardConcurrencyPolicy !== ENGINE_SOURCE_CONCURRENCY_POLICY))
    throw Error('engine_refusal_recovery_policy');
  // storyboard-localized-finding/v1 is prospective, current-engine only: its contract version enters the source, so an older order never gains it.
  if (localizedFinding !== undefined && (localizedFinding !== STORYBOARD_LOCALIZED_FINDING_V1 ||
      !isCurrentCustomerEngine(authority) || authority.storyboardConcurrencyPolicy !== ENGINE_SOURCE_CONCURRENCY_POLICY))
    throw Error('engine_localized_finding_policy');
  if(authority.storyboardConcurrencyPolicy===undefined)return PREPARATION_CONTRACTS;
  if((authority.purpose!=='test'&&!isCurrentCustomerEngine(authority))||authority.storyboardConcurrencyPolicy!==ENGINE_SOURCE_CONCURRENCY_POLICY)throw Error('engine_source_concurrency_policy');
  const workpieceEdges = authority.currentEngine === ENGINE_CURRENT_CUSTOMER_V11;
  return { ...PREPARATION_CONTRACTS, engineContinuity: { ...PREPARATION_CONTRACTS.engineContinuity, sourceConcurrency: true as const,
    ...(materialFunctionPolicy ? { materialFunctionPolicy } : {}),
    ...(requirementShape ? { requirementShape } : {}),
    ...(refusalRecovery ? { refusalRecovery } : {}),
    ...(localizedFinding ? { localizedFinding } : {}),
    ...(authority.currentEngine === ENGINE_CURRENT_CUSTOMER_V10 || workpieceEdges ? { sceneRelations: true as const } : {}),
    ...(workpieceEdges ? { workpieceEdges: true as const } : {}) } };
}
