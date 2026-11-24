import 'server-only';
import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { authorityDigest, engineOrderAuthoritySchema, type EngineOrderAuthority } from './contract';
import { engineUnusableResult, type EngineCheckpoint, type EngineProviderResult, type EngineRuntime } from './durable-worker';
import { engineErrorCode } from './failure-policy';
import { createEngineNativeRecipe, type EngineNativeSheetObservation } from './native-recipe';
import type { EnginePrivateStorage } from './private-storage';
import type { EngineProviderPorts } from './provider-plans';
import { admitReplayEvidence, ReplayEvidenceRefused, type ReplayEvidence, type ReplayReceipt } from './receipt-replay';

/**
 * Locations-sheet proof of one stopped hosted order, through the engine's own native recipe.
 *
 * - `fidelity` ($0): the order's exact authority; every sheet step must re-plan the exact saved wire and is answered from its saved
 *   receipt, so the recipe re-derives the order's own outcome (for cmwv1j7h: the locations hold) without any provider.
 * - `proof` (paid, capped): the order's authority plus explicit profile additions (a prospective policy under test). Steps with a saved
 *   receipt (the accepted entities sheet) must re-plan the saved wire except for the authority digest; only `liveSteps` dispatch, each
 *   only when the harness's hard cap still covers its full reservation. The order meter's pre-check of the one focused edit sees the
 *   order's real totals at that point plus this harness's spend (`orderTotals`), never a looser number.
 *
 * The run stops at the first call outside both sets (the first page), at a save/advance it cannot serve, or at the recipe's own hold.
 */
export type LocationsProofInput = {
  evidence: ReplayEvidence;
  prepared: { assetId: string; bytesSha256: string; bytes: number; read: () => Promise<Buffer> };
  /** The private repair-parent record, when available: in fidelity mode the re-derived parent must equal it. */
  savedParent?: { name: string; value: unknown };
  mode: 'fidelity' | 'proof';
  profile?: Partial<Pick<EngineOrderAuthority, 'locationsSheetDirectionPolicy'>>;
  live?: { ports: EngineProviderPorts; capMicroUsd: number; steps: readonly string[]; pollMs?: number;
    record: (step: string, wire: unknown, result: EngineProviderResult) => Promise<void> | void };
  /** The order's claims and metered estimate before the first locations step (from its own receipts). */
  orderTotals: { logicalCalls: number; accountedMicroUsd: number };
  /**
   * The order's own settled calls before the sheets, exactly as its checkpoint records them (lineage markers such as the story repair's).
   * They are never answered here: the native phase reads its prepared source, and a recipe call to one of them stops the proof.
   */
  priorCalls?: readonly { step: string; wireSha256: string; resultAssetId: string }[];
};
export type LocationsProofOutcome = {
  mode: 'fidelity' | 'proof';
  status: 'held' | 'stopped' | 'failed' | 'evidence_refused';
  code?: string; stop?: { at: string; step?: string; name?: string };
  replayedSteps: string[]; liveSteps: string[]; spentMicroUsd: number;
  locationsSheetHold?: unknown; sheets: { role: string; attempt: number; status: string; findings: unknown; imageSha?: string }[];
  savedParentMatches?: boolean;
};
class ProofStop extends Error { constructor(readonly point: { at: string; step?: string; name?: string }) { super('locations_proof_stop'); } }
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const refuse = (reason: string): never => { throw new ReplayEvidenceRefused(reason); };
const denied = (): never => { throw Error('locations_proof_denied'); };
const DENIED_STORAGE: EnginePrivateStorage = { put: async () => denied(), read: async () => denied(), sign: async () => denied() };
const DENIED_PORTS: EngineProviderPorts = { fetch: (async () => denied()) as typeof fetch, openAIKey: denied, anthropicKey: denied, image: denied };

