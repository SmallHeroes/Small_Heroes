import { z } from 'zod';
import { closedContainerIdsSchema } from '@/lib/personal-wizard/frame-continuity';
import { frameSweepRowSchema, frameSweepRowsSchema, type FrameSweepRow } from '@/lib/personal-wizard/frame-review-sweep';
import { PAGE_CHILD_RESEMBLANCE_MIN_THRESHOLD } from '@/lib/generation-pipeline/page-child-resemblance-vision';

export const QA_FRAME_REPAIR_COMPLETE = 'engine_qa_frame_repair_complete';
export const QA_FRAME_REPAIR_BOOK = 'qa_frame_repair_book';
export const QA_FRAME_REPAIR_NATIVE = 'qa_frame_repair_native';
export const QA_FRAME_REPAIR_RECORD = 'engine_site_qa_frame_repair_v1';
export const qaFrameRepairKey = (orderId: string) => `engine-site/v1/${orderId}/qa-frame-repair`;
export const qaFrameRepairResultSchema = z.object({ report: frameSweepRowsSchema,
  reviews: z.array(frameSweepRowSchema).min(1).max(4) }).strict();
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const step = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/);
const frameNumber = z.number().int().min(1).max(8);
const source = { pageNumber: frameNumber, candidateSha: sha, contextSha: sha };
const target = z.discriminatedUnion('action', [
  z.object({ ...source, action: z.literal('review_saved'), attempt: z.number().int().min(0).max(1),
    reviewError: z.enum(['audition_review_landmark_topology', 'audition_review_landmark_inventory', 'audition_pixel_schema']),
  }).strict(),
  z.object({ ...source, action: z.literal('edit_once'), attempt: z.number().int().min(1).max(2),
    closeContainers: closedContainerIdsSchema, comparisonPage: frameNumber.nullable(),
  }).strict(),
]);

export const qaFrameRepairAuthoritySchema = z.object({
  version: z.literal('qa-frame-repair/v1'),
  parentAuthoritySha256: sha, parentCheckpointSha256: sha, parentLedgerSha256: sha, parentBookSha256: sha, originalPaymentSha256: sha,
  historicalSteps: z.array(step).min(1).max(120).refine(steps => steps.every((id, i) => !i || id > steps[i - 1])),
  targets: z.array(target).min(1).max(4).refine(targets => new Set(targets.map(t => t.pageNumber)).size === targets.length &&
    targets.filter(t => t.action === 'review_saved').length <= 1 && targets.filter(t => t.action === 'edit_once').length <= 3 &&
    targets.every(t => t.action === 'review_saved' || t.comparisonPage === null || t.comparisonPage < t.pageNumber)),
  activatedAt: z.number().int().positive(),
}).strict();
export const qaFrameRepairGrantSchema = qaFrameRepairAuthoritySchema.omit({ activatedAt: true }).extend({
  orderId: step, sourceRevision: z.string().regex(/^[a-f0-9]{40}$/), approvedReviewSha256: sha,
  expectedDeliveryFence: z.number().int().nonnegative(), expiresAt: z.number().int().positive(),
}).strict();
export type QaFrameRepair = z.infer<typeof qaFrameRepairAuthoritySchema>;
export type QaFrameRepairGrant = z.infer<typeof qaFrameRepairGrantSchema>;
export type QaFrameRepairTarget = z.infer<typeof target>;
export const qaFrameRepairStem = (t: QaFrameRepairTarget) => `page_${t.pageNumber}_${t.attempt}`;
export function qaFrameRepairTargetSteps(t: QaFrameRepairTarget) {
  const stem = qaFrameRepairStem(t);
  return t.action === 'edit_once' ? [stem, `${stem}_qa`, `${stem}_identity`] : [`${stem}_qa2`, `${stem}_identity`];
}
export const qaFrameRepairAllowsStep = (repair: QaFrameRepair, pending: string) =>
  repair.targets.some(t => qaFrameRepairTargetSteps(t).includes(pending));

export function qaFrameRepairCanDisplay(target: QaFrameRepairTarget, row: FrameSweepRow) {
  const [review] = row.attempts;
  return row.pageNumber === target.pageNumber && !row.withheld && !!row.image &&
    row.image.imageName === `${qaFrameRepairStem(target)}.png` && row.attempts.length === 1 &&
    review.status === row.status && review.attempt === target.attempt && review.imageSha === row.image.imageSha &&
    review.identityVerified === true && (review.identityScore ?? 0) >= PAGE_CHILD_RESEMBLANCE_MIN_THRESHOLD &&
    !review.findings.some(finding => finding.impact === 'identity' || finding.impact === 'safety') &&
    (target.action === 'review_saved' ? row.image.imageSha === target.candidateSha && row.contextSha === target.contextSha &&
      ['qa_supported', 'held'].includes(row.status) : row.image.imageSha !== target.candidateSha && row.status === 'qa_supported');
}

type Slot = { id: string; maximumMicroUsd: number };
/** Slots on the original meter are retained. A requested third draw uses one unused correction of a non-target frame. */
export function qaFrameRepairSlots(parent: readonly Slot[], binding: Pick<QaFrameRepair, 'targets' | 'historicalSteps'>) {
  const historical = new Set(binding.historicalSteps), targets = new Set(binding.targets.map(t => t.pageNumber));
  const available = new Map(parent.map(s => [s.id, s]));
  const planned = binding.targets.flatMap(qaFrameRepairTargetSteps);
  if (planned.some(step => historical.has(step))) return null;
  for (const t of binding.targets) {
    if (t.action !== 'edit_once' || t.attempt !== 2 || available.has(qaFrameRepairStem(t))) continue;
    const donor = Array.from({ length: 8 }, (_, i) => i + 1).find(n => !targets.has(n) &&
      ['', '_qa', '_identity'].every(suffix => available.has(`page_${n}_1${suffix}`) && !historical.has(`page_${n}_1${suffix}`)));
    if (donor === undefined) return null;
    for (const suffix of ['', '_qa', '_identity']) {
      const id = `page_${donor}_1${suffix}`, slot = available.get(id)!;
      available.delete(id);
      const replacement = qaFrameRepairStem(t) + suffix;
      if (available.has(replacement)) return null;
      available.set(replacement, { id: replacement, maximumMicroUsd: slot.maximumMicroUsd });
    }
  }
  return planned.every(step => available.has(step)) ? [...available.values()] : null;
}

export function unavailableFrameReviewInstruction(code: Extract<QaFrameRepairTarget, {action: 'review_saved'}>['reviewError']) {
  const detail = code === 'audition_review_landmark_topology'
    ? 'The previous response had inconsistent structured landmark topology. For each object, use one stable ID and one list of quadrants. The object IDs in each of the four scan rows must be exactly the objects declaring that quadrant. Likewise mirror population quadrants exactly. Check all relation, binding, and feature IDs before returning.'
    : code === 'audition_review_landmark_inventory'
      ? 'The previous response failed landmark inventory consistency. Cover every required landmark and evaluate each candidate against its own valid feature IDs. Keep each distinct object ID stable across the inventory and topology.'
      : 'The previous response could not be parsed as the required review object. Provide every required field with the specified value types.';
  return `${detail} Re-examine the supplied original pixels and all requirements. Return a new full review with the same candidate and context hashes. A real visual failure, uncertainty or safety concern still belongs in the new review.`;
}
