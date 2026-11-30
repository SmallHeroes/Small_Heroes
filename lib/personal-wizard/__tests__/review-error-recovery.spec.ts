import { describe, expect, it } from 'vitest';
import { LANDMARK_CONSISTENCY_ERRORS, REVIEW_ERROR_RECOVERY, reviewErrorInstruction, reviewErrorRecoveryFromContext,
  unverifiedLandmarkNote } from '../review-error-recovery-policy';

describe('review-error-recovery/v1 policy', () => {
  it('reads the policy only from its exact bound context value', () => {
    expect(reviewErrorRecoveryFromContext({ reviewErrorRecovery: REVIEW_ERROR_RECOVERY })).toBe(REVIEW_ERROR_RECOVERY);
    expect(reviewErrorRecoveryFromContext({ packet: {} })).toBeUndefined();
    expect(reviewErrorRecoveryFromContext(null)).toBeUndefined();
    expect(() => reviewErrorRecoveryFromContext({ reviewErrorRecovery: 'review-error-recovery/v0' })).toThrow('audition_review_error_recovery_binding');
  });

  it('degrades only the two inventory-consistency failures', () => {
    expect([...LANDMARK_CONSISTENCY_ERRORS].sort()).toEqual(['audition_review_landmark_inventory', 'audition_review_landmark_topology']);
  });

  it.each([
    ['audition_review_landmark_topology', 'inconsistent structured landmark topology'],
    ['audition_review_landmark_inventory', 'landmark inventory consistency'],
    ['audition_review_issue_coverage', 'verdict did not match its issues'],
    ['audition_attempt_failed', 'could not be parsed'],
  ])('names what %s failed and keeps the verdict open', (code, detail) => {
    const text = reviewErrorInstruction(code);
    expect(text).toContain(detail);
    expect(text).toContain('Re-examine the supplied original pixels');
    expect(text).toContain('A real visual failure, uncertainty or safety concern still belongs in the new review.');
    expect(text).not.toMatch(/\bpass\b(?! has no issues)/);
  });

  it('has no wording for an output-limit cutoff: that re-ask is always the exact original request (Codex F13)', () => {
    expect(reviewErrorInstruction('audition_pixel_output_limit')).not.toContain('output limit');
  });

  it('states that the count is not established', () => {
    expect(unverifiedLandmarkNote('old_tree', 'audition_review_landmark_inventory'))
      .toBe("landmark inventory unverified for old_tree: the reviewer's structured inventory was inconsistent (audition_review_landmark_inventory), so the number of matching objects is not established");
  });
});
