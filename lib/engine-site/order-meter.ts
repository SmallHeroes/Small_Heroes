import 'server-only';

import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { canonicalHash } from '@/lib/canonical-json';
import { pageReviewRetrySlot } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { NATIVE_BOOK_REVIEW_REASKS } from '@/lib/personal-wizard/native-page-proof';
import {
  hashOperationPayload, runAtomicOperation, type AtomicOperationDeps,
} from '@/lib/generation-pipeline/atomic-operation';
import {
  authorityDigest, digestSchema, engineOrderAuthoritySchema, engineSiteFail, ENGINE_SITE_PROTOCOL,
  identifierSchema, microUsdSchema, type EngineOrderAuthority,
} from './contract';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted } from './qa-order-policy';
import { isStoryComparisonStep, STORY_COMPARISON_RETRY_SLOT, STORY_COMPARISON_STEPS } from './story-comparison-retry-policy';
import { NARRATION_RETRY_POLICY, NARRATION_RETRY_SLOT, isNarrationPageStep } from './narration-retry-policy';
import { HISTORICAL_STORY_STEPS, storyContinuationKey } from './story-continuation-policy';
import { readStoryContinuationRecord, storyContinuationLedgerPin } from './story-continuation-record';
import { coverContinuationKey } from './cover-continuation-policy';
import { readCoverContinuationRecord } from './cover-continuation-record';
import { readAppearanceContinuationRecord } from './appearance-continuation-record';
import { appearanceContinuationKey, APPEARANCE_PARENT_STEPS } from './appearance-continuation-policy';
import { readStoryReviewContinuationRecord } from './story-review-continuation-record';
import { storyReviewContinuationKey } from './story-review-continuation-policy';
import { readStoryboardContinuationRecord } from './storyboard-continuation-record';
import { storyboardContinuationKey } from './storyboard-continuation-policy';
import { readStoryboardRepairContinuationRecord } from './storyboard-repair-continuation-record';
import { storyboardRepairContinuationKey } from './storyboard-repair-continuation-policy';
import { readSameOrderContinuationRecord } from './same-order-continuation-record';
import { ENGINE_DISPATCH_UNKNOWN_CHANGED, ENGINE_DISPATCH_UNKNOWN_LATE_EVIDENCE, sameOrderBoundDepartureFailedWire, sameOrderContinuationKey,
  sameOrderDispatchUnknown, sameOrderOwner, type DispatchUnknownRecord } from './same-order-continuation-policy';
import { readLandmarkReviewContinuationRecord } from './landmark-review-continuation-record';
import { landmarkReviewContinuationKey } from './landmark-review-continuation-policy';
import { frameReviewContinuationKey, isFrameReviewSuccessorStep } from './frame-review-materiality';
import { readFrameReviewContinuationRecord } from './frame-review-continuation-record';
import { qaFrameSweepAllowsStep, qaFrameSweepFirstReview, qaFrameSweepKey } from './qa-frame-sweep-policy';
import { readQaFrameSweepRecord } from './qa-frame-sweep-record';
import { qaFrameRepairAllowsStep, qaFrameRepairKey } from './qa-frame-repair-policy';
import { readQaFrameRepairRecord } from './qa-frame-repair-record';
import { nativePageRecheckStep, pageRecheckMatchesCheckpoint, settledPageRecheckSchema, type SettledPageRecheck } from './settled-page-recheck-policy';

const KINDS = {
  authority: 'engine_site_authority_v1', claim: 'engine_site_call_claim_v1', result: 'engine_site_call_result_v1',
  pending: 'engine_site_call_pending_v1',
} as const;
type Tx = Prisma.TransactionClient;
const authorityKey = (orderId: string) => `engine-site/v1/${identifierSchema.parse(orderId)}/authority`;
const callKey = (orderId: string, step: string, suffix: 'claim' | 'result' | 'pending') =>
  `engine-site/v1/${identifierSchema.parse(orderId)}/call/${identifierSchema.parse(step)}/${suffix}`;

const callSchema = z.object({
  step: identifierSchema,
  wireSha256: digestSchema,
  maximumMicroUsd: microUsdSchema.refine(value => value > 0),
}).strict();
export type EngineCall = z.infer<typeof callSchema>;
const claimSchema = callSchema.extend({
  authoritySha256: digestSchema,
  invocationId: z.string().uuid(),
}).strict();
const resultSchema = z.object({
  step: identifierSchema, wireSha256: digestSchema, authoritySha256: digestSchema,
  completed: z.boolean(), estimatedMicroUsd: microUsdSchema.nullable(), receiptSha256: digestSchema,
  privateResultAssetId: z.string().uuid().optional(),
  comparisonOutputLimit: z.literal(true).optional(),
  pageReviewOutputLimit: z.literal(true).optional(),
  sweepReviewFiltered: z.literal(true).optional(),
  narrationTransientFailure: z.literal(true).optional(),
}).strict();
export type EngineCallResult = z.infer<typeof resultSchema>;
const pendingProviderId = z.string().max(200).regex(/^(?:resp_|msgbatch_)[A-Za-z0-9_-]+$/);
const pendingSchema = resultSchema.pick({ step: true, wireSha256: true, authoritySha256: true }).extend({
  providerId: pendingProviderId,
  // The older receipt shape remains readable. Every new receipt pins the admitted deadline.
  deadlineAt: z.number().int().positive().optional(),
});
const unwrap = <T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> => z.object({ value: schema }).strict().parse(input).value;
export function engineCallAuthorityDigest(authority: EngineOrderAuthority, step: string) {
  if (authority.storyContinuation && HISTORICAL_STORY_STEPS.includes(step)) return authority.storyContinuation.parentAuthoritySha256;
  if (authority.coverContinuation?.historicalSteps.includes(step)) return authority.coverContinuation.parentAuthoritySha256;
  if (authority.appearanceContinuation && APPEARANCE_PARENT_STEPS.includes(step)) return authority.appearanceContinuation.parentAuthoritySha256;
  if ((authority.storyReviewContinuation?.historicalSteps as readonly string[] | undefined)?.includes(step))
    return authority.storyReviewContinuation!.parentAuthoritySha256;
  // storyboard successor: story steps not carried by a kept story-review binding belong to the held parent's authority.
  if ((authority.storyboardContinuation?.historicalSteps as readonly string[] | undefined)?.includes(step))
    return authority.storyboardContinuation!.parentAuthoritySha256;
  // storyboard-repair successor: a carried step not bound by an inherited binding above (the first planner answer) is the held parent's.
  if ((authority.storyboardRepairContinuation?.historicalSteps as readonly string[] | undefined)?.includes(step))
    return authority.storyboardRepairContinuation!.parentAuthoritySha256;
  if (authority.landmarkReviewContinuation?.historicalSteps.includes(step)) return authority.landmarkReviewContinuation.parentAuthoritySha256;
  if (authority.frameReviewContinuation?.historicalSteps.includes(step)) return authority.frameReviewContinuation.parentAuthoritySha256;
  if (authority.qaFrameSweep?.historicalSteps.includes(step)) return authority.qaFrameSweep.parentAuthoritySha256;
  if (authority.qaFrameRepair?.historicalSteps.includes(step)) return authority.qaFrameRepair.parentAuthoritySha256;
  // same-order chain: a step a generation's held parent bought itself keeps that parent's digest.
  const owner = sameOrderOwner(authority.sameOrderContinuations, step);
  if (owner) return owner.parentAuthoritySha256;
  return authorityDigest(authority);
}

