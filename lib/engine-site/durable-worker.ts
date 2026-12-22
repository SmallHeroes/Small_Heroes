import 'server-only';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import type { Prisma, PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { authorityDigest, engineOrderAuthoritySchema, engineQualityHoldDomain, engineSiteFail, EngineSiteError, type EngineOrderAuthority } from './contract';
import {
  carriedHistoryError, lockEngineOrder, engineCallAuthorityDigest, hasEngineCallClaim, inspectEngineOrderMeter, isCarriedEngineCall,
  readEngineCallPending, readEngineCallPendingLocked, readEngineDispatchUnknownIssueLocked,
  readEngineCallResult, readEngineCallResultLocked,
  recordEngineCallPending, reserveEngineCall, settleEngineCall, type EngineCall,
} from './order-meter';
import { isRetryablePoolerError } from '@/lib/generation-pipeline/atomic-operation';
import { loadEnginePrivateAsset, persistEnginePrivateAsset, readEnginePrivateBytes } from './private-assets';
import type { EnginePrivateStorage } from './private-storage';
import { ENGINE_INFRA_MAX_FAILURES, ENGINE_INFRA_BACKOFF_MS, engineDeterministicFailure, engineErrorCode, engineOwnershipLost,openEngineInfrastructureCase } from './failure-policy';
import { ENGINE_HOSTED_RESPONSES_WAIT_MS } from './current-engine-policy';
import { hostedLocationsHoldSchema } from './hosted-locations-policy';
import { engineFailureDiagnosis, engineFailureDiagnosisSchema } from './failure-diagnosis';
import { createLogger } from '@/lib/logger';
import { pageReviewRetrySlot } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { ENGINE_RESPONSES_OUTPUT_LIMIT, isStoryComparisonStep } from './story-comparison-retry-policy';
import { ENGINE_NARRATION_TRANSIENT, NARRATION_RETRY_POLICY, isNarrationPageStep, narrationTransientEvidence } from './narration-retry-policy';
import { qaFrameSweepRebasedAuthorityMatches } from './qa-frame-sweep-record';
import { ENGINE_DISPATCH_UNKNOWN_CHANGED, ENGINE_DISPATCH_UNKNOWN_LATE_EVIDENCE, sameOrderBoundDepartureFailedWire, sameOrderDispatchUnknown,
  type DispatchUnknownRecord } from './same-order-continuation-policy';
import { qaFrameRepairRebasedAuthorityMatches } from './qa-frame-repair-record';
import { QA_FRAME_SWEEP_REVIEW_FILTERED, qaFrameSweepFilteredResponse, qaFrameSweepFirstReview } from './qa-frame-sweep-policy';
import { nativePageRecheckStep, settledPageRecheckSchema } from './settled-page-recheck-policy';
import { matchesRetainedPageReview, matchesSettledPageRecheckReceipt, nativePageReviewBinding, pageRechecksRetainedByFrame,
  savedPageRecheck } from './settled-page-recheck';
import { auditionUsageCost } from '@/scripts/personal-simple-book-illustrator';

const logger = createLogger({ subsystem: 'engine-site-worker' });

export const ENGINE_CHUNK_BUDGET_MS = 270_000;
export const ENGINE_LONG_BUDGET_MS = 25 * 60_000;
/**
 * The hosted QA queue invocation (app/api/queues/engine-qa-book: maxDuration 800 s, queue visibility 900 s; the lease is budget + 120 s).
 * Every invocation first replays the order's settled calls from its saved receipts, so the first new call only gets what that replay
 * leaves. In the 270 s chunk an image (180 s + 45 s) fits only behind a replay of at most 45 s; on 2026-11-18 the QA order's replay of
 * nine settled calls took about 90 s and its child-anchor repair was deferred in every invocation without a call or an error.
 */
export const ENGINE_QA_QUEUE_BUDGET_MS = 720_000;
/** engine-inline-poll/v1: the hosted QA queue polls a pending review inside one invocation every 15 s (the queue's own poll delay). */
export const ENGINE_QA_INLINE_POLL_MS = 15_000;
/** The time one poll request may take; an inline wait happens only if the wait plus this still fits the provider signal. */
export const ENGINE_INLINE_POLL_REQUEST_MS = 20_000;
const MARGIN_MS = 45_000;
const checkpointSchema = z.object({
  version: z.literal('engine-site-job/v1'), authority: engineOrderAuthoritySchema,
  storyParentAuthority: engineOrderAuthoritySchema.optional(),
  coverParentAuthority: engineOrderAuthoritySchema.optional(),
  appearanceParentAuthority: engineOrderAuthoritySchema.optional(),
  storyReviewParentAuthority: engineOrderAuthoritySchema.optional(),
  storyboardParentAuthority: engineOrderAuthoritySchema.optional(),
  storyboardRepairParentAuthority: engineOrderAuthoritySchema.optional(),
  sameOrderParentAuthorities: z.array(engineOrderAuthoritySchema).min(1).optional(),
  landmarkReviewParentAuthority: engineOrderAuthoritySchema.optional(),
  frameReviewParentAuthority: engineOrderAuthoritySchema.optional(),
  qaFrameSweepParentAuthority: engineOrderAuthoritySchema.optional(),
  qaFrameRepairParentAuthority: engineOrderAuthoritySchema.optional(),
  ownerId: z.string().min(1), draftId: z.string().min(1), snapshotSha256: z.string().length(64),
  phase: z.enum(['story', 'native', 'materialize', 'accept', 'held', 'operator', 'done']),
  progressAt: z.number().int().positive().optional(),
  locationsSheetHold: hostedLocationsHoldSchema.optional(),
  entitiesSheetHold: hostedLocationsHoldSchema.optional(),
  recovery: z.object({ failures: z.number().int().nonnegative(), nextAt: z.number().int().nonnegative(),
    resumePhase: z.enum(['story','native','materialize','accept']).optional() }).strict().optional(),
  /** The original exception behind the latest held write (stop code in lastError); progress clears it. */
  failure: engineFailureDiagnosisSchema.optional(),
  calls: z.record(z.object({ wireSha256: z.string().length(64), requestAssetId: z.string().uuid(),
    preparedBeforeClaim: z.literal(true).optional(),
    pendingId: z.string().optional(), deadlineAt: z.number().int().positive(), polls: z.number().int().nonnegative(),
    resultAssetId: z.string().uuid().optional(), settled: z.boolean() }).strict()),
  settledPageRechecks: z.record(z.string().refine(step => !!nativePageRecheckStep(step)), settledPageRecheckSchema).optional(),
  outputs: z.record(z.string().uuid()), waiting: z.object({ step: z.string(), requiredMs: z.number() }).strict().nullable(),
}).strict().superRefine(({ authority, storyParentAuthority, coverParentAuthority, appearanceParentAuthority, storyReviewParentAuthority, storyboardParentAuthority, storyboardRepairParentAuthority, sameOrderParentAuthorities, landmarkReviewParentAuthority, frameReviewParentAuthority, qaFrameSweepParentAuthority, qaFrameRepairParentAuthority }, ctx) => {
  // The same-order chain: one parent authority per generation, in order; parent i is the exact held authority of generation i+1, with
  // exactly the i earlier bindings and every fixed continuation the successor keeps.
  const chain = authority.sameOrderContinuations ?? [];
  if ((sameOrderParentAuthorities?.length ?? 0) !== chain.length || (sameOrderParentAuthorities ?? []).some((parent, i) =>
      parent.orderId !== authority.orderId || authorityDigest(parent) !== chain[i].parentAuthoritySha256 ||
      canonicalHash(parent.sameOrderContinuations ?? []) !== canonicalHash(chain.slice(0, i))))
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['sameOrderParentAuthorities'], message: 'same_order_continuation_parent_changed' });
  // The storyboard-repair successor's parent is the exact held storyboard successor; both its bindings are inherited unchanged.
  if (authority.storyboardRepairContinuation ? !storyboardRepairParentAuthority || storyboardRepairParentAuthority.storyboardRepairContinuation ||
      !storyboardRepairParentAuthority.storyboardContinuation || storyboardRepairParentAuthority.orderId !== authority.orderId ||
      canonicalHash(storyboardRepairParentAuthority.storyboardContinuation) !== canonicalHash(authority.storyboardContinuation ?? null) ||
      canonicalHash(storyboardRepairParentAuthority.storyReviewContinuation ?? null) !== canonicalHash(authority.storyReviewContinuation ?? null) ||
      authorityDigest(storyboardRepairParentAuthority) !== authority.storyboardRepairContinuation.parentAuthoritySha256 : storyboardRepairParentAuthority !== undefined)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyboardRepairParentAuthority'], message: 'storyboard_repair_continuation_parent_changed' });
  // The storyboard successor's parent is the exact held authority; a story-review binding it carried is kept unchanged by the successor.
  if (authority.storyboardContinuation ? !storyboardParentAuthority || storyboardParentAuthority.storyboardContinuation ||
      storyboardParentAuthority.orderId !== authority.orderId ||
      canonicalHash(storyboardParentAuthority.storyReviewContinuation ?? null) !== canonicalHash(authority.storyReviewContinuation ?? null) ||
      authorityDigest(storyboardParentAuthority) !== authority.storyboardContinuation.parentAuthoritySha256 : storyboardParentAuthority !== undefined)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyboardParentAuthority'], message: 'storyboard_continuation_parent_changed' });
  if (authority.storyReviewContinuation ? !storyReviewParentAuthority || storyReviewParentAuthority.storyReviewContinuation ||
      storyReviewParentAuthority.orderId !== authority.orderId ||
      authorityDigest(storyReviewParentAuthority) !== authority.storyReviewContinuation.parentAuthoritySha256 : storyReviewParentAuthority !== undefined)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyReviewParentAuthority'], message: 'story_review_continuation_parent_changed' });
  if (authority.storyContinuation ? !storyParentAuthority || storyParentAuthority.storyContinuation ||
      storyParentAuthority.orderId !== authority.orderId ||
      authorityDigest(storyParentAuthority) !== authority.storyContinuation.parentAuthoritySha256 : storyParentAuthority !== undefined)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['storyParentAuthority'], message: 'story_continuation_parent_changed' });
  if (authority.coverContinuation ? !coverParentAuthority || coverParentAuthority.coverContinuation ||
      coverParentAuthority.orderId !== authority.orderId ||
      authorityDigest(coverParentAuthority) !== authority.coverContinuation.parentAuthoritySha256
    : coverParentAuthority !== undefined)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['coverParentAuthority'], message: 'cover_continuation_parent_changed' });
  if (authority.appearanceContinuation ? !appearanceParentAuthority || appearanceParentAuthority.appearanceContinuation ||
      appearanceParentAuthority.orderId !== authority.orderId ||
      authorityDigest(appearanceParentAuthority) !== authority.appearanceContinuation.parentAuthoritySha256 : appearanceParentAuthority !== undefined)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['appearanceParentAuthority'], message: 'appearance_continuation_parent_changed' });
  if (authority.landmarkReviewContinuation ? !landmarkReviewParentAuthority || landmarkReviewParentAuthority.landmarkReviewContinuation ||
      landmarkReviewParentAuthority.orderId !== authority.orderId ||
      authorityDigest(landmarkReviewParentAuthority) !== authority.landmarkReviewContinuation.parentAuthoritySha256 : landmarkReviewParentAuthority !== undefined)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['landmarkReviewParentAuthority'], message: 'landmark_review_continuation_parent_changed' });
  if (authority.frameReviewContinuation ? !frameReviewParentAuthority || frameReviewParentAuthority.frameReviewContinuation ||
      frameReviewParentAuthority.orderId !== authority.orderId ||
      authorityDigest(frameReviewParentAuthority) !== authority.frameReviewContinuation.parentAuthoritySha256 : frameReviewParentAuthority !== undefined)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['frameReviewParentAuthority'], message: 'frame_review_continuation_parent_changed' });
  if (authority.qaFrameSweep ? !qaFrameSweepParentAuthority ||
      !qaFrameSweepRebasedAuthorityMatches(qaFrameRepairParentAuthority ?? authority, qaFrameSweepParentAuthority) ||
      authorityDigest(qaFrameSweepParentAuthority) !== authority.qaFrameSweep.parentAuthoritySha256 : qaFrameSweepParentAuthority !== undefined)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['qaFrameSweepParentAuthority'], message: 'qa_frame_sweep_parent_changed' });
  if (authority.qaFrameRepair ? !qaFrameRepairParentAuthority ||
      !qaFrameRepairRebasedAuthorityMatches(authority, qaFrameRepairParentAuthority) : qaFrameRepairParentAuthority !== undefined)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['qaFrameRepairParentAuthority'], message: 'qa_frame_repair_parent_changed' });
});
export type EngineCheckpoint = z.infer<typeof checkpointSchema>;
export type EngineProviderResult = { output: unknown; raw: unknown; estimatedMicroUsd: number | null;
  usage?: { inputTokens: number; outputTokens: number }; model?: string; usable?: boolean; responsesOutputLimit?: true;
  sweepReviewFiltered?: true;
  /** narration-retry/v1: a received transient HTTP status without audio (prepareEngineNarration). */
  narrationTransient?: true };
