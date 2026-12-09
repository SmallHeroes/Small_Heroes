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
/** A cited, CERTAIN second depiction. Under the opt-in the assessment always reads it as a story defect (Codex HOLD 9E6EC0BA F1). */
export const SINGLE_INSTANCE_REQUIREMENT = /^single_instance:/;
/** A cited, UNCERTAIN possible second depiction: always an uncertain detail, reported as a suspicion, never a redraw (F2-F4). */
export const POSSIBLE_INSTANCE_REQUIREMENT = /^possible_instance:/;

export const SINGLE_INSTANCE_JUDGE_RULES = `SINGLE INSTANT, SINGLE INSTANCE (${SINGLE_INSTANCE_REVIEW}): the picture shows ONE instant. Each listed cast member and each listed story object is ONE individual, and requirementIds lists single_instance:ID and possible_instance:ID for each. Look for every depiction of it anywhere in the picture, including trees, sky, background and small distant figures. Cite a second depiction of the same character or the same story object (the same animal both perched and landing, the same ball in two places, the child twice) as its own issue in the check where you see it, ONLY against that individual's duplicate requirement (not cast:ID or entity:ID), and choose the requirement by YOUR certainty for THAT individual, independently of any other issue in the same check: single_instance:ID when you are sure it is the same individual shown twice, possible_instance:ID when it might be. The check verdict is defect if any issue in it is single_instance:ID. Members of a set-dressing population listed in context.checks.instances (when present) are not story objects. Reflections, shadows, printed motifs and look-alike set dressing are not copies. One clear depiction partly hidden by the frame or by another object is one instance.`;

export const SINGLE_INSTANCE_RENDER_RULE = `\nONE INSTANT: draw a single moment, never a sequence of moments in one picture. Each character and each story object appears exactly once; never show the same character or object a second time elsewhere in the picture (in a tree, in the sky or in the background).`;

/** The correction line for a cited duplicate (added only when a single_instance requirement is corrected). */
export function singleInstanceCorrection(requirements: readonly string[]) {
  const ids = requirements.filter(r => SINGLE_INSTANCE_REQUIREMENT.test(r)).map(r => r.replace(SINGLE_INSTANCE_REQUIREMENT, ''));
  return ids.length ? `ONE INSTANCE: ${ids.join(', ')} ${ids.length === 1 ? 'appears' : 'appear'} more than once in this picture. Keep only the one depiction that matches the frozen frame's moment, holder and position, and remove every other copy, filling its area with the surrounding scene. Do not add anything in its place.` : '';
}

/** The typed duplicate requirements (certain, then possible) for a page's bound cast and story objects (landmarks keep their own count). */
export function singleInstanceRequirementIds(requirementIds: readonly string[], landmarkIds: readonly string[]) {
  const landmarks = new Set(landmarkIds);
  const ids = requirementIds.flatMap(id => {
    const m = /^(?:cast|entity):(.+)$/.exec(id);
    return m && !landmarks.has(m[1]) ? [m[1]] : [];
  }).filter((id, i, all) => all.indexOf(id) === i);
  return [...ids.map(id => `single_instance:${id}`), ...ids.map(id => `possible_instance:${id}`)];
}

/**
 * The certainty is carried by the cited requirement of EACH issue, never by the check's shared verdict or the model's impact label.
 * Only a bound duplicate requirement is normalized (bound ones exist only under the opt-in); safety and identity are never downgraded.
 */
export function normalizeDuplicateFinding<F extends { category: string; requirement: string; bound: boolean; verdict: 'defect' | 'uncertain'; impact: string }>(f: F): F {
  if (!f.bound) return f;
  const certain = SINGLE_INSTANCE_REQUIREMENT.test(f.requirement), possible = POSSIBLE_INSTANCE_REQUIREMENT.test(f.requirement);
  if (!certain && !possible) return f;
  // A certain copy is always a definite defect: story, or its own safety/identity label (Codex HOLD 9E6EC0BA F1, 396D8EC1).
  if (certain) return { ...f, verdict: 'defect', impact: PROTECTED_IMPACTS.has(f.impact) ? f.impact : 'story' };
  // A suspicion is only ever LOWERED for an unprotected finding. Labelled safety/identity, or inside a safety, identity or anatomy check,
  // it keeps the check's verdict and its label untouched, so no recheck or evidence path can clear that check (Codex HOLD 444BBB25 P2).
  if (PROTECTED_IMPACTS.has(f.impact) || PROTECTED_CATEGORIES.has(f.category)) return f;
  return { ...f, verdict: 'uncertain', impact: 'detail' };
}
const PROTECTED_IMPACTS = new Set(['safety', 'identity']);
const PROTECTED_CATEGORIES = new Set(['safety', 'identity', 'anatomy']);

/** A report entry the operator must see although it is a detail: a suspected duplicate. */
export const reportedDuplicateDetail = (f: { requirement: string; bound: boolean }) => f.bound && POSSIBLE_INSTANCE_REQUIREMENT.test(f.requirement);

/** A definite, bound, material duplicate: the ladder never treats an attempt carrying one as deliverable. */
export const unresolvedDuplicate = (f: { requirement: string; bound: boolean; verdict: string; impact: string }) =>
  f.bound && f.verdict === 'defect' && f.impact !== 'detail' && SINGLE_INSTANCE_REQUIREMENT.test(f.requirement);

export function singleInstanceFromContext(context: unknown): typeof SINGLE_INSTANCE_REVIEW | undefined {
  if (!context || typeof context !== 'object' || !('singleInstance' in context)) return undefined;
  if (context.singleInstance !== SINGLE_INSTANCE_REVIEW) throw Object.assign(new Error('audition_single_instance_binding'),
    { code: 'audition_single_instance_binding' });
  return SINGLE_INSTANCE_REVIEW;
}
