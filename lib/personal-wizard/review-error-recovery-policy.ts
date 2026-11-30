/**
 * review-error-recovery/v1 (opt-in, hosted QA spend policy with saved-page recovery): an answer the engine cannot use is not a visual
 * verdict, and it is not a reason to end a book.
 * - The one re-ask of an unusable answer carries the exact validation error it failed, so the reviewer can return a consistent answer for
 *   the same image and context. It never changes the image, the context or the requirements.
 * - A page review whose ONLY failure is the internal consistency of its landmark inventory or typed topology is read without that
 *   inventory. Every bound unique landmark then carries a blocking uncertain finding ("count not established"): the review's safety,
 *   identity, story and anatomy findings are kept, and a possible duplicate landmark is never approved by omission.
 * The policy is bound in the page context, so every re-derivation of a saved review (resume, retry binding, re-review) reads it the
 * same way the live review did.
 */
export const REVIEW_ERROR_RECOVERY = 'review-error-recovery/v1' as const;

/** Validation failures that concern only the landmark inventory or its typed topology (thrown after the answer's schema parsed). */
export const LANDMARK_CONSISTENCY_ERRORS: readonly string[] = ['audition_review_landmark_inventory', 'audition_review_landmark_topology'];

export function reviewErrorRecoveryFromContext(context: unknown): typeof REVIEW_ERROR_RECOVERY | undefined {
  if (!context || typeof context !== 'object' || !('reviewErrorRecovery' in context)) return undefined;
  if (context.reviewErrorRecovery !== REVIEW_ERROR_RECOVERY) throw Object.assign(new Error('audition_review_error_recovery_binding'),
    { code: 'audition_review_error_recovery_binding' });
  return REVIEW_ERROR_RECOVERY;
}

/** The instruction added to the one re-ask: what the previous answer failed, never a hint about the verdict. */
export function reviewErrorInstruction(code: string) {
  const detail = code === 'audition_review_landmark_topology'
    ? 'The previous response had inconsistent structured landmark topology. For each object, use one stable ID and one list of quadrants. The object IDs in each of the four scan rows must be exactly the objects declaring that quadrant. Likewise mirror population quadrants exactly. Check all relation, binding, and feature IDs before returning.'
    : code === 'audition_review_landmark_inventory'
      ? 'The previous response failed landmark inventory consistency. Cover every required landmark exactly once and evaluate each candidate against every one of its own valid feature IDs exactly once. Keep each distinct object ID stable and listed once across the inventory and topology, and claim an object as the own instance of at most one landmark.'
      : code === 'audition_review_issue_coverage'
        ? 'The previous response had a check whose verdict did not match its issues: a pass has no issues, and a defect or uncertain verdict lists at least one issue.'
        : code === 'audition_pixel_output_limit'
          ? 'The previous response was cut off at the output limit. Keep every note and evidence string short; do not repeat the requirements.'
          : 'The previous response could not be parsed as the required review object. Provide every required field with the specified value types.';
  return `REVIEW CORRECTION REQUEST: ${detail} Re-examine the supplied original pixels and all requirements. Return a new full review with the same candidate and context hashes. A real visual failure, uncertainty or safety concern still belongs in the new review.`;
}

/** The blocking finding a landmark gets when the answer's inventory could not be used. */
export function unverifiedLandmarkNote(landmarkId: string, code: string) {
  return `landmark inventory unverified for ${landmarkId}: the reviewer's structured inventory was inconsistent (${code}), so the number of matching objects is not established`;
}