/** `narrationTransient`: the caller's re-derived classification (recoverableResponseFailure), never the stored flag alone. */
/** dispatch-unknown-spent/v1: the recorded page review whose outcome is unknowable, as the worker and readmission both raise it. */
export const ENGINE_DISPATCH_UNKNOWN_SPENT = 'engine_dispatch_outcome_unknown_spent' as const;
export const engineDispatchUnknownSpent = () => Object.assign(new EngineSiteError('engine_worker_saved_result_unusable'),
  { cause: new EngineSiteError(ENGINE_DISPATCH_UNKNOWN_SPENT) });
export function engineUnusableResult(code: 'engine_worker_provider_result_unusable' | 'engine_worker_saved_result_unusable',
  result: EngineProviderResult, narrationTransient = false, sweepReviewFiltered = false) {
  const error = new EngineSiteError(code);
  if (narrationTransient) return Object.assign(error, { cause: new EngineSiteError(ENGINE_NARRATION_TRANSIENT) });
  if (sweepReviewFiltered) return Object.assign(error, { cause: new EngineSiteError(QA_FRAME_SWEEP_REVIEW_FILTERED) });
  return result.responsesOutputLimit ? Object.assign(error, { cause: new EngineSiteError(ENGINE_RESPONSES_OUTPUT_LIMIT) }) : error;
}

