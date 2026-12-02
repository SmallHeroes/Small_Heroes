import 'server-only';
import { STORYBOARD_REFUSAL_REPAIR_VERSION, type AnyStoryboardRepair, type StoryboardRefusalRepair } from '@/lib/personal-wizard/storyboard-repair';
import type { EngineRuntime } from './durable-worker';
import type { EngineProviderPorts } from './provider-plans';
import { prepareEngineStoryboard, engineStoryboardRefusal, engineStoryboardSupported, type StorySnapshot } from './story-preparation';
import { engineRefusalRepairAvailable } from './storyboard-refusal-repair-policy';

type StorySource = Parameters<typeof prepareEngineStoryboard>[2];
const PARENT_COMPILE = { selfCheckNames: true, stagingFields: true, selfCheckSourceSpans: true } as const;

/**
 * The current engine's base storyboard stage: the first plan, then at most the two base repairs, chained, each in its own reserved slot.
 * - A held plan gets one focused repair from its own review (the engine's ordinary base ceiling, unchanged).
 * - storyboard-compile-refusal-repair/v1, only under this order's own policy: when the compiler refuses the FIRST plan's saved answer before
 *   any review, that answer, its refusal and its source link become the input of the first repair slot (initial_storyboard_repair_1 and its
 *   review); the result then gets the normal compile and review, and a held result the remaining ordinary repair (repair_2). A refused repair
 *   result, or a refusal under any other condition, is the unchanged stop (engine_storyboard_preparation_refused, the operator).
 * Absent the policy, exactly the existing calls in the existing order. Attempts are never reset: every slot is used at most once.
 */
export async function prepareEngineInitialStoryboards(runtime: EngineRuntime, snapshot: StorySnapshot, source: StorySource, ports: EngineProviderPorts) {
  let initialRepair: AnyStoryboardRepair | undefined;
  let initial: Awaited<ReturnType<typeof prepareEngineStoryboard>>;
  try {
    initial = await prepareEngineStoryboard(runtime, snapshot, source, ports, 'initial');
  } catch (error) {
    const refused = engineRefusalRepairAvailable(runtime.checkpoint.authority) ? engineStoryboardRefusal(error) : undefined;
    if (!refused) throw error;
    const repair: StoryboardRefusalRepair = { refusal: STORYBOARD_REFUSAL_REPAIR_VERSION, parentSourceDigest: refused.sourceDigest,
      // A refused draft has no board, so no range marker: its recheck is the strict compile (a range-dependent refusal fails closed at binding).
      draft: refused.draft, code: refused.code, parentCompile: { ...PARENT_COMPILE } };
    initialRepair = repair;
    initial = await prepareEngineStoryboard(runtime, snapshot, source, ports, 'initial_repair_1', undefined, repair);
  }
  for (const prefix of initialRepair ? ['initial_repair_2'] as const : ['initial_repair_1', 'initial_repair_2'] as const) {
    if (engineStoryboardSupported(initial.diagnostic.status)) break;
    initialRepair = { parentStoryboardDigest: initial.diagnostic.storyboardDigest, draft: initial.draft, review: initial.diagnostic.rawReview,
      ...(initialRepair ? { parentRepair: initialRepair } : {}),
      // material-evidence-span-range/v1: the parent board recompiles under the marker only if it actually used a range (else byte-identical).
      parentCompile: { ...PARENT_COMPILE, ...(initial.diagnostic.storyboard.materialEvidenceSpans ? { materialEvidenceSpans: true as const } : {}) } };
    initial = await prepareEngineStoryboard(runtime, snapshot, source, ports, prefix, undefined, initialRepair);
  }
  return { initial, initialRepair };
}
