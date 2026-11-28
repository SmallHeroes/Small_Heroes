import 'server-only';
import { z } from 'zod';
import { canonicalHash } from '@/lib/canonical-json';
import { PAGE_CHILD_RESEMBLANCE_MIN_THRESHOLD } from '@/lib/generation-pipeline/page-child-resemblance-vision';
import { previewQualityContextSha } from '@/lib/local-preview-quality';
import type { BookDesignReferenceRole } from '@/lib/generate-image';
import type { AuditionImage } from '@/lib/personal-wizard/simple-book-illustrations';
import { auditionPageContext, frameSweepRow, judgeReviewedAuditionCandidate, type AuditionAttempt } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { frameContinuityComparison, frameContinuityCorrections, framePhysicalContinuity } from '@/lib/personal-wizard/frame-continuity';
import { frameSweepRowsSchema, type FrameSweepRow } from '@/lib/personal-wizard/frame-review-sweep';
import { engineSiteFail } from './contract';
import type { EngineRuntime } from './durable-worker';
import { assetBytesSha256 } from './private-assets';
import { validateQaFrameSweepBook } from './materialize';
import { QA_FRAME_SWEEP_BOOK } from './qa-frame-sweep-policy';
import { qaFrameRepairResultSchema, qaFrameRepairStem, type QaFrameRepair } from './qa-frame-repair-policy';

type FrameContext = ReturnType<typeof auditionPageContext>;
type Judge = Parameters<typeof judgeReviewedAuditionCandidate>[0];
const fail = () => engineSiteFail('engine_qa_frame_repair_evidence_changed');

export function validateQaFrameRepairTargets(repair: Pick<QaFrameRepair, 'targets'>, report: readonly FrameSweepRow[]) {
  return repair.targets.every(t => {
    const row = report[t.pageNumber];
    if (!row || row.pageNumber !== t.pageNumber || row.contextSha !== t.contextSha || row.image?.imageSha !== t.candidateSha ||
        row.attempts.some((attempt, index) => attempt.attempt !== index)) return false;
    if (t.action === 'review_saved') return row.status === 'review_unusable' && row.withheld &&
      row.image.imageName === `${qaFrameRepairStem(t)}.png` && row.attempts[t.attempt]?.error === t.reviewError;
    return !row.withheld && row.attempts.length === t.attempt &&
      (row.status === 'held' || row.status === 'qa_supported' && t.closeContainers.length > 0) &&
      (t.comparisonPage === null || report[t.comparisonPage]?.status === 'qa_supported' && !report[t.comparisonPage]?.withheld);
  });
}

async function restoreFrame(runtime: EngineRuntime, image: AuditionImage, put: (image: AuditionImage, bytes: Buffer) => AuditionImage) {
  const step = image.imageName.slice(0, -4);
  const saved = await runtime.result(step);
  const output = z.object({ imageSha: z.literal(image.imageSha), b64: z.string() }).parse(saved.output);
  const buffer = Buffer.from(output.b64, 'base64');
  if (assetBytesSha256(buffer) !== image.imageSha) fail();
  return put(image, buffer);
}

