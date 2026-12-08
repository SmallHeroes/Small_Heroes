import { describe, expect, it } from 'vitest';
import { personalStoryboardFixture } from './personal-storyboard-fixture';
import { resolvePersonalWizardOptions } from '../options';
import { canonicalJson } from '../request-acceptance';
import { checkSimpleStory, continueSimpleStory, prepareSimpleStory, writeSimpleStory, SimpleStoryError,
  type PreparedSimpleStory, type SimpleStoryDraft } from '../simple-story-engine';
import { createCurrentSimpleStorySource, admitCurrentSimpleStorySource, SimpleStorySourceError } from '../simple-story-source';
import { BOOK_RECORD_CONTINUE_V1 } from '../book-continue-policy';
import { pageDeliverable, pageFloorDeliverable, pageShippable, type AuditionAttempt } from '../simple-book-reviewed-audition';
import { PAGE_DELIVERY_LADDER } from '../saved-page-recovery-policy';

const options = resolvePersonalWizardOptions();

async function base() {
  const f = await personalStoryboardFixture('short', 'dragon_dini'), p = prepareSimpleStory(f.request, options, 'book-continue-fixture');
  const plan = f.result.plan;
  const draft: SimpleStoryDraft = { title: plan.title, childGoal: plan.childGoal, companionWant: plan.companionWant,
    comicPromise: plan.comicPromise, ending: plan.ending,
    pages: f.result.manuscript.pages.map(page => ({ text: `${page.text} נועה ו${p.book.companion.shortName} משחקות בציור.` })),
    pageMap: plan.beats.map(({ pageNumber: _number, ...row }) => row),
    resilienceMoments: plan.resilience.moments.map(({ pageNumber, ...moment }) => ({ page: pageNumber, ...moment })) };
  return { f, p, draft };
}
/** The author's draft is clean; the editor's answer is `edit(draft)` (the order cmxes62x shape: an unapproved pageMap fact id). */
async function write(p: PreparedSimpleStory, draft: SimpleStoryDraft, edit: (d: SimpleStoryDraft) => SimpleStoryDraft, continuePolicy?: typeof BOOK_RECORD_CONTINUE_V1) {
  const records: Record<string, any> = {};
  const generated = await writeSimpleStory(p, async call => {
    const output = call.stage === 'author' ? structuredClone(draft) : { ...edit(structuredClone(draft)), editorChanges: ['Synthetic edit, not literary acceptance.'] };
    const usage = { inputTokens: 1000, outputTokens: 2000 }, termination = { code: 0, signal: null };
    records[call.stage] = { seconds: 0.1, output, usage, estimatedMicroUsd: 100_000,
      metadata: { kind: 'cli_reported_estimate_not_invoice', reportedModels: ['claude-opus-5-5'], termination },
      raw: { termination, killConfirmed: true, stopped: false, stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false,
        session_id: call.stage === 'author' ? '11111111-1111-4111-8111-111111111111' : '22222222-2222-4222-8222-222222222222',
        total_cost_usd: 0.1, modelUsage: { 'claude-opus-5-5': usage }, structured_output: output }) } };
    return { output, usage, estimatedUsd: 0.1 };
  }, { model: 'claude-opus-5-5', reservedUsd: 2, ...(continuePolicy ? { continuePolicy } : {}) });
  return { generated, records };
}
const withFact = (d: SimpleStoryDraft, page: number, id: string) =>
  ({ ...d, pageMap: d.pageMap.map((row, i) => i === page ? { ...row, factIds: [...row.factIds, id] } : row) });