/**
 * storyboard-terminal-departure/v1: the ONE spent, output-cut bound repair a same-order chain record names (its step and exact wire), with its
 * saved answer as the provider cut it: not completed, unusable, the typed output-limit flag and a known integer cost. The worker, the receipt
 * readmission and the in-memory replay all use this same predicate and replay it as its own saved failure; anything else keeps its refusal.
 */
export function engineRecordedBoundCut(authority: EngineOrderAuthority, step: string, wireSha256: string, completed: boolean,
  result: EngineProviderResult | undefined) {
  return sameOrderBoundDepartureFailedWire(authority.sameOrderContinuations, step) === wireSha256 && completed === false &&
    result?.usable === false && result.responsesOutputLimit === true && typeof result.estimatedMicroUsd === 'number' &&
    Number.isSafeInteger(result.estimatedMicroUsd) && result.estimatedMicroUsd >= 0;
}
/** Typed dispositions for bounded repeats and billed QA survey findings. */
export function recoverableResponseFailure(authority: EngineOrderAuthority, step: string, completed: boolean, result: EngineProviderResult | undefined,
  wireSha256?: string) {
  if (completed || result?.usable !== false) return {};
  if (result.narrationTransient === true)
    return authority.narrationRetryPolicy === NARRATION_RETRY_POLICY && isNarrationPageStep(step) && narrationTransientEvidence(result, wireSha256)
      ? { narrationTransientFailure: true as const } : {};
  if (typeof result.estimatedMicroUsd !== 'number' || !Number.isSafeInteger(result.estimatedMicroUsd) || result.estimatedMicroUsd < 0) return {};
  if (result.sweepReviewFiltered === true && !result.responsesOutputLimit && result.output === null &&
      authority.qaFrameSweep && qaFrameSweepFirstReview(authority.qaFrameSweep.pageNumber, step)) {
    const filtered = qaFrameSweepFilteredResponse(result.raw);
    if (filtered && auditionUsageCost(filtered.usage, 'sol') === result.estimatedMicroUsd)
      return { sweepReviewFiltered: true as const };
  }
  if (result.responsesOutputLimit !== true) return {};
  if (authority.storyComparisonOutputRetryPolicy && isStoryComparisonStep(step)) return { comparisonOutputLimit: true as const };
  if (authority.savedPageRecoveryPolicy && pageReviewRetrySlot(step, authority.pageDeliveryPolicy)) return { pageReviewOutputLimit: true as const };
  return {};
}
export type PreparedEngineCall = { call: EngineCall; wire: unknown; requiredMs: number;
  admitSaved?: (result: EngineProviderResult) => void | Promise<void>;
  completionDeadlineMs?: number;
  responseQueueTiming?: import('./responses-queue-policy').ResponseQueueTiming;
  /** Call assertDispatch exactly once after local preparation and immediately before the first provider I/O. */
  execute: (pendingId: string | undefined, signal: AbortSignal, assertDispatch: () => Promise<void>) => Promise<
    { kind: 'pending'; id: string; raw: unknown } | { kind: 'completed'; result: EngineProviderResult }>;
  revalidate?: () => void };
export type EngineRuntime = {
  call(plan: PreparedEngineCall): Promise<EngineProviderResult>;
  load(name: string): Promise<unknown | null>;
  result(step: string): Promise<EngineProviderResult>;
  save(name: string, output: unknown): Promise<void>;
  advance(phase: EngineCheckpoint['phase']): Promise<void>;
  check(): void; signal: AbortSignal; checkpoint: EngineCheckpoint;
};
export type EngineRecipe = (runtime: EngineRuntime) => Promise<void>;
const valueHash = (input: unknown) => canonicalHash(input);
function matchesDispatchUnknownCheckpoint(call: EngineCheckpoint['calls'][string] | undefined, record: DispatchUnknownRecord) {
  return !!call && call.preparedBeforeClaim === true && !call.settled && call.pendingId === undefined && call.resultAssetId === undefined &&
    call.requestAssetId === record.requestAssetId && call.wireSha256 === record.wireSha256;
}
function parseCache(cache: unknown): EngineCheckpoint {
  return checkpointSchema.parse(z.object({ engineSite: checkpointSchema }).passthrough().parse(cache).engineSite);
}
export { parseCache as parseEngineCheckpoint };

/** The caller already holds the Order row. This lock order is shared with meter/refund/delivery. */
async function lockJobLease(tx: Prisma.TransactionClient, orderId: string, workerId: string, now: Date) {
  const jobs = await tx.$queryRaw<Array<{ lockedBy: string | null; leaseExpiresAt: Date | null }>>`
    SELECT "lockedBy", "leaseExpiresAt" FROM "GenerationJob" WHERE "orderId"=${orderId} FOR UPDATE`;
  if (jobs.length !== 1 || jobs[0].lockedBy !== workerId || !jobs[0].leaseExpiresAt ||
      new Date(jobs[0].leaseExpiresAt).getTime() <= now.getTime()) engineSiteFail('engine_worker_lease_lost');
}

/** All worker writes check both nonce and unexpired lease. */
export async function engineLeaseWrite(db: PrismaClient, orderId: string, workerId: string,
  work: (tx: Prisma.TransactionClient) => Promise<void>, now = new Date()) {
  return db.$transaction(async tx => {
    const orders = await tx.$queryRaw<Array<{ status: string; deliveryHoldReason: string | null; manualReviewRequired: boolean }>>`
      SELECT "status"::text AS status, "deliveryHoldReason", "manualReviewRequired" FROM "Order" WHERE id=${orderId} FOR UPDATE`;
    if (orders.length !== 1 || !['paid', 'generating'].includes(orders[0].status) || orders[0].deliveryHoldReason !== null ||
        orders[0].manualReviewRequired)
      engineSiteFail('engine_worker_order_ineligible');
    await lockJobLease(tx, orderId, workerId, now);
    await work(tx);
  });
}

function waitAbortable(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
    signal.addEventListener('abort', done, { once: true });
  });
}

