import { z } from 'zod';
import { canonicalJson } from './request-acceptance';
import type { SimpleStoryCall, SimpleStoryDraft, SimpleEditorGuidance } from './simple-story-engine';
import { SOL_WRITING } from './sol-writing-route';

export const STORY_CONTENT_REPAIR_POLICY = 'story-content-repair/v1' as const;
export const STORY_CONTENT_REPAIR_RANGE_POLICY = 'story-content-repair/v2' as const;
export const storyContentRepairPolicySchema = z.enum([STORY_CONTENT_REPAIR_POLICY, STORY_CONTENT_REPAIR_RANGE_POLICY]);
export type StoryContentRepairPolicy = z.infer<typeof storyContentRepairPolicySchema>;
export const storyRepairRangeSchema = z.object({
  firstPage: z.number().int().min(1).max(16),
  lastPage: z.number().int().min(1).max(16),
}).strict();
export type StoryRepairRange = z.infer<typeof storyRepairRangeSchema>;
export const STORY_CONTENT_REPAIR_RESERVE_MICRO_USD = SOL_WRITING.minimumReserveMicroUsd;

export const STORY_REPAIR_RANGE_REVIEW_INSTRUCTIONS = '\nFor a material finding that affects a continuous sequence of revised spreads, '
  + 'give affectedRange with its firstPage and lastPage (inclusive, actual revised page numbers). Cite exact revised passages within that range '
  + 'as examples. The range describes all consecutive spreads that need coordinated editing, even when only part is cited. Never combine '
  + 'unrelated problems into one range or extend it to unaffected pages. Use null for a local or non-material finding, or when you cannot '
  + 'establish a continuous affected range. Keep the existing finding, severity and citation rules.';

/** A range extends only its own evidence. A refused range keeps the existing citation-only scope. */
export function admittedStoryRepairRange(affectedRange: unknown, revisedPages: readonly number[], pages: number) {
  const parsed = storyRepairRangeSchema.safeParse(affectedRange);
  if (!parsed.success || !revisedPages.length) return null;
  const { firstPage, lastPage } = parsed.data;
  return firstPage < lastPage && lastPage <= pages && revisedPages.every(page => page >= firstPage && page <= lastPage)
    ? parsed.data : null;
}

export function storyRepairPages(guidance: SimpleEditorGuidance, pages: number, policy: StoryContentRepairPolicy) {
  const editable = new Set<number>();
  for (const finding of guidance.findings) {
    const cited = finding.revised.map(ref => ref.pageNumber);
    if (!cited.length || cited.some(page => !Number.isInteger(page) || page < 1 || page > pages)) return null;
    for (const page of cited) editable.add(page);
    if (policy !== STORY_CONTENT_REPAIR_RANGE_POLICY) continue;
    const range = admittedStoryRepairRange(finding.affectedRange, cited, pages);
    if (range) for (let page = range.firstPage; page <= range.lastPage; page++) editable.add(page);
  }
  return editable.size ? [...editable].sort((a, b) => a - b) : null;
}

export function scopedStoryRepairCall(call: SimpleStoryCall, editablePages: number[], policy: StoryContentRepairPolicy) {
  const input = JSON.parse(call.input);
  const scope = policy === STORY_CONTENT_REPAIR_RANGE_POLICY
    ? ' Address each material observation as a whole. Its admitted affectedRange can include spreads without quote examples. Apply coordinated edits inside editablePages only.'
    : ' Apply the cited correction only on editablePages.';
  return { ...call, input: canonicalJson({ ...input, editablePages,
    task: input.task + scope + ' Outside them copy the prose, pageMap and resilienceMoments exactly. Preserve the title, child goal, companion goal and comic promise. Update the ending description only when the final page is editable. Return the complete story and accurate descriptive rows for the changed spreads.' }) };
}

export function storyRepairScopeViolation(prior: SimpleStoryDraft, edited: SimpleStoryDraft, editablePages: number[]) {
  const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
  const editable = new Set(editablePages);
  const locked = (story: SimpleStoryDraft) => ({
    title: story.title, childGoal: story.childGoal, companionWant: story.companionWant, comicPromise: story.comicPromise,
    ending: editable.has(story.pages.length) ? null : story.ending,
    spreads: story.pages.flatMap((page, index) => editable.has(index + 1) ? [] : [{ page, map: story.pageMap[index] }]),
    moments: story.resilienceMoments.filter(moment => !editable.has(moment.page)),
  });
  if (!same(locked(prior), locked(edited))) return 'repair_scope_changed';
  const text = (value: string) => value.trim().replace(/\s+/gu, ' ');
  if (!editablePages.some(page => text(prior.pages[page - 1].text) !== text(edited.pages[page - 1].text)))
    return 'repair_no_text_change';
  return null;
}
