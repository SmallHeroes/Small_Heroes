/**
 * single-instance-review/v1 (opt-in, hosted QA spend policy with saved-page recovery): a page shows ONE instant, so each listed cast member
 * and each listed story object appears once.
 * - Order cmxf4svys (12/08): page 6 showed the eagle with the ball in the oak AND the same eagle with the same ball landing in front of the
 *   group. The text tells those as two consecutive moments; the picture drew both, and the page review passed it. Nothing in the page judge
 *   rules asked about a second copy of a cast member or a story object (only unique landmarks had a counted inventory).
 * - The draw is told the same rule, so a page is drawn as one moment before the reviewer has to find a copy.
 * The policy is bound in the page context, so every re-derivation of a saved review (resume, retry binding, re-review, readmission) reads
 * it the same way the live review did. Absent, every judge and render byte is exactly as before.
 */
export const SINGLE_INSTANCE_REVIEW = 'single-instance-review/v1' as const;

export const SINGLE_INSTANCE_JUDGE_RULES = `SINGLE INSTANT, SINGLE INSTANCE (${SINGLE_INSTANCE_REVIEW}): the picture shows ONE instant. Each listed cast member (cast:ID) and each listed story object (entity:ID) is ONE individual. Look for every depiction of it anywhere in the picture, including trees, sky, background and small distant figures. A second depiction of the same character or the same story object (the same animal both perched and landing, the same ball in two places, the child twice) is a story issue against that cast:ID or entity:ID requirement: a reader cannot tell which one is the story's. Members of a set-dressing population listed in context.checks.instances (when present) are not story objects. Reflections, shadows, printed motifs and look-alike set dressing are not copies. One clear depiction partly hidden by the frame or by another object is one instance.`;

export const SINGLE_INSTANCE_RENDER_RULE = `\nONE INSTANT: draw a single moment, never a sequence of moments in one picture. Each character and each story object appears exactly once; never show the same character or object a second time elsewhere in the picture (in a tree, in the sky or in the background).`;

export function singleInstanceFromContext(context: unknown): typeof SINGLE_INSTANCE_REVIEW | undefined {
  if (!context || typeof context !== 'object' || !('singleInstance' in context)) return undefined;
  if (context.singleInstance !== SINGLE_INSTANCE_REVIEW) throw Object.assign(new Error('audition_single_instance_binding'),
    { code: 'audition_single_instance_binding' });
  return SINGLE_INSTANCE_REVIEW;
}
