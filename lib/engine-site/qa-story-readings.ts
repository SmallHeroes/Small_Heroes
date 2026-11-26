import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { simpleStoryFindingIsMaterial } from '@/lib/personal-wizard/simple-story-source';
import type { FinishedStoryImpact } from '@/lib/personal-wizard/story-comparison-impact';
import { ENGINE_STORY_CONTENT_REPAIR_REFUSED, ENGINE_STORY_READING_HELD, ENGINE_STORY_READING_INVALID, engineSiteFail } from './contract';
import { engineUnusableResult, type EngineCheckpoint, type EngineRuntime } from './durable-worker';
import { loadEngineOrderSnapshot } from './personal-jobs';
import type { EnginePrivateStorage } from './private-storage';
import type { EngineProviderPorts } from './provider-plans';
import { qaHeldOperatorCheckpoint, readQaSettledResult } from './qa-storyboard-reviews';
import { planHeldStoryContinuation, readEngineStoryContinuation, readEngineStoryRepair, readEngineStorySource, type EngineStoryReadingOutcome } from './story-preparation';
import { ENGINE_REPAIRED_STORY_READINGS, ENGINE_STORY_READINGS, ENGINE_STORY_REPAIR_EDITOR } from './story-content-repair-policy';
import { STORY_CONTINUATION_EDITOR, STORY_CONTINUATION_READINGS } from './story-continuation-policy';

const STEPS = [...Object.values(ENGINE_STORY_READINGS), ...Object.values(ENGINE_REPAIRED_STORY_READINGS), ...Object.values(STORY_CONTINUATION_READINGS)];
/** A resolved citation: the page and the exact source text the engine's compiler checked (after any citation correction). */
type Reference = { pageNumber: number; quote: string };
export type QaStoryReadingFinding = { severity: string; kind: string; criterion: string; explanation: string;
  finishedStoryImpact?: FinishedStoryImpact; blocks: boolean; original: Reference[]; revised: Reference[] };
/**
 * admitted: the compiler admitted the saved answer and `blocks` is the engine's own predicate on the compiled finding.
 * refused: the compiler refused the saved answer; `raw` is that unadmitted answer, diagnostic evidence only, with no decision.
 * unavailable: the order's receipts could not be replayed under its own authority, so nothing is shown.
 */
export type QaStoryReading = { step: typeof STEPS[number] } & (
  | { status: 'admitted'; summary: string; citationCorrected: boolean; findings: QaStoryReadingFinding[] }
  | { status: 'refused'; refusal: string; raw: unknown }
  | { status: 'unavailable' });

const unavailable = (): never => engineSiteFail('engine_qa_story_replay_unavailable');
/** The view never reaches a provider: any transport or credential use is a refusal. */
const NO_PROVIDER: EngineProviderPorts = { fetch: (async () => unavailable()) as typeof fetch, openAIKey: unavailable, anthropicKey: unavailable };

/** A read-only runtime over the order's settled receipts: the exact planned wire must already be settled; nothing is dispatched or written. */
function settledReceiptReplay(db: PrismaClient, storage: () => EnginePrivateStorage, orderId: string, cp: EngineCheckpoint): EngineRuntime {
  const checkpoint = structuredClone(cp);
  return {
    checkpoint, signal: new AbortController().signal, check() {},
    async call(plan) {
      plan.revalidate?.();
      const step = plan.call.step, saved = checkpoint.calls[step];
      if (!saved || saved.wireSha256 !== plan.call.wireSha256 || canonicalHash(plan.wire) !== plan.call.wireSha256) unavailable();
      const result = await readQaSettledResult(db, storage, orderId, checkpoint, step, true);
      if (!result) return unavailable();
      if (result.usable === false) throw engineUnusableResult('engine_worker_saved_result_unusable', result);
      await plan.admitSaved?.(result);
      return result;
    },
    async load() { return unavailable(); },
    async result(step) { return await readQaSettledResult(db, storage, orderId, checkpoint, step) ?? unavailable(); },
    async save() { unavailable(); }, async advance() { unavailable(); },
  };
}

/**
 * The QA owner/operator's view of the two saved story readings of a text-held order. Each reading is the decision the engine's own
 * function reaches when it replays the order's settled receipts under the order's saved authority (its comparison policy included):
 * the schema, the row-shape rules, the one citation correction and the material predicate are the engine's. This view never
 * reclassifies, approves or calls a provider.
 */
export async function readQaStoryReadings(db: PrismaClient, storage: () => EnginePrivateStorage,
  orderId: string, actorId: string, origin: string): Promise<QaStoryReading[] | undefined> {
  const cp = await qaHeldOperatorCheckpoint(db, orderId, actorId, origin, [ENGINE_STORY_READING_HELD, ENGINE_STORY_READING_INVALID, ENGINE_STORY_CONTENT_REPAIR_REFUSED]);
  if (!cp) return;
  let outcomes: EngineStoryReadingOutcome[] = [];
  try {
    const loaded = await loadEngineOrderSnapshot(db, orderId);
    if (loaded.inputSha256 !== cp.authority.requestSha256) unavailable();
    const runtime = settledReceiptReplay(db, storage, orderId, cp);
    if (cp.authority.storyContinuation) {
      const archived = await planHeldStoryContinuation(runtime, loaded.snapshot, NO_PROVIDER, cp.authority.storyContinuation.scope);
      outcomes = [...archived.original.outcomes, ...archived.parent.outcomes];
      if (cp.calls[STORY_CONTINUATION_EDITOR]?.resultAssetId) {
        const fresh = await readEngineStoryContinuation(runtime, loaded.snapshot, NO_PROVIDER).catch(() => null);
        if (fresh) outcomes = [...outcomes, ...fresh.outcomes];
      }
    } else {
    const original = await readEngineStorySource(runtime, loaded.snapshot, NO_PROVIDER);
    outcomes = original.outcomes;
    if (cp.calls[ENGINE_STORY_REPAIR_EDITOR]?.resultAssetId) {
      const repaired = await readEngineStoryRepair(runtime, loaded.snapshot, NO_PROVIDER, original).catch(() => null);
      if (repaired) outcomes = [...outcomes, ...repaired.outcomes];
    }
    }
  } catch {
    outcomes = [];
  }
  return STEPS.filter(step => cp.calls[step]).map((step): QaStoryReading => {
    const outcome = outcomes.find(candidate => candidate.step === step);
    if (!outcome) return { step, status: 'unavailable' };
    if (outcome.status === 'refused') return { step, status: 'refused', refusal: outcome.refusal, raw: outcome.raw };
    return { step, status: 'admitted', summary: outcome.reading.summary, citationCorrected: outcome.citationCorrected,
      findings: outcome.reading.findings.map(finding => ({
        severity: finding.severity, kind: finding.kind, criterion: finding.criterion, explanation: finding.explanation,
        ...('finishedStoryImpact' in finding && finding.finishedStoryImpact !== undefined
          ? { finishedStoryImpact: finding.finishedStoryImpact as FinishedStoryImpact } : {}),
        blocks: simpleStoryFindingIsMaterial(finding),
        original: finding.original.map(({ pageNumber, quote }) => ({ pageNumber, quote })),
        revised: finding.revised.map(({ pageNumber, quote }) => ({ pageNumber, quote })),
      })) };
  });
}
