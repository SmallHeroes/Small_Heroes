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

describe('book-storyboard-deferred/v2: the finished-book operator view lists the held storyboard (Codex HOLD 00712D28 P2-3)', () => {
  beforeEach(() => { vi.stubGlobal('React', React); });
  const acceptance = (n: number, observation = 'The fox is drawn on page 3 but the text says it stayed home.') => ({
    version: STORYBOARD_OWNER_ACCEPTANCE_VERSION, storyboardDigest: 'a'.repeat(64), reviewDigest: 'b'.repeat(64), acceptedBy: BOOK_RECORD_CONTINUE_V1,
    approval: 'synthetic', acceptedFindings: Array.from({ length: n }, (_, i) => i === 0
      ? { scope: 'book' as const, category: 'continuity', verdict: 'uncertain' as const, observation }
      : { scope: 'page' as const, pageNumber: i % 9, category: 'continuity', verdict: 'contradiction' as const, observation }) });


  const D = 'a'.repeat(64), R = 'e'.repeat(64);
  const record = (n: number, refused: boolean, observation?: string) => storyboardDeferredRecord({ storyboardDigest: D, reviewDigest: 'b'.repeat(64), reviewSha256: R,
    acceptance: n ? acceptance(n, observation) as never : undefined, boundRepairRefused: refused });

  it('round-trips the derived record of the book\'s own board and renders every finding with the refusal note', () => {
    const view = bookStoryboardDeferredFrom(JSON.parse(JSON.stringify(record(2, true))), D, R);
    expect(view).toMatchObject({ version: 'book-storyboard-deferred/v2', reviewSha256: R, held: true, boundRepairRefused: true, findingCount: 2 });
    const html = renderToStaticMarkup(createElement(StoryboardDeferredSection, { deferred: view }));
    expect(html).toContain('לוח האיורים');
    expect(html).toContain('התיקון האוטומטי של לוח האיורים נדחה');
    expect(html).toContain('כל הספר');
    expect(html).toContain('The fox is drawn on page 3');
  });

  it('every policy book has a record: an admitted board is saved clean (held: false) and is the ONLY way to read none (Codex HOLD 3976B292)', () => {
    const clean = record(0, true);
    expect(clean).toMatchObject({ held: false, boundRepairRefused: false, findingCount: 0, findings: [] });
    expect(bookStoryboardDeferredFrom(clean, D, R)).toEqual({ version: 'none' });
    // A record of another board (e.g. the initial board's supported review) is never this book's clean storyboard.
    expect(bookStoryboardDeferredFrom(clean, 'c'.repeat(64), R)).toEqual({ version: 'unavailable' });
    expect(bookStoryboardDeferredFrom(record(1, false), 'c'.repeat(64), R)).toEqual({ version: 'unavailable' });
    // A record derived from another saved review of the same board (or a blank one) never reads as this book's (Codex HOLD 57643120).
    expect(bookStoryboardDeferredFrom(clean, D, 'f'.repeat(64))).toEqual({ version: 'unavailable' });
    expect(bookStoryboardDeferredFrom({ ...clean, reviewSha256: '' }, D, R)).toEqual({ version: 'unavailable' });
    // A clean record cannot carry findings, and a held one must.
    expect(bookStoryboardDeferredFrom({ ...clean, findingCount: 1 }, D, R)).toEqual({ version: 'unavailable' });
    expect(bookStoryboardDeferredFrom({ ...record(1, false), findings: [], findingCount: 0 }, D, R)).toEqual({ version: 'unavailable' });
  });

  it('never throws while building: long text is cut and the list is capped with its true count shown', () => {
    const view = bookStoryboardDeferredFrom(record(130, false, 'x'.repeat(5000)), D, R);
    if (view.version !== BOOK_STORYBOARD_DEFERRED_V1) throw Error('expected a record');
    expect(view.findings).toHaveLength(120);
    expect(view.findingCount).toBe(130);
    expect(view.findings[0].observation).toHaveLength(1200);
    expect(renderToStaticMarkup(createElement(StoryboardDeferredSection, { deferred: view }))).toContain('מוצגים 120 מתוך 130 ממצאים.');
  });

  it('an unreadable record is shown as unavailable, never as a clean storyboard; none renders nothing', () => {
    for (const raw of [null, {}, { version: BOOK_STORYBOARD_DEFERRED_V1 }, { ...record(1, false), extra: 1 }])
      expect(bookStoryboardDeferredFrom(raw, D, R)).toEqual({ version: 'unavailable' });
    expect(renderToStaticMarkup(createElement(StoryboardDeferredSection, { deferred: { version: 'unavailable' } })))
      .toContain('אין לראות בכך אישור שלוח האיורים עבר ביקורת');
    expect(renderToStaticMarkup(createElement(StoryboardDeferredSection, { deferred: { version: 'none' } }))).toBe('');
  });

  it('a book saved before the record existed gets an unverified legacy view, never none, and only validated fields (Codex HOLD 3976B292)', () => {
    const check = (verdict: 'supported' | 'contradiction' | 'uncertain', observation: string) => ({ category: 'continuity', verdict, observation, extra: 1 });
    const review = { version: 'x', bookChecks: [check('supported', 'ok'), check('uncertain', 'Book-level doubt.')],
      frames: [{ pageNumber: 0, checks: [check('supported', 'ok')] },
        { pageNumber: 4, checks: [{ ...check('contradiction', 'Page four contradiction.'), pageNumber: { hostile: true }, scope: 'book' }] }] };
    const legacy = storyboardDeferredLegacy(review);
    expect(legacy).toEqual({ version: BOOK_STORYBOARD_DEFERRED_LEGACY, findingCount: 2, findings: [
      { scope: 'book', category: 'continuity', verdict: 'uncertain', observation: 'Book-level doubt.' },
      { scope: 'page', pageNumber: 4, category: 'continuity', verdict: 'contradiction', observation: 'Page four contradiction.' }] });
    const html = renderToStaticMarkup(createElement(StoryboardDeferredSection, { deferred: legacy }));
    expect(html).toContain('מצב הלוח לא מאומת');
    expect(html).toContain('Page four contradiction.');
    expect(html).not.toContain('התיקון האוטומטי');
    // A saved review with no unsupported check is still not a confirmation; a review without the review shape throws (unavailable).
    const empty = storyboardDeferredLegacy({ bookChecks: [check('supported', 'ok')], frames: [] });
    expect(empty).toEqual({ version: BOOK_STORYBOARD_DEFERRED_LEGACY, findingCount: 0, findings: [] });
    expect(renderToStaticMarkup(createElement(StoryboardDeferredSection, { deferred: empty }))).toContain('אין לראות בכך אישור');
    expect(() => storyboardDeferredLegacy({ frames: 'no' })).toThrow();
  });
});