import 'server-only';
import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { authorityDigest } from './contract';
import { engineUnusableResult, recoverableResponseFailure, type EngineCheckpoint, type EngineProviderResult, type EngineRecipe, type EngineRuntime } from './durable-worker';
import { engineErrorCode } from './failure-policy';
import { engineFailureDiagnosis, type EngineFailureDiagnosis } from './failure-diagnosis';
import { createEngineNativeRecipe } from './native-recipe';
import { admitEngineOrderSnapshot, engineCustomerAuthority, type EngineSnapshotOrder } from './personal-jobs';
import { enginePolicyDigest, engineSpendPolicySchema } from './platform-policy';
import type { EnginePrivateStorage } from './private-storage';
import type { EngineProviderPorts } from './provider-plans';

/**
 * Offline replay of one order's saved paid receipts through the engine's own recipe, to expose the first exception of a stopped order.
 * Everything it reads is evidence the caller supplies (the exported order row, the deployment's spend policy, the bound receipt
 * manifest and the receipt bytes); it verifies every binding first. It never dispatches, reserves, claims, writes or reads a key:
 * a call without a saved receipt, a save and an advance stop the replay where the worker would have needed the provider or the store.
 */
export type ReplayReceipt = { step: string; assetId: string; wireSha256: string; receiptSha256: string; bytesSha256: string; bytes: number };
export type ReplayEvidence = {
  orderId: string; order: EngineSnapshotOrder;
  /** The QA scope the order ran under: its fake-payment QA parent and origin. */
  qa: { parentId: string; origin: string };
  policy: unknown;
  /** From the order's own receipts: the authority digest every claim carries and the queue payment's policy digest. */
  expected: { authoritySha256: string; policySha256: string };
  receipts: ReplayReceipt[];
  readObject: (receipt: ReplayReceipt) => Promise<Buffer>;
};
export type ReplayStopPoint =
  | { at: 'unsettled_call'; step: string; wireBytes: number }
  | { at: 'wire_changed'; step: string; plannedWireSha256: string; savedWireSha256: string }
  | { at: 'save' | 'advance' | 'load' | 'result'; name: string };
export type ReplayOutcome =
  | { status: 'evidence_refused'; reason: string }
  | { status: 'stopped'; stop: ReplayStopPoint; replayedSteps: string[] }
  | { status: 'failed'; code: string; diagnosis: EngineFailureDiagnosis; replayedSteps: string[]; error: unknown }
  | { status: 'completed'; replayedSteps: string[] };

export class ReplayStop extends Error {
  constructor(readonly point: ReplayStopPoint) { super('engine_receipt_replay_stop'); this.name = 'ReplayStop'; }
}
export class ReplayEvidenceRefused extends Error {
  constructor(readonly reason: string) { super('replay_evidence_refused'); this.name = 'ReplayEvidenceRefused'; }
}
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const refuse = (reason: string): never => { throw new ReplayEvidenceRefused(reason); };
const denied = (): never => { throw Error('replay_provider_denied'); };
const DENIED_PORTS: EngineProviderPorts = { fetch: (async () => denied()) as typeof fetch, openAIKey: denied, anthropicKey: denied, image: denied };
const DENIED_STORAGE: EnginePrivateStorage = { put: async () => denied(), read: async () => denied(), sign: async () => denied() };
/** The replay never reads the database; a photo-appearance order would need its photo, which this replay does not take. */
const DENIED_DB = new Proxy({}, { get: () => denied }) as unknown as PrismaClient;

/** The replay's own stop or evidence refusal, also when a driver wrapper (a failed callback) carries it as a cause. */
function inChain<T>(error: unknown, kind: new (...args: never[]) => T): T | undefined {
  const seen = new Set<unknown>();
  for (let current = error; current instanceof Error && !seen.has(current); current = (current as { cause?: unknown }).cause) {
    seen.add(current);
    if (current instanceof kind) return current;
  }
  return undefined;
}

/** Verify the evidence, then build the order's checkpoint exactly as the order started it. */
export function admitReplayEvidence(evidence: ReplayEvidence) {
  const policy = engineSpendPolicySchema.parse(evidence.policy);
  if (enginePolicyDigest(policy) !== evidence.expected.policySha256) refuse('policy_digest');
  if (evidence.order.id !== evidence.orderId) refuse('order_id');
  const { snapshot, inputSha256 } = admitEngineOrderSnapshot(evidence.order, { ...evidence.qa, payment: 'fake' });
  const authority = engineCustomerAuthority(evidence.orderId, snapshot, inputSha256, policy);
  if (authorityDigest(authority) !== evidence.expected.authoritySha256) refuse('authority_digest');
  const steps = new Set<string>();
  for (const receipt of evidence.receipts) {
    if (steps.has(receipt.step) || !authority.budget.steps.some(slot => slot.id === receipt.step)) refuse('receipt_step');
    steps.add(receipt.step);
  }
  const checkpoint = { version: 'engine-site-job/v1', authority, ownerId: snapshot.ownerId, draftId: snapshot.request.draftId,
    snapshotSha256: inputSha256, phase: 'story', calls: {}, outputs: {}, waiting: null } as EngineCheckpoint;
  return { snapshot, checkpoint };
}

