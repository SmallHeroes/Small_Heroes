import { createRequire } from 'node:module';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PersonalBookReview } from '@/app/personal/review/[orderId]/review';
import type { QaStoryReading } from '../qa-story-readings';

vi.mock('react', async importOriginal => {
  const react = await importOriginal<typeof import('react')>();
  return { ...react, useState: vi.fn(react.useState) };
});

const { renderToStaticMarkup } = createRequire(import.meta.url)('react-dom/server') as {
  renderToStaticMarkup(node: React.ReactNode): string;
};

const diagnosis = {
  chain: [
    { name: 'EngineSiteError', code: 'engine_story_content_repair_refused' },
    { name: 'EngineSiteError', code: 'engine_worker_provider_result_unusable' },
  ],
  at: 'lib/engine-site/story-preparation.ts:173:11',
};

const storyReadings: QaStoryReading[] = [
  { step: 'story_final_review', status: 'admitted', summary: 'נשמרה ביקורת הסיפור.', citationCorrected: false, findings: [] },
  { step: 'story_comparison', status: 'admitted', summary: 'נשמרה ביקורת ההשוואה.', citationCorrected: false, findings: [] },
];

function renderHold(data: { code: string; storyReadings?: QaStoryReading[]; diagnosis?: typeof diagnosis }) {
  vi.stubGlobal('React', React);
  vi.mocked(React.useState).mockReturnValueOnce([{
    kind: 'infrastructure', holdSha256: 'a'.repeat(64),
    holdReason: 'synthetic_hold', caseId: 'synthetic_case', canResume: false, actions: [], ...data,
  }, vi.fn()]);
  return renderToStaticMarkup(React.createElement(PersonalBookReview, { orderId: 'synthetic_order' }));
}

afterEach(() => vi.unstubAllGlobals());

describe('operator story hold view', () => {
  it('shows the saved readings and diagnosed cause when scoped content repair is refused', () => {
    const html = renderHold({ code: 'engine_story_content_repair_refused', storyReadings, diagnosis });
    expect(html).toContain('ביקורת הטקסט עצרה את הספר');
    expect(html).toContain('התיקון הממוקד לא עמד בתנאים לעריכת התוכן.');
    expect(html).toContain('נשמרה ביקורת הסיפור.');
    expect(html).toContain('נשמרה ביקורת ההשוואה.');
    expect(html).toContain('פירוט טכני של העצירה');
    expect(html).toContain('engine_worker_provider_result_unusable');
    expect(html).toContain('עצירה והעברה להחזר');
    expect(html).not.toContain('המשך במסלול הרגיל');
  });

  it('shows the story hold even when saved reviews are unavailable', () => {
    const html = renderHold({ code: 'engine_story_content_repair_refused', diagnosis });
    expect(html).toContain('ביקורת הטקסט עצרה את הספר');
    expect(html).toContain('ביקורות הטקסט השמורות אינן זמינות כרגע.');
    expect(html).toContain('engine_worker_provider_result_unusable');
  });

  it('leaves infrastructure holds in the ordinary operator view', () => {
    const html = renderHold({ code: 'engine_worker_checkpoint_changed' });
    expect(html).toContain('הזמנה שממתינה לטיפול בתקלת תשתית');
    expect(html).toContain('המשך במסלול הרגיל');
  });
});
