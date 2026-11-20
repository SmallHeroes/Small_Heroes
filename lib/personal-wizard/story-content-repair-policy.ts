import { canonicalJson } from './request-acceptance';
import type { SimpleStoryCall, SimpleStoryDraft, SimpleEditorGuidance } from './simple-story-engine';
import { SOL_WRITING } from './sol-writing-route';

export const STORY_CONTENT_REPAIR_POLICY = 'story-content-repair/v1' as const;
export const STORY_CONTENT_REPAIR_RESERVE_MICRO_USD = SOL_WRITING.minimumReserveMicroUsd;

export function citedRepairPages(guidance: SimpleEditorGuidance, pages: number) {
  if (guidance.findings.some(finding => !finding.revised.length)) return null;
  const cited = [...new Set(guidance.findings.flatMap(finding => finding.revised.map(ref => ref.pageNumber)))];
  if (!cited.length || cited.some(page => !Number.isInteger(page) || page < 1 || page > pages)) return null;
  return cited.sort((a, b) => a - b);
}

export function scopedStoryRepairCall(call: SimpleStoryCall, editablePages: number[]): SimpleStoryCall {
  const input = JSON.parse(call.input);
  return { ...call, input: canonicalJson({ ...input, editablePages,
    task: input.task + ' Apply the cited correction only on editablePages. Outside them copy the prose, pageMap and resilienceMoments exactly. Preserve the title, child goal, companion goal and comic promise. Update the ending description only when the final page is editable. Return the complete story and accurate descriptive rows for the changed spreads.' }) };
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
