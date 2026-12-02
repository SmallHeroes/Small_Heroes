import { createRequire } from 'node:module';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PersonalBookReview } from '@/app/personal/review/[orderId]/review';
import type { QaStoryReading } from '../qa-story-readings';
import type { QaStoryboardReview } from '../qa-storyboard-reviews';
import type { EngineFailureDiagnosis } from '../failure-diagnosis';
import { SAVED_PAGE_RECOVERY, savedPageHoldSchema } from '@/lib/personal-wizard/saved-page-recovery-policy';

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

function renderHold(data: {
  code: string;
  qualityHoldDomain: 'story' | 'storyboard' | 'illustration' | null;
  pageHold?: unknown;
  canResume?: boolean;
  storyReadings?: QaStoryReading[];
  storyboardReviews?: QaStoryboardReview[];
  diagnosis?: Pick<EngineFailureDiagnosis, 'chain' | 'at'>;
  storyboardContinuationAvailable?: boolean;
  storyboardRepairContinuationAvailable?: boolean;
  appearanceContinuationAvailable?: boolean;
}) {
  vi.stubGlobal('React', React);
  vi.mocked(React.useState).mockReturnValueOnce([{
    kind: 'infrastructure', holdSha256: 'a'.repeat(64),
    holdReason: 'synthetic_hold', caseId: 'synthetic_case', canResume: false, actions: [], ...data,
  }, vi.fn()]).mockReturnValueOnce(['בדיקה סינתטית', vi.fn()]);
  return renderToStaticMarkup(React.createElement(PersonalBookReview, { orderId: 'synthetic_order' }));
}

afterEach(() => vi.unstubAllGlobals());

