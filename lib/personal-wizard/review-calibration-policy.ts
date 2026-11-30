import { COMPANION_SCALE_MEASUREMENT_TOLERANCE, companionScaleFromContext } from './companion-scale';

/**
 * review-calibration/v1 (opt-in, hosted QA spend policy): the page review stops turning measurement noise and reader prose into holds.
 * - The page context's companion-scale authority carries COMPANION_SCALE_MEASUREMENT_TOLERANCE: a ratio slightly outside the approved
 *   range is a recorded detail (`assessCompanionScale` → tolerated pass); a clearly wrong size stays a blocking defect.
 * - The page reviewer receives FRAME_SWEEP_REVIEW_RULES: literal writing is required in the artwork only when reading it from an in-world
 *   object is itself a visible requirement; the story text carries the rest.
 */
export const REVIEW_CALIBRATION = 'review-calibration/v1' as const;

/** The page context under review calibration. A context without a companion-scale authority is returned unchanged. */
export function withReviewCalibration(context: unknown) {
  const authority = companionScaleFromContext(context);
  if (!authority) return context;
  return { ...(context as Record<string, unknown>), companionScale: { ...authority, measurementTolerance: COMPANION_SCALE_MEASUREMENT_TOLERANCE } };
}