describe('book-record-continue/v1: the story', () => {
  it('corrects only the page map and moments, records every hard finding, and never rewrites prose', async () => {
    const { p, draft } = await base();
    expect(checkSimpleStory(p, draft).hard).toEqual([]);
    expect(continueSimpleStory(p, draft)).toBeNull();
    const interest = p.brief.facts.find(fact => fact.kind === 'interest')!;
    // An invented id is dropped; a case/space variant of an approved id is renamed to it.
    const bad = withFact(withFact(draft, 2, 'f_invented000000000000000'), 3, ` ${interest.id.toUpperCase()} `);
    const c = continueSimpleStory(p, bad)!;
    expect(c.policy).toBe(BOOK_RECORD_CONTINUE_V1);
    expect(c.deferred).toEqual(['unknown_fact']);
    expect(c.corrections.droppedFactIds).toEqual(['f_invented000000000000000']);
    expect(c.corrections.renamedFactIds).toEqual([{ from: ` ${interest.id.toUpperCase()} `, to: interest.id }]);
    expect(checkSimpleStory(p, c.story).hard).toEqual([]);
    expect(c.story.pages).toEqual(bad.pages);
    // No interest mapped: mapped deterministically (a page whose words carry it, else page 1).
    const unmapped = { ...draft, pageMap: draft.pageMap.map(row => ({ ...row, factIds: [] })) };
    const m = continueSimpleStory(p, unmapped)!;
    expect(m.deferred).toEqual(['interest_unmapped']);
    expect(m.corrections.interestAdded?.factId).toBe(p.brief.facts.find(fact => fact.kind === 'interest')!.id);
    expect(checkSimpleStory(p, m.story).hard).toEqual([]);
    // Moments outside the book or repeated are dropped; with none left the first is clamped onto the book.
    const moments = { ...draft, resilienceMoments: [{ ...draft.resilienceMoments[0], page: 99 }] };
    const mo = continueSimpleStory(p, moments)!;
    expect(mo.corrections).toMatchObject({ droppedMomentPages: [99], clampedMomentPage: p.brief.beats });
    expect(checkSimpleStory(p, mo.story).hard).toEqual([]);
    // A prose finding is recorded and kept exactly (here a dash in the title), never rewritten.
    const dashed = { ...draft, title: `${draft.title} — סוף` };
    const d = continueSimpleStory(p, dashed)!;
    expect(d.deferred).toEqual(['dash_in_prose']);
    expect(d.story.title).toBe(dashed.title);
    expect(canonicalJson(continueSimpleStory(p, bad))).toBe(canonicalJson(c)); // deterministic
  });

  it('without the policy the same editor answer stops exactly as before; with it the book continues on the corrected map', async () => {
    const { f, p, draft } = await base();
    const edit = (d: SimpleStoryDraft) => withFact(d, 1, 'f_invented000000000000000');
    await expect(write(p, draft, edit)).rejects.toMatchObject({ code: 'simple_story_unknown_fact' });
    await expect(write(p, draft, edit)).rejects.toBeInstanceOf(SimpleStoryError);
    const { generated, records } = await write(p, draft, edit, BOOK_RECORD_CONTINUE_V1);
    const evidence = generated.evidence as any;
    expect(evidence.finalCheck.hard).toEqual(['unknown_fact']);
    expect(evidence.continued.deferred).toEqual(['unknown_fact']);
    expect(evidence.edited.pageMap[1].factIds).toContain('f_invented000000000000000');
    expect(generated.result.plan.beats[1].factIds).not.toContain('f_invented000000000000000');
    // The source admission recomputes the continuation from the editor's own text and accepts it.
    const source = createCurrentSimpleStorySource(f.request, generated, records as any, options);
    expect(source.plan.beats.flatMap(b => b.factIds)).not.toContain('f_invented000000000000000');
    const raw = structuredClone(source) as any;
    // A supplied continuation that is not exactly the deterministic one is refused.
    raw.simpleSource.evidence.continued.deferred = ['dash_in_prose'];
    expect(() => admitCurrentSimpleStorySource(f.request, raw, options)).toThrow(SimpleStorySourceError);
    // Removing the continuation leaves a hard finding: the historical refusal.
    const bare = structuredClone(source) as any;
    delete bare.simpleSource.evidence.continued;
    expect(() => admitCurrentSimpleStorySource(f.request, bare, options)).toThrow('simple_story_source_mechanical_held');
    // A clean editor answer carries no continuation even under the policy (byte-identical evidence shape).
    const clean = await write(p, draft, d => d, BOOK_RECORD_CONTINUE_V1);
    expect('continued' in (clean.generated.evidence as object)).toBe(false);
  });
});