export const isCarriedEngineCall = (authority: EngineOrderAuthority, step: string) =>
  authority.qaFrameRepair?.historicalSteps.includes(step) || authority.qaFrameSweep?.historicalSteps.includes(step) || authority.frameReviewContinuation?.historicalSteps.includes(step) || authority.landmarkReviewContinuation?.historicalSteps.includes(step) ||
  authority.coverContinuation?.historicalSteps.includes(step) ||
  !!authority.appearanceContinuation && APPEARANCE_PARENT_STEPS.includes(step) ||
  !!(authority.storyReviewContinuation?.historicalSteps as readonly string[] | undefined)?.includes(step) ||
  !!(authority.storyboardContinuation?.historicalSteps as readonly string[] | undefined)?.includes(step) ||
  !!(authority.storyboardRepairContinuation?.historicalSteps as readonly string[] | undefined)?.includes(step) ||
  !!sameOrderOwner(authority.sameOrderContinuations, step);
/** Every step this authority carries from earlier generations (fixed continuations and the same-order chain). */
const allCarriedSteps = (authority: EngineOrderAuthority): string[] => [...new Set([
  ...(authority.storyReviewContinuation?.historicalSteps ?? []), ...(authority.storyboardContinuation?.historicalSteps ?? []),
  ...(authority.storyboardRepairContinuation?.historicalSteps ?? []), ...(authority.sameOrderContinuations ?? []).flatMap(b => b.ownedSteps)])];

export const carriedHistoryError = (authority: EngineOrderAuthority) => authority.sameOrderContinuations
  ? 'engine_same_order_continuation_history_changed' : authority.storyboardRepairContinuation
  ? 'engine_storyboard_repair_continuation_history_changed' : authority.storyboardContinuation
  ? 'engine_storyboard_continuation_history_changed' : authority.storyReviewContinuation
  ? 'engine_story_review_continuation_history_changed' : authority.qaFrameSweep
  ? 'engine_qa_frame_sweep_history_changed' : authority.frameReviewContinuation
  ? 'engine_frame_review_continuation_history_changed' : authority.landmarkReviewContinuation
  ? 'engine_landmark_review_continuation_history_changed'
  : authority.coverContinuation ? 'engine_cover_continuation_history_changed' : 'engine_appearance_continuation_history_changed';

const carriedWriteError = (authority: EngineOrderAuthority) => authority.sameOrderContinuations
  ? 'engine_same_order_continuation_parent_closed' : authority.storyboardRepairContinuation
  ? 'engine_storyboard_repair_continuation_parent_closed' : authority.storyboardContinuation
  ? 'engine_storyboard_continuation_parent_closed' : authority.storyReviewContinuation
  ? 'engine_story_review_continuation_parent_closed' : authority.qaFrameSweep
  ? 'engine_qa_frame_sweep_parent_closed' : authority.frameReviewContinuation
  ? 'engine_frame_review_continuation_parent_closed' : authority.landmarkReviewContinuation
  ? 'engine_landmark_review_continuation_parent_closed'
  : authority.coverContinuation ? 'engine_cover_continuation_parent_closed' : 'engine_appearance_continuation_parent_closed';
const isNativeReviewReask = (step: string) => /^page_[0-8]_[0-2]_qa2$/.test(step) || isFrameReviewSuccessorStep(step);

type LockedOrder = {
  id: string; status: string; deliveryHoldReason: string | null; manualReviewRequired: boolean;
  paymentProvider: string | null; paymeTransactionId: string | null;
  selectionFilename: string | null; visualPackageAuthority: unknown; hasJob: boolean; frozenProductVersion: string | null;
};

/** Order-first lock order matches existing delivery/refund barriers. No provider is called in a transaction. */
async function lockOrder(tx: Tx, orderId: string): Promise<LockedOrder> {
  const rows = await tx.$queryRaw<LockedOrder[]>`
    SELECT o."id", o."status"::text AS "status", o."deliveryHoldReason", o."manualReviewRequired",
           o."paymentProvider", o."paymeTransactionId", o."selectionFilename", o."visualPackageAuthority", o."frozenProductVersion",
           EXISTS (SELECT 1 FROM "GenerationJob" j WHERE j."orderId" = o."id") AS "hasJob"
      FROM "Order" o WHERE o."id" = ${orderId} FOR UPDATE OF o`;
  if (rows.length !== 1) engineSiteFail('engine_order_missing');
  const order = rows[0];
  if (order.selectionFilename !== null || order.visualPackageAuthority !== null) engineSiteFail('engine_bank_order_refused');
  if (order.frozenProductVersion !== ENGINE_SITE_PROTOCOL) engineSiteFail('engine_order_protocol_mismatch');
  return order;
}

async function assertDispatchable(tx: Tx, order: LockedOrder) {
  if (!['paid', 'generating'].includes(order.status) || order.deliveryHoldReason !== null || order.manualReviewRequired)
    engineSiteFail('engine_order_not_dispatchable');
  if (order.paymentProvider === 'payme') { if (!order.paymeTransactionId?.trim()) engineSiteFail('engine_order_not_dispatchable'); return; }
  // Only a valid fake-payment QA scope can admit a non-PayMe order; its fields are read under the same Order lock.
  if (order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER) engineSiteFail('engine_order_not_dispatchable');
  const rows = await tx.$queryRaw<Array<{ paymentId: string | null; userId: string | null; selectedVoice: string | null; sessionId: string | null }>>`
    SELECT o."paymentId", o."userId", o."selectedVoice", s."sessionId" FROM "Order" o LEFT JOIN "WizardSession" s ON s."id" = o."wizardSessionId"
     WHERE o."id" = ${order.id}`;
  if (rows.length !== 1 || !engineOrderPaymentAccepted({ ...order, ...rows[0] }, rows[0].sessionId ?? undefined))
    engineSiteFail('engine_order_not_dispatchable');
}

async function requireAuthority(tx: Tx, authority: EngineOrderAuthority): Promise<void> {
  if (authority.qaFrameRepair) {
    const record = await readQaFrameRepairRecord(tx, authority.orderId);
    if (!record || authorityDigest(record.authority) !== authorityDigest(authority)) engineSiteFail('engine_authority_missing_or_changed');
    await requireAuthority(tx, record.parentCheckpoint.authority);
    return;
  }
  if (authority.qaFrameSweep) {
    const record = await readQaFrameSweepRecord(tx, authority.orderId);
    if (!record || authorityDigest(record.authority) !== authorityDigest(authority)) engineSiteFail('engine_authority_missing_or_changed');
    await requireAuthority(tx, record.parentCheckpoint.authority);
    return;
  }
  if (authority.frameReviewContinuation) {
    const record = await readFrameReviewContinuationRecord(tx, authority.orderId);
    if (!record || authorityDigest(record.authority) !== authorityDigest(authority)) engineSiteFail('engine_authority_missing_or_changed');
    await requireAuthority(tx, record.parentCheckpoint.authority);
    return;
  }
  if (authority.landmarkReviewContinuation) {
    const record = await readLandmarkReviewContinuationRecord(tx, authority.orderId);
    if (!record || authorityDigest(record.authority) !== authorityDigest(authority))
      engineSiteFail('engine_authority_missing_or_changed');
    await requireAuthority(tx, record.parentCheckpoint.authority);
    return;
  }
  if (authority.appearanceContinuation) {
    const record = await readAppearanceContinuationRecord(tx, authority.orderId);
    if (!record || authorityDigest(record.authority) !== authorityDigest(authority))
      engineSiteFail('engine_authority_missing_or_changed');
    await requireAuthority(tx, record.parentCheckpoint.authority);
    return;
  }
  if (authority.sameOrderContinuations?.length) {
    const record = await readSameOrderContinuationRecord(tx, authority.orderId, authority.sameOrderContinuations.length);
    if (!record || authorityDigest(record.authority) !== authorityDigest(authority))
      engineSiteFail('engine_authority_missing_or_changed');
    await requireAuthority(tx, record.parentCheckpoint.authority);
    return;
  }
  if (authority.storyboardRepairContinuation) {
    const record = await readStoryboardRepairContinuationRecord(tx, authority.orderId);
    if (!record || authorityDigest(record.authority) !== authorityDigest(authority))
      engineSiteFail('engine_authority_missing_or_changed');
    await requireAuthority(tx, record.parentCheckpoint.authority);
    return;
  }
  if (authority.storyboardContinuation) {
    const record = await readStoryboardContinuationRecord(tx, authority.orderId);
    if (!record || authorityDigest(record.authority) !== authorityDigest(authority))
      engineSiteFail('engine_authority_missing_or_changed');
    await requireAuthority(tx, record.parentCheckpoint.authority);
    return;
  }
  if (authority.storyReviewContinuation) {
    const record = await readStoryReviewContinuationRecord(tx, authority.orderId);
    if (!record || authorityDigest(record.authority) !== authorityDigest(authority))
      engineSiteFail('engine_authority_missing_or_changed');
    await requireAuthority(tx, record.parentCheckpoint.authority);
    return;
  }
  const cover = authority.coverContinuation && await readCoverContinuationRecord(tx, authority.orderId);
  if (authority.coverContinuation && (!cover || authorityDigest(cover.authority) !== authorityDigest(authority)))
    engineSiteFail('engine_authority_missing_or_changed');
  const storyAuthority = cover ? cover.parentCheckpoint.authority : authority;
  if (storyAuthority.storyContinuation) {
    const registered = await readStoryContinuationRecord(tx, authority.orderId);
    if (!registered || authorityDigest(registered.authority) !== authorityDigest(storyAuthority) ||
        authority.coverContinuation && canonicalHash(registered) !== authority.coverContinuation.parentStoryContinuationSha256)
      engineSiteFail('engine_authority_missing_or_changed');
    const original = await tx.atomicOperationReceipt.findUnique({ where: { operationKey: authorityKey(authority.orderId) } });
    const parent = original && unwrap(engineOrderAuthoritySchema, original.result);
    if (!original || !parent || parent.storyContinuation || parent.orderId !== authority.orderId || original.orderId !== authority.orderId ||
        original.kind !== KINDS.authority || original.payloadHash !== hashOperationPayload(parent) ||
        authorityDigest(parent) !== storyAuthority.storyContinuation.parentAuthoritySha256)
      engineSiteFail('engine_authority_missing_or_changed');
    return;
  }
  const receipt = await tx.atomicOperationReceipt.findUnique({ where: { operationKey: authorityKey(authority.orderId) },
    select: { kind: true, orderId: true, payloadHash: true, result: true } });
  if (!receipt || receipt.kind !== KINDS.authority || receipt.orderId !== authority.orderId ||
      receipt.payloadHash !== hashOperationPayload(authority)) engineSiteFail('engine_authority_missing_or_changed');
  const recorded = unwrap(engineOrderAuthoritySchema, receipt.result);
  if (authorityDigest(recorded) !== authorityDigest(authority)) engineSiteFail('engine_authority_missing_or_changed');
}

/** Shared by the audited operator store; these helpers do not dispatch or modify Order. */
export { lockOrder as lockEngineOrder, requireAuthority as requireRegisteredEngineAuthority };

/**
 * Bind before generation/job creation. In a future order route this belongs in its order-creation
 * transaction; this standalone boundary is inactive until an authorized server caller uses it.
 * It does NOT prove that a supplied approval reference was approved: server admission owns that.
 */
export async function registerEngineOrderAuthority(db: PrismaClient, input: unknown, deps?: AtomicOperationDeps) {
  const authority = engineOrderAuthoritySchema.parse(input);
  let order: LockedOrder;
  return runAtomicOperation(db, {
    operationKey: authorityKey(authority.orderId), orderId: authority.orderId, kind: KINDS.authority,
    payloadHash: hashOperationPayload(authority),
    beforeReceipt: async tx => { order = await lockOrder(tx, authority.orderId); },
    run: async () => {
      if (!['draft', 'pending_payment', 'paid'].includes(order.status) || order.hasJob ||
          order.deliveryHoldReason !== null || order.manualReviewRequired) engineSiteFail('engine_authority_registration_refused');
      return authority;
    },
    validateReplay: async tx => { await requireAuthority(tx, authority); },
  }, deps);
}

const add = (left: number, right: number) => {
  const sum = left + right;
  if (!Number.isSafeInteger(sum)) engineSiteFail('engine_meter_overflow');
  return sum;
};

type PlannedContinuationMeter = {
  departureChain: EngineOrderAuthority['sameOrderContinuations'];
  /** Supplied only after the held page and its private receipts have been validated. */
  activationRecheck?: SettledPageRecheck;
};