export async function runLocationsSheetProof(input: LocationsProofInput): Promise<LocationsProofOutcome> {
  const replayedSteps: string[] = [], liveSteps: string[] = [], sheets: LocationsProofOutcome['sheets'] = [];
  let spent = 0, savedParentMatches: boolean | undefined;
  const base = { mode: input.mode, replayedSteps, liveSteps, sheets } as const;
  let admitted: ReturnType<typeof admitReplayEvidence>, prepared: unknown;
  try {
    admitted = admitReplayEvidence(input.evidence);
    const preparedBytes = await input.prepared.read();
    if (preparedBytes.length !== input.prepared.bytes || sha256(preparedBytes) !== input.prepared.bytesSha256) refuse('prepared_bytes');
    if (input.mode === 'proof' && (!input.live || !input.profile || !Object.keys(input.profile).length)) refuse('proof_scope');
    if (input.mode === 'fidelity' && (input.live || input.profile)) refuse('fidelity_scope');
    prepared = JSON.parse(preparedBytes.toString('utf8'));
  } catch (error) {
    const reason = error instanceof ReplayEvidenceRefused ? error.reason : engineErrorCode(error);
    return { ...base, status: 'evidence_refused', code: reason, spentMicroUsd: 0 };
  }
  const original = admitted.checkpoint.authority, originalDigest = authorityDigest(original);
  const authority = input.mode === 'proof' ? engineOrderAuthoritySchema.parse({ ...original, ...input.profile }) : original;
  const saved = new Map(input.evidence.receipts.map(receipt => [receipt.step, receipt]));
  const calls: EngineCheckpoint['calls'] = {};
  for (const prior of input.priorCalls ?? []) {
    if (saved.has(prior.step) || calls[prior.step]) refuse(`prior_call:${prior.step}`);
    calls[prior.step] = { wireSha256: prior.wireSha256, requestAssetId: 'proof', resultAssetId: prior.resultAssetId, settled: true, polls: 0, deadlineAt: 0 } as never;
  }
  // Fidelity mirrors the order's own checkpoint (every saved call is settled); proof settles only the reused receipts.
  for (const receipt of input.evidence.receipts)
    calls[receipt.step] = { wireSha256: receipt.wireSha256, requestAssetId: 'proof', resultAssetId: receipt.assetId, settled: true, polls: 0, deadlineAt: 0 } as never;
  const checkpoint = { ...admitted.checkpoint, authority, phase: 'native', calls, outputs: { prepared_source: input.prepared.assetId } } as EngineCheckpoint;
  const memory = new Map<string, unknown>();
  const signal = new AbortController().signal;
  const runtime: EngineRuntime = {
    checkpoint, signal, check() {},
    async call(plan) {
      plan.revalidate?.();
      const step = plan.call.step;
      if (canonicalHash(plan.wire) !== plan.call.wireSha256) refuse('planned_wire_hash');
      const receipt = saved.get(step);
      if (!receipt && (input.priorCalls ?? []).some(prior => prior.step === step)) throw new ProofStop({ at: 'prior_call', step });
      if (receipt) {
        const comparable = input.mode === 'fidelity' ? plan.call.wireSha256
          : canonicalHash({ ...(plan.wire as Record<string, unknown>), authoritySha256: originalDigest });
        if ((plan.wire as { authoritySha256?: unknown }).authoritySha256 === undefined || comparable !== receipt.wireSha256)
          throw new ProofStop({ at: 'wire_changed', step });
        const bytes = await input.evidence.readObject(receipt);
        if (bytes.length !== receipt.bytes || sha256(bytes) !== receipt.bytesSha256) refuse(`receipt_bytes:${step}`);
        const record = JSON.parse(bytes.toString('utf8')) as { wireSha256: string; completed: boolean; result: EngineProviderResult };
        if (canonicalHash(record) !== receipt.receiptSha256 || record.wireSha256 !== receipt.wireSha256 || record.completed !== true ||
            record.result?.estimatedMicroUsd === null) refuse(`receipt_record:${step}`);
        await plan.admitSaved?.(record.result);
        replayedSteps.push(step);
        return record.result;
      }
      const live = input.live;
      if (!live || !live.steps.includes(step)) throw new ProofStop({ at: 'unsettled_call', step });
      if (spent + plan.call.maximumMicroUsd > live.capMicroUsd) throw new ProofStop({ at: 'cap', step });
      checkpoint.calls[step] = { wireSha256: plan.call.wireSha256, requestAssetId: 'proof', settled: false, polls: 0, deadlineAt: 0 } as never;
      let pending: string | undefined, answer: Awaited<ReturnType<typeof plan.execute>>;
      for (;;) {
        answer = await plan.execute(pending, AbortSignal.timeout(15 * 60_000), async () => {});
        if (answer.kind !== 'pending') break;
        if (!answer.id || (pending && pending !== answer.id)) refuse(`pending_id:${step}`);
        pending = answer.id;
        await new Promise(resolve => setTimeout(resolve, live.pollMs ?? 15_000));
      }
      const result = answer.result;
      await live.record(step, plan.wire, result);
      liveSteps.push(step);
      checkpoint.calls[step] = { ...checkpoint.calls[step], settled: true } as never;
      if (result.estimatedMicroUsd === null) throw new ProofStop({ at: 'cost_unknown', step });
      spent += result.estimatedMicroUsd;
      if (result.usable === false) throw engineUnusableResult('engine_worker_provider_result_unusable', result);
      return result;
    },
    async load(name) {
      if (name === 'prepared_source') return structuredClone(prepared);
      return memory.has(name) ? structuredClone(memory.get(name)) : null;
    },
    async result(step) { throw new ProofStop({ at: 'result', name: step }); },
    async save(name, value) {
      if (input.savedParent && name === input.savedParent.name && input.mode === 'fidelity')
        savedParentMatches = canonicalHash(value) === canonicalHash(input.savedParent.value);
      memory.set(name, structuredClone(value));
    },
    async advance(phase) { checkpoint.phase = phase as EngineCheckpoint['phase']; },
  };
  // The focused edit's meter pre-check: the order's real totals before the sheet plus this harness's live spend; never blocked unless
  // a live answer left usage unknown (that stops the proof first).
  const meterDb = { $transaction: async () => ({ blocked: false, logicalCalls: input.orderTotals.logicalCalls + liveSteps.length,
    accountedMicroUsd: input.orderTotals.accountedMicroUsd + spent }) } as unknown as PrismaClient;
  const recipe = createEngineNativeRecipe({ db: meterDb, storage: DENIED_STORAGE, snapshot: admitted.snapshot,
    ports: input.live?.ports ?? DENIED_PORTS,
    observeReferenceSheet: (value: EngineNativeSheetObservation) => sheets.push({ role: value.role, attempt: value.attempt.attempt,
      status: value.attempt.status, imageSha: value.attempt.candidate?.imageSha,
      findings: value.attempt.assessment?.findings.filter(f => f.impact !== 'detail').map(f => ({ requirement: f.requirement, impact: f.impact, note: f.note })) }) });
  const done = () => ({ spentMicroUsd: spent, ...(savedParentMatches !== undefined ? { savedParentMatches } : {}) });
  try {
    await recipe(runtime);
    return { ...base, status: 'stopped', stop: { at: 'completed' }, ...done() };
  } catch (error) {
    if (error instanceof ProofStop) return { ...base, status: 'stopped', stop: error.point, ...done() };
    if (error instanceof ReplayEvidenceRefused) return { ...base, status: 'evidence_refused', code: error.reason, ...done() };
    const code = engineErrorCode(error);
    const holds = checkpoint as unknown as { locationsSheetHold?: unknown; entitiesSheetHold?: unknown };
    const hold = holds.locationsSheetHold ?? holds.entitiesSheetHold;
    return { ...base, status: hold ? 'held' : 'failed', code, ...(hold ? { locationsSheetHold: hold } : {}), ...done() };
  }
}
export type { ReplayReceipt };
