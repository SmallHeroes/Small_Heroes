import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { COVER_CONTINUATION_HOLD_OUTPUT, coverContinuationHoldSchema, LANDMARK_REVIEW_CONTINUATION_HOLD_OUTPUT, pageLadderHoldSchema, SAVED_PAGE_HOLD_OUTPUT, SAVED_PAGE_RECOVERY, savedPageHoldSchema } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { z } from 'zod';
import { ENGINE_SAVED_PAGE_HELD } from './contract';
import { FRAME_REVIEW_HOLD_OUTPUT } from './frame-review-materiality';
import { loadEnginePrivateAsset, readEnginePrivateBytes } from './private-assets';
import type { EnginePrivateStorage } from './private-storage';
import { qaHeldOperatorCheckpoint } from './qa-storyboard-reviews';

/** A bound diagnostic for the QA owner only. It has no authority to reissue a provider call. */
export async function readQaSavedPageHold(db: PrismaClient, storage: () => EnginePrivateStorage,
  orderId: string, actorId: string, origin: string) {
  const checkpoint = await qaHeldOperatorCheckpoint(db, orderId, actorId, origin, [ENGINE_SAVED_PAGE_HELD]);
  if (checkpoint?.authority.savedPageRecoveryPolicy !== SAVED_PAGE_RECOVERY) return;
  const output = checkpoint.authority.coverContinuation ? COVER_CONTINUATION_HOLD_OUTPUT
    : checkpoint.authority.frameReviewContinuation ? FRAME_REVIEW_HOLD_OUTPUT
      : checkpoint.authority.landmarkReviewContinuation ? LANDMARK_REVIEW_CONTINUATION_HOLD_OUTPUT : SAVED_PAGE_HOLD_OUTPUT;
  const id = checkpoint.outputs[output];
  if (!id) return;
  const asset = await loadEnginePrivateAsset(db, id);
  if (asset.orderId !== orderId || asset.ownerId !== actorId || asset.draftId !== checkpoint.draftId ||
      asset.kind !== 'receipt' || asset.contentType !== 'application/json') return;
  // page-delivery-ladder/v1: the floor's hold after the safe redraw records its three drawings.
  const schema = checkpoint.authority.coverContinuation ? z.union([savedPageHoldSchema, coverContinuationHoldSchema])
    : checkpoint.authority.pageDeliveryPolicy ? z.union([savedPageHoldSchema, pageLadderHoldSchema]) : savedPageHoldSchema;
  return schema.parse(JSON.parse((await readEnginePrivateBytes(storage(), asset)).toString('utf8')));
}