async function snapshot(tx: Tx, authority: EngineOrderAuthority, excludeClaimKey?: string, nextCall?: EngineCall,
  plannedContinuation?: PlannedContinuationMeter) {
  await requireAuthority(tx, authority);
  const departureChain = plannedContinuation?.departureChain ?? authority.sameOrderContinuations;
  const rows = await tx.atomicOperationReceipt.findMany({
    where: { orderId: authority.orderId, kind: { in: [KINDS.claim, KINDS.result] } },
    select: { operationKey: true, kind: true, payloadHash: true, result: true },
  });
  const claims = new Map<string, z.infer<typeof claimSchema>>(), results = new Map<string, EngineCallResult>();
  const continuation = authority.storyContinuation;
  // A storyboard successor pins every carried story row (its own and a kept story-review binding's) in its one ledger pin.
  // The same-order chain's newest binding pins every carried row (fixed continuations' and the chain's) in one ledger pin.
  const newest = authority.sameOrderContinuations?.[authority.sameOrderContinuations.length - 1];
  const carried = authority.landmarkReviewContinuation ?? authority.coverContinuation ?? authority.appearanceContinuation ??
    newest ?? authority.storyboardRepairContinuation ?? authority.storyboardContinuation ?? authority.storyReviewContinuation;
  const carriedSteps: readonly string[] = authority.landmarkReviewContinuation?.historicalSteps ?? authority.coverContinuation?.historicalSteps ??
    (authority.appearanceContinuation ? APPEARANCE_PARENT_STEPS : newest ? allCarriedSteps(authority) : authority.storyboardRepairContinuation?.historicalSteps ??
      authority.storyboardContinuation?.historicalSteps ??
      authority.storyReviewContinuation?.historicalSteps ?? []);
  const frameReview = authority.frameReviewContinuation;
  const sweep = authority.qaFrameSweep;
  const repair = authority.qaFrameRepair;
  const historical: typeof rows = [], carriedRows: typeof rows = [], frameReviewRows: typeof rows = [], sweepRows: typeof rows = [];
  const repairRows: typeof rows = [];
  const stepAuthority = (step: string, row: typeof rows[number]) => {
    if (continuation && HISTORICAL_STORY_STEPS.includes(step)) historical.push(row);
    if (carriedSteps.includes(step)) carriedRows.push(row);
    if (frameReview?.historicalSteps.includes(step)) frameReviewRows.push(row);
    if (sweep?.historicalSteps.includes(step)) sweepRows.push(row);
    if (repair?.historicalSteps.includes(step)) repairRows.push(row);
    return engineCallAuthorityDigest(authority, step);
  };
  for (const row of rows) {
    // runAtomicOperation owns an unfilled receipt for the CURRENT fresh operation inside this transaction.
    if (row.operationKey === excludeClaimKey) continue;
    if (row.kind === KINDS.claim) {
      const claim = unwrap(claimSchema, row.result);
      const call = callSchema.parse({ step: claim.step, wireSha256: claim.wireSha256, maximumMicroUsd: claim.maximumMicroUsd });
      const slot = authority.budget.steps.find(step => step.id === call.step);
      const expected = stepAuthority(claim.step, row);
      if (row.operationKey !== callKey(authority.orderId, claim.step, 'claim') || claim.authoritySha256 !== expected ||
          row.payloadHash !== hashOperationPayload({ authoritySha256: expected, ...call }) ||
          !slot || call.maximumMicroUsd !== slot.maximumMicroUsd || claims.has(claim.step)) engineSiteFail('engine_claim_corrupt');
      claims.set(claim.step, claim);
    } else {
      const result = unwrap(resultSchema, row.result);
      if (row.operationKey !== callKey(authority.orderId, result.step, 'result') || result.authoritySha256 !== stepAuthority(result.step, row) ||
          row.payloadHash !== hashOperationPayload(result) || results.has(result.step)) engineSiteFail('engine_result_corrupt');
      results.set(result.step, result);
    }
  }
  if (continuation && (storyContinuationLedgerPin(historical) !== continuation.parentLedgerSha256 ||
      HISTORICAL_STORY_STEPS.some(step => !results.get(step)?.completed || results.get(step)?.estimatedMicroUsd === null ||
        !results.get(step)?.privateResultAssetId))) engineSiteFail('engine_story_continuation_parent_ledger_changed');
  // A carried step must have completed, except the ONE spent, output-cut bound repair a chain record names by its exact wire (known cost, asset).
  const spentCut = (step: string) => { const r = results.get(step), wire = sameOrderBoundDepartureFailedWire(departureChain, step);
    return !!wire && !!r && r.wireSha256 === wire && !r.completed; };
  // A finalized native frame can retain a valid primary review after a settled optional recheck failed.
  // Only that exact result is reconciled. The claim, estimate and failure still count below.
  const settledRechecks = new Set<string>();
  const failedRechecks = authority.savedPageRecoveryPolicy && authority.pageDeliveryPolicy
    ? [...results.values()].filter(r => !r.completed && r.estimatedMicroUsd !== null && !!r.privateResultAssetId && nativePageRecheckStep(r.step))
    : [];
  if (failedRechecks.length) {
    const job = await tx.generationJob.findUnique({ where: { orderId: authority.orderId }, select: { pipelineCache: true } });
    const cache = z.object({ engineSite: z.object({ authority: engineOrderAuthoritySchema,
      phase: z.string(),
      calls: z.record(z.object({ settled: z.boolean(), wireSha256: digestSchema, resultAssetId: z.string().uuid().optional() })),
      outputs: z.record(z.string().uuid()), settledPageRechecks: z.record(settledPageRecheckSchema).optional() }) }).safeParse(job?.pipelineCache);
    if (cache.success && authorityDigest(cache.data.engineSite.authority) === authorityDigest(authority)) {
      const checkpoint = cache.data.engineSite;
      const completed = (step: string) => {
        const r = results.get(step), call = checkpoint.calls[step];
        return r?.completed === true && r.estimatedMicroUsd !== null && !!r.privateResultAssetId &&
          call?.settled === true && call.resultAssetId === r.privateResultAssetId && call.wireSha256 === r.wireSha256;
      };
      const proposedChain = plannedContinuation?.departureChain;
      const planned = proposedChain?.[proposedChain.length - 1];
      const bound = planned?.settledPageRecheck, verified = plannedContinuation?.activationRecheck;
      const prospective = checkpoint.phase === 'operator' && planned?.generation === (newest?.generation ?? 0) + 1 &&
        planned.parentAuthoritySha256 === authorityDigest(authority) && bound && verified &&
        bound.step === verified.step && bound.pageAssetId === verified.pageAssetId &&
        bound.wireSha256 === verified.wireSha256 && bound.resultAssetId === verified.resultAssetId
        ? verified : undefined;
      for (const r of failedRechecks) {
        const grant = authority.sameOrderContinuations?.find(b => b.settledPageRecheck?.step === r.step)?.settledPageRecheck;
        const proof = checkpoint.settledPageRechecks?.[r.step] ?? (prospective?.step === r.step ? prospective : undefined);
        if (proof?.step === r.step && proof.resultAssetId === r.privateResultAssetId && proof.wireSha256 === r.wireSha256 &&
            (!grant || grant.pageAssetId === proof.pageAssetId && grant.wireSha256 === proof.wireSha256 && grant.resultAssetId === proof.resultAssetId) &&
            pageRecheckMatchesCheckpoint(checkpoint, proof) &&
            completed(r.step.slice(0, -1)) && completed(r.step.replace(/_qa2$/, '_identity')) &&
            !r.pageReviewOutputLimit && !r.comparisonOutputLimit && !r.sweepReviewFiltered && !r.narrationTransientFailure)
          settledRechecks.add(r.step);
      }
    }
  }
  // dispatch-unknown-spent/v1: the ONE claimed page review a chain record names (exact wire and reserve) with NO result: its outcome is
  // unknowable, so it carries its full reserve once and is neither pending nor settled. A result for it (late or forged) is not this route.
  // Codex HOLD on 06f7128c: a provider id (pending row) recorded late for that review is evidence its outcome is NOT unknown; read under this
  // same Order lock, it voids the exemption (the claim is pending again, so a `_qa2` reservation is refused and reconciliation decides).
  const unknownSteps = [...claims.keys()].filter(step => sameOrderDispatchUnknown(departureChain, step));
  const latePending = new Set(unknownSteps.length ? (await tx.atomicOperationReceipt.findMany({ where: { orderId: authority.orderId,
    operationKey: { in: unknownSteps.map(step => callKey(authority.orderId, step, 'pending')) } }, select: { operationKey: true } }))
    .map(row => row.operationKey) : []);
  // Codex R2 P2: late evidence for the recorded claim (a provider id or a result) is a typed refusal at every reservation, read under this
  // lock, never a ledger mismatch and never re-read under another authority; the worker parks it for immediate operator reconciliation.
  for (const step of unknownSteps) if (results.has(step) || latePending.has(callKey(authority.orderId, step, 'pending')))
    engineSiteFail(ENGINE_DISPATCH_UNKNOWN_LATE_EVIDENCE);
  const spentUnknown = (step: string) => { const u = sameOrderDispatchUnknown(departureChain, step), c = claims.get(step);
    return !!u && !!c && c.wireSha256 === u.wireSha256 && c.maximumMicroUsd === u.reserveMicroUsd && !results.has(step) &&
      !latePending.has(callKey(authority.orderId, step, 'pending')); };
  if (carried && (storyContinuationLedgerPin(carriedRows) !== carried.parentLedgerSha256 ||
      carriedSteps.some(step => !spentUnknown(step) && ((!results.get(step)?.completed && !spentCut(step) && !settledRechecks.has(step)) || results.get(step)?.estimatedMicroUsd === null ||
        !results.get(step)?.privateResultAssetId))))
    engineSiteFail(authority.landmarkReviewContinuation ? 'engine_landmark_review_continuation_parent_ledger_changed'
      : authority.coverContinuation ? 'engine_cover_continuation_parent_ledger_changed'
        : newest ? 'engine_same_order_continuation_parent_ledger_changed'
        : authority.storyboardRepairContinuation ? 'engine_storyboard_repair_continuation_parent_ledger_changed'
        : authority.storyboardContinuation ? 'engine_storyboard_continuation_parent_ledger_changed'
        : authority.storyReviewContinuation ? 'engine_story_review_continuation_parent_ledger_changed' : 'engine_appearance_continuation_parent_ledger_changed');
  if (frameReview && (storyContinuationLedgerPin(frameReviewRows) !== frameReview.parentLedgerSha256 ||
      frameReview.historicalSteps.some(step => !results.get(step)?.completed || results.get(step)?.estimatedMicroUsd === null ||
        !results.get(step)?.privateResultAssetId))) engineSiteFail('engine_frame_review_continuation_parent_ledger_changed');
  if (sweep && (storyContinuationLedgerPin(sweepRows) !== sweep.parentLedgerSha256 ||
      sweep.historicalSteps.some(step => !results.get(step)?.completed || results.get(step)?.estimatedMicroUsd === null ||
        !results.get(step)?.privateResultAssetId))) engineSiteFail('engine_qa_frame_sweep_history_changed');
  if (repair && (storyContinuationLedgerPin(repairRows) !== repair.parentLedgerSha256 ||
      repair.historicalSteps.some(step => !results.get(step)?.completed || results.get(step)?.estimatedMicroUsd === null ||
        !results.get(step)?.privateResultAssetId))) engineSiteFail('engine_qa_frame_repair_history_changed');
  if ([...results.values()].some(result => claims.get(result.step)?.wireSha256 !== result.wireSha256)) {
    engineSiteFail('engine_result_without_claim');
  }
  const nextComparisonRetry = nextCall?.step === STORY_COMPARISON_RETRY_SLOT.id ? nextCall : undefined;
  const retry = claims.get(STORY_COMPARISON_RETRY_SLOT.id) ?? nextComparisonRetry;
  const retryResult = results.get(STORY_COMPARISON_RETRY_SLOT.id);
  let comparisonRecovered = false;
  if (retry) {
    const parents = STORY_COMPARISON_STEPS.filter(step => claims.get(step)?.wireSha256 === retry.wireSha256);
    const original = parents.length === 1 ? results.get(parents[0]) : undefined;
    if (!authority.storyComparisonOutputRetryPolicy || !original?.comparisonOutputLimit || original.completed ||
        original.estimatedMicroUsd === null || !original.privateResultAssetId)
      engineSiteFail('engine_story_comparison_retry_unbound');
    comparisonRecovered = retryResult?.completed === true && retryResult.estimatedMicroUsd !== null && !!retryResult.privateResultAssetId;
  }
  // narration-retry/v1: the single retry slot repeats exactly one page's failed wire after a known transient HTTP failure.
  const nextNarrationRetry = nextCall?.step === NARRATION_RETRY_SLOT.id ? nextCall : undefined;
  const narrationRetry = claims.get(NARRATION_RETRY_SLOT.id) ?? nextNarrationRetry;
  let narrationRecovered = false;
  if (narrationRetry) {
    const parents = [...claims.values()].filter(claim => isNarrationPageStep(claim.step) && claim.wireSha256 === narrationRetry.wireSha256);
    const original = parents.length === 1 ? results.get(parents[0].step) : undefined;
    if (authority.narrationRetryPolicy !== NARRATION_RETRY_POLICY || !original?.narrationTransientFailure || original.completed ||
        original.estimatedMicroUsd !== null || !original.privateResultAssetId)
      engineSiteFail('engine_narration_retry_unbound');
    const outcome = results.get(NARRATION_RETRY_SLOT.id);
    narrationRecovered = !!nextNarrationRetry ||
      (outcome?.completed === true && outcome.estimatedMicroUsd !== null && !!outcome.privateResultAssetId);
  }
  let accountedMicroUsd = 0, knownEstimateMicroUsd = 0, pendingCalls = 0, unknownCalls = 0, failedCalls = 0, overReservedCalls = 0;
  for (const claim of claims.values()) {
    const result = results.get(claim.step);
    if (!result) {
      accountedMicroUsd = add(accountedMicroUsd, claim.maximumMicroUsd);
      // The recorded unknown outcome keeps its full reserve (worst case) and never blocks; its page's `_qa2` must repeat its exact wire.
      if (spentUnknown(claim.step)) {
        const retry = claims.get(`${claim.step}2`) ?? (nextCall?.step === `${claim.step}2` ? nextCall : undefined);
        if (retry && retry.wireSha256 !== claim.wireSha256) engineSiteFail('engine_dispatch_unknown_retry_unbound');
        continue;
      }
      pendingCalls++; continue;
    }
    if (result.estimatedMicroUsd === null) {
      // Unknown usage keeps the claim's whole reservation. An evidenced transient narration failure carries exactly that as its
      // conservative debit; it is not an unknown call, but stays a failure only its one bound repeat can cover.
      accountedMicroUsd = add(accountedMicroUsd, claim.maximumMicroUsd);
      if (!result.narrationTransientFailure) unknownCalls++;
    } else {
      accountedMicroUsd = add(accountedMicroUsd, result.estimatedMicroUsd);
      knownEstimateMicroUsd = add(knownEstimateMicroUsd, result.estimatedMicroUsd);
      if (result.estimatedMicroUsd > claim.maximumMicroUsd) overReservedCalls++;
    }
    if (!result.completed) failedCalls++;
  }
  // Keep all failures in accounting. A confirmed output cutoff can authorize only its one exact-wire successor.
  let coveredFailures = (comparisonRecovered || nextComparisonRetry ? 1 : 0) + (narrationRecovered ? 1 : 0) + settledRechecks.size;
  if (authority.savedPageRecoveryPolicy) for (const result of results.values()) {
    if (result.sweepReviewFiltered) {
      if (!sweep || !qaFrameSweepFirstReview(sweep.pageNumber, result.step) || result.pageReviewOutputLimit ||
          result.completed || result.estimatedMicroUsd === null || !result.privateResultAssetId)
        engineSiteFail('engine_qa_frame_sweep_review_evidence_invalid');
      coveredFailures++;
      continue;
    }
    if (!result.pageReviewOutputLimit) continue;
    const slot = pageReviewRetrySlot(result.step, authority.pageDeliveryPolicy);
    if (!slot || result.completed || result.estimatedMicroUsd === null || !result.privateResultAssetId)
      engineSiteFail('engine_page_review_retry_evidence_invalid');
    // An isolated QA survey records the cutoff beside its saved frame. This known debit has no replacement attempt.
    if (sweep && qaFrameSweepAllowsStep(sweep.pageNumber, result.step)) {
      coveredFailures++;
      continue;
    }
    const next = nextCall?.step === slot ? nextCall : undefined;
    const successor = claims.get(slot) ?? next, outcome = results.get(slot);
    if (successor?.wireSha256 === result.wireSha256 &&
        (next || (outcome?.completed && outcome.estimatedMicroUsd !== null && outcome.privateResultAssetId))) coveredFailures++;
  }
  // storyboard-terminal-departure/v1: the one spent, output-cut bound repair this authority's chain record names (exact wire, known cost, saved
  // receipt) is a known debit the deterministic correction replaces; it is never re-bought. Any other failure still blocks.
  for (const result of results.values()) {
    const wire = sameOrderBoundDepartureFailedWire(departureChain, result.step);
    if (wire && result.wireSha256 === wire && !result.completed && result.estimatedMicroUsd !== null && result.privateResultAssetId) coveredFailures++;
  }
  const blocked = pendingCalls > 0 || unknownCalls > 0 || failedCalls > coveredFailures || overReservedCalls > 0 ||
    accountedMicroUsd > authority.budget.maximumMicroUsd || claims.size > authority.budget.maximumCalls;
  return { results, claims, accountedMicroUsd, knownEstimateMicroUsd, pendingCalls, unknownCalls, failedCalls, overReservedCalls,
    settledPageRecheckFailures: settledRechecks.size, nativeReviewReasks: [...claims.keys()].filter(isNativeReviewReask).length,
    logicalCalls: claims.size, blocked, kind: 'estimate_not_invoice' as const };
}