describe('book-record-continue/v1: the page floor', () => {
  const attempt = (over: Partial<AuditionAttempt> & { findings?: any[]; safetyBlocked?: boolean; identityPassed?: boolean } = {}): AuditionAttempt => {
    const { findings = [], safetyBlocked = false, identityPassed = true, ...rest } = over;
    return { attempt: 0, status: 'held', candidate: { imageName: 'page_1_0.png', imageSha: 'a'.repeat(64) }, review: {},
      assessment: { findings, safetyBlocked, invalidCitations: false },
      identity: identityPassed ? { status: 'passed', resemblanceScore: 0.8 } : { status: 'failed', resemblanceScore: 0.4 }, ...rest } as unknown as AuditionAttempt;
  };
  const anatomy = { impact: 'story', category: 'anatomy', requirement: 'anatomy:hands', verdict: 'defect', bound: true, note: 'n' };
  const safety = { impact: 'safety', category: 'safety', requirement: 'safety', verdict: 'defect', bound: true, note: 'n' };
  const floor = { version: PAGE_DELIVERY_LADDER, reason: 'protected_finding' as const, ladderAttempt: null, floor: BOOK_RECORD_CONTINUE_V1 };
  const ladder = { version: PAGE_DELIVERY_LADDER, reason: 'protected_finding' as const, ladderAttempt: null };

  it('ships a recorded non-deliverable page only on the floor, under the policy, and never an unsafe one', () => {
    const deformed = attempt({ findings: [anatomy] });
    expect(pageDeliverable(deformed)).toBe(false);
    expect(pageFloorDeliverable(deformed)).toBe(true);
    expect(pageShippable(deformed, floor, true)).toBe(true);
    expect(pageShippable(deformed, floor, false)).toBe(false);   // the order did not select the policy
    expect(pageShippable(deformed, ladder, true)).toBe(false);   // not recorded as a floor delivery
    const wrongChild = attempt({ identityPassed: false });
    expect(pageShippable(wrongChild, floor, true)).toBe(true);
    for (const unsafe of [attempt({ findings: [safety] }), attempt({ safetyBlocked: true }), attempt({ status: 'ineligible_safety' as any }),
      attempt({ candidate: undefined }), attempt({ review: undefined }),
      // Review P1-1/P2-3: an unmeasured identity (readmission re-measures the chosen page) and an invalid review never ship.
      attempt({ status: 'identity_unusable' as any }), attempt({ identity: { status: 'error' } as any }), attempt({ identity: undefined }),
      attempt({ status: 'review_invalid' as any }), attempt({ assessment: { findings: [], safetyBlocked: false, invalidCitations: 1 } as any })]) {
      expect(pageFloorDeliverable(unsafe)).toBe(false);
      expect(pageShippable(unsafe, floor, true)).toBe(false);
    }
  });
});

describe('book-record-continue/v1: a held storyboard is framed under the derived standing acceptance (review P0-1)', () => {
  it('derives the same record from the book and its review on every call; none for a supported board', async () => {
    const { bookContinuationStoryboardAcceptance, currentPersonalStoryboardFrame, personalStoryboardFrame } = await import('../storyboard');
    const f = await personalStoryboardFixture();
    expect(bookContinuationStoryboardAcceptance(f.book, f.review)).toBeUndefined();
    const review = structuredClone(f.review) as any;
    review.frames[3].checks[0] = { ...review.frames[3].checks[0], verdict: 'uncertain', observation: 'page 3 observation' };
    expect(() => personalStoryboardFrame(f.book, review, 3, f.current)).toThrow('personal_storyboard_held_uncertain');
    const record = bookContinuationStoryboardAcceptance(f.book, review)!;
    expect(record.acceptedBy).toBe(BOOK_RECORD_CONTINUE_V1);
    expect(canonicalJson(bookContinuationStoryboardAcceptance(f.book, review))).toBe(canonicalJson(record));   // re-derivable
    for (let n = 0; n <= f.book.narrativeSpreads; n++) {
      const frame = currentPersonalStoryboardFrame(f.book, review, n, f.current, record);
      expect(frame.context.ownerAcceptance?.version).toBe('storyboard-owner-acceptance/v1');
    }
  });
});