import 'server-only';
import { STORYBOARD_REFUSAL_REPAIR_VERSION, isRefusalRepair, type AnyStoryboardRepair } from '@/lib/personal-wizard/storyboard-repair';
import { PREPARATION_SLOTS } from '@/lib/personal-wizard/source-preparation-policy';
import { isCurrentCustomerEngine } from './current-engine-policy';
import { LOCAL_INITIAL_REPAIR_RESERVE_MICRO_USD } from './local-trial-recovery-policy';

/**
 * storyboard-compile-refusal-repair/v1 for hosted orders: explicitly selected by the QA spend policy at order creation (the order authority
 * carries it), current engine only. It adds no slot, cap or call: the repair uses the order's first base storyboard repair slot and its
 * review slot, exactly as reserved. Absent: a refused planner answer stays engine_storyboard_preparation_refused on the operator path.
 */
export const ENGINE_STORYBOARD_REFUSAL_REPAIR = STORYBOARD_REFUSAL_REPAIR_VERSION;
export const ENGINE_REFUSAL_REPAIR_STEP = 'initial_storyboard_repair_1' as const;
export const ENGINE_REFUSAL_REPAIR_REVIEW_STEP = 'initial_storyboard_repair_1_review' as const;
type Authority = { purpose: string; currentEngine?: string; storyboardRefusalRepairPolicy?: string;
  budget: { steps: readonly { id: string; maximumMicroUsd: number }[] } };
/** This order may repair a refused first planner answer: its own policy, the current engine, and both slots at their reserved maxima. */
export function engineRefusalRepairAvailable(authority: Authority) {
  const slot = (id: string, maximumMicroUsd: number) => authority.budget.steps.some(s => s.id === id && s.maximumMicroUsd === maximumMicroUsd);
  return authority.storyboardRefusalRepairPolicy === ENGINE_STORYBOARD_REFUSAL_REPAIR && isCurrentCustomerEngine(authority) &&
    slot(ENGINE_REFUSAL_REPAIR_STEP, LOCAL_INITIAL_REPAIR_RESERVE_MICRO_USD) && slot(ENGINE_REFUSAL_REPAIR_REVIEW_STEP, PREPARATION_SLOTS[1]);
}
/** Whether a repair chain contains a compile-refusal repair (always its innermost repair). */
export function chainHasRefusalRepair(repair: AnyStoryboardRepair | undefined): boolean {
  for (let r: AnyStoryboardRepair | undefined = repair, depth = 0; r && depth < 16; depth += 1) {
    if (isRefusalRepair(r)) return true;
    r = r.parentRepair;
  }
  return false;
}