/** All inspection remains order-scoped and under the same lock as reservations. */
/** Only same-order activation supplies a prospective continuation. The registered parent's ledger stays authoritative. */
export async function inspectEngineOrderMeter(db: PrismaClient, input: EngineOrderAuthority, options?: PlannedContinuationMeter) {
  const authority = engineOrderAuthoritySchema.parse(input);
  return db.$transaction(async tx => {
    await lockOrder(tx, authority.orderId);
    const { nativeReviewReasks: _count, results: _results, claims: _claims, ...visible } =
      await snapshot(tx, authority, undefined, undefined, options);
    return visible;
  });
}

/** A sealed-book audit uses one validated ledger snapshot instead of locking the order for every saved result. */
export async function readEngineAdmissionLedger(tx: Tx, authority: EngineOrderAuthority) {
  const { results, claims, blocked } = await snapshot(tx, authority);
  const ordered = <T>(rows: Map<string, T>) => [...rows.entries()].sort(([a], [b]) => a.localeCompare(b));
  return { results, claims, blocked, digest: canonicalHash({ results: ordered(results), claims: ordered(claims) }) };
}

/**
 * Only dispatch when dispatchGranted=true, once, AFTER this promise resolves. Never auto-retry the
 * provider. A new invocation has a fresh nonce, so replaying a committed claim cannot dispatch twice.
 * Pooler retries WITHIN runAtomicOperation replay the same nonce before any provider call occurs.
 */
