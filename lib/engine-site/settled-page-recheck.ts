import 'server-only';
import { canonicalHash } from '@/lib/canonical-json';
import { pageDeliverable, type SavedPage } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { AUDITION_PIXEL_OUTPUT_LIMIT } from '@/lib/personal-wizard/saved-page-recovery-policy';
import type { EngineCheckpoint, EngineProviderResult } from './durable-worker';
import type { EngineCallResult } from './order-meter';
import { nativePageRecheckStep, pageRecheckMatchesCheckpoint, settledPageRecheckSchema, type SettledPageRecheck } from './settled-page-recheck-policy';

export function pageRechecksRetainedByFrame(checkpoint: EngineCheckpoint, name: string, value: unknown, pageAssetId: string) {
  const frame = /^native_page_([0-8])$/.exec(name)?.[1];
  if (!checkpoint.authority.savedPageRecoveryPolicy || !checkpoint.authority.pageDeliveryPolicy || frame === undefined) return [];
  const page = value as SavedPage | null;
  if (page?.pageNumber !== Number(frame) || !page.chosen || !Array.isArray(page.attempts) || !pageDeliverable(page.chosen) ||
      !page.attempts.some(attempt => canonicalHash(attempt) === canonicalHash(page.chosen))) return [];
  return page.attempts.flatMap(attempt => {
    const step = `page_${frame}_${attempt.attempt}_qa2`;
    const call = checkpoint.calls[step];
    if (!nativePageRecheckStep(step) || !attempt.reviewReask?.recoveryError || !call?.settled || !call.resultAssetId ||
        attempt.candidate?.imageName !== `page_${frame}_${attempt.attempt}.png` || !pageDeliverable(attempt) ||
        (attempt.reviewReask.originalReviewSha && attempt.reviewReask.originalReviewSha !== canonicalHash(attempt.review))) return [];
    const proof = settledPageRecheckSchema.safeParse({ step, wireSha256: call.wireSha256, resultAssetId: call.resultAssetId,
      pageAssetId, recoveryError: attempt.reviewReask.recoveryError });
    return proof.success ? [{ proof: proof.data, attempt }] : [];
  });
}

export function savedPageRecheck(checkpoint: EngineCheckpoint, step: string) {
  const proof = checkpoint.settledPageRechecks?.[step];
  return proof?.step === step && pageRecheckMatchesCheckpoint(checkpoint, proof) ? proof : undefined;
}

export type RecheckReceipt = { completed: boolean; wireSha256: string; result: EngineProviderResult };
export function matchesSettledPageRecheckReceipt(proof: SettledPageRecheck, settlement: EngineCallResult, saved: RecheckReceipt) {
  return settlement.step === proof.step && settlement.privateResultAssetId === proof.resultAssetId &&
    settlement.wireSha256 === proof.wireSha256 && settlement.completed === false &&
    settlement.estimatedMicroUsd !== null && !settlement.pageReviewOutputLimit && !settlement.narrationTransientFailure &&
    !settlement.comparisonOutputLimit && !settlement.sweepReviewFiltered &&
    saved.completed === false && saved.wireSha256 === proof.wireSha256 && saved.result?.usable === false && saved.result.output === null &&
    saved.result.estimatedMicroUsd === settlement.estimatedMicroUsd && canonicalHash(saved) === settlement.receiptSha256 &&
    (saved.result.responsesOutputLimit === true) === (proof.recoveryError === AUDITION_PIXEL_OUTPUT_LIMIT);
}
