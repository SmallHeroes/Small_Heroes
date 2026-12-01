import 'server-only';
import { isStoryComparisonStep } from './story-comparison-retry-policy';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { canonicalHash } from '@/lib/canonical-json';
import {
  calibrationStoryboardReviewSchema, claimBasisStoryboardReviewSchema, impactStoryboardReviewSchema,
  personalStoryboardReviewSchema, sceneRelationsStoryboardReviewSchema,
} from '@/lib/personal-wizard/storyboard';
import { storyboardRepairFindings, type StoryboardRepairFinding } from '@/lib/personal-wizard/storyboard-repair';
import type { CalibrationIssue } from '@/lib/personal-wizard/storyboard-calibration';
import type { StoryboardReviewIssue } from '@/lib/personal-wizard/storyboard-review-impact';
import { ENGINE_STORYBOARD_HELD, ENGINE_STORYBOARD_PREPARATION_REFUSED } from './contract';
import { CUSTOMER_STORYBOARD_REPAIR_STEPS } from './current-engine-policy';
import { parseEngineCheckpoint, type EngineProviderResult } from './durable-worker';
import { engineCallAuthorityDigest, readEngineCallResult } from './order-meter';
import { loadEnginePrivateAsset, readEnginePrivateBytes } from './private-assets';
import type { EnginePrivateStorage } from './private-storage';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaScope } from './qa-order-policy';
import { ENGINE_BOUND_REPAIR_REVIEW_STEP, ENGINE_BOUND_REVIEW_STEP } from './storyboard-binding-policy';
import { APPEARANCE_CONTINUATION_SLOTS } from './appearance-continuation-policy';

const steps = [
  'initial_storyboard_review', ...CUSTOMER_STORYBOARD_REPAIR_STEPS.map(step => step + '_review'),
  'prep_storyboard_0_review', ENGINE_BOUND_REVIEW_STEP, ENGINE_BOUND_REPAIR_REVIEW_STEP,
  APPEARANCE_CONTINUATION_SLOTS.initial_storyboard_review, APPEARANCE_CONTINUATION_SLOTS.prep_child_bound_review,
];

const archivedReview = z.union([
  personalStoryboardReviewSchema, impactStoryboardReviewSchema, claimBasisStoryboardReviewSchema,
  calibrationStoryboardReviewSchema, sceneRelationsStoryboardReviewSchema,
]);

export type QaStoryboardIssue = StoryboardReviewIssue & Partial<Pick<CalibrationIssue, 'basis' | 'citation'>>;
type QaStoryboardFinding = StoryboardRepairFinding & { issues?: QaStoryboardIssue[] };
type ArchivedCheck = { category: string; verdict: StoryboardRepairFinding['verdict']; issues?: QaStoryboardIssue[] };
export type QaStoryboardReview = { step: string; findings: QaStoryboardFinding[] | null };

function archivedFindings(review: z.infer<typeof archivedReview>): QaStoryboardFinding[] {
  return storyboardRepairFindings(review).map(finding => {
    const checks: ArchivedCheck[] = finding.scope === 'book' ? review.bookChecks
      : review.frames.filter(frame => frame.pageNumber === finding.pageNumber).flatMap<ArchivedCheck>(frame => frame.checks);
    const matches = checks.filter(check => check.category === finding.category && check.verdict === finding.verdict);
    const [check] = matches;
    if (matches.length !== 1 || check?.issues === undefined) return finding;
    const issues = check.issues.map(issue => ({
      impact: issue.impact, ref: issue.ref, note: issue.note, whyNotMaterial: issue.whyNotMaterial,
      ...(issue.basis === undefined ? {} : { basis: issue.basis }),
      ...(issue.citation === undefined ? {} : { citation: issue.citation }),
    }));
    return { ...finding, issues };
  });
}

/**
 * The authenticated QA owner/operator's held order, or nothing: fake-payment QA scope, exact actor and origin, the named quality
 * hold, an accepted fake payment and an operator checkpoint owned by the same actor. No storage is touched before every gate passes.
 */