export async function reserveEngineCall(db: PrismaClient, input: {
  authority: EngineOrderAuthority; call: EngineCall;
  assertWorker?: (tx: Tx) => Promise<void>;
}, deps?: AtomicOperationDeps) {
  const authority = engineOrderAuthoritySchema.parse(input.authority), call = callSchema.parse(input.call);
  const digest = authorityDigest(authority), invocationId = randomUUID();
  const slot = authority.budget.steps.find(step => step.id === call.step);
  // A caller cannot lower a claim below the approved worst-case reserve to squeeze in more calls.
  if (!slot || call.maximumMicroUsd !== slot.maximumMicroUsd ||
      authority.storyContinuation && HISTORICAL_STORY_STEPS.includes(call.step) ||
      (authority.qaFrameRepair ? !qaFrameRepairAllowsStep(authority.qaFrameRepair, call.step)
        : authority.qaFrameSweep && !qaFrameSweepAllowsStep(authority.qaFrameSweep.pageNumber, call.step)) ||
      isCarriedEngineCall(authority, call.step))
    engineSiteFail('engine_step_not_authorized');
  const key = callKey(authority.orderId, call.step, 'claim');
  const claim = await runAtomicOperation(db, {
    operationKey: key, orderId: authority.orderId, kind: KINDS.claim,
    payloadHash: hashOperationPayload({ authoritySha256: digest, ...call }),
    beforeReceipt: async tx => {
      await assertDispatchable(tx, await lockOrder(tx, authority.orderId)); await requireAuthority(tx, authority);
      if (!authority.storyContinuation && await tx.atomicOperationReceipt.findUnique({ where: { operationKey: storyContinuationKey(authority.orderId) } }))
        engineSiteFail('engine_story_continuation_parent_closed');
      if (!authority.coverContinuation && await tx.atomicOperationReceipt.findUnique({ where: { operationKey: coverContinuationKey(authority.orderId) } }))
        engineSiteFail('engine_cover_continuation_parent_closed');
      if (!authority.appearanceContinuation && await tx.atomicOperationReceipt.findUnique({ where: { operationKey: appearanceContinuationKey(authority.orderId) } }))
        engineSiteFail('engine_appearance_continuation_parent_closed');
      // After activation the parent (old deployment and authority) can claim nothing more on this order.
      if (!authority.storyReviewContinuation && await tx.atomicOperationReceipt.findUnique({ where: { operationKey: storyReviewContinuationKey(authority.orderId) } }))
        engineSiteFail('engine_story_review_continuation_parent_closed');
      if (!authority.storyboardContinuation && await tx.atomicOperationReceipt.findUnique({ where: { operationKey: storyboardContinuationKey(authority.orderId) } }))
        engineSiteFail('engine_storyboard_continuation_parent_closed');
      if (!authority.storyboardRepairContinuation && await tx.atomicOperationReceipt.findUnique({ where: { operationKey: storyboardRepairContinuationKey(authority.orderId) } }))
        engineSiteFail('engine_storyboard_repair_continuation_parent_closed');
      // An earlier generation of the same-order chain can claim nothing once a later generation is published.
      if (await tx.atomicOperationReceipt.findUnique({ where: { operationKey: sameOrderContinuationKey(authority.orderId,
          (authority.sameOrderContinuations?.length ?? 0) + 1) }, select: { operationKey: true } }))
        engineSiteFail('engine_same_order_continuation_parent_closed');
      if (!authority.landmarkReviewContinuation && await tx.atomicOperationReceipt.findUnique({ where: { operationKey: landmarkReviewContinuationKey(authority.orderId) } }))
        engineSiteFail('engine_landmark_review_continuation_parent_closed');
      if (!authority.frameReviewContinuation && await tx.atomicOperationReceipt.findUnique({ where: { operationKey: frameReviewContinuationKey(authority.orderId) } }))
        engineSiteFail('engine_frame_review_continuation_parent_closed');
      if (!authority.qaFrameSweep && await tx.atomicOperationReceipt.findUnique({ where: { operationKey: qaFrameSweepKey(authority.orderId) } }))
        engineSiteFail('engine_qa_frame_sweep_parent_closed');
      if (!authority.qaFrameRepair && await tx.atomicOperationReceipt.findUnique({ where: { operationKey: qaFrameRepairKey(authority.orderId) } }))
        engineSiteFail('engine_qa_frame_repair_parent_closed');
      await input.assertWorker?.(tx);
    },
    run: async tx => {
      const state = await snapshot(tx, authority, key, call);
      if (state.blocked) engineSiteFail('engine_previous_call_unresolved_or_failed');
      if (isNativeReviewReask(call.step) && state.nativeReviewReasks >= NATIVE_BOOK_REVIEW_REASKS)
        engineSiteFail('engine_native_review_reask_limit');
      if (state.logicalCalls >= authority.budget.maximumCalls ||
          add(state.accountedMicroUsd, call.maximumMicroUsd) > authority.budget.maximumMicroUsd) engineSiteFail('engine_budget_exhausted');
      return claimSchema.parse({ ...call, authoritySha256: digest, invocationId });
    },
    validateReplay: async (_tx, recorded) => { claimSchema.parse(recorded); },
  }, deps);
  return { dispatchGranted: claim.invocationId === invocationId, claim };
}

