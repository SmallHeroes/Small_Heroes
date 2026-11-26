import 'server-only';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { canonicalHash } from '@/lib/canonical-json';
import { authorityDigest, engineOrderAuthoritySchema, type EngineOrderAuthority } from './contract';
import { engineUnusableResult, type EngineCheckpoint, type EngineProviderResult, type EngineRuntime, type PreparedEngineCall } from './durable-worker';
import { engineErrorCode } from './failure-policy';
import { HOSTED_LOCATIONS_EDIT, HOSTED_LOCATIONS_REVIEW, LOCATIONS_SHEET_DIRECTION_V3, LOCATION_STATE_PLAN_STEP,
  locationsSheetDirectionPolicySchema } from './hosted-locations-policy';
import { locationsProofLedgerRoot } from './locations-proof-ledger';
import { createEngineNativeRecipe, type EngineNativeSheetObservation } from './native-recipe';
import type { EnginePrivateStorage } from './private-storage';
import { engineResponseText, type EngineProviderPorts } from './provider-plans';
import { admitReplayEvidence, ReplayEvidenceRefused, type ReplayEvidence, type ReplayReceipt } from './receipt-replay';

/**
 * Locations-sheet proof of one stopped hosted order, through the engine's own native recipe.
 *
 * - `fidelity` ($0): the order's exact authority; every sheet step must re-plan the exact saved wire and is answered from its saved
 *   receipt, so the recipe re-derives the order's own outcome (for cmwv1j7h: the locations hold) without any provider.
 * - `plan` ($0): the order's authority plus explicit profile additions, without any provider. The run stops at the first step it would
 *   dispatch and reports that step's planned wire hash (to show a code change keeps the exact wire an earlier proof used).
 * - `proof` (paid, capped): the same authority as `plan`. Steps with a saved receipt (the accepted entities sheet) must re-plan the saved
 *   wire except for the authority digest. Only the fixed locations-sheet steps can dispatch (the opted-in state projection, one render and review, then the existing
 *   authorized edit and re-review), and only those the input lists. Before any provider call the runner verifies the step's scope, that the
 *   cap covers the step's full reservation on top of everything already committed, that the step's canonical one-use claim is unused in the
 *   order's ledger, and that its output slot is unused; it then writes the claim exclusively. The ledger is never an input: it is the order's
 *   directory under the machine's one fixed ledger root (`locationsProofLedgerRoot`), so a copied input with fresh folders finds every
 *   earlier claim of the same order, authority, step and wire. Every attempted dispatch keeps its reservation until a
 *   known cost replaces it; an ambiguous answer, an unknown cost, a pending deadline or a failed result write keeps the reservation, leaves
 *   the claim in the ledger (a repeat of that claim is refused before dispatch) and is reported in `attempts`. The order meter's
 *   pre-check of the one focused edit sees the order's real totals at that point plus everything this harness committed (`orderTotals`).
 *
 * The run stops at the first call outside the allowed set (the first page), at a save/advance it cannot serve, or at the recipe's own hold.
 */
export const LOCATIONS_PROOF_STEPS = [LOCATION_STATE_PLAN_STEP.id, 'sheet_locations_0', 'sheet_locations_0_qa', HOSTED_LOCATIONS_EDIT, HOSTED_LOCATIONS_REVIEW] as const;
/** The largest cap one proof run accepts (microUSD). Each succeeding step must fit with the costs already settled. */
export const LOCATIONS_PROOF_MAX_CAP_MICRO_USD = 2_000_000;
export const LOCATIONS_PROOF_CLAIM = 'locations-proof-claim/v1' as const;
/** The canonical one-use claim of one proof dispatch: the order, the proof authority, the step and its exact wire. */
export const locationsProofClaimSha256 = (claim: { orderId: string; authoritySha256: string; step: string; wireSha256: string }) =>
  canonicalHash({ version: LOCATIONS_PROOF_CLAIM, orderId: claim.orderId, authoritySha256: claim.authoritySha256, step: claim.step, wireSha256: claim.wireSha256 });
const DEFAULT_POLL_MS = 15_000, MAX_POLL_MS = 60_000;
const DEFAULT_PENDING_DEADLINE_MS = 20 * 60_000, MAX_PENDING_DEADLINE_MS = 30 * 60_000;
const EXECUTE_TIMEOUT_MS = 15 * 60_000;