export async function runQaFrameRepair(args: {
  runtime: EngineRuntime; repair: QaFrameRepair; originalContext: (page: number, predecessor: AuditionImage | null) => FrameContext;
  put: Parameters<typeof restoreFrame>[2]; render: (step: string, prompt: string, refs: AuditionImage[], mode: 'book_scene_edit', roles: BookDesignReferenceRole[]) => Promise<AuditionImage>;
  references: AuditionImage[]; judge: Judge['judge']; identity: Judge['identity']; pictureBookReview: Judge['pictureBookReview'];
  savedPageRecovery: Judge['savedPageRecovery'];
}) {
  const { runtime, repair, references } = args, parent = runtime.checkpoint.qaFrameRepairParentAuthority;
  const value = await runtime.load(QA_FRAME_SWEEP_BOOK);
  if (!parent || canonicalHash(value) !== repair.parentBookSha256 || references.length !== 4) return fail();
  const { report } = validateQaFrameSweepBook({ checkpoint: { ...runtime.checkpoint, authority: parent } }, value);
  if (!validateQaFrameRepairTargets(repair, report)) fail();
  const original = (page: number) => args.originalContext(page, page > 1 && page <= parent.qaFrameSweep!.pageNumber ? report[page - 1].image : null);
  const plan = repair.targets.map(t => {
    const row = report[t.pageNumber], initial = original(t.pageNumber);
    if (initial.contextSha !== t.contextSha || !row.image) return fail();
    if (t.action === 'review_saved') return { t, row, initial, comparison: null, context: initial.context, contextSha: initial.contextSha, prompt: null };
    const comparison = t.comparisonPage === null ? null :
      frameContinuityComparison(initial.context, { row: report[t.comparisonPage], context: original(t.comparisonPage).context });
    if (t.comparisonPage !== null && !comparison) fail();
    const context = { ...initial.context,
      frameContinuity: { ...framePhysicalContinuity(initial.context, t.closeContainers), comparison },
    };
    const selected = row.attempts.find(attempt => attempt.imageSha === row.image?.imageSha);
    const findings = selected?.findings.filter(f => f.impact === 'story' || f.impact === 'continuity') ?? [];
    if (findings.length === 0 && !t.closeContainers.length) fail();
    const prompt = [
      'Correct the supplied scene in place. Keep the owned child appearance, companion anatomy, art style and the frozen story action. Keep the camera and all unaffected details. Adjust staging only to make the required physical relationships legible.',
      frameContinuityCorrections(initial.context, t.closeContainers, comparison),
      'Prior visible findings for the target frame (data): ' + JSON.stringify(findings),
    ].join('\n');
    return { t, row, initial, comparison, context, contextSha: previewQualityContextSha(context), prompt };
  });
  // Prove that every original and comparison asset exists before the first fresh call.
  for (const entry of plan) {
    await restoreFrame(runtime, entry.row.image!, args.put);
    if (entry.comparison) await restoreFrame(runtime, entry.comparison.image, args.put);
    if (entry.t.action === 'review_saved') {
      const result = await runtime.result(`${qaFrameRepairStem(entry.t)}_qa`);
      const raw = typeof result.output === 'string' ? JSON.parse(result.output) : result.output;
      if (!raw || raw.candidateSha !== entry.t.candidateSha || raw.contextSha !== entry.t.contextSha) fail();
      const original = await judgeReviewedAuditionCandidate({ phase: 'page', step: qaFrameRepairStem(entry.t), attempt: entry.t.attempt,
        candidate: entry.row.image!, context: entry.context, contextSha: entry.contextSha, requirementIds: entry.initial.checks.requirementIds,
        landmarks: entry.initial.checks.uniqueLandmarks, child: references[0], judgeRefs: references, predecessor: null,
        pictureBookReview: args.pictureBookReview, savedPageRecovery: args.savedPageRecovery, check: runtime.check,
        judge: async () => raw, identity: async () => fail() });
      if (original.status !== 'review_unusable' || original.error !== entry.t.reviewError) fail();
    }
  }
  const selected = [...report], reviews: FrameSweepRow[] = [];
  for (const entry of plan) {
    const { t, row, initial, comparison, context, contextSha, prompt } = entry;
    runtime.check();
    const stem = qaFrameRepairStem(t), image = row.image!;
    const roles: BookDesignReferenceRole[] = ['scene_edit_target', 'child_design_authority', 'companion_design_authority', 'entity_design_authority'];
    if (comparison) roles.push('scene_continuity_reference');
    const candidate = prompt === null ? image : await args.render(stem, prompt,
      [image, ...references.slice(0, 3), ...(comparison ? [comparison.image] : [])], 'book_scene_edit', roles);
    let result: AuditionAttempt;
    if (t.action === 'edit_once' && row.attempts.some(old => old.imageSha === candidate.imageSha)) {
      result = { attempt: t.attempt, candidate, status: 'unavailable', error: 'audition_page_edit_unchanged', review: null, assessment: null };
    } else {
      result = await judgeReviewedAuditionCandidate({ phase: 'page', step: stem, attempt: t.attempt, candidate, context, contextSha,
        requirementIds: initial.checks.requirementIds, judgeRefs: references, predecessor: comparison?.image ?? null,
        landmarks: initial.checks.uniqueLandmarks, child: references[0], judge: args.judge, identity: args.identity, check: runtime.check,
        pictureBookReview: args.pictureBookReview, savedPageRecovery: args.savedPageRecovery,
        ...(t.action === 'review_saved' ? { savedReviewRecheck: true as const } : {}) });
    }
    const outcome = frameSweepRow(t.pageNumber, contextSha, [result], result);
    reviews.push(outcome);
    if (outcome.status === 'qa_supported' || t.action === 'review_saved' && !outcome.withheld && outcome.status === 'held' &&
        (outcome.attempts[0].identityScore ?? 0) >= PAGE_CHILD_RESEMBLANCE_MIN_THRESHOLD) selected[t.pageNumber] = outcome;
  }
  return qaFrameRepairResultSchema.parse({ report: frameSweepRowsSchema.parse(selected), reviews });
}