/**
 * Check the accounted-for claim while holding the Order lock, both at the final dispatch fence and when deciding whether an unrelated
 * worker failure needs call reconciliation. Late receipts are checked by key so they remain evidence even if they cannot be replayed.
 */
export async function readEngineDispatchUnknownIssueLocked(tx: Tx, authority: EngineOrderAuthority, record: DispatchUnknownRecord) {
  const { orderId } = authority;
  const { step, wireSha256, reserveMicroUsd: maximumMicroUsd, claimPayloadHash } = record;
  const late = await tx.atomicOperationReceipt.findMany({ where: { orderId,
    operationKey: { in: [callKey(orderId, step, 'pending'), callKey(orderId, step, 'result')] } }, select: { operationKey: true } });
  if (late.length) return ENGINE_DISPATCH_UNKNOWN_LATE_EVIDENCE;
  const row = await tx.atomicOperationReceipt.findUnique({ where: { operationKey: callKey(orderId, step, 'claim') } });
  const authoritySha256 = engineCallAuthorityDigest(authority, step);
  if (!row || row.kind !== KINDS.claim || row.orderId !== orderId || row.payloadHash !== claimPayloadHash ||
      claimPayloadHash !== hashOperationPayload({ authoritySha256, step, wireSha256, maximumMicroUsd }))
    return ENGINE_DISPATCH_UNKNOWN_CHANGED;
  const claim = z.object({ value: claimSchema }).strict().safeParse(row.result);
  if (!claim.success || claim.data.value.step !== step || claim.data.value.wireSha256 !== wireSha256 ||
      claim.data.value.authoritySha256 !== authoritySha256 || claim.data.value.maximumMicroUsd !== maximumMicroUsd)
    return ENGINE_DISPATCH_UNKNOWN_CHANGED;
}

/** Presence is enough to forbid a second submission, even if checkpoint repair is still outstanding. */
export async function hasEngineCallClaim(db: Pick<Tx, 'atomicOperationReceipt'>, orderId: string, step: string) {
  const claim = await db.atomicOperationReceipt.findUnique({
    where: { operationKey: callKey(orderId, step, 'claim') }, select: { operationKey: true },
  });
  return !!claim;
}

async function requireBoundClaim(tx: Tx, orderId: string, binding: Pick<EngineCallResult, 'step' | 'wireSha256' | 'authoritySha256'>) {
  const row = await tx.atomicOperationReceipt.findUnique({ where: { operationKey: callKey(orderId, binding.step, 'claim') } });
  if (!row || row.kind !== KINDS.claim || row.orderId !== orderId) engineSiteFail('engine_result_without_claim');
  const claim = unwrap(claimSchema, row.result);
  const { step, wireSha256, maximumMicroUsd, authoritySha256 } = claim;
  if (step !== binding.step || wireSha256 !== binding.wireSha256 || authoritySha256 !== binding.authoritySha256 ||
      row.payloadHash !== hashOperationPayload({ authoritySha256, step, wireSha256, maximumMicroUsd })) engineSiteFail('engine_result_binding');
}

/** An accepted asynchronous request can be recorded even after the writer loses its lease. No progress or cost is updated. */
export async function recordEngineCallPending(db: PrismaClient, authority: EngineOrderAuthority, step: string, wireSha256: string,
  providerId: string, deadlineAt: number) {
  if (isCarriedEngineCall(authority, step)) engineSiteFail(carriedWriteError(authority));
  const pending = pendingSchema.required().parse({ step, wireSha256, authoritySha256: authorityDigest(authority), providerId, deadlineAt });
  return runAtomicOperation(db, {
    operationKey: callKey(authority.orderId, step, 'pending'), orderId: authority.orderId, kind: KINDS.pending,
    payloadHash: hashOperationPayload(pending),
    beforeReceipt: async tx => {
      await lockOrder(tx, authority.orderId); await requireAuthority(tx, authority);
      await requireBoundClaim(tx, authority.orderId, pending);
    },
    run: async () => pending,
    validateReplay: async (_tx, recorded) => {
      if (hashOperationPayload(pendingSchema.parse(recorded)) !== hashOperationPayload(pending)) engineSiteFail('engine_worker_pending_id_changed');
    },
  });
}