export async function qaHeldOperatorCheckpoint(db: PrismaClient, orderId: string, actorId: string, origin: string,
  holds: readonly string[]) {
  const qa = engineQaScope();
  if (qa?.payment !== 'fake' || qa.parentId !== actorId || qa.origin !== origin) return;
  const order = await db.order.findUnique({ where: { id: orderId }, include: { wizardSession: true, generationJob: true } });
  if (!order || order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER ||
      !engineOrderPaymentAccepted(order, order.wizardSession?.sessionId) || !order.generationJob) return;
  const cp = parseEngineCheckpoint(order.generationJob.pipelineCache);
  if (!qaHeldOrderState(order, cp, orderId, holds) || cp.ownerId !== actorId) return;
  return cp;
}

/**
 * The order-level half of qaHeldOperatorCheckpoint, shared with read-only QA views that gate the actor themselves: the order is parked
 * for the operator under one of the named quality holds, and its checkpoint is the matching operator checkpoint of this order.
 */
export function qaHeldOrderState(order: { status: unknown; deliveryHoldReason: string | null; lastError: string | null },
  cp: ReturnType<typeof parseEngineCheckpoint>, orderId: string, holds: readonly string[]) {
  return order.status === 'needs_human_qa' && order.deliveryHoldReason === 'engine_site_hold:infrastructure' &&
    !!order.lastError && holds.includes(order.lastError) && cp.phase === 'operator' && cp.authority.orderId === orderId;
}

/** The saved provider output of one settled step, bound to its meter row, asset, receipt hash, wire and cost; otherwise null. */
export async function readQaSettledOutput(db: PrismaClient, storage: () => EnginePrivateStorage, orderId: string,
  cp: ReturnType<typeof parseEngineCheckpoint>, step: string): Promise<unknown | null> {
  return (await readQaSettledResult(db, storage, orderId, cp, step))?.output ?? null;
}

/** The complete saved provider result of one settled step under the same bindings as readQaSettledOutput; otherwise null. */
export async function readQaSettledResult(db: PrismaClient, storage: () => EnginePrivateStorage, orderId: string,
  cp: ReturnType<typeof parseEngineCheckpoint>, step: string, includeComparisonOutputLimit = false): Promise<EngineProviderResult | null> {
  const call = cp.calls[step];
  try {
    const settled = await readEngineCallResult(db, cp.authority, step);
    const comparisonOutputLimit = includeComparisonOutputLimit && cp.authority.storyComparisonOutputRetryPolicy &&
      isStoryComparisonStep(step) && settled?.comparisonOutputLimit === true;
    if (!call?.settled || !settled || (!settled.completed && !comparisonOutputLimit) || !settled.privateResultAssetId ||
        settled.privateResultAssetId !== call.resultAssetId || settled.wireSha256 !== call.wireSha256 ||
        settled.step !== step || settled.authoritySha256 !== engineCallAuthorityDigest(cp.authority, step) ||
        settled.estimatedMicroUsd === null) return null;
    const asset = await loadEnginePrivateAsset(db, settled.privateResultAssetId);
    if (asset.kind !== 'receipt' || asset.orderId !== orderId || asset.ownerId !== cp.ownerId ||
        asset.draftId !== cp.draftId || asset.contentType !== 'application/json') return null;
    const saved = JSON.parse((await readEnginePrivateBytes(storage(), asset)).toString('utf8'));
    if (canonicalHash(saved) !== settled.receiptSha256 || saved.wireSha256 !== call.wireSha256 ||
        saved.completed !== settled.completed || saved.result?.estimatedMicroUsd !== settled.estimatedMicroUsd ||
        (!saved.completed && (saved.result?.usable !== false || saved.result.responsesOutputLimit !== true))) return null;
    return saved.result as EngineProviderResult;
  } catch {
    return null;
  }
}

/** An operator's view of the existing receipts, using the same finding projection as the repair input. */
export async function readQaStoryboardReviews(db: PrismaClient, storage: () => EnginePrivateStorage,
  orderId: string, actorId: string, origin: string): Promise<QaStoryboardReview[] | undefined> {
  const cp = await qaHeldOperatorCheckpoint(db, orderId, actorId, origin, [ENGINE_STORYBOARD_HELD, ENGINE_STORYBOARD_PREPARATION_REFUSED]);
  if (!cp) return;
  return Promise.all(steps.filter(step => cp.calls[step]).map(async step => {
    const output = await readQaSettledOutput(db, storage, orderId, cp, step);
    try {
      return { step, findings: output === null ? null : archivedFindings(archivedReview.parse(output)) };
    } catch {
      return { step, findings: null };
    }
  }));
}
