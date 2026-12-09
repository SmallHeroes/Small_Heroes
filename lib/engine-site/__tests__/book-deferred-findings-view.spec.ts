import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import * as React from 'react';
import { DeferredFindingsList } from '@/app/personal/review/[orderId]/review';
import { PAGE_DELIVERY_LADDER } from '@/lib/personal-wizard/saved-page-recovery-policy';

const { renderToStaticMarkup } = createRequire(import.meta.url)('react-dom/server') as { renderToStaticMarkup(node: React.ReactNode): string };
const html = (findings: Parameters<typeof DeferredFindingsList>[0]['findings']) => renderToStaticMarkup(createElement(DeferredFindingsList, { findings }));

describe('book-deferred-findings/v1 operator view', () => {
  beforeEach(() => { vi.stubGlobal('React', React); });
  it('lists each carried page with its delivery reason, floor and non-detail notes', () => {
    const out = html({ version: PAGE_DELIVERY_LADDER, pages: [
      { pageNumber: 0, status: 'qa_supported', attempt: 1, deliveryReason: null, floor: false, identityScore: .82, landmarkUnverified: true,
        scaleTolerated: false, residuals: [] },
      { pageNumber: 6, status: 'held', attempt: 2, deliveryReason: 'edit_exhausted', floor: true, identityScore: .74, landmarkUnverified: false,
        scaleTolerated: true, residuals: [{ requirement: 'scene_plan', category: 'scene', impact: 'story', note: 'The eagle appears twice.' }] },
    ] });
    expect(out).toContain('כריכה');
    expect(out).toContain('ציון דרך לא אומת');
    expect(out).toContain('עמוד 6');
    expect(out).toContain('נמסר אחרי שניסיונות התיקון נוצלו');
    expect(out).toContain('נמסר כרצפה');
    expect(out).toContain('ניסיון 3');
    expect(out).toContain('The eagle appears twice.');
    expect(out).toContain('עלילה');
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
