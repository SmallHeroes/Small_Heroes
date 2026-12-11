import 'server-only';
import { z } from 'zod';
import { canonicalHash } from '@/lib/canonical-json';
import { auditionPageReviewSchemaForContext, pageDeliverable, type AuditionAttempt, type SavedPage } from '@/lib/personal-wizard/simple-book-reviewed-audition';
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
    return proof.success ? [{ proof: proof.data, attempt, contextSha: page.contextSha }] : [];
  });
}

export function savedPageRecheck(checkpoint: EngineCheckpoint, step: string) {
  const proof = checkpoint.settledPageRechecks?.[step];
  return proof?.step === step && pageRecheckMatchesCheckpoint(checkpoint, proof) ? proof : undefined;
}

const reviewBindingSchema = z.object({
  candidateSha: z.string().regex(/^[a-f0-9]{64}$/),
  contextSha: z.string().regex(/^[a-f0-9]{64}$/), context: z.record(z.unknown()),
});
const requestWireSchema = z.object({
  body: z.object({ input: z.array(z.object({ content: z.array(z.object({ type: z.string(), text: z.string().optional() })) })).min(1) }),
});
export function nativePageReviewBinding(wire: unknown) {
  const request = requestWireSchema.safeParse(wire);
  if (!request.success) return;
  const text = request.data.body.input[0].content.find(part => part.type === 'input_text')?.text;
  if (text === undefined) return;
  try {
    const parsed = reviewBindingSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
  } catch { /* A malformed archive supplies no review binding. */ }
}

export function matchesRetainedPageReview(attempt: AuditionAttempt, contextSha: string,
  first: ReturnType<typeof nativePageReviewBinding>, repeat: ReturnType<typeof nativePageReviewBinding>,
  primary: EngineProviderResult | null, measured: EngineProviderResult | null) {
  if (!first || !repeat || first.contextSha !== contextSha || repeat.contextSha !== contextSha ||
      first.candidateSha !== attempt.candidate?.imageSha || repeat.candidateSha !== first.candidateSha ||
      canonicalHash(repeat.context) !== canonicalHash(first.context) ||
      !primary?.usable || !measured?.usable || canonicalHash(measured.output) !== canonicalHash(attempt.identity)) return false;
  const review = auditionPageReviewSchemaForContext(first.context).safeParse(primary.output);
  return review.success && canonicalHash(review.data) === canonicalHash(attempt.review);
}

export type RecheckReceipt = { completed: boolean; wireSha256: string; result: EngineProviderResult };
export function matchesSettledPageRecheckReceipt(proof: SettledPageRecheck, settlement: EngineCallResult, saved: RecheckReceipt) {
  return settlement.step === proof.step && settlement.privateResultAssetId === proof.resultAssetId &&
    settlement.wireSha256 === proof.wireSha256 && settlement.completed === false &&
    settlement.estimatedMicroUsd !== null && !settlement.pageReviewOutputLimit && !settlement.narrationTransientFailure &&
    !settlement.comparisonOutputLimit && !settlement.sweepReviewFiltered &&
    saved.completed === false && saved.wireSha256 === proof.wireSha256 && saved.result?.usable === false && saved.result.output === null &&
    saved.result.estimatedMicroUsd === settlement.estimatedMicroUsd && canonicalHash(saved) === settlement.receiptSha256 &&
    saved.result.responsesOutputLimit === true;
}
