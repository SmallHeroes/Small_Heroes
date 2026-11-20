/** Additive policy, never a reinterpretation of historical authority/receipt bytes. */
export const ENGINE_STORYBOARD_BINDING = 'accepted-board-child-binding/v1' as const;
export const ENGINE_BOUND_REVIEW_STEP = 'prep_child_bound_review';
/**
 * The bound stage's candidate when the accepted plan came from a diagnosed repair: the accepted draft with only its self-check resolutions
 * (that repair's own history) emptied (personal-wizard storyboard-bound-candidate), recorded in the binding origin (storyboard-binding.ts).
 * A draft without resolutions is its own candidate.
 */
export { STORYBOARD_BOUND_CANDIDATE_VERSION as ENGINE_BOUND_CANDIDATE } from '@/lib/personal-wizard/storyboard-bound-candidate';
/**
 * The current customer engine's one focused repair of a held BOUND board (storyboard-bound-repair/v1) and its new review. An authority
 * without both slots (every historical one) keeps the exact old behaviour: a held bound review stops the book.
 */
export const ENGINE_BOUND_REPAIR_STEP = 'prep_child_bound_repair';
export const ENGINE_BOUND_REPAIR_REVIEW_STEP = 'prep_child_bound_repair_review';
