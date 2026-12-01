import type { PageChildResemblanceVisionResult } from '@/lib/generation-pipeline/page-child-resemblance-vision';

/**
 * page-evidence-recovery/v1 (opt-in, hosted QA spend policy, on top of page-delivery-ladder/v1). Guy 12/01: a page must not be redrawn
 * or stopped on a reviewer's doubt, and a redraw must target the cause it is bought for. Gates and the 0.70 identity threshold are
 * unchanged: what changes is how the engine recovers when its evidence is insufficient.
 * 1. Doubt is not a defect. A frame whose only material findings are uncertain (after the existing focused recheck of the SAME image)
 *    and whose child is verified is no longer redrawn: it ships through the ladder as its own best attempt, the doubts recorded as
 *    private residuals (delivery reason no_confirmed_defect). A confirmed story/continuity defect still gets its one edit.
 * 2. Doubt on a delivery condition is rechecked first. An uncertain anatomy, cast, scale or identity-impact finding (never safety) earns
 *    the same focused recheck of the existing image, inside the existing book-wide re-ask allowance, before any redraw is bought.
 *    Whatever the recheck still reports keeps its existing path (redraw, ladder, floor).
 * 3. The identity correction names the measured cause (face not assessable, no child, several children, or the mismatched features),
 *    never only "be the reference child".
 * 4. The ladder's safe redraw keeps the child's face clearly visible. A comparison that could not read the REFERENCE portrait
 *    (reference_not_assessable) buys no safe redraw: another drawing against the same reference cannot answer it.
 */
export const PAGE_EVIDENCE_RECOVERY = 'page-evidence-recovery/v1' as const;

const FEATURE_WORDS: Record<string, string> = {
  faceStructure: 'face shape and proportions', eyesBrows: 'eyes and eyebrows', noseMouth: 'nose and mouth',
  hairIdentity: 'hair colour, length and style', distinctiveFeatures: 'distinctive features',
};
const FACE_VISIBLE = 'the face clearly visible (front or three-quarter view, not turned away, not hidden, not tiny in the frame)';

/** The one identity correction line for a page attempt whose child measurement did not pass (canonical wording only, no reviewer text). */
export function identityCorrectionLine(identity: PageChildResemblanceVisionResult | null | undefined) {
  const reason = identity?.reasonCode;
  if (reason === 'subject_not_assessable' || reason === 'uncertain')
    return `- [identity] cast:child: the child's identity could not be checked because the face was not readable. Draw the reference child with ${FACE_VISIBLE} and large enough to recognise; keep the same moment, action and setting, changing only camera distance or angle as needed.`;
  if (reason === 'candidate_missing')
    return `- [identity] cast:child: the reference child was not found in the picture. The reference child must appear clearly in this moment, with ${FACE_VISIBLE}.`;
  if (reason === 'multiple_children')
    return '- [identity] cast:child: exactly one child may appear: the reference child. No other child, child-like figure, reflection or duplicate of the child.';
  if (reason === 'different_child' || reason === 'below_threshold') {
    // Codex PE-F1: the evaluator has three values. Only a measured `mismatch` is named as wrong; an `unclear` feature was never
    // verified either way, so it asks for legibility (framing, angle, visibility), never for a change; matching features are kept.
    const named = (value: string) => Object.entries(identity?.featureAssessments ?? {}).filter(([, v]) => v === value)
      .map(([k]) => FEATURE_WORDS[k]).filter(Boolean);
    const [mismatched, unclear, matched] = [named('mismatch'), named('unclear'), named('match')];
    const keep = matched.length ? ` Keep what already matches the reference (${matched.join('; ')}).` : '';
    if (!mismatched.length && unclear.length)
      return `- [identity] cast:child: the child's likeness could not be confirmed because ${unclear.join('; ')} could not be read clearly. Draw the reference child with ${FACE_VISIBLE} so those features are readable; do not redesign them.${keep}`;
    if (!mismatched.length)
      return `- [identity] cast:child: the child did not read as the reference child. Match the child reference exactly in face, hair, skin tone and proportions, with ${FACE_VISIBLE}.`;
    return `- [identity] cast:child: the child did not read as the reference child (${mismatched.join('; ')} did not match). Match the child reference exactly in ${mismatched.join(', ')}, with ${FACE_VISIBLE}.` +
      (unclear.length ? ` Make ${unclear.join('; ')} readable without redesigning them.` : '') + keep;
  }
  return `- [identity] cast:child: the child must be the reference child (same face, hair, skin tone and proportions), with ${FACE_VISIBLE}.`;
}

/** Appended to the ladder's safe redraw rules: identity is a delivery condition, so its last drawing must make the face checkable. */
export const PAGE_EVIDENCE_SAFE_REDRAW_RULE = `\nThe reference child's face must be clearly visible and readable: front or three-quarter view, large enough to recognise, never turned away, hidden or tiny.`;

/**
 * Codex adjacent-visibility: the measurement read the reference and found exactly one visible child in the PAGE image, but could not
 * judge the face (subject_not_assessable) or could not decide (uncertain). That is an image-side visibility gap a new drawing can answer.
 * An unreadable reference, a missing child, several children and any service fault (no result, transport, malformed, ...) are not.
 */
export const candidateVisualIdentityGap = (identity: PageChildResemblanceVisionResult | null | undefined) =>
  identity?.status === 'evidence_unknown' && identity.subjectVisible === true &&
  (identity.reasonCode === 'subject_not_assessable' || identity.reasonCode === 'uncertain');

/** A comparison that could not read the reference portrait is not answered by drawing the page again. */
export const referenceNotAssessable = (identity: PageChildResemblanceVisionResult | null | undefined) =>
  identity?.reasonCode === 'reference_not_assessable';
