import { describe, expect, it } from 'vitest';
import { personalStoryboardFixture } from './personal-storyboard-fixture';
import { fullSelfCheck } from './storyboard-self-check-fixture';
import { resolvePersonalWizardOptions } from '../options';
import { preparePersonalStoryboard, compilePersonalStoryboard, storyboardInstructions } from '../storyboard';
import { STORYBOARD_MOMENTS_VERSION } from '../storyboard-moments';
import { claimBasisSectionsView } from '../storyboard-claim-basis';
import { STORYBOARD_REFUSAL_REPAIR_VERSION, REFUSAL_REPAIR_STORYBOARD_ADDENDUM, REPAIR_STORYBOARD_ADDENDUM, isCompileRefusalCode } from '../storyboard-repair';
import { previewStoryEvidence } from '../../local-story-preview';

const options = resolvePersonalWizardOptions();
type Fixture = Awaited<ReturnType<typeof personalStoryboardFixture>>;
const DRAWN = 'They climb inside the hut again', LATER = 'the ribbon stays with נועה';
const REFUSAL = 'storyboard_claim_basis_requirement_shape';
/** The engine's claim-basis contracts (moments, drawn instant, self-check, typed review, claim basis); `repair` the repair input. */
const prep = (f: Fixture, repair?: unknown) => preparePersonalStoryboard(f.request, f.result, options, undefined, true, undefined, undefined, undefined, undefined,
  repair as never, true, undefined, true, true, true);
const textsOf = (source: ReturnType<typeof prep>) => previewStoryEvidence(source.story).texts;
/** A claim-basis draft (page 6 drawn at its first clause, one show requirement quoted from its later clause), with a first plan's self-check. */
function planned(f: Fixture, source: ReturnType<typeof prep>, change?: (draft: any) => void) {
  const frames: any[] = Array.from({ length: f.result.manuscript.pages.length + 1 }, () => ({ requirements: [], depicted: null, staging: [] }));
  frames[6] = { staging: [], requirements: [{ kind: 'show', subject: 'the red ribbon still in the child\'s hand', evidence: LATER, entityId: null, revealPage: null }],
    depicted: { evidence: DRAWN, attributes: [], actorStates: [], relations: ['child', 'companion'].map(entityId => ({ entityId, value: { relation: 'beside', targetId: 'hut' }, evidence: DRAWN })) } };
  const draft: any = { ...structuredClone(f.draft), moments: { version: STORYBOARD_MOMENTS_VERSION, frames } };
  change?.(draft);
  return { ...draft, selfCheck: fullSelfCheck(claimBasisSectionsView(draft), textsOf(source)) };
}
/** The refused answer: the same draft whose show requirement names the shown entity (the planner's error in order cmwnep6g). */
const refusedOf = (f: Fixture, source: ReturnType<typeof prep>) => planned(f, source, d => { d.moments.frames[6].requirements[0].entityId = 'companion'; });
const reviewOf = (f: Fixture, book: { sourceDigest: string; storyboardDigest: string }, change?: (r: any) => void) => {
  const r: any = { ...structuredClone(f.review), sourceDigest: book.sourceDigest, storyboardDigest: book.storyboardDigest };
  for (const c of [...r.bookChecks, ...r.frames.flatMap((x: any) => x.checks)]) c.issues = [];
  change?.(r);
  return r;
};

