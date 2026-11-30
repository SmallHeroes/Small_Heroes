import { FRAME_CONTINUITY_REVIEW_RULES } from './frame-continuity';
import { FRAME_SWEEP_REVIEW_RULES } from './frame-review-sweep';
import { FRAME_CONTINUITY_DRAW } from './frame-continuity-draw-policy';
import { REVIEW_CALIBRATION } from './review-calibration-policy';

/**
 * The extra page-review rules an order's opt-in policies add to every page review (none without them):
 * - review-calibration/v1 or frame-continuity-draw/v1: reader prose is separate; literal in-world writing only when it is itself required;
 * - frame-continuity-draw/v1: closures meet the rim, contents stay inside, one landmark ID is one physical object.
 */
export function pageReviewRules(authority: { frameContinuityDrawPolicy?: typeof FRAME_CONTINUITY_DRAW; reviewCalibrationPolicy?: typeof REVIEW_CALIBRATION }) {
  return [
    ...(authority.frameContinuityDrawPolicy || authority.reviewCalibrationPolicy ? [FRAME_SWEEP_REVIEW_RULES] : []),
    ...(authority.frameContinuityDrawPolicy ? [FRAME_CONTINUITY_REVIEW_RULES] : []),
  ];
}