/** One job, two invocation envelopes. A stale/ambiguous call is never dispatched again. */
export async function runEngineDurableInvocation(db: PrismaClient, orderId: string, options: {
  executor: 'chunk' | 'long'; storage: EnginePrivateStorage; recipe: EngineRecipe;
  assertAdmission: (authority: EngineOrderAuthority) => Promise<void>; signal?: AbortSignal; now?: () => number;
  /** A chunk invocation with a longer host limit (the hosted QA queue). The long executor keeps its own budget. */
  invocationBudgetMs?: number;
  /** engine-inline-poll/v1: poll a pending provider id inside the invocation at this interval. Unset keeps the yield per poll. */
  inlinePollMs?: number;
  /** engine-multi-call/v1: keep dispatching new calls while the budget fits the next one (the hosted QA queue). Unset keeps one per invocation. */
  multiCall?: boolean;
}) {
  if (options.invocationBudgetMs !== undefined && (options.executor !== 'chunk' || !Number.isInteger(options.invocationBudgetMs) ||
      options.invocationBudgetMs < ENGINE_CHUNK_BUDGET_MS || options.invocationBudgetMs >= ENGINE_LONG_BUDGET_MS)) engineSiteFail('engine_worker_budget_invalid');
  const now = options.now ?? Date.now, start = now();
  const maximumMs = options.executor === 'long' ? ENGINE_LONG_BUDGET_MS : options.invocationBudgetMs ?? ENGINE_CHUNK_BUDGET_MS;
  // A step longer than this chunk invocation waits for the long executor; the long executor keeps the ordinary chunk boundary.
  const chunkMs = options.executor === 'long' ? ENGINE_CHUNK_BUDGET_MS : maximumMs;
  const workerId = randomUUID(), expiry = new Date(start + maximumMs + 120_000);
  const initial = await db.generationJob.findUnique({ where: { orderId } });
  if (!initial) engineSiteFail('engine_worker_job_missing');
  const checkpoint = parseCache(initial.pipelineCache), authority = checkpoint.authority;
  if (authority.orderId !== orderId) engineSiteFail('engine_worker_authority_mismatch');
  // This opt-in clock is implemented by the local journal only. Refuse before claiming a SQL lease.
  if (authority.responsesQueuePolicy) engineSiteFail('engine_worker_queue_policy_local_only');
  if (options.executor === 'chunk' && checkpoint.waiting && checkpoint.waiting.requiredMs > chunkMs)
    return { kind: 'long_step_required' as const, step: checkpoint.waiting.step };
  // Order first, then job: review/publication and terminal actions share this same fence.
  const claimed = await db.$transaction(async tx => {
    const orders = await tx.$queryRaw<Array<{ status: string; deliveryHoldReason: string | null; manualReviewRequired: boolean }>>`
      SELECT status::text AS status, "deliveryHoldReason", "manualReviewRequired" FROM "Order" WHERE id=${orderId} FOR UPDATE`;
    if (orders.length !== 1 || !['paid', 'generating'].includes(orders[0].status) || orders[0].deliveryHoldReason !== null || orders[0].manualReviewRequired)
      return { count: 0 };
    if (checkpoint.recovery && checkpoint.recovery.nextAt > start) return { count: 0 };
    return tx.generationJob.updateMany({ where: { orderId, status: { in: ['pending', 'running'] },
      currentStage: { notIn: ['done', 'failed', 'engine_site_accept', 'engine_site_review', 'engine_site_operator', 'engine_site_terminal'] },
      OR: [{ lockedBy: null }, { leaseExpiresAt: { lt: new Date(start) } }] },
      data: { lockedBy: workerId, leaseExpiresAt: expiry, status: 'running', startedAt: new Date(start) } });
  });
  if (claimed.count !== 1) return { kind: 'busy' as const };
  try {
    const freshJob = await db.generationJob.findUnique({ where: { orderId } });
    const freshCheckpoint = parseCache(freshJob?.pipelineCache);
    if (authorityDigest(freshCheckpoint.authority) !== authorityDigest(authority)) engineSiteFail('engine_worker_authority_mismatch');
    Object.assign(checkpoint, freshCheckpoint);
  } catch (error) {
    await db.generationJob.updateMany({ where: { orderId, lockedBy: workerId }, data: { lockedBy: null, leaseExpiresAt: new Date(now()) } });
    throw error;
  }
  let pause: 'chunk' | 'long' | 'pending' | null = null, freshCalls = 0;
  let heartbeatFailure: { cause: unknown } | undefined;
  const controller = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const yielded = Object.assign(Error('engine_worker_yield'), { code: 'audition_cancelled' });
  const check = () => {
    if (pause) throw yielded;
    if (signal.aborted) throw Object.assign(new EngineSiteError('engine_worker_cancelled'), heartbeatFailure);
  };
  const fence = async () => {
    check(); await options.assertAdmission(authority);
    await engineLeaseWrite(db, orderId, workerId, async () => {}, new Date(now())); check();
  };
  const persist = async () => engineLeaseWrite(db, orderId, workerId, async tx => {
    await tx.generationJob.update({ where: { orderId }, data: { pipelineCache: { engineSite: checkpoint } as unknown as Prisma.InputJsonValue,
      currentStage: checkpoint.waiting ? 'engine_site_long' : `engine_site_${checkpoint.phase}` } });
  }, new Date(now()));
  const progress = () => { delete checkpoint.recovery; delete checkpoint.failure; checkpoint.progressAt = now(); };
  const privateJson = async (value: unknown) => {
    await fence();
    const asset = await persistEnginePrivateAsset(db, options.storage, { ownerId: checkpoint.ownerId, draftId: checkpoint.draftId,
      orderId, kind: 'receipt', contentType: 'application/json' }, Buffer.from(JSON.stringify(value), 'utf8'));
    await fence(); return asset.assetId;
  };
  const readJson = async (id: string) => {
    const asset = await loadEnginePrivateAsset(db, id);
    if (asset.orderId !== orderId || asset.ownerId !== checkpoint.ownerId || asset.kind !== 'receipt') engineSiteFail('engine_worker_asset_mismatch');
    return JSON.parse((await readEnginePrivateBytes(options.storage, asset)).toString('utf8'));
  };
  // Heartbeat is fenced; loss aborts the provider signal. The lease is longer than the entire invocation even if timers stall.
  const renewLease = () => engineLeaseWrite(db, orderId, workerId, async tx => {
    await tx.generationJob.update({ where: { orderId }, data: { leaseExpiresAt: new Date(now() + maximumMs + 120_000) } });
  }, new Date(now()));
  let heartbeatInFlight = false;
  const heartbeat = setInterval(() => {
    if (heartbeatInFlight || signal.aborted) return;
    heartbeatInFlight = true;
    void renewLease().catch(error => {
      // Renewing the same fenced lease is safe after one ambiguous pooler error.
      if (isRetryablePoolerError(error) && !signal.aborted) return renewLease();
      throw error;
    }).catch(cause => {
      // heartbeat-transient-tolerance/v1: the initial lease already outlives the whole invocation, and every write and the dispatch
      // gate run their own fenced lease check. A transient database error on the renewal is therefore not an ownership loss; aborting
      // here only cut a paid call between its claim and its provider id (order cmx64vmh, page_6_0_qa, P2028 x2 → outcome unknown).
      // Only a definitive loss (or a non-transient error) still aborts; the next heartbeat retries a transient one.
      if (isRetryablePoolerError(cause) && !signal.aborted && now() < expiry.getTime() - 60_000) return;
      heartbeatFailure = { cause }; controller.abort();
    }).finally(() => { heartbeatInFlight = false; });
  }, 20_000);
  // A parked native prefix must replay byte-for-byte before this successor can dispatch new work in the page phase.
  const through = Math.max(-1, ...(authority.sameOrderContinuations ?? []).flatMap(binding => {
    const frame = binding.settledPageRecheck && nativePageRecheckStep(binding.settledPageRecheck.step)?.[1];
    return frame === undefined ? [] : [Number(frame)];
  }));
  const prefixToReplay = new Set(Array.from({ length: through + 1 }, (_, frame) => `native_page_${frame}`));
  const runtime: EngineRuntime = {
    check, signal, checkpoint,
    async load(name) { await fence(); return checkpoint.outputs[name] ? readJson(checkpoint.outputs[name]) : null; },
    async result(step) {
      await fence();
      const recorded = await readEngineCallResult(db, authority, step);
      if (!recorded?.completed || !recorded.privateResultAssetId || recorded.estimatedMicroUsd === null) engineSiteFail('engine_worker_result_unavailable');
      if (isCarriedEngineCall(authority, step) &&
          (checkpoint.calls[step]?.resultAssetId !== recorded.privateResultAssetId || checkpoint.calls[step]?.wireSha256 !== recorded.wireSha256))
        engineSiteFail(carriedHistoryError(authority));
      const saved = await readJson(recorded.privateResultAssetId);
      if (valueHash(saved) !== recorded.receiptSha256 || saved.wireSha256 !== recorded.wireSha256 || !saved.completed)
        engineSiteFail('engine_worker_result_changed');
      return saved.result as EngineProviderResult;
    },
    async save(name, value) {
      check();
      const existing = checkpoint.outputs[name];
      if (existing) {
        if (valueHash(await readJson(existing)) !== valueHash(value)) engineSiteFail('engine_worker_output_changed');
        prefixToReplay.delete(name);
      }
      const assetId = existing ?? await privateJson(value);
      let addedRecheck = false;
      for (const { proof, attempt, contextSha } of pageRechecksRetainedByFrame(checkpoint, name, value, assetId)) {
        const prior = checkpoint.settledPageRechecks?.[proof.step];
        if (prior && valueHash(prior) !== valueHash(proof)) engineSiteFail('engine_settled_page_recheck_evidence_changed');
        if (prior) continue;
        const recorded = await readEngineCallResult(db, authority, proof.step);
        if (!recorded || recorded.completed || !matchesSettledPageRecheckReceipt(proof, recorded, await readJson(proof.resultAssetId))) continue;
        const original = proof.step.slice(0, -1), identity = proof.step.replace(/_qa2$/, '_identity');
        const readBinding = async (step: string) => {
          const call = checkpoint.calls[step];
          if (!call?.settled) return;
          const request = await readJson(call.requestAssetId);
          if (request.authoritySha256 !== engineCallAuthorityDigest(authority, step) || request.call?.step !== step ||
              request.call.wireSha256 !== call.wireSha256 || valueHash(request.wire) !== call.wireSha256) return;
          return nativePageReviewBinding(request.wire);
        };
        const [first, repeat, primary, measured] = await Promise.all([
          readBinding(original), readBinding(proof.step), runtime.result(original), runtime.result(identity),
        ]);
        if (!matchesRetainedPageReview(attempt, contextSha, first, repeat, primary, measured))
          engineSiteFail('engine_settled_page_recheck_evidence_changed');
        (checkpoint.settledPageRechecks ??= {})[proof.step] = proof;
        addedRecheck = true;
      }
      if (existing && !addedRecheck) return;
      checkpoint.outputs[name] = assetId;
      progress();
      await persist();
    },
    async advance(phase) { check(); if(checkpoint.phase!==phase)progress(); checkpoint.phase = phase; checkpoint.waiting = null; await persist(); },
    async call(plan) {
      await fence();
      const call = { ...plan.call };
      const { step, wireSha256 } = call;
      const callSha256 = valueHash(call);
      const validatePlan = () => {
        plan.revalidate?.();
        if (valueHash(plan.wire) !== wireSha256 || valueHash(plan.call) !== callSha256) engineSiteFail('engine_worker_wire_changed');
      };
      validatePlan();
      if(plan.responseQueueTiming||authority.responsesQueuePolicy)engineSiteFail('engine_worker_queue_policy_local_only');
      const wire = plan.wire as { endpoint?: string; version?: string; hostedResponsesWaitPolicy?: string } | null;
      const hostedWait = authority.hostedResponsesWaitPolicy !== undefined && wire?.endpoint === 'https://api.openai.com/v1/responses';
      if (hostedWait && (wire.version !== 'engine-site-responses/v2' || wire.hostedResponsesWaitPolicy !== authority.hostedResponsesWaitPolicy))
        engineSiteFail('engine_worker_response_wait_policy_changed');
      const prior = checkpoint.calls[step];
      if (prior && prior.wireSha256 !== wireSha256) engineSiteFail('engine_worker_call_changed');
      if (isCarriedEngineCall(authority, step)) {
        const changed = carriedHistoryError(authority);
        // dispatch-unknown-spent/v1: the ONE claimed page review a chain record names (exact wire) whose outcome is unknowable. Re-verified
        // here, before any new dispatch: still exactly the record's prepared claim with no provider id and no result, and its saved request
        // is this wire and reserve. It is never re-sent; it raises the typed unknown outcome the page-review caller routes to the page's
        // existing `_qa2` slot, which repeats this exact wire once. A late provider id or result fails closed (reconciliation decides).
        const unknown = sameOrderDispatchUnknown(authority.sameOrderContinuations, step);
        if (unknown && unknown.wireSha256 === wireSha256) {
          if (!matchesDispatchUnknownCheckpoint(prior, unknown) || call.maximumMicroUsd !== unknown.reserveMicroUsd)
            engineSiteFail(ENGINE_DISPATCH_UNKNOWN_CHANGED);
          // Late evidence (a provider id or result for this claim) is the typed late-evidence refusal, read under the Order lock by key only
          // (never revalidated under this successor's authority), parked for immediate operator reconciliation (Codex R2 P2).
          await db.$transaction(async tx => {
            await lockEngineOrder(tx, orderId);
            const issue = await readEngineDispatchUnknownIssueLocked(tx, authority, unknown);
            if (issue) engineSiteFail(issue);
          });
          const request = await readJson(unknown.requestAssetId);
          if (request.authoritySha256 !== engineCallAuthorityDigest(authority, step) || valueHash(request.wire) !== wireSha256 ||
              valueHash(request.call) !== callSha256) engineSiteFail(ENGINE_DISPATCH_UNKNOWN_CHANGED);
          throw engineDispatchUnknownSpent();
        }
        if (!prior?.settled || !prior.resultAssetId || !plan.admitSaved) engineSiteFail(changed);
        const recheck = savedPageRecheck(checkpoint, step);
        if (recheck) {
          const recorded = await readEngineCallResult(db, authority, step);
          const saved = await readJson(recheck.resultAssetId);
          if (!recorded || !matchesSettledPageRecheckReceipt(recheck, recorded, saved)) engineSiteFail(changed);
          throw engineUnusableResult('engine_worker_saved_result_unusable', saved.result);
        }
        // storyboard-terminal-departure/v1: the ONE spent bound repair a chain record names (its exact wire) replays as its own saved output
        // cut, verified from its settlement and receipt; it is never re-bought. Every other carried failure keeps the history stop.
        if (sameOrderBoundDepartureFailedWire(authority.sameOrderContinuations, step) === wireSha256) {
          const recorded = await readEngineCallResult(db, authority, step);
          if (!recorded || recorded.completed || recorded.wireSha256 !== wireSha256 || recorded.privateResultAssetId !== prior.resultAssetId ||
              recorded.estimatedMicroUsd === null) engineSiteFail(changed);
          const saved = await readJson(prior.resultAssetId);
          if (valueHash(saved) !== recorded.receiptSha256 || saved.wireSha256 !== wireSha256 || saved.result?.estimatedMicroUsd !== recorded.estimatedMicroUsd ||
              !engineRecordedBoundCut(authority, step, wireSha256, saved.completed, saved.result)) engineSiteFail(changed);
          throw engineUnusableResult('engine_worker_saved_result_unusable', saved.result);
        }
        const result = await runtime.result(step);
        if (!result.usable) engineSiteFail(changed);
        await plan.admitSaved(result);
        return result;
      }
      const settlement = prior ? await readEngineCallResult(db, authority, step) : null;
      if (prior && settlement?.privateResultAssetId && !prior.resultAssetId) prior.resultAssetId = settlement.privateResultAssetId;
      if (prior?.resultAssetId) {
        const saved = await readJson(prior.resultAssetId);
        if (saved.wireSha256 !== wireSha256 || typeof saved.completed !== 'boolean') engineSiteFail('engine_worker_saved_result_invalid');
        const replayed = recoverableResponseFailure(authority, step, saved.completed, saved.result, wireSha256);
        const evidence = { authoritySha256: engineCallAuthorityDigest(authority, step), step, wireSha256, completed: saved.completed,
          estimatedMicroUsd: saved.result.estimatedMicroUsd, receiptSha256: valueHash(saved), privateResultAssetId: prior.resultAssetId,
          ...replayed };
        if (!settlement || valueHash(settlement) !== valueHash(evidence)) engineSiteFail('engine_worker_result_changed');
        if (!prior.settled) { prior.settled = true; progress(); await persist(); }
        if (saved.result.estimatedMicroUsd === null && !replayed.narrationTransientFailure) engineSiteFail('engine_worker_provider_cost_unknown');
        if (!saved.completed) {
          const recheck = savedPageRecheck(checkpoint, step);
          if (recheck) {
            if (!matchesSettledPageRecheckReceipt(recheck, settlement, saved)) engineSiteFail('engine_settled_page_recheck_evidence_changed');
            throw engineUnusableResult('engine_worker_saved_result_unusable', saved.result);
          }
          throw engineUnusableResult('engine_worker_saved_result_unusable', saved.result,
            !!replayed.narrationTransientFailure, !!replayed.sweepReviewFiltered);
        }
        await plan.admitSaved?.(saved.result);
        return saved.result as EngineProviderResult;
      }
      if (settlement) engineSiteFail(settlement.estimatedMicroUsd === null
        ? 'engine_worker_provider_cost_unknown' : 'engine_worker_private_result_persistence_failed');
      if (checkpoint.phase === 'native' && /^page_[0-8]_/.test(step) && prefixToReplay.size)
        engineSiteFail('engine_settled_page_recheck_prefix_changed');
      const claimedAlready = !prior?.pendingId && await hasEngineCallClaim(db, orderId, step);
      const recordedPending = prior && (claimedAlready || prior.pendingId)
        ? await readEngineCallPending(db, authority, step, wireSha256, prior.pendingId) : null;
      if (prior?.preparedBeforeClaim && prior.pendingId && !recordedPending)
        engineSiteFail('engine_worker_pending_id_changed');
      const pendingId = recordedPending?.providerId ?? prior?.pendingId;
      if (!pendingId && (claimedAlready || prior && !prior.preparedBeforeClaim))
        engineSiteFail('engine_worker_dispatch_outcome_unknown');
      if (prior && pendingId) {
        prior.pendingId = pendingId;
        prior.deadlineAt = Math.min(prior.deadlineAt, recordedPending?.deadlineAt ?? prior.deadlineAt);
        if (now() >= prior.deadlineAt) engineSiteFail('engine_worker_pending_deadline');
      }
      const remaining = maximumMs - (now() - start);
      // engine-multi-call/v1 (opt-in, options.multiCall): an invocation keeps dispatching new calls while its own budget fits the next one. Yielding after every
      // call made each later invocation replay the whole order first (order cmxja0m2t: 60 settled calls, ~314 s per gap at page 8).
      // Each call still takes its own fenced claim, reserve and meter check, so nothing about billing or ownership changes.
      if (!pendingId && ((freshCalls > 0 && !options.multiCall) || remaining < plan.requiredMs + MARGIN_MS)) {
        if (plan.requiredMs + MARGIN_MS > maximumMs && options.executor === 'long') engineSiteFail('engine_worker_step_exceeds_long_executor');
        // No provider request yet in this invocation, and the step fits an empty one: only this invocation's replay of the order's
        // settled calls used the budget. Every later invocation replays the same calls first, so deferring would repeat forever with no
        // call, no error and no progress. It takes the bounded infrastructure retries (they absorb a slow replay), then the operator.
        if (freshCalls === 0 && plan.requiredMs + MARGIN_MS <= maximumMs) engineSiteFail('engine_worker_replay_exceeds_budget');
        checkpoint.waiting = plan.requiredMs + MARGIN_MS > chunkMs ? { step, requiredMs: plan.requiredMs + MARGIN_MS } : null;
        await persist(); pause = checkpoint.waiting ? 'long' : 'chunk'; throw yielded;
      }
      freshCalls += 1;
      if (prior) {
        const request = await readJson(prior.requestAssetId);
        if (request.authoritySha256 !== authorityDigest(authority) || valueHash(request.wire) !== wireSha256 || valueHash(request.call) !== callSha256)
          engineSiteFail('engine_worker_pending_request_changed');
      }
      if (!pendingId) {
        const material = { authoritySha256: authorityDigest(authority), call, wire: plan.wire };
        const requestAssetId = prior?.requestAssetId ?? await privateJson(material);
        const waitMs = hostedWait ? ENGINE_HOSTED_RESPONSES_WAIT_MS : (plan.completionDeadlineMs ?? plan.requiredMs) + MARGIN_MS;
        checkpoint.calls[step] = { wireSha256, requestAssetId, settled: false, polls: 0,
          preparedBeforeClaim: true, deadlineAt: now() + waitMs };
        checkpoint.waiting = null;
        await persist();
      }
      // engine-inline-poll/v1: the provider id this invocation polls. It is set after the first pending answer, so a later poll never
      // reserves, and the response deadline applies to it exactly as to a pending id carried in from an earlier invocation.
      let polling = pendingId;
      const checkResponseDeadline = () => {
        if ((hostedWait || polling) && now() >= checkpoint.calls[step].deadlineAt) engineSiteFail('engine_worker_pending_deadline');
      };
      const timeoutMs = hostedWait
        ? Math.min(maximumMs - (now() - start) - MARGIN_MS, checkpoint.calls[step].deadlineAt - now())
        : maximumMs - (now() - start) - MARGIN_MS;
      if (timeoutMs <= 0) engineSiteFail('engine_worker_pre_dispatch_timeout');
      const providerSignal = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
      const providerEndsAt = now() + timeoutMs;
      const dispatch: { gate: 'waiting' | 'checking' | 'open' } = { gate: 'waiting' };
      const dispatchFence = async () => {
        if (dispatch.gate !== 'waiting') engineSiteFail('engine_worker_dispatch_gate_reentered');
        dispatch.gate = 'checking';
        await fence(); checkResponseDeadline(); validatePlan();
        if (!polling) {
          const grant = await reserveEngineCall(db, { authority, call, assertWorker: async tx => {
            await lockJobLease(tx, orderId, workerId, new Date(now()));
            check(); checkResponseDeadline();
            if (providerSignal.aborted) engineSiteFail('engine_worker_pre_dispatch_timeout');
          } });
          if (!grant.dispatchGranted) engineSiteFail('engine_worker_dispatch_outcome_unknown');
          // The claim can be acknowledged after the lease has been transferred. Recheck before credentials or transport.
          // dispatch-unknown-spent/v1 (Codex R2 P1): for the recorded review's `_qa2`, the original claim's late-evidence check runs INSIDE
          // this same final fenced lease write (Order lock, eligibility, lease), with no other await between it and the dispatch gate.
          const original = /_qa2$/.test(step) ? step.slice(0, -1) : undefined;
          const unknown = original ? sameOrderDispatchUnknown(authority.sameOrderContinuations, original) : undefined;
          if (unknown && unknown.wireSha256 !== wireSha256) engineSiteFail('engine_dispatch_unknown_retry_unbound');
          const finalFence = async () => {
            check(); await options.assertAdmission(authority);
            await engineLeaseWrite(db, orderId, workerId, async tx => {
              if (unknown) {
                const issue = await readEngineDispatchUnknownIssueLocked(tx, authority, unknown);
                if (issue) engineSiteFail(issue);
              }
            }, new Date(now()));
            check();
          };
          await finalFence().catch(error => {
            if (isRetryablePoolerError(error) && !signal.aborted && !providerSignal.aborted) return finalFence();
            throw error;
          });
          checkResponseDeadline(); validatePlan();
        }
        check();
        if (providerSignal.aborted) engineSiteFail('engine_worker_pre_dispatch_timeout');
        dispatch.gate = 'open';
      };
      check(); checkResponseDeadline(); validatePlan();
      let answer: Awaited<ReturnType<PreparedEngineCall['execute']>>;
      for (;;) {
        try { answer = await plan.execute(polling, providerSignal, dispatchFence); }
        catch (cause) {
          if (dispatch.gate !== 'open') throw cause;
          checkResponseDeadline();
          throw Object.assign(new EngineSiteError('engine_worker_provider_outcome_unknown'), { cause });
        }
        if (dispatch.gate !== 'open') engineSiteFail('engine_worker_missing_dispatch_gate');
        if (answer.kind !== 'pending') break;
        if (!answer.id || polling && polling !== answer.id) engineSiteFail('engine_worker_pending_id_changed');
        if (!polling) {
          const evidence = answer.raw as { id?: unknown } | null;
          if (evidence?.id !== answer.id) engineSiteFail('engine_worker_pending_id_invalid');
          await recordEngineCallPending(db, authority, step, wireSha256, answer.id, checkpoint.calls[step].deadlineAt);
        }
        checkpoint.calls[step].pendingId = answer.id; checkpoint.calls[step].polls += 1;
        await fence();
        await persist(); checkResponseDeadline();
        // engine-inline-poll/v1: wait for the same provider id inside this invocation while its budget allows, instead of yielding.
        // Each yielded poll started an invocation that replayed the whole order first (about 45 min of replay per book).
        // The next poll must fit whole inside this call's provider signal (budget minus margin, or the hosted deadline): the wait plus
        // one poll request. Otherwise it yields cleanly, as before, instead of starting a poll the signal would abort (QA P2-1).
        if (!options.inlinePollMs || providerEndsAt - now() < options.inlinePollMs + ENGINE_INLINE_POLL_REQUEST_MS ||
            checkpoint.calls[step].deadlineAt - now() < options.inlinePollMs + ENGINE_INLINE_POLL_REQUEST_MS) { pause = 'pending'; throw yielded; }
        await waitAbortable(options.inlinePollMs, signal); check();
        polling = answer.id; dispatch.gate = 'waiting';
      }
      const completed = answer.result.usable !== false;
      const saved = { wireSha256, completed, result: answer.result };
      // Late billed answers settle even after a cancellation/lease loss. They never commit job progress without the fence.
      let privateResultAssetId: string;
      try {
        privateResultAssetId = (await persistEnginePrivateAsset(db, options.storage, {
          ownerId: checkpoint.ownerId, draftId: checkpoint.draftId, orderId, kind: 'receipt', contentType: 'application/json',
        }, Buffer.from(JSON.stringify(saved), 'utf8'))).assetId;
      } catch {
        await settleEngineCall(db, { authority, step, wireSha256, completed: false,
          estimatedMicroUsd: answer.result.estimatedMicroUsd, receiptSha256: valueHash(saved) });
        engineSiteFail('engine_worker_private_result_persistence_failed');
      }
      const recovery = recoverableResponseFailure(authority, step, completed, answer.result, wireSha256);
      await settleEngineCall(db, { authority, step, wireSha256, completed,
        estimatedMicroUsd: answer.result.estimatedMicroUsd, receiptSha256: valueHash(saved), privateResultAssetId, ...recovery });
      checkpoint.calls[step].resultAssetId = privateResultAssetId;
      checkpoint.calls[step].settled = true;
      await fence(); progress(); await persist();
      // Unknown usage stops here, except an evidenced transient narration failure: its debit is the meter's whole reservation.
      if (answer.result.estimatedMicroUsd === null && !recovery.narrationTransientFailure) engineSiteFail('engine_worker_provider_cost_unknown');
      if (!completed) throw engineUnusableResult('engine_worker_provider_result_unusable', answer.result,
        !!recovery.narrationTransientFailure, !!recovery.sweepReviewFiltered);
      const meter = await inspectEngineOrderMeter(db, authority);
      if (meter.blocked) engineSiteFail('engine_worker_meter_blocked');
      return answer.result;
    },
  };
  try {
    await fence();
    const current = await db.generationJob.findUnique({ where: { orderId } });
    if (!current || valueHash(parseCache(current.pipelineCache)) !== valueHash(checkpoint)) engineSiteFail('engine_worker_checkpoint_changed');
    await options.recipe(runtime); check();
    return { kind: 'progress' as const, phase: checkpoint.phase };
  } catch (error) {
    if (pause) return { kind: pause === 'long' ? 'long_step_required' as const : pause === 'pending' ? 'pending' as const : 'progress' as const,
      phase: checkpoint.phase, step: checkpoint.waiting?.step };
    let code = engineErrorCode(error);
    // The stop code is a category; the diagnosis keeps the original exception and its causes (safe fields only) with the hold.
    let diagnosis = engineFailureDiagnosis(error);
    if (engineOwnershipLost(error) || heartbeatFailure) {
      logger.warn('Engine worker stopped without a hold write', { orderId, code, ownershipLost: true, diagnosis });
      return { kind: 'held' as const, code, terminalWritten: false, operatorParked: false, diagnosis };
    }
    const terminal = engineDeterministicFailure(error);
    // A quality decision from saved results reaches the operator once; replaying the same receipts cannot change it.
    const qualityDomain = engineQualityHoldDomain(code);
    // terminalWritten: a committed terminal failure (the refund path). operatorParked: a committed operator park, which needs no
    // further worker delivery. Both stay false when the hold write fails or the lease is lost, so the caller keeps its retry.
    let terminalWritten = false, operatorParked = false, operatorDecided = false, failureCount = 0, holdWritten = false;
    await engineLeaseWrite(db, orderId, workerId, async tx => {
      // An ambiguous paid call cannot be retried. Retain its reserve and park for an operator.
      let needsCallReconciliation = ['engine_worker_pending_deadline', 'engine_worker_provider_cost_unknown',
        'engine_worker_dispatch_outcome_unknown', 'engine_worker_private_result_persistence_failed', ENGINE_DISPATCH_UNKNOWN_LATE_EVIDENCE,
        ENGINE_DISPATCH_UNKNOWN_CHANGED, 'engine_worker_pending_id_changed', 'engine_worker_pending_id_invalid',
        'engine_worker_pending_request_changed'].includes(code);
      // A carried claim whose full reserve was already accounted for may be skipped only if it still matches the authorized
      // checkpoint and claim, with no late provider id or result. This leaves unrelated failures on the normal retry path.
      const accounted = new Set<string>();
      for (const { dispatchUnknown: record } of authority.sameOrderContinuations ?? []) {
        if (needsCallReconciliation) break;
        if (!record) continue;
        const issue = matchesDispatchUnknownCheckpoint(checkpoint.calls[record.step], record)
          ? await readEngineDispatchUnknownIssueLocked(tx, authority, record)
          : ENGINE_DISPATCH_UNKNOWN_CHANGED;
        if (issue) {
          needsCallReconciliation = true;
          if (!terminal && !qualityDomain) {
            code = issue;
            diagnosis = engineFailureDiagnosis(Object.assign(new EngineSiteError(issue), { cause: error }));
          }
          break;
        }
        accounted.add(record.step);
      }
      for (const [step, call] of Object.entries(checkpoint.calls)) {
        if (needsCallReconciliation) break;
        if (accounted.has(step) || call.settled || call.pendingId) continue;
        const claimed = await hasEngineCallClaim(tx, orderId, step);
        if (!claimed) {
          needsCallReconciliation = !call.preparedBeforeClaim;
          continue;
        }
        const settled = await readEngineCallResultLocked(tx, authority, step, call.wireSha256);
        needsCallReconciliation = settled
          ? !settled.privateResultAssetId || (settled.estimatedMicroUsd === null && !settled.narrationTransientFailure)
          : !await readEngineCallPendingLocked(tx, authority, step, call.wireSha256);
      }
      const failures = (checkpoint.recovery?.failures ?? 0) + 1;
      const operator = !terminal && (qualityDomain !== undefined || needsCallReconciliation || failures >= ENGINE_INFRA_MAX_FAILURES);
      operatorDecided = operator; failureCount = failures;
      checkpoint.failure = diagnosis;
      const resumePhase=['story','native','materialize','accept'].includes(checkpoint.phase) ? checkpoint.phase as 'story'|'native'|'materialize'|'accept' : checkpoint.recovery?.resumePhase;
      if (qualityDomain) delete checkpoint.recovery;
      else checkpoint.recovery = { failures, nextAt: now() + ENGINE_INFRA_BACKOFF_MS[Math.min(failures, ENGINE_INFRA_MAX_FAILURES) - 1], ...(resumePhase?{resumePhase}:{}) };
      if (terminal || operator) {
        await tx.order.update({ where: { id: orderId }, data: { status: 'needs_human_qa', manualReviewRequired: true,
          deliveryHoldReason: terminal ? 'engine_site_hold:worker_failed' : 'engine_site_hold:infrastructure', lastError: code } });
        checkpoint.phase = terminal ? 'held' : 'operator';
        if(operator)await openEngineInfrastructureCase(tx,orderId,qualityDomain??'worker',code,diagnosis);
      }
      await tx.generationJob.update({ where: { orderId }, data: { status: terminal ? 'failed' : 'running',
        currentStage: terminal ? 'failed' : operator ? 'engine_site_operator' : checkpoint.waiting ? 'engine_site_long' : `engine_site_${checkpoint.phase}`,
        failedAt: terminal ? new Date(now()) : null, retryable: !terminal && !operator, lastError: code,
        pipelineCache: { engineSite: checkpoint } as unknown as Prisma.InputJsonValue } });
    }, new Date(now())).then(() => { terminalWritten = terminal; operatorParked = operatorDecided; holdWritten = true; }).catch(() => {});
    logger.warn('Engine worker hold', { orderId, code, written: holdWritten, terminal: terminalWritten, operator: operatorParked,
      failures: holdWritten ? failureCount : null, diagnosis });
    return { kind: 'held' as const, code, terminalWritten, operatorParked, diagnosis };
  } finally {
    clearInterval(heartbeat); controller.abort();
    await db.generationJob.updateMany({ where: { orderId, lockedBy: workerId },
      data: { lockedBy: null, leaseExpiresAt: new Date(now()) } });
  }
}
