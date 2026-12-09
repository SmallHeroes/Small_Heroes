/**
 * single-instance-review/v1 (opt-in, hosted QA spend policy with saved-page recovery): a page shows ONE instant, so each listed cast member
 * and each listed story object appears once.
 * - Order cmxf4svys (12/08): page 6 showed the eagle with the ball in the oak AND the same eagle with the same ball landing in front of the
 *   group. The text tells those as two consecutive moments; the picture drew both, and the page review passed it. Nothing in the page judge
 *   rules asked about a second copy of a cast member or a story object (only unique landmarks had a counted inventory).
 * - Each visible cast member and story object gets a typed requirement `single_instance:<id>`. A definite second copy is a bound story
 *   defect against it (Codex HOLD 6F43607C P1):
 *   - the bounded correction edits it with an explicit "keep one, remove the copy" instruction;
 *   - page-delivery-ladder/v1 never counts an attempt with a definite unresolved copy as deliverable, so a clean attempt (or the ladder's safe
 *     redraw) is chosen ahead of it;
 *   - when every attempt keeps the copy, book-record-continue/v1 may still ship the best safety-clean attempt as a recorded floor, and the
 *     residual report names the duplicate. Preventing such a book from shipping would be a separate, explicit policy choice.
 * - The draw is told the same rule, so a page is drawn as one moment before the reviewer has to find a copy.
 * The policy is bound in the page context, so every re-derivation of a saved review (resume, retry binding, re-review, readmission) reads
 * it the same way the live review did. Absent, every judge and render byte is exactly as before.
 */
export const SINGLE_INSTANCE_REVIEW = 'single-instance-review/v1' as const;
export const SINGLE_INSTANCE_REQUIREMENT = /^single_instance:/;

export const SINGLE_INSTANCE_JUDGE_RULES = `SINGLE INSTANT, SINGLE INSTANCE (${SINGLE_INSTANCE_REVIEW}): the picture shows ONE instant. Each listed cast member and each listed story object is ONE individual, and requirementIds lists single_instance:ID for each. Look for every depiction of it anywhere in the picture, including trees, sky, background and small distant figures. A second depiction of the same character or the same story object (the same animal both perched and landing, the same ball in two places, the child twice) is a story issue cited ONLY against single_instance:ID for that individual (not cast:ID or entity:ID): verdict defect when you are sure it is the same individual, uncertain when you are not. Members of a set-dressing population listed in context.checks.instances (when present) are not story objects. Reflections, shadows, printed motifs and look-alike set dressing are not copies. One clear depiction partly hidden by the frame or by another object is one instance.`;

export const SINGLE_INSTANCE_RENDER_RULE = `\nONE INSTANT: draw a single moment, never a sequence of moments in one picture. Each character and each story object appears exactly once; never show the same character or object a second time elsewhere in the picture (in a tree, in the sky or in the background).`;

/** The correction line for a cited duplicate (added only when a single_instance requirement is corrected). */
export function singleInstanceCorrection(requirements: readonly string[]) {
  const ids = requirements.filter(r => SINGLE_INSTANCE_REQUIREMENT.test(r)).map(r => r.replace(SINGLE_INSTANCE_REQUIREMENT, ''));
  return ids.length ? `ONE INSTANCE: ${ids.join(', ')} ${ids.length === 1 ? 'appears' : 'appear'} more than once in this picture. Keep only the one depiction that matches the frozen frame's moment, holder and position, and remove every other copy, filling its area with the surrounding scene. Do not add anything in its place.` : '';
}

/** The typed duplicate requirements for a page's bound cast and story-object requirements (landmarks keep their own count). */
export function singleInstanceRequirementIds(requirementIds: readonly string[], landmarkIds: readonly string[]) {
  const landmarks = new Set(landmarkIds);
  return requirementIds.flatMap(id => {
    const m = /^(?:cast|entity):(.+)$/.exec(id);
    return m && !landmarks.has(m[1]) ? [`single_instance:${m[1]}`] : [];
  }).filter((id, i, all) => all.indexOf(id) === i);
}

/** A definite, bound, material duplicate: the ladder never treats an attempt carrying one as deliverable. */
export const unresolvedDuplicate = (f: { requirement: string; bound: boolean; verdict: string; impact: string }) =>
  f.bound && f.verdict === 'defect' && f.impact !== 'detail' && SINGLE_INSTANCE_REQUIREMENT.test(f.requirement);

export function singleInstanceFromContext(context: unknown): typeof SINGLE_INSTANCE_REVIEW | undefined {
  if (!context || typeof context !== 'object' || !('singleInstance' in context)) return undefined;
  if (context.singleInstance !== SINGLE_INSTANCE_REVIEW) throw Object.assign(new Error('audition_single_instance_binding'),
    { code: 'audition_single_instance_binding' });
  return SINGLE_INSTANCE_REVIEW;
}
