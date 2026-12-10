import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import * as React from 'react';
import { BOOK_RECORD_CONTINUE_V1 } from '@/lib/personal-wizard/book-continue-policy';
import { STORYBOARD_OWNER_ACCEPTANCE_VERSION } from '@/lib/personal-wizard/storyboard-owner-acceptance';
import { StoryboardDeferredSection } from '@/app/personal/review/[orderId]/review';
import { EngineSiteError, ENGINE_STORYBOARD_PREPARATION_REFUSED, type EngineOrderAuthority } from '../contract';
import { boundRepairRefusalCodes, boundRepairRefusalContinues } from '../native-recipe';
import { bookStoryboardDeferredFrom } from '../book-deferred-findings';
import { BOOK_STORYBOARD_DEFERRED_LEGACY, BOOK_STORYBOARD_DEFERRED_V1, storyboardDeferredLegacy, storyboardDeferredRecord } from '../storyboard-deferred-record';
const { renderToStaticMarkup } = createRequire(import.meta.url)('react-dom/server') as { renderToStaticMarkup(node: React.ReactNode): string };

const withPolicy = { bookContinuationPolicy: BOOK_RECORD_CONTINUE_V1 } as unknown as EngineOrderAuthority;
const withoutPolicy = {} as unknown as EngineOrderAuthority;
const refusedWith = (cause: unknown) => Object.assign(new EngineSiteError(ENGINE_STORYBOARD_PREPARATION_REFUSED), { cause });
/** The 12/09 order cmxgm2hpd chain: the storyboard compiler refused the bound repair's answer for touching what its findings did not name. */
const refusedAnswer = () => refusedWith(new Error('personal_storyboard_bound_repair_scope'));
/** The same refusal before the planner: the held review cites what the bound repair may not change (the pinned child). */
const refusedInput = () => refusedWith(new Error('personal_storyboard_repair_unbound_finding'));

describe('book-record-continue/v1: a refused bound repair continues with the held bound board', () => {
  it('continues a storyboard-compiler refusal on either side of the planner call, only under the policy', () => {
    for (const error of [refusedAnswer(), refusedInput()]) {
      expect(boundRepairRefusalContinues(withPolicy, error)).toBe(true);
      expect(boundRepairRefusalContinues(withoutPolicy, error)).toBe(false);
    }
  });

  it('never continues past a worker, infrastructure, budget, abort or unknown failure', () => {
    for (const error of [new EngineSiteError('engine_worker_saved_result_unusable'), new EngineSiteError('engine_infrastructure_unavailable'),
      new EngineSiteError('engine_budget_exhausted'), new EngineSiteError('engine_worker_cancelled'),
      new EngineSiteError('engine_binding_parent_changed'), Object.assign(new Error('aborted'), { name: 'AbortError' }), new Error('boom'), undefined])
      expect(boundRepairRefusalContinues(withPolicy, error)).toBe(false);
  });

  it('records trusted constant identifiers only, outermost first (Codex HOLD 00712D28 P3)', () => {
    expect(boundRepairRefusalCodes(refusedAnswer())).toEqual([ENGINE_STORYBOARD_PREPARATION_REFUSED, 'personal_storyboard_bound_repair_scope']);
    expect(boundRepairRefusalCodes(refusedInput())).toEqual([ENGINE_STORYBOARD_PREPARATION_REFUSED, 'personal_storyboard_repair_unbound_finding']);
    // A word-like message outside the compiler families and an arbitrary `code` string are dropped, never kept or redacted.
    const leaky = refusedWith(Object.assign(new Error('personal_storyboard_repair_binding'), {
      cause: Object.assign(new Error('synthetic_private_child_token'), { cause: Object.assign(new Error('Free text.'), { code: 'fictional@example.invalid' }) }) }));
    expect(boundRepairRefusalCodes(leaky)).toEqual([ENGINE_STORYBOARD_PREPARATION_REFUSED, 'personal_storyboard_repair_binding']);
  });
});

