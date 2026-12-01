import 'server-only';
import { ENTITY_MATERIAL_FUNCTION_V2, STORYBOARD_REFUSAL_RECOVERY_V1, STORYBOARD_REQUIREMENT_SHAPE_V1, type MaterialFunctionPolicy, type RefusalRecoveryPolicy, type RequirementShapePolicy } from '@/lib/personal-wizard/engine-continuity-contracts';
import { PREPARATION_CONTRACTS } from '@/lib/personal-wizard/source-preparation-contracts';
import { SOURCE_CONCURRENCY_VERSION } from '@/lib/personal-wizard/storyboard-source-concurrency';
import { ENGINE_CURRENT_CUSTOMER_V10, ENGINE_CURRENT_CUSTOMER_V11, isCurrentCustomerEngine } from './current-engine-policy';

/** Explicit prospective TEST authority only. Old authorities return the exact old recipe object. */
export const ENGINE_SOURCE_CONCURRENCY_POLICY=SOURCE_CONCURRENCY_VERSION;
export function enginePreparationContracts(authority:{purpose:string;storyboardConcurrencyPolicy?:typeof ENGINE_SOURCE_CONCURRENCY_POLICY;
  currentEngine?:string;materialFunctionPolicy?:MaterialFunctionPolicy;storyboardRequirementShapePolicy?:RequirementShapePolicy;
  storyboardRefusalRecoveryPolicy?:RefusalRecoveryPolicy}){
  const { materialFunctionPolicy, storyboardRequirementShapePolicy: requirementShape, storyboardRefusalRecoveryPolicy: refusalRecovery } = authority;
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
  if(authority.storyboardConcurrencyPolicy===undefined)return PREPARATION_CONTRACTS;
  if((authority.purpose!=='test'&&!isCurrentCustomerEngine(authority))||authority.storyboardConcurrencyPolicy!==ENGINE_SOURCE_CONCURRENCY_POLICY)throw Error('engine_source_concurrency_policy');
  const workpieceEdges = authority.currentEngine === ENGINE_CURRENT_CUSTOMER_V11;
  return { ...PREPARATION_CONTRACTS, engineContinuity: { ...PREPARATION_CONTRACTS.engineContinuity, sourceConcurrency: true as const,
    ...(materialFunctionPolicy ? { materialFunctionPolicy } : {}),
    ...(requirementShape ? { requirementShape } : {}),
    ...(refusalRecovery ? { refusalRecovery } : {}),
    ...(authority.currentEngine === ENGINE_CURRENT_CUSTOMER_V10 || workpieceEdges ? { sceneRelations: true as const } : {}),
    ...(workpieceEdges ? { workpieceEdges: true as const } : {}) } };
}
