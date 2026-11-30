import { COMPANION_SCALE_MEASUREMENT_TOLERANCE, type CompanionScaleAuthority } from './companion-scale';

/**
 * review-calibration/v1 (opt-in, hosted QA spend policy): the page review stops turning measurement noise and reader prose into holds.
 * - The page context's companion-scale authority carries COMPANION_SCALE_MEASUREMENT_TOLERANCE: a ratio slightly outside the approved
 *   range is a recorded detail (`assessCompanionScale` → tolerated pass); a clearly wrong size stays a blocking defect.
 * - The page reviewer receives FRAME_SWEEP_REVIEW_RULES: literal writing is required in the artwork only when reading it from an in-world
 *   object is itself a visible requirement; the story text carries the rest.
 */
export const REVIEW_CALIBRATION = 'review-calibration/v1' as const;
export const COMPANION_VISUAL_SCALE_REQUIREMENT = 'companion_visual_scale';

export const CALIBRATED_SCALE_REVIEW_RULES = `For a comparable standing frame, give the measured height ratio in scaleEvidence only.
The engine applies the margin in context.companionScale.measurementTolerance. The companion_scale requirement covers this measurement.
Report a distinct visible relative-scale problem or material uncertainty under ${COMPANION_VISUAL_SCALE_REQUIREMENT}, with its own evidence.
This includes action-pose or perspective problems when standing height cannot be measured. Keep independent identity and anatomy findings.`;

/** Bind the measurement authority and the citation for other relative-scale evidence to the same frame. */
export function withReviewCalibration<T extends { companionScale?: CompanionScaleAuthority; requirementIds: string[] }>(checks: T) {
  if (!checks.companionScale) return checks;
  return { ...checks, requirementIds: [...checks.requirementIds, COMPANION_VISUAL_SCALE_REQUIREMENT],
    companionScale: { ...checks.companionScale, measurementTolerance: COMPANION_SCALE_MEASUREMENT_TOLERANCE } };
}