export type LocationsProofLive = {
  ports: EngineProviderPorts;
  capMicroUsd: number;
  steps: readonly (typeof LOCATIONS_PROOF_STEPS)[number][];
  /** Absolute directory of this run's result slots (`<step>.result.json`, `<step>.png`). Never the claim ledger. */
  outDir: string;
  pollMs?: number;
  pendingDeadlineMs?: number;
};
export type LocationsProofInput = {
  evidence: ReplayEvidence;
  prepared: { assetId: string; bytesSha256: string; bytes: number; read: () => Promise<Buffer> };
  /** The private repair-parent record, when available: in fidelity mode the re-derived parent must equal it. */
  savedParent?: { name: string; value: unknown };
  mode: 'fidelity' | 'plan' | 'proof';
  profile?: Partial<Pick<EngineOrderAuthority, 'locationsSheetDirectionPolicy'>>;
  live?: LocationsProofLive;
  /** The order's claims and metered estimate before the first locations step (from its own receipts). */
  orderTotals: { logicalCalls: number; accountedMicroUsd: number };
  /**
   * The order's own settled calls before the sheets, exactly as its checkpoint records them (lineage markers such as the story repair's).
   * They are never answered here: the native phase reads its prepared source, and a recipe call to one of them stops the proof.
   */
  priorCalls?: readonly { step: string; wireSha256: string; resultAssetId: string }[];
  /** Revalidate the sole settled projection of the same proof after a deterministic admission fix. */
  settledProjection?: { receiptSha256: string; outcomeSha256: string };
};
export type LocationsProofAttempt = {
  step: string; claimSha256: string; wireSha256: string; reservedMicroUsd: number; polls: number; pendingId?: string;
  status: 'dispatched' | 'pending' | 'ambiguous' | 'cost_unknown' | 'record_failed' | 'settled';
  estimatedMicroUsd?: number | null; code?: string;
};
export type LocationsProofOutcome = {
  mode: 'fidelity' | 'plan' | 'proof';
  status: 'held' | 'stopped' | 'failed' | 'evidence_refused';
  code?: string; stop?: { at: string; step?: string; name?: string; wireSha256?: string };
  replayedSteps: string[]; liveSteps: string[];
  /** Known costs plus every reservation an attempt still holds; the cap is enforced against this number. */
  spentMicroUsd: number;
  /** Plan and proof: the digest of the proof authority (the order's plus the profile), carried by every claim. */
  authoritySha256?: string;
  /** Proof: the order's claim ledger, derived from the fixed root and the order. */
  ledgerDir?: string;
  attempts?: LocationsProofAttempt[];
  settledProjection?: Pick<LocationsProofAttempt, 'claimSha256' | 'wireSha256'> & { estimatedMicroUsd: number };
  locationsSheetHold?: unknown; sheets: { role: string; attempt: number; status: string; findings: unknown; imageSha?: string }[];
  savedParentMatches?: boolean;
};
class ProofStop extends Error {
  constructor(readonly point: { at: string; step?: string; name?: string; wireSha256?: string }) { super('locations_proof_stop'); }
}
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const refuse = (reason: string): never => { throw new ReplayEvidenceRefused(reason); };
const denied = (): never => { throw Error('locations_proof_denied'); };
const DENIED_STORAGE: EnginePrivateStorage = { put: async () => denied(), read: async () => denied(), sign: async () => denied() };
const DENIED_PORTS: EngineProviderPorts = { fetch: (async () => denied()) as typeof fetch, openAIKey: denied, anthropicKey: denied, image: denied };

