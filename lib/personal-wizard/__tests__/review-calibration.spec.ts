import { describe, expect, it } from 'vitest';
import { assessCompanionScale, COMPANION_SCALE_MEASUREMENT_TOLERANCE, COMPANION_SCALE_VERSION, companionScaleFromContext } from '../companion-scale';
import { REVIEW_CALIBRATION, withReviewCalibration } from '../review-calibration-policy';
import { pageReviewRules } from '../page-review-rules';
import { FRAME_SWEEP_REVIEW_RULES } from '../frame-review-sweep';
import { FRAME_CONTINUITY_REVIEW_RULES } from '../frame-continuity';
import { FRAME_CONTINUITY_DRAW } from '../frame-continuity-draw-policy';

describe('pageReviewRules', () => {
  it('adds the reader-prose rule under calibration, both rules under continuity, and nothing without either', () => {
    expect(pageReviewRules({})).toEqual([]);
    expect(pageReviewRules({ reviewCalibrationPolicy: REVIEW_CALIBRATION })).toEqual([FRAME_SWEEP_REVIEW_RULES]);
    expect(pageReviewRules({ frameContinuityDrawPolicy: FRAME_CONTINUITY_DRAW })).toEqual([FRAME_SWEEP_REVIEW_RULES, FRAME_CONTINUITY_REVIEW_RULES]);
    expect(pageReviewRules({ frameContinuityDrawPolicy: FRAME_CONTINUITY_DRAW, reviewCalibrationPolicy: REVIEW_CALIBRATION }))
      .toEqual([FRAME_SWEEP_REVIEW_RULES, FRAME_CONTINUITY_REVIEW_RULES]);
    expect(FRAME_SWEEP_REVIEW_RULES).toContain('Reader prose is separate');
  });
});

// review-calibration/v1: an eyeballed standing ratio slightly outside the approved range is a recorded detail; a clearly wrong size stays a
// defect; without the tolerance every result is the historical one.
const authority = { version: COMPANION_SCALE_VERSION, companionId: 'elephant_momo', scale: { standingHeightInChildHeights: { min: 0.6, max: 0.75 } } };
const calibrated = { ...authority, measurementTolerance: COMPANION_SCALE_MEASUREMENT_TOLERANCE };
const measured = (estimatedRatio: number) => ({ comparable: true, reason: 'same_plane_standing', estimatedRatio });

describe('companion scale measurement tolerance', () => {
  it.each([[0.8, 'pass', true], [0.86, 'pass', true], [0.55, 'pass', true], [0.9, 'defect', false], [0.5, 'defect', false], [0.7, 'pass', false]] as const)(
    'calibrated ratio %s is %s (tolerated: %s)', (ratio, disposition, tolerated) => {
      const result = assessCompanionScale(measured(ratio), calibrated);
      expect(result.disposition).toBe(disposition);
      expect('tolerated' in result).toBe(tolerated);
    });

  it('keeps the exact historical range without the tolerance', () => {
    expect(assessCompanionScale(measured(0.8), authority)).toEqual({ evidence: measured(0.8), disposition: 'defect' });
    expect(assessCompanionScale(measured(0.7), authority)).toEqual({ evidence: measured(0.7), disposition: 'pass' });
    expect(assessCompanionScale({ comparable: false, reason: 'airborne', estimatedRatio: null }, calibrated)).toMatchObject({ disposition: 'abstain' });
  });

  it('accepts only the declared tolerance in an authority', () => {
    expect(companionScaleFromContext({ companionScale: calibrated })).toEqual(calibrated);
    expect(() => companionScaleFromContext({ companionScale: { ...authority, measurementTolerance: 0.5 } })).toThrow();
  });
});

describe('withReviewCalibration', () => {
  it('adds the tolerance to the page context authority and nothing else', () => {
    const context = { packet: { pageNumber: 2 }, companionScale: authority };
    expect(withReviewCalibration(context)).toEqual({ packet: { pageNumber: 2 }, companionScale: calibrated });
    expect(context.companionScale).toBe(authority);
  });
  it('returns a context without a companion-scale authority unchanged', () => {
    const context = { packet: { pageNumber: 0 } };
    expect(withReviewCalibration(context)).toBe(context);
  });
});