describe('storyboard-compile-refusal-repair/v1: the refused first answer, its refusal and its source link, re-derived; a counted attempt', { timeout: 120_000 }, () => {
  it('builds the repair from the refused answer only after recompiling it: same source, same refusal, else it refuses', async () => {
    const f = await personalStoryboardFixture(), parent = prep(f), refused = refusedOf(f, parent);
    expect(() => compilePersonalStoryboard(parent, structuredClone(refused))).toThrow(REFUSAL);
    const input = { refusal: STORYBOARD_REFUSAL_REPAIR_VERSION, parentSourceDigest: parent.sourceDigest, draft: refused, code: REFUSAL };
    const source = prep(f, input), planning = source.planningInput as any;
    expect(source.sourceDigest).not.toBe(parent.sourceDigest);
    expect(prep(f, structuredClone(input)).sourceDigest).toBe(source.sourceDigest);
    // The planner gets the refused answer (without its own self-check, as a held one under the claim basis), the code and the source link.
    const { selfCheck: _s, ...withoutSelfCheck } = refused;
    expect(planning.priorRefusedStoryboard).toEqual({ version: STORYBOARD_REFUSAL_REPAIR_VERSION, parentSourceDigest: parent.sourceDigest,
      storyboard: withoutSelfCheck, refusal: { code: REFUSAL } });
    expect([planning.priorReviewedStoryboard, planning.narrativePlan]).toEqual([undefined, undefined]);
    const instructions = storyboardInstructions(source);
    expect(instructions.endsWith('\n' + REFUSAL_REPAIR_STORYBOARD_ADDENDUM)).toBe(true);
    expect(instructions.includes(REPAIR_STORYBOARD_ADDENDUM)).toBe(false);
    expect(storyboardInstructions(parent)).toBe(instructions.slice(0, -('\n' + REFUSAL_REPAIR_STORYBOARD_ADDENDUM).length));
    // Nothing supplied is trusted: another source, an answer that compiles, another code.
    expect(() => prep(f, { ...input, parentSourceDigest: '0'.repeat(64) })).toThrow('personal_storyboard_refusal_repair_binding');
    expect(() => prep(f, { ...input, draft: planned(f, parent) })).toThrow('personal_storyboard_refusal_repair_not_refused');
    expect(() => prep(f, { ...input, code: 'storyboard_claim_basis_staging_ref' })).toThrow('personal_storyboard_refusal_repair_binding');
    // Its shape: exactly its fields; a compile-refusal code only (never control flow, the driver's own codes or another family).
    for (const bad of [{ ...input, extra: true }, { ...input, code: 'personal_storyboard_cancelled' }, { ...input, code: 'personal_storyboard_author_failed' },
      { ...input, code: 'simple_storyboard_diagnostic_source_changed' }, { ...input, code: 'engine_storyboard_held' }, { ...input, draft: [] },
      { ...input, refusal: 'storyboard-compile-refusal-repair/v0' }, { ...input, parentCompile: { stagingFields: true } },
      { ...input, extension: { version: 'storyboard-attempt-extension/v1', maxAttempts: 4, approvalSha256: 'a'.repeat(64) } }])
      expect(() => prep(f, bad)).toThrow('personal_storyboard_repair_policy');
    expect([REFUSAL, 'personal_storyboard_moments_order', 'storyboard_self_check_claims'].every(isCompileRefusalCode)).toBe(true);
    expect(['personal_storyboard_cancelled', 'simple_storyboard_diagnostic_input_limit', 'engine_x', 'storyboard_Bad'].some(isCompileRefusalCode)).toBe(false);
  });

  it('its result gets the normal compile; a held result is the second consecutive failure (the refused answer counted, never reset)', async () => {
    const f = await personalStoryboardFixture(), parent = prep(f);
    const input = { refusal: STORYBOARD_REFUSAL_REPAIR_VERSION, parentSourceDigest: parent.sourceDigest, draft: refusedOf(f, parent), code: REFUSAL };
    const source = prep(f, input);
    // The corrected answer compiles as a new plan: the same compilers, no held-parent marker, no change accounting against the refused one.
    const corrected = planned(f, source), book = compilePersonalStoryboard(source, structuredClone(corrected));
    expect(book.sourceDigest).toBe(source.sourceDigest);
    expect((book as { repair?: unknown }).repair).toBeUndefined();
    expect(compilePersonalStoryboard(prep(f, structuredClone(input)), structuredClone(corrected)).storyboardDigest).toBe(book.storyboardDigest);
    // Its review holds it: the ordinary repair above it chains to the refusal repair, and its diagnosis is due (two consecutive failures).
    const held = reviewOf(f, book, r => Object.assign(r.frames[6].checks[0], { verdict: 'contradiction', observation: 'the causal action is omitted',
      issues: [{ impact: 'story', ref: 'p6:instant', note: 'omitted', whyNotMaterial: '', citation: '' }] }));
    const ordinary = { parentStoryboardDigest: book.storyboardDigest, draft: corrected, review: held, parentRepair: input };
    const next = prep(f, ordinary), prior = (next.planningInput as any).priorReviewedStoryboard;
    expect(prior.parentStoryboardDigest).toBe(book.storyboardDigest);
    expect(prior.diagnosis).toBeDefined();
    expect(storyboardInstructions(next).includes(REFUSAL_REPAIR_STORYBOARD_ADDENDUM)).toBe(false);
    // The same ordinary repair over a first plan (no refusal before it) is a first failure: no diagnosis. The refusal is what made it the second.
    const plainBook = compilePersonalStoryboard(parent, planned(f, parent));
    const plainNext = prep(f, { parentStoryboardDigest: plainBook.storyboardDigest, draft: planned(f, parent), review: reviewOf(f, plainBook, r =>
      Object.assign(r.frames[6].checks[0], { verdict: 'contradiction', observation: 'the causal action is omitted',
        issues: [{ impact: 'story', ref: 'p6:instant', note: 'omitted', whyNotMaterial: '', citation: '' }] })) });
    expect((plainNext.planningInput as any).priorReviewedStoryboard.diagnosis).toBeUndefined();
    // A refusal repair is the innermost repair: never above another repair (an ordinary one names it, not the reverse).
    expect(() => prep(f, { ...input, parentRepair: ordinary })).toThrow('personal_storyboard_repair_policy');
  });
});