export async function readEngineCallPending(db: PrismaClient, authority: EngineOrderAuthority, step: string, wireSha256: string,
  cachedProviderId?: string) {
  return db.$transaction(async tx => {
    await lockOrder(tx, authority.orderId);
    return readEngineCallPendingLocked(tx, authority, step, wireSha256, cachedProviderId);
  });
}

/** The caller holds the Order lock, including when classifying recovery after an ambiguous database acknowledgement. */
export async function readEngineCallPendingLocked(tx: Tx, authority: EngineOrderAuthority, step: string, wireSha256: string,
  cachedProviderId?: string) {
  await requireAuthority(tx, authority);
  const row = await tx.atomicOperationReceipt.findUnique({ where: { operationKey: callKey(authority.orderId, step, 'pending') } });
  const binding = { step, wireSha256, authoritySha256: authorityDigest(authority) };
  const pending = row ? unwrap(pendingSchema, row.result) : null;
  if (row && pending && (row.kind !== KINDS.pending || row.orderId !== authority.orderId || pending.step !== step ||
      pending.wireSha256 !== wireSha256 || pending.authoritySha256 !== binding.authoritySha256 ||
      row.payloadHash !== hashOperationPayload(pending)))
    engineSiteFail('engine_worker_pending_request_changed');
  if (cachedProviderId !== undefined && (!pendingProviderId.safeParse(cachedProviderId).success ||
      pending && pending.providerId !== cachedProviderId))
    engineSiteFail('engine_worker_pending_id_changed');
  if (pending || cachedProviderId !== undefined) await requireBoundClaim(tx, authority.orderId, binding);
  return pending;
}

/**
 * Always record returned usage, including above-reserve cost and failures. Settlement is allowed
 * after cancellation/hold; otherwise a late billed answer would disappear. Null keeps the FULL
 * reserve and blocks further calls. Cost derives from the adapter's raw receipt, never browser input.
 */
export async function settleEngineCall(db: PrismaClient, input: {
  authority: EngineOrderAuthority;
  step: string; wireSha256: string; receiptSha256: string; completed: boolean; estimatedMicroUsd: number | null;
  privateResultAssetId?: string;
  comparisonOutputLimit?: true;
  pageReviewOutputLimit?: true;
  sweepReviewFiltered?: true;
  narrationTransientFailure?: true;
}, deps?: AtomicOperationDeps) {
  const authority = engineOrderAuthoritySchema.parse(input.authority);
  if (isCarriedEngineCall(authority, input.step)) engineSiteFail(carriedWriteError(authority));
  const result = resultSchema.parse({ step: input.step, wireSha256: input.wireSha256,
    authoritySha256: authorityDigest(authority), receiptSha256: input.receiptSha256,
    completed: input.completed, estimatedMicroUsd: input.estimatedMicroUsd,
    ...(input.comparisonOutputLimit ? { comparisonOutputLimit: input.comparisonOutputLimit } : {}),
    ...(input.pageReviewOutputLimit ? { pageReviewOutputLimit: input.pageReviewOutputLimit } : {}),
    ...(input.sweepReviewFiltered ? { sweepReviewFiltered: input.sweepReviewFiltered } : {}),
    ...(input.narrationTransientFailure ? { narrationTransientFailure: input.narrationTransientFailure } : {}),
    ...(input.privateResultAssetId ? { privateResultAssetId: input.privateResultAssetId } : {}) });
  if (result.narrationTransientFailure && (authority.narrationRetryPolicy !== NARRATION_RETRY_POLICY || !isNarrationPageStep(result.step) ||
      result.completed || result.estimatedMicroUsd !== null || !result.privateResultAssetId))
    engineSiteFail('engine_narration_retry_evidence_invalid');
  if (result.comparisonOutputLimit && (!authority.storyComparisonOutputRetryPolicy || !isStoryComparisonStep(result.step) ||
      result.completed || result.estimatedMicroUsd === null || !result.privateResultAssetId))
    engineSiteFail('engine_story_comparison_retry_evidence_invalid');
  if (result.pageReviewOutputLimit && (!authority.savedPageRecoveryPolicy || !pageReviewRetrySlot(result.step, authority.pageDeliveryPolicy) ||
      result.completed || result.estimatedMicroUsd === null || !result.privateResultAssetId))
    engineSiteFail('engine_page_review_retry_evidence_invalid');
  if (result.sweepReviewFiltered && (!authority.qaFrameSweep || !qaFrameSweepFirstReview(authority.qaFrameSweep.pageNumber, result.step) ||
      result.pageReviewOutputLimit || result.completed || result.estimatedMicroUsd === null || !result.privateResultAssetId))
    engineSiteFail('engine_qa_frame_sweep_review_evidence_invalid');
  return runAtomicOperation(db, {
    operationKey: callKey(authority.orderId, result.step, 'result'), orderId: authority.orderId, kind: KINDS.result,
    payloadHash: hashOperationPayload(result),
    beforeReceipt: async tx => { await lockOrder(tx, authority.orderId); await requireAuthority(tx, authority); },
    run: async tx => {
      await requireBoundClaim(tx, authority.orderId, result);
      return result;
    },
    validateReplay: async (_tx, recorded) => { resultSchema.parse(recorded); },
  }, deps);
}

/** Recover the same settled bytes after a crash between settlement and the job checkpoint write. */
export async function readEngineCallResult(db: PrismaClient, authority: EngineOrderAuthority, step: string) {
  return db.$transaction(async tx => {
    await lockOrder(tx, authority.orderId);
    return readEngineCallResultLocked(tx, authority, step);
  });
}

/** The caller holds the Order lock. Recovery checks also bind the result to the reserved wire. */
export async function readEngineCallResultLocked(tx: Tx, authority: EngineOrderAuthority, step: string, wireSha256?: string) {
  await requireAuthority(tx, authority);
  const row = await tx.atomicOperationReceipt.findUnique({ where: { operationKey: callKey(authority.orderId, step, 'result') } });
  if (!row) return null;
  const result = unwrap(resultSchema, row.result);
  const expected = engineCallAuthorityDigest(authority, step);
  if (row.kind !== KINDS.result || row.orderId !== authority.orderId || result.step !== step || result.authoritySha256 !== expected ||
      row.payloadHash !== hashOperationPayload(result)) engineSiteFail('engine_result_binding');
  if (wireSha256 !== undefined) {
    if (result.wireSha256 !== wireSha256) engineSiteFail('engine_result_binding');
    await requireBoundClaim(tx, authority.orderId, result);
  }
  return result;
}