const hex64 = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const absolute = z.string().min(1).max(1024).refine(value => path.isAbsolute(value), 'absolute path');
/** The scope and limits of a run, checked at the entry point before any evidence, recipe or provider is touched. */
const scopeSchema = z.object({
  mode: z.enum(['fidelity', 'plan', 'proof']),
  profile: z.object({ locationsSheetDirectionPolicy: locationsSheetDirectionPolicySchema }).strict().optional(),
  live: z.object({
    ports: z.custom<EngineProviderPorts>(value => !!value && typeof value === 'object' && typeof (value as { fetch?: unknown }).fetch === 'function'),
    capMicroUsd: z.number().int().positive().max(LOCATIONS_PROOF_MAX_CAP_MICRO_USD),
    steps: z.array(z.enum(LOCATIONS_PROOF_STEPS)).min(1).max(LOCATIONS_PROOF_STEPS.length)
      .refine(steps => new Set(steps).size === steps.length, 'unique steps'),
    outDir: absolute,
    pollMs: z.number().int().positive().max(MAX_POLL_MS).optional(),
    pendingDeadlineMs: z.number().int().positive().max(MAX_PENDING_DEADLINE_MS).optional(),
  }).strict().optional(),
  orderTotals: z.object({ logicalCalls: count, accountedMicroUsd: count }).strict(),
  priorCalls: z.array(z.object({ step: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/), wireSha256: hex64, resultAssetId: z.string().min(1).max(200) }).strict())
    .max(64).optional(),
  settledProjection: z.object({ receiptSha256: hex64, outcomeSha256: hex64 }).strict().optional(),
}).strict().superRefine((value, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
  if (value.mode === 'fidelity' && (value.live || value.profile)) issue('fidelity_scope');
  if (value.mode === 'plan' && (value.live || !value.profile)) issue('plan_scope');
  if (value.mode === 'proof' && (!value.live || !value.profile)) issue('proof_scope');
  if (value.settledProjection && (value.mode === 'fidelity' || value.profile?.locationsSheetDirectionPolicy !== LOCATIONS_SHEET_DIRECTION_V3 ||
      value.live?.steps.includes(LOCATION_STATE_PLAN_STEP.id))) issue('projection_replay_scope');
});

/** The order's claim ledger: `<fixed root>/<orderId>`, independent of every path the input supplies. */
function orderLedgerDir(orderId: string) {
  const root = locationsProofLedgerRoot();
  if (!path.isAbsolute(root) || !/^[A-Za-z0-9_-]{1,100}$/.test(orderId)) refuse('ledger_root');
  return path.join(root, orderId);
}

function admitScope(input: LocationsProofInput) {
  const scope = scopeSchema.safeParse({ mode: input.mode, profile: input.profile, live: input.live, orderTotals: input.orderTotals,
    priorCalls: input.priorCalls, settledProjection: input.settledProjection });
  if (!scope.success) {
    const first = scope.error.issues[0];
    refuse(first.code === z.ZodIssueCode.custom && /_scope$/.test(first.message) ? first.message : `proof_input:${first.path.join('.') || first.message}`);
  }
  // A run's output directory is one slot: a directory that already holds an outcome is never reused. It is never inside the ledger root.
  if (input.live) {
    if (existsSync(path.join(input.live.outDir, 'OUTCOME.json'))) refuse('output_slot_used');
    const fromRoot = path.relative(locationsProofLedgerRoot(), input.live.outDir);
    if (!fromRoot || (!fromRoot.startsWith('..') && !path.isAbsolute(fromRoot))) refuse('output_in_ledger');
    return orderLedgerDir(input.evidence.orderId);
  }
  return input.settledProjection ? orderLedgerDir(input.evidence.orderId) : undefined;
}

