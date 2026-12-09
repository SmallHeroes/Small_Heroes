import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import * as React from 'react';
import { DeferredFindingsList } from '@/app/personal/review/[orderId]/review';
import { PAGE_DELIVERY_LADDER, RESIDUAL_REPORT_PAGE_CAP } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { pageResidualReport } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { normalizeDuplicateFinding } from '@/lib/personal-wizard/single-instance-policy';
import { bookDeferredFindingsFrom } from '../book-deferred-findings';

const { renderToStaticMarkup } = createRequire(import.meta.url)('react-dom/server') as { renderToStaticMarkup(node: React.ReactNode): string };
const html = (findings: Parameters<typeof DeferredFindingsList>[0]['findings']) => renderToStaticMarkup(createElement(DeferredFindingsList, { findings }));

describe('book-deferred-findings/v1 operator view', () => {
  beforeEach(() => { vi.stubGlobal('React', React); });
  it('lists each carried page with its delivery reason, floor and non-detail notes', () => {
    const out = html({ version: PAGE_DELIVERY_LADDER, pages: [
      { pageNumber: 0, status: 'qa_supported', attempt: 1, deliveryReason: null, floor: false, identityScore: .82, landmarkUnverified: true,
        scaleTolerated: false, residualCount: 0, residuals: [] },
      { pageNumber: 6, status: 'held', attempt: 2, deliveryReason: 'edit_exhausted', floor: true, identityScore: .74, landmarkUnverified: false,
        scaleTolerated: true, residualCount: 1, residuals: [{ requirement: 'scene_plan', category: 'scene', impact: 'story', verdict: 'defect', note: 'The eagle appears twice.' }] },
    ] });
    expect(out).toContain('כריכה');
    expect(out).toContain('ציון דרך לא אומת');
    expect(out).toContain('עמוד 6');
    expect(out).toContain('נמסר אחרי שניסיונות התיקון נוצלו');
    expect(out).toContain('נמסר כרצפה');
    expect(out).toContain('ניסיון 3');
    expect(out).toContain('The eagle appears twice.');
    expect(out).toContain('עלילה');
    expect(out).not.toContain('כפילות לא נפתרה');
  });
  it('says plainly when nothing was carried, when there is no report, and never reads an unreadable report as clean', () => {
    expect(html({ version: PAGE_DELIVERY_LADDER, pages: [] })).toContain('כל האיורים עברו ביקורת');
    expect(html({ version: 'none' })).toContain('לא נשמר דוח ממצאים');
    const unavailable = html({ version: 'unavailable' });
    expect(unavailable).toContain('לא נקרא');
    expect(unavailable).not.toContain('כל האיורים עברו');
    expect(html(undefined)).toBe('');
  });
});