/** A read-only runtime over the supplied receipts: each must match the planned wire, its bytes, its receipt hash and its own record. */
export function replayRuntime(checkpoint: EngineCheckpoint, evidence: Pick<ReplayEvidence, 'receipts' | 'readObject'>, replayedSteps: string[]): EngineRuntime {
  const stop = (point: ReplayStopPoint): never => { throw new ReplayStop(point); };
  return {
    checkpoint, signal: new AbortController().signal, check() {},
    async call(plan) {
      plan.revalidate?.();
      const step = plan.call.step;
      if (canonicalHash(plan.wire) !== plan.call.wireSha256) refuse('planned_wire_hash');
      const receipt = evidence.receipts.find(candidate => candidate.step === step);
      if (!receipt) return stop({ at: 'unsettled_call', step, wireBytes: Buffer.byteLength(JSON.stringify(plan.wire)) });
      if (receipt.wireSha256 !== plan.call.wireSha256)
        return stop({ at: 'wire_changed', step, plannedWireSha256: plan.call.wireSha256, savedWireSha256: receipt.wireSha256 });
      const bytes = await evidence.readObject(receipt);
      if (bytes.length !== receipt.bytes || sha256(bytes) !== receipt.bytesSha256) refuse(`receipt_bytes:${step}`);
      const saved = JSON.parse(bytes.toString('utf8')) as { wireSha256: string; completed: boolean; result: EngineProviderResult };
      if (canonicalHash(saved) !== receipt.receiptSha256 || saved.wireSha256 !== receipt.wireSha256 || typeof saved.completed !== 'boolean' ||
          saved.result?.estimatedMicroUsd === null) refuse(`receipt_record:${step}`);
      if (!saved.completed) {
        const cutoff = recoverableResponseFailure(checkpoint.authority, step, saved.completed, saved.result);
        // As the worker replays it: a recognised cutoff, or a known output-limit cut (its typed flag), is that call's own saved failure.
        if (!cutoff.comparisonOutputLimit && !cutoff.pageReviewOutputLimit && !(saved.result.usable === false && saved.result.responsesOutputLimit === true))
          refuse(`receipt_record:${step}`);
        replayedSteps.push(step);
        throw engineUnusableResult('engine_worker_saved_result_unusable', saved.result);
      }
      await plan.admitSaved?.(saved.result);
      replayedSteps.push(step);
      return saved.result;
    },
    async load(name) { return checkpoint.outputs[name] ? stop({ at: 'load', name }) : null; },
    async result(step) { return stop({ at: 'result', name: step }); },
    async save(name) { stop({ at: 'save', name }); },
    async advance(phase) { stop({ at: 'advance', name: phase }); },
  };
}

export async function replayEngineOrderReceipts(evidence: ReplayEvidence,
  recipeFor: (snapshot: ReturnType<typeof admitReplayEvidence>['snapshot']) => EngineRecipe = snapshot =>
    createEngineNativeRecipe({ db: DENIED_DB, storage: DENIED_STORAGE, snapshot, ports: DENIED_PORTS })): Promise<ReplayOutcome> {
  let admitted: ReturnType<typeof admitReplayEvidence>;
  try { admitted = admitReplayEvidence(evidence); }
  catch (error) {
    return { status: 'evidence_refused', reason: inChain(error, ReplayEvidenceRefused)?.reason ?? engineErrorCode(error) };
  }
  const replayedSteps: string[] = [];
  try {
    await recipeFor(admitted.snapshot)(replayRuntime(admitted.checkpoint, evidence, replayedSteps));
    return { status: 'completed', replayedSteps };
  } catch (error) {
    const stop = inChain(error, ReplayStop);
    if (stop) return { status: 'stopped', stop: stop.point, replayedSteps };
    const refused = inChain(error, ReplayEvidenceRefused);
    if (refused) return { status: 'evidence_refused', reason: refused.reason };
    return { status: 'failed', code: engineErrorCode(error), diagnosis: engineFailureDiagnosis(error), replayedSteps, error };
  }
}