describe('operator quality hold view', () => {
  it('shows the saved readings and diagnosed cause when scoped content repair is refused', () => {
    const html = renderHold({ code: 'engine_story_content_repair_refused', qualityHoldDomain: 'story', storyReadings, diagnosis });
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
    const html = renderHold({ code: 'engine_story_content_repair_refused', qualityHoldDomain: 'story', diagnosis });
    expect(html).toContain('ביקורת הטקסט עצרה את הספר');
    expect(html).toContain('ביקורות הטקסט השמורות אינן זמינות כרגע.');
    expect(html).toContain('engine_worker_provider_result_unusable');
  });

  // Live order cmx5bnkqc (12/02): the storyboard-preparation refusal maps to the storyboard domain, whose view returns before the generic
  // infrastructure view; the same-order storyboard continuation button must render in the view the operator actually sees.
  it('offers the same-order storyboard continuation in the storyboard hold view only when the server says it is available', () => {
    const refused = { code: 'engine_storyboard_preparation_refused', qualityHoldDomain: 'storyboard' as const, diagnosis };
    const offered = renderHold({ ...refused, storyboardContinuationAvailable: true });
    expect(offered).toContain('להמשיך את אותה הזמנה לתכנון האיורים');
    expect(offered).not.toContain('הזמנה שממתינה לטיפול בתקלת תשתית');
    expect(offered).not.toContain('להתאים את הדמות לתיאור ולהמשיך את הספר');
    for (const html of [renderHold(refused), renderHold({ ...refused, storyboardContinuationAvailable: false })])
      expect(html).not.toContain('להמשיך את אותה הזמנה לתכנון האיורים');
    // The appearance continuation keeps its own button in the same view.
    expect(renderHold({ ...refused, appearanceContinuationAvailable: true })).toContain('להתאים את הדמות לתיאור ולהמשיך את הספר');
    // Not offered in an unrelated domain's view.
    expect(renderHold({ code: 'engine_illustration_page_held', qualityHoldDomain: 'illustration', storyboardContinuationAvailable: true }))
      .not.toContain('להמשיך את אותה הזמנה לתכנון האיורים');
  });

  // Live order cmx5bnkqc (12/02 01:31Z): the repair-request size stop is a storyboard-domain hold; its same-order continuation renders there.
  it('offers the same-order storyboard-repair continuation in the storyboard hold view only when the server says it is available', () => {
    const held = { code: 'engine_storyboard_packet_limit', qualityHoldDomain: 'storyboard' as const, diagnosis };
    const offered = renderHold({ ...held, storyboardRepairContinuationAvailable: true });
    expect(offered).toContain('להמשיך את אותה הזמנה לתיקון לוח האיורים');
    expect(offered).not.toContain('הזמנה שממתינה לטיפול בתקלת תשתית');
    expect(offered).not.toContain('להמשיך את אותה הזמנה לתכנון האיורים');
    for (const html of [renderHold(held), renderHold({ ...held, storyboardRepairContinuationAvailable: false })])
      expect(html).not.toContain('להמשיך את אותה הזמנה לתיקון לוח האיורים');
  });

  it('leaves infrastructure holds in the ordinary operator view', () => {
    const html = renderHold({ code: 'engine_worker_checkpoint_changed', qualityHoldDomain: null, canResume: true });
    expect(html).toContain('הזמנה שממתינה לטיפול בתקלת תשתית');
    expect(html).toContain('<button>המשך במסלול הרגיל</button>');
  });

  it('shows a refused writer response in the story view with the engine diagnosis', () => {
    const html = renderHold({
      code: 'engine_story_preparation_refused', qualityHoldDomain: 'story',
      diagnosis: { chain: [{ name: 'EngineSiteError', code: 'engine_story_preparation_refused' }] },
    });
    expect(html).toContain('כתיבת הסיפור נעצרה');
    expect(html).toContain('תשובת הכותב או העורך לא עברה את בדיקות המנוע.');
    expect(html).toContain('פירוט טכני של העצירה');
    expect(html).not.toContain('אחת מביקורות הטקסט סימנה ממצא חוסם');
    expect(html).not.toContain('המשך במסלול הרגיל');
  });

  it('reports an oversized storyboard request without claiming a reviewer rejected it', () => {
    const html = renderHold({
      code: 'engine_storyboard_packet_limit', qualityHoldDomain: 'storyboard',
      diagnosis: { chain: [{ name: 'EngineSiteError', code: 'engine_storyboard_provider_body_limit' }] },
    });
    expect(html).toContain('בקשת לוח האיורים גדולה מדי');
    expect(html).toContain('בקשת התכנון או הביקורת חרגה ממגבלת הגודל.');
    expect(html).toContain('engine_storyboard_provider_body_limit');
    expect(html).not.toContain('הביקורת על לוח האיורים עצרה את ההזמנה');
    expect(html).not.toContain('המשך במסלול הרגיל');
  });

  it('keeps storyboarding review evidence in the storyboard view', () => {
    const html = renderHold({
      code: 'engine_storyboard_held', qualityHoldDomain: 'storyboard',
      storyboardReviews: [{ step: 'initial_storyboard_review', findings: [] }],
    });
    expect(html).toContain('לוח האיורים דורש תיקון');
    expect(html).toContain('הביקורת על לוח האיורים עצרה את ההזמנה.');
    expect(html).toContain('בביקורת הזאת לא נרשמו סתירות או אי־ודאות.');
    expect(html).not.toContain('המשך במסלול הרגיל');
  });

  it.each([
    { qualityHoldDomain: 'story' as const, heading: 'הסיפור דורש בדיקה' },
    { qualityHoldDomain: 'storyboard' as const, heading: 'לוח האיורים דורש בדיקה' },
  ])('selects a quality hold view for a new code in $qualityHoldDomain', ({ qualityHoldDomain, heading }) => {
    const html = renderHold({ code: 'engine_new_quality_reason', qualityHoldDomain });
    expect(html).toContain(heading);
    expect(html).toContain('עצירה והעברה להחזר');
    expect(html).not.toContain('המשך במסלול הרגיל');
  });
});

describe('saved illustration hold: a correction drawing the budget could not fund', () => {
  const hold = { version: SAVED_PAGE_RECOVERY, pageNumber: 2, attempts: 1, reason: 'identity', candidateSha: 'e'.repeat(64),
    rechecked: false, reviewEndedAtOutputLimit: false, correctionBudgetExhausted: true as const, requirements: [] as string[] };
  it('the schema admits the flag only as literal true, and older holds without it still parse', () => {
    expect(savedPageHoldSchema.parse(hold)).toEqual(hold);
    const { correctionBudgetExhausted: _omit, ...older } = hold;
    expect(savedPageHoldSchema.parse(older)).toEqual(older);
    expect(savedPageHoldSchema.safeParse({ ...hold, correctionBudgetExhausted: false }).success).toBe(false);
  });
  it('the protected operator screen names the reason and that the first drawing was kept', () => {
    const html = renderHold({ code: 'engine_illustration_page_held', qualityHoldDomain: 'illustration', pageHold: hold });
    expect(html).toContain('יתרת התקציב לא הספיקה לציור התיקון. האיור הראשון נשמר.');
    expect(html).not.toContain('נערכה ביקורת חוזרת');
    const { correctionBudgetExhausted: _omit, ...older } = hold;
    expect(renderHold({ code: 'engine_illustration_page_held', qualityHoldDomain: 'illustration', pageHold: older }))
      .not.toContain('לציור התיקון');
  });
});
