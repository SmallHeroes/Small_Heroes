import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import type { SavedPage } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { engineSiteFail } from './contract';
import type { EngineCheckpoint } from './durable-worker';
import { engineCallAuthorityDigest, readEngineCallResult } from './order-meter';
import { readQaSettledResult } from './qa-storyboard-reviews';
import { loadEnginePrivateAsset, readEnginePrivateBytes } from './private-assets';
import type { EnginePrivateStorage } from './private-storage';
import { matchesRetainedPageReview, matchesSettledPageRecheckReceipt, nativePageReviewBinding, pageRechecksRetainedByFrame,
  type RecheckReceipt } from './settled-page-recheck';
import { nativePageRecheckStep, pageRecheckMatchesCheckpoint, type SettledPageRecheckBinding } from './settled-page-recheck-policy';

const invalidEvidence = () => engineSiteFail('engine_settled_page_recheck_evidence_changed');

/** On the retired revision only the finalized page and the provider receipts exist. Validate them before opening a new authority. */
export async function verifyHeldPageRecheck(db: PrismaClient, storage: () => EnginePrivateStorage,
  checkpoint: EngineCheckpoint, binding: SettledPageRecheckBinding) {
  if (!pageRecheckMatchesCheckpoint(checkpoint, binding)) return invalidEvidence();
  const frame = nativePageRecheckStep(binding.step)![1], original = binding.step.slice(0, -1);
  const identity = binding.step.replace(/_qa2$/, '_identity');
  const orderId = checkpoint.authority.orderId;
  const readReceipt = async (id: string) => {
    const asset = await loadEnginePrivateAsset(db, id);
    if (asset.orderId !== orderId || asset.draftId !== checkpoint.draftId || asset.ownerId !== checkpoint.ownerId ||
        asset.kind !== 'receipt' || asset.contentType !== 'application/json') return invalidEvidence();
    return JSON.parse((await readEnginePrivateBytes(storage(), asset)).toString('utf8'));
  };
  const call = checkpoint.calls[binding.step];
  const wireCandidate = async (step: string) => {
    const call = checkpoint.calls[step];
    if (!call?.settled) return invalidEvidence();
    const request = await readReceipt(call.requestAssetId);
    if (request.authoritySha256 !== engineCallAuthorityDigest(checkpoint.authority, step) || request.call?.step !== step ||
        request.call.wireSha256 !== call.wireSha256 || canonicalHash(request.wire) !== call.wireSha256)
      return invalidEvidence();
    return nativePageReviewBinding(request.wire);
  };
  const page = await readReceipt(binding.pageAssetId) as SavedPage;
  const matching = pageRechecksRetainedByFrame(checkpoint, `native_page_${frame}`, page, binding.pageAssetId)
    .find(({ proof }) => proof.step === binding.step);
  if (!matching) return invalidEvidence();
  const { proof, attempt } = matching;
  const [settled, saved, primary, measured, firstWire, repeatWire] = await Promise.all([
    readEngineCallResult(db, checkpoint.authority, binding.step), readReceipt(binding.resultAssetId) as Promise<RecheckReceipt>,
    readQaSettledResult(db, storage, orderId, checkpoint, original), readQaSettledResult(db, storage, orderId, checkpoint, identity),
    wireCandidate(original), wireCandidate(binding.step),
  ]);
  if (!settled || !matchesSettledPageRecheckReceipt(proof, settled, saved) ||
      !matchesRetainedPageReview(attempt, page.contextSha, firstWire, repeatWire, primary, measured) ||
      (call.pendingId && (saved.result.raw as { id?: unknown } | null)?.id !== call.pendingId)) return invalidEvidence();
  return proof;
}