export async function runLocationsSheetProof(input: LocationsProofInput): Promise<LocationsProofOutcome> {
  const replayedSteps: string[] = [], liveSteps: string[] = [], sheets: LocationsProofOutcome['sheets'] = [];
  const attempts: LocationsProofAttempt[] = [];
  let settledProjection: LocationsProofOutcome['settledProjection'];
  let committed = 0, savedParentMatches: boolean | undefined;
  const base = { mode: input.mode, replayedSteps, liveSteps, sheets } as const;
  let admitted: ReturnType<typeof admitReplayEvidence>, prepared: unknown, ledgerDir: string | undefined;
  try {
    ledgerDir = admitScope(input);
    admitted = admitReplayEvidence(input.evidence);
    const preparedBytes = await input.prepared.read();
    if (preparedBytes.length !== input.prepared.bytes || sha256(preparedBytes) !== input.prepared.bytesSha256) refuse('prepared_bytes');
    prepared = JSON.parse(preparedBytes.toString('utf8'));
  } catch (error) {
    const reason = error instanceof ReplayEvidenceRefused ? error.reason : engineErrorCode(error);
    return { ...base, status: 'evidence_refused', code: reason, spentMicroUsd: 0, ...(input.mode === 'proof' ? { attempts } : {}) };
  }
  const original = admitted.checkpoint.authority, originalDigest = authorityDigest(original);
  const needsOpening = input.profile?.locationsSheetDirectionPolicy === LOCATIONS_SHEET_DIRECTION_V3 &&
    original.locationsSheetDirectionPolicy !== LOCATIONS_SHEET_DIRECTION_V3;
  const authority = input.mode === 'fidelity' ? original : engineOrderAuthoritySchema.parse({ ...original, ...input.profile,
    ...(needsOpening ? { budget: { ...original.budget, steps: [...original.budget.steps, LOCATION_STATE_PLAN_STEP] } } : {}) });
  const proofDigest = authorityDigest(authority);
  const saved = new Map(input.evidence.receipts.map(receipt => [receipt.step, receipt]));
  const calls: EngineCheckpoint['calls'] = {};
  for (const prior of input.priorCalls ?? []) {
    if (saved.has(prior.step) || calls[prior.step]) refuse(`prior_call:${prior.step}`);
    calls[prior.step] = { wireSha256: prior.wireSha256, requestAssetId: 'proof', resultAssetId: prior.resultAssetId, settled: true, polls: 0, deadlineAt: 0 } as never;
  }
  // Fidelity mirrors the order's own checkpoint (every saved call is settled); plan and proof settle only the reused receipts.
  for (const receipt of input.evidence.receipts)
    calls[receipt.step] = { wireSha256: receipt.wireSha256, requestAssetId: 'proof', resultAssetId: receipt.assetId, settled: true, polls: 0, deadlineAt: 0 } as never;
  const checkpoint = { ...admitted.checkpoint, authority, phase: 'native', calls, outputs: { prepared_source: input.prepared.assetId } } as EngineCheckpoint;
  const memory = new Map<string, unknown>();
  const signal = new AbortController().signal;
  const usedCalls = () => input.orderTotals.logicalCalls + attempts.length + (settledProjection ? 1 : 0);

  async function replayProjection(plan: PreparedEngineCall) {
    const { step, wireSha256, maximumMicroUsd } = plan.call;
    const orderId = input.evidence.orderId;
    const claimSha256 = locationsProofClaimSha256({ orderId, authoritySha256: proofDigest, step, wireSha256 });
    if (!ledgerDir || !input.settledProjection || !plan.admitSaved || checkpoint.calls[step] || settledProjection) refuse('projection_replay_scope');
    const read = (file: string, expectedSha256?: string) => {
      const bytes = readFileSync(file);
      if (expectedSha256 && sha256(bytes) !== expectedSha256) refuse('projection_replay_bytes');
      return JSON.parse(bytes.toString('utf8'));
    };
    const claim = read(path.join(ledgerDir!, `${claimSha256}.claim.json`));
    const closed = read(path.join(ledgerDir!, `${claimSha256}.settled.json`));
    if (claim.version !== LOCATIONS_PROOF_CLAIM || claim.orderId !== orderId || claim.authoritySha256 !== proofDigest ||
        claim.step !== step || claim.wireSha256 !== wireSha256 || claim.reservedMicroUsd !== maximumMicroUsd ||
        !absolute.safeParse(claim.outDir).success || closed.claimSha256 !== claimSha256 || closed.step !== step || closed.usable !== false ||
        !Number.isSafeInteger(closed.estimatedMicroUsd) || closed.estimatedMicroUsd < 0 || closed.estimatedMicroUsd > maximumMicroUsd)
      refuse('projection_replay_claim');
    const previous = read(path.join(claim.outDir, 'OUTCOME.json'), input.settledProjection!.outcomeSha256);
    const record = read(path.join(claim.outDir, `${step}.result.json`), input.settledProjection!.receiptSha256);
    const prior = previous.attempts?.[0];
    if (previous.orderId !== orderId || previous.mode !== 'proof' || previous.authoritySha256 !== proofDigest ||
        previous.status !== 'failed' || previous.code !== 'engine_worker_provider_result_unusable' || previous.attempts?.length !== 1 ||
        previous.liveSteps?.length !== 1 || previous.liveSteps[0] !== step || previous.spentMicroUsd !== closed.estimatedMicroUsd ||
        prior?.status !== 'settled' || prior.claimSha256 !== claimSha256 || prior.step !== step || prior.wireSha256 !== wireSha256 ||
        prior.estimatedMicroUsd !== closed.estimatedMicroUsd || record.claimSha256 !== claimSha256 || record.wireSha256 !== wireSha256 ||
        record.step !== step || record.result?.usable !== false || record.result.output !== null || record.result.estimatedMicroUsd !== closed.estimatedMicroUsd)
      refuse('projection_replay_record');
    // The identical response and its original settlement remain frozen. The current native call must validate the same raw answer.
    const successor = { ...record.result, output: JSON.parse(engineResponseText(record.result.raw)), usable: true } as EngineProviderResult;
    await plan.admitSaved!(successor);
    settledProjection = { claimSha256, wireSha256, estimatedMicroUsd: closed.estimatedMicroUsd };
    committed += closed.estimatedMicroUsd;
    checkpoint.calls[step] = { wireSha256, requestAssetId: 'proof', settled: true, polls: 0, deadlineAt: 0 } as never;
    replayedSteps.push(step);
    return successor;
  }

  /** One dispatch of an allowed locations step, inside the claim, the cap and the result slot. */
  async function dispatch(live: LocationsProofLive, ledger: string, plan: PreparedEngineCall) {
    const step = plan.call.step, wireSha256 = plan.call.wireSha256, reservation = plan.call.maximumMicroUsd;
    if (!(LOCATIONS_PROOF_STEPS as readonly string[]).includes(step) || !(live.steps as readonly string[]).includes(step))
      throw new ProofStop({ at: 'unsettled_call', step, wireSha256 });
    if (!Number.isSafeInteger(reservation) || reservation <= 0) throw new ProofStop({ at: 'reservation_invalid', step });
    if (committed + reservation > live.capMicroUsd || authority.locationsSheetDirectionPolicy === LOCATIONS_SHEET_DIRECTION_V3 &&
        (usedCalls() + 1 > authority.budget.maximumCalls ||
          input.orderTotals.accountedMicroUsd + committed + reservation > authority.budget.maximumMicroUsd)) throw new ProofStop({ at: 'cap', step });
    const claimSha256 = locationsProofClaimSha256({ orderId: input.evidence.orderId, authoritySha256: proofDigest, step, wireSha256 });
    const claimFile = path.join(ledger, `${claimSha256}.claim.json`);
    const resultFile = path.join(live.outDir, `${step}.result.json`), imageFile = path.join(live.outDir, `${step}.png`);
    if (existsSync(claimFile)) throw new ProofStop({ at: 'claim_used', step, wireSha256 });
    if (existsSync(resultFile) || existsSync(imageFile)) throw new ProofStop({ at: 'output_slot_used', step });
    try { mkdirSync(ledger, { recursive: true }); mkdirSync(live.outDir, { recursive: true }); }
    catch { throw new ProofStop({ at: 'ledger_unavailable', step }); }
    try {
      writeFileSync(claimFile, JSON.stringify({ version: LOCATIONS_PROOF_CLAIM, orderId: input.evidence.orderId, authoritySha256: proofDigest,
        step, wireSha256, reservedMicroUsd: reservation, outDir: live.outDir, claimedAt: new Date().toISOString() }, null, 2) + '\n', { flag: 'wx' });
    } catch {
      // The exclusive write is the claim: whoever wrote the file first owns this dispatch.
      throw new ProofStop({ at: 'claim_used', step, wireSha256 });
    }
    // From here the reservation is committed: only a known cost replaces it.
    const attempt: LocationsProofAttempt = { step, claimSha256, wireSha256, reservedMicroUsd: reservation, polls: 0, status: 'dispatched' };
    attempts.push(attempt); liveSteps.push(step); committed += reservation;
    checkpoint.calls[step] = { wireSha256, requestAssetId: 'proof', settled: false, polls: 0, deadlineAt: 0 } as never;
    const pollMs = live.pollMs ?? DEFAULT_POLL_MS, deadline = Date.now() + (live.pendingDeadlineMs ?? DEFAULT_PENDING_DEADLINE_MS);
    let answer: Awaited<ReturnType<PreparedEngineCall['execute']>>;
    for (;;) {
      try {
        answer = await plan.execute(attempt.pendingId, AbortSignal.timeout(Math.max(1, Math.min(EXECUTE_TIMEOUT_MS, deadline - Date.now()))), async () => {});
      } catch (error) {
        attempt.status = 'ambiguous'; attempt.code = engineErrorCode(error);
        throw new ProofStop({ at: 'dispatch_outcome_unknown', step });
      }
      if (answer.kind !== 'pending') break;
      if (!answer.id || (attempt.pendingId && attempt.pendingId !== answer.id)) {
        attempt.status = 'ambiguous'; attempt.code = 'pending_id_changed';
        throw new ProofStop({ at: 'pending_id_changed', step });
      }
      attempt.pendingId = answer.id; attempt.polls += 1; attempt.status = 'pending';
      if (Date.now() + pollMs > deadline) throw new ProofStop({ at: 'pending_deadline', step });
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
    const result = answer.result;
    attempt.estimatedMicroUsd = result.estimatedMicroUsd;
    try {
      writeFileSync(resultFile, JSON.stringify({ step, wireSha256, claimSha256, result }, null, 2) + '\n', { flag: 'wx' });
      const b64 = (result.output as { b64?: unknown } | null)?.b64;
      if (typeof b64 === 'string') writeFileSync(imageFile, Buffer.from(b64, 'base64'), { flag: 'wx' });
    } catch (error) {
      attempt.status = 'record_failed'; attempt.code = engineErrorCode(error);
      throw new ProofStop({ at: 'record_failed', step });
    }
    const known = result.estimatedMicroUsd;
    if (typeof known !== 'number' || !Number.isSafeInteger(known) || known < 0) {
      attempt.status = 'cost_unknown';
      throw new ProofStop({ at: 'cost_unknown', step });
    }
    // A known cost replaces the reservation; one above the reservation counts in full.
    committed += known - reservation; attempt.status = 'settled';
    try {
      writeFileSync(path.join(ledger, `${claimSha256}.settled.json`), JSON.stringify({ claimSha256, step, estimatedMicroUsd: known,
        usable: result.usable !== false, settledAt: new Date().toISOString() }, null, 2) + '\n', { flag: 'wx' });
    } catch (error) {
      attempt.status = 'record_failed'; attempt.code = engineErrorCode(error);
      throw new ProofStop({ at: 'record_failed', step });
    }
    checkpoint.calls[step] = { ...checkpoint.calls[step], settled: true } as never;
    if (known > reservation) throw new ProofStop({ at: 'over_reservation', step });
    if (result.usable === false) throw engineUnusableResult('engine_worker_provider_result_unusable', result);
    return result;
  }

  const runtime: EngineRuntime = {
    checkpoint, signal, check() {},
    async call(plan) {
      plan.revalidate?.();
      const step = plan.call.step;
      if (canonicalHash(plan.wire) !== plan.call.wireSha256) refuse('planned_wire_hash');
      if (input.settledProjection && step === LOCATION_STATE_PLAN_STEP.id) return replayProjection(plan);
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
      if (input.mode !== 'proof' || !input.live || !ledgerDir) throw new ProofStop({ at: 'unsettled_call', step, wireSha256: plan.call.wireSha256 });
      return dispatch(input.live, ledgerDir, plan);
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
  // The focused edit's meter pre-check: the order's real totals before the sheet plus every attempted dispatch and everything committed
  // here; never blocked unless a live answer left usage unknown (that stops the proof first).
  const meterDb = { $transaction: async () => ({ blocked: false, logicalCalls: usedCalls(),
    accountedMicroUsd: input.orderTotals.accountedMicroUsd + committed }) } as unknown as PrismaClient;
  const recipe = createEngineNativeRecipe({ db: meterDb, storage: DENIED_STORAGE, snapshot: admitted.snapshot,
    ports: input.mode === 'proof' && input.live ? input.live.ports : DENIED_PORTS,
    observeReferenceSheet: (value: EngineNativeSheetObservation) => sheets.push({ role: value.role, attempt: value.attempt.attempt,
      status: value.attempt.status, imageSha: value.attempt.candidate?.imageSha,
      findings: value.attempt.assessment?.findings.filter(f => f.impact !== 'detail').map(f => ({ requirement: f.requirement, impact: f.impact, note: f.note })) }) });
  // Plan and proof name the authority their claims carry; fidelity runs the order's own authority and keeps its historical outcome shape.
  const done = () => ({ spentMicroUsd: committed, ...(input.mode !== 'fidelity' ? { authoritySha256: proofDigest } : {}),
    ...(settledProjection ? { settledProjection } : {}),
    ...(input.mode === 'proof' ? { ledgerDir, attempts } : {}),
    ...(savedParentMatches !== undefined ? { savedParentMatches } : {}) });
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
