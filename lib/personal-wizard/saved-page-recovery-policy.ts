import { z } from 'zod';

export const SAVED_PAGE_RECOVERY = 'saved-page-recovery/v1' as const;
/**
 * Prospective opt-in on top of saved-page recovery: a first drawing held for child identity, a protected (anatomy, cast or scale)
 * finding or findings still unresolved after the focused recheck gets one fresh redraw in the frame's existing second slot, with the
 * same references and the typed correction wording. No slot, threshold or re-ask allowance changes.
 */
export const PAGE_REDRAW_RECOVERY = 'page-redraw-recovery/v1' as const;
export const COVER_CAMERA_RECOVERY = 'cover-camera-recovery/v1' as const;
export const LANDMARK_REVIEW_CATALOGUE = 'landmark-review-catalogue/v1' as const;
export const PAGE_REDRAW_REASONS = ['identity', 'protected_finding', 'no_confirmed_defect'] as const;
export const AUDITION_PIXEL_OUTPUT_LIMIT = 'audition_pixel_output_limit' as const;
/**
 * dispatch-unknown-spent/v1: the page's first review was claimed but its outcome is unknowable (no provider id, no result). It takes the
 * same single exact-wire `_qa2` repeat as an output cutoff (nothing was returned to correct), but keeps its own genuine diagnostic.
 */
export const AUDITION_REVIEW_DISPATCH_UNKNOWN = 'audition_review_dispatch_unknown' as const;
export const AUDITION_PAGE_RECHECK_BUDGET_EXHAUSTED = 'audition_page_recheck_budget_exhausted' as const;
/** The meter refused the frame's correction drawing (edit or redraw) before dispatch: the first saved frame is held, nothing more is bought. */
export const AUDITION_PAGE_CORRECTION_BUDGET_EXHAUSTED = 'audition_page_correction_budget_exhausted' as const;
/**
 * Prospective opt-in on top of page redraw (U5): a page that would park climbs a bounded ladder instead and the book continues. The best
 * DELIVERABLE attempt ships with its residual findings recorded; with none, one safe redraw from the canonical references only; with still
 * none, the page parks as before (the scene-only floor is a later rung). An unsafe, unverified or wrong-child image is never deliverable.
 */
export const PAGE_DELIVERY_LADDER = 'page-delivery-ladder/v1' as const;
/** The private operator output holding a delivered book's residual report (never part of the customer's reader). */
export const NATIVE_RESIDUAL_REPORT = 'native_residual_report' as const;
/**
 * One shared bound for the residual report (Codex HOLD 6F43607C P2): the producer writes at most this many residuals per page and records
 * the true total in residualCount; the operator reader accepts exactly this bound. A page's findings are bounded by its review schema
 * (4 issues per quality check, plus derived anatomy, scene-relation, scale and per-landmark findings), far below it.
 */
export const RESIDUAL_REPORT_PAGE_CAP = 256 as const;
/** The ladder's safe redraw returned bytes already drawn for this page (or a reference's): it earns no review. */
export const AUDITION_PAGE_LADDER_UNCHANGED = 'audition_page_ladder_unchanged' as const;
/** A page-redraw-recovery drawing returned the held parent's exact bytes: no second review, the parent's own hold reason stands. */
export const AUDITION_PAGE_REDRAW_UNCHANGED = 'audition_page_redraw_unchanged' as const;
/** The one exact-wire successor of a page's first review. page-delivery-ladder/v1 adds its third drawing (slot 2); otherwise slots 0-1. */
export const pageReviewRetrySlot = (step: string, pageDelivery?: string | null) =>
  (pageDelivery === PAGE_DELIVERY_LADDER ? /^page_[0-8]_[012]_qa$/ : /^page_[0-8]_[01]_qa$/).test(step) ? step + '2' : undefined;
export const SAVED_PAGE_HOLD_OUTPUT = 'saved_page_hold' as const;
export const COVER_CONTINUATION_HOLD_OUTPUT = 'cover_continuation_hold' as const;
export const LANDMARK_REVIEW_CONTINUATION_HOLD_OUTPUT = 'landmark_review_continuation_hold' as const;
export const savedPageHoldSchema = z.object({
  version: z.literal(SAVED_PAGE_RECOVERY),
  pageNumber: z.number().int().min(0).max(8),
  attempts: z.number().int().min(1).max(2),
  reason: z.enum(['unusable_evidence', 'unsafe_or_invalid', 'identity', 'protected_finding', 'no_confirmed_defect', 'edit_exhausted']),
  candidateSha: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  rechecked: z.boolean(),
  reviewEndedAtOutputLimit: z.boolean(),
  reviewBudgetExhausted: z.literal(true).optional(),
  correctionBudgetExhausted: z.literal(true).optional(),
  requirements: z.array(z.string().regex(/^[a-z][a-z0-9_]*(?::[A-Za-z0-9_.-]+)*$/).max(160)).max(32),
}).strict();
export type SavedPageHold = z.infer<typeof savedPageHoldSchema>;
/** page-delivery-ladder/v1 floor: a page that used its safe redraw (third drawing) and still has nothing deliverable. */
export const pageLadderHoldSchema = savedPageHoldSchema.extend({ attempts: z.literal(3) });
export const coverContinuationHoldSchema =savedPageHoldSchema.extend({ pageNumber: z.literal(0), attempts: z.literal(3) });