describe('book-storyboard-deferred/v1: the finished-book operator view lists the held storyboard (Codex HOLD 00712D28 P2-3)', () => {
  beforeEach(() => { vi.stubGlobal('React', React); });
  const acceptance = (n: number, observation = 'The fox is drawn on page 3 but the text says it stayed home.') => ({
    version: STORYBOARD_OWNER_ACCEPTANCE_VERSION, storyboardDigest: 'a'.repeat(64), reviewDigest: 'b'.repeat(64), acceptedBy: BOOK_RECORD_CONTINUE_V1,
    approval: 'synthetic', acceptedFindings: Array.from({ length: n }, (_, i) => i === 0
      ? { scope: 'book' as const, category: 'continuity', verdict: 'uncertain' as const, observation }
      : { scope: 'page' as const, pageNumber: i % 9, category: 'continuity', verdict: 'contradiction' as const, observation }) });

  it('round-trips the derived record and renders every finding with the refusal note', () => {
    const view = bookStoryboardDeferredFrom(JSON.parse(JSON.stringify(storyboardDeferredRecord(acceptance(2) as never, true))));
    expect(view).toMatchObject({ version: BOOK_STORYBOARD_DEFERRED_V1, boundRepairRefused: true, findingCount: 2 });
    const html = renderToStaticMarkup(createElement(StoryboardDeferredSection, { deferred: view }));
    expect(html).toContain('לוח האיורים');
    expect(html).toContain('התיקון האוטומטי של לוח האיורים נדחה');
    expect(html).toContain('כל הספר');
    expect(html).toContain('The fox is drawn on page 3');
  });

  it('never throws while building: long text is cut and the list is capped with its true count shown', () => {
    const record = storyboardDeferredRecord(acceptance(130, 'x'.repeat(5000)) as never, false);
    const view = bookStoryboardDeferredFrom(record);
    if (view.version !== BOOK_STORYBOARD_DEFERRED_V1) throw Error('expected a record');
    expect(view.findings).toHaveLength(120);
    expect(view.findingCount).toBe(130);
    expect(view.findings[0].observation).toHaveLength(1200);
    expect(renderToStaticMarkup(createElement(StoryboardDeferredSection, { deferred: view }))).toContain('מוצגים 120 מתוך 130 ממצאים.');
  });

  it('an unreadable record is shown as unavailable, never as a clean storyboard; none renders nothing', () => {
    for (const raw of [null, {}, { version: BOOK_STORYBOARD_DEFERRED_V1 }, { ...storyboardDeferredRecord(acceptance(1) as never, false), extra: 1 }])
      expect(bookStoryboardDeferredFrom(raw)).toEqual({ version: 'unavailable' });
    expect(renderToStaticMarkup(createElement(StoryboardDeferredSection, { deferred: { version: 'unavailable' } })))
      .toContain('אין לראות בכך אישור שלוח האיורים עבר ביקורת');
    expect(renderToStaticMarkup(createElement(StoryboardDeferredSection, { deferred: { version: 'none' } }))).toBe('');
  });

  it('a book saved before the record existed shows its saved review checks, labelled as legacy, never none (Codex HOLD 513D3BD7)', () => {
    const check = (verdict: 'supported' | 'contradiction' | 'uncertain', observation: string) => ({ category: 'continuity', verdict, observation, extra: 1 });
    const review = { version: 'x', bookChecks: [check('supported', 'ok'), check('uncertain', 'Book-level doubt.')],
      frames: [{ pageNumber: 0, checks: [check('supported', 'ok')] }, { pageNumber: 4, checks: [check('contradiction', 'Page four contradiction.')] }] };
    const legacy = storyboardDeferredLegacy(review);
    expect(legacy).toMatchObject({ version: BOOK_STORYBOARD_DEFERRED_LEGACY, findingCount: 2,
      findings: [{ scope: 'book', verdict: 'uncertain' }, { scope: 'page', pageNumber: 4, verdict: 'contradiction' }] });
    const html = renderToStaticMarkup(createElement(StoryboardDeferredSection, { deferred: legacy }));
    expect(html).toContain('הספר נשמר לפני שנוספה רשומת לוח האיורים');
    expect(html).toContain('Page four contradiction.');
    expect(html).not.toContain('התיקון האוטומטי');
    // A saved review that supports every check is clean (none); one without the review shape throws (read as unavailable).
    expect(storyboardDeferredLegacy({ bookChecks: [check('supported', 'ok')], frames: [] })).toBeUndefined();
    expect(() => storyboardDeferredLegacy({ frames: 'no' })).toThrow();
  });
});