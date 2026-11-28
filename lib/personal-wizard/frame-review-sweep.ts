import { z } from 'zod';

export const FRAME_REVIEW_SWEEP = 'frame-review-sweep/v1' as const;
export const AUDITION_FRAME_SWEEP_REVIEW_FILTERED = 'audition_frame_sweep_review_filtered';
export const FRAME_ART_LETTERING = 'Draw source-required in-world markings on their actual objects. Keep narrative text, labels added by the illustrator, and panel borders out of the artwork.';
const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const frameSweepImageSchema = z.object({ imageName: z.string().regex(/^page_[0-8]_[0-2]\.png$/), imageSha: sha }).strict();
const observation = z.object({ requirement: z.string().max(160), impact: z.string().max(32), verdict: z.string().max(24),
  note: z.string().max(1200) }).strict();
export const frameSweepRowSchema = z.object({
  pageNumber: z.number().int().min(0).max(8), contextSha: sha,
  image: frameSweepImageSchema.nullable(), withheld: z.boolean(), status: z.enum([
    'unavailable', 'review_unusable', 'identity_unusable', 'ineligible_safety', 'review_invalid', 'held', 'qa_supported',
  ]),
  attempts: z.array(z.object({ attempt: z.number().int().min(0).max(2), status: z.string().max(40),
    error: z.string().max(160).optional(), imageSha: sha.nullable(), identityScore: z.number().min(0).max(1).nullable(),
    identityVerified: z.boolean().optional(),
    findings: z.array(observation).max(300) }).strict()).min(1).max(3),
}).strict().refine(row => (!row.image || row.image.imageName.startsWith(`page_${row.pageNumber}_`) &&
  row.attempts.some(attempt => row.image!.imageName === `page_${row.pageNumber}_${attempt.attempt}.png` && attempt.imageSha === row.image!.imageSha)) &&
  (row.image !== null || row.withheld) && (row.status !== 'qa_supported' || !row.withheld));
export type FrameSweepRow = z.infer<typeof frameSweepRowSchema>;
export const frameSweepRowsSchema = z.array(frameSweepRowSchema).length(9)
  .refine(rows => rows.every((row, index) => row.pageNumber === index));
export const frameSweepRowKey = (pageNumber: number) => `qa_frame_sweep_page_${pageNumber}`;
export const frameSweepDrawKey = (pageNumber: number) => `qa_frame_sweep_draw_${pageNumber}`;

const scene = z.object({
  page: z.object({ scene: z.string(), composition: z.string(), childAction: z.string(), companionAction: z.string(),
    props: z.array(z.object({ id: z.string(), state: z.string() })) }),
  recurringProps: z.array(z.object({ id: z.string(), design: z.string() })).default([]),
  continuity: z.object({ entities: z.array(z.object({ id: z.string(), currentState: z.record(z.string()) })) }).optional(),
});

/** Restate the current approved frame as drawing instructions using its admitted state and per-page props. */
export function frameDrawingBrief(visual: unknown, moment: unknown) {
  const { page, recurringProps, continuity } = scene.parse(visual);
  const visible = page.props.map(prop => ({ prop: prop.id, inThisFrame: prop.state,
    design: recurringProps.find(item => item.id === prop.id)?.design,
    effectiveState: continuity?.entities.find(item => item.id === prop.id)?.currentState }));
  return [
    'CURRENT FRAME DRAWING BRIEF. This image request stands alone. The references supply designs; the following frame supplies what is happening now.',
    `Visible scene: ${JSON.stringify(page.scene)}`,
    `Composition: ${JSON.stringify(page.composition)}`,
    `Character actions: ${JSON.stringify({ child: page.childAction, companion: page.companionAction })}`,
    `Visible props, placement and effective state: ${JSON.stringify(visible)}`,
    `Source-bound visible requirements: ${JSON.stringify(moment ?? null)}`,
    'Translate a required closed or unopened container into a clearly visible closure fitted over its opening. Show contained objects in the required place, through a transparent surface when specified. Resolve unspecified folds, rolls and poses with plausible physical choices that keep every required visual clue readable. Use the stated state at this instant and preserve source-supported continuity.',
    FRAME_ART_LETTERING,
  ].join('\n');
}

export const FRAME_SWEEP_REVIEW_RULES = 'Judge the current frame against the supplied visible requirements and effective states. Reader prose is separate. Require literal writing in the artwork only when reading that writing from an in-world object is itself a source-bound visual requirement. Judge a required symbol or marking by its visibility and meaning. Treat plausible unspecified construction and staging as detail when the action, cause, reveal and identity remain clear.';