describe('book-deferred-findings/v1: the producer report read back against the delivered book (Codex HOLD 6F43607C P2)', () => {
  beforeEach(() => { vi.stubGlobal('React', React); });
  const sha = (c: string) => c.repeat(64);
  const delivered = new Map(Array.from({ length: 9 }, (_, n) => [n, sha(n.toString(16))]));
  const finding = (n: number, requirement = 'scene_plan') => ({ category: 'scene', verdict: 'defect', impact: 'story', requirement, note: `finding ${n}`, bound: true });
  const page = (pageNumber: number, findings: unknown[], imageSha = delivered.get(pageNumber)!) => ({ pageNumber, status: 'held',
    delivery: { version: PAGE_DELIVERY_LADDER, reason: 'edit_exhausted', ladderAttempt: null },
    chosen: { attempt: 1, candidate: { imageName: `page_${pageNumber}_1.png`, imageSha }, identity: null, assessment: { findings } } });
  const produce = (pages: unknown[]) => JSON.parse(JSON.stringify({ version: PAGE_DELIVERY_LADDER, residualReport: pageResidualReport(pages as any) }));

  it('44 findings on one page: the producer writes them all and the reader shows all 44 (the old reader capped at 40 and showed nothing)', () => {
    const raw = produce([page(6, Array.from({ length: 44 }, (_, n) => finding(n)))]);
    const read = bookDeferredFindingsFrom(raw, delivered);
    expect(read).toMatchObject({ version: PAGE_DELIVERY_LADDER, pages: [{ pageNumber: 6, residualCount: 44 }] });
    expect(read.version === PAGE_DELIVERY_LADDER && read.pages[0].residuals).toHaveLength(44);
    expect(html(read)).toContain('finding 43');
  });

  it('above the shared bound the producer cuts and records the true total; the reader says so', () => {
    const raw = produce([page(2, Array.from({ length: RESIDUAL_REPORT_PAGE_CAP + 3 }, (_, n) => finding(n)))]);
    expect(raw.residualReport[0].residuals).toHaveLength(RESIDUAL_REPORT_PAGE_CAP);
    expect(raw.residualReport[0].residualCount).toBe(RESIDUAL_REPORT_PAGE_CAP + 3);
    const read = bookDeferredFindingsFrom(raw, delivered);
    expect(html(read)).toContain(`מוצגים ${RESIDUAL_REPORT_PAGE_CAP} מתוך ${RESIDUAL_REPORT_PAGE_CAP + 3}`);
    // A count that does not exceed the list is not a truthful total.
    expect(bookDeferredFindingsFrom({ ...raw, residualReport: [{ ...raw.residualReport[0], residualCount: 3 }] }, delivered)).toEqual({ version: 'unavailable' });
  });

  it('an unresolved duplicate is named explicitly in the operator view', () => {
    const read = bookDeferredFindingsFrom(produce([page(6, [finding(0, 'single_instance:eagle'), finding(1, 'single_instance:ball')])]), delivered);
    expect(html(read)).toContain('כפילות לא נפתרה');
    expect(html(read)).toContain('eagle, ball');
    expect(html(read)).not.toContain('חשד לכפילות');
  });

  it('Codex HOLD 9E6EC0BA F2: a suspicion keeps its certainty from producer to view and is never shown as a confirmed duplicate', () => {
    const suspicion = { category: 'props', verdict: 'uncertain', impact: 'detail', requirement: 'possible_instance:ball', note: 'Might be the same ball.', bound: true };
    const read = bookDeferredFindingsFrom(produce([page(6, [suspicion])]), delivered);
    expect(read).toMatchObject({ pages: [{ residuals: [{ requirement: 'possible_instance:ball', verdict: 'uncertain' }] }] });
    expect(html(read)).toContain('חשד לכפילות (לא ודאי)');
    expect(html(read)).not.toContain('כפילות לא נפתרה');
    // Mixed: the certain eagle and the suspected ball each under its own heading.
    const mixed = html(bookDeferredFindingsFrom(produce([page(6, [finding(0, 'single_instance:eagle'), suspicion])]), delivered));
    expect(mixed).toMatch(/כפילות לא נפתרה:<\/strong> eagle /);
    expect(mixed).toMatch(/חשד לכפילות \(לא ודאי\):<\/strong> ball /);
    // Codex HOLD 396D8EC1 P2: protected labels go through the producer too, and every duplicate gets exactly one heading.
    const boat = { category: 'identity', verdict: 'uncertain', impact: 'identity', requirement: 'single_instance:paper_boat', note: 'Two boats.', bound: true };
    const ribbon = { category: 'identity', verdict: 'defect', impact: 'identity', requirement: 'possible_instance:ribbon', note: 'Maybe two.', bound: true };
    // As assessAuditionReview saves them (the assessment boundary normalizes; the producer copies).
    const assessed = [boat, ribbon].map(f => normalizeDuplicateFinding(f as Parameters<typeof normalizeDuplicateFinding>[0]));
    const normalized = html(bookDeferredFindingsFrom(produce([page(6, assessed)]), delivered));
    expect(normalized).toMatch(/כפילות לא נפתרה:<\/strong> paper_boat /);
    expect(normalized).toMatch(/חשד לכפילות \(לא ודאי\):<\/strong> ribbon /);
    // A raw report whose verdicts disagree with the requirement is never shown as certain, and never dropped.
    const raw = produce([page(6, [finding(0, 'single_instance:paper_boat'), finding(1, 'possible_instance:ribbon')])]);
    raw.residualReport[0].residuals[0].verdict = 'uncertain';
    raw.residualReport[0].residuals[1].verdict = 'defect';
    const rawView = html(bookDeferredFindingsFrom(raw, delivered));
    expect(rawView).not.toContain('כפילות לא נפתרה');
    expect(rawView).toMatch(/חשד לכפילות \(לא ודאי\):<\/strong> paper_boat, ribbon /);
    // An older report saved without the verdict is never shown as certain.
    const old = produce([page(6, [finding(0, 'single_instance:eagle')])]);
    delete old.residualReport[0].residuals[0].verdict;
    const oldView = html(bookDeferredFindingsFrom(old, delivered));
    expect(oldView).toContain('ממצא כפילות בלי רמת ודאות שמורה');
    expect(oldView).not.toContain('כפילות לא נפתרה');
  });

  it('page numbers are the book pages 0..8, each once; each entry describes the image the book delivers for that page', () => {
    const one = produce([page(3, [finding(0)])]);
    const at = (patch: Record<string, unknown>) => ({ ...one, residualReport: [{ ...one.residualReport[0], ...patch }] });
    expect(bookDeferredFindingsFrom(one, delivered)).toMatchObject({ version: PAGE_DELIVERY_LADDER });
    for (const bad of [at({ pageNumber: 9 }), at({ pageNumber: -1 }), at({ pageNumber: 2.5 }), at({ imageSha: sha('f') }), at({ imageSha: undefined }),
      { ...one, residualReport: [one.residualReport[0], one.residualReport[0]] }, { version: PAGE_DELIVERY_LADDER }, { residualReport: [] }, 'corrupt', 7])
      expect(bookDeferredFindingsFrom(bad, delivered)).toEqual({ version: 'unavailable' });
    // A report saved for a different drawing of the page (or another book) is never shown as this book's findings.
    expect(bookDeferredFindingsFrom(produce([page(3, [finding(0)], sha('e'))]), delivered)).toEqual({ version: 'unavailable' });
    expect(bookDeferredFindingsFrom(one, new Map())).toEqual({ version: 'unavailable' });
    expect(bookDeferredFindingsFrom(null, delivered)).toEqual({ version: 'none' });
  });
});
