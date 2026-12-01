import { describe, expect, it } from 'vitest';
import { personalStoryboardFixture } from './personal-storyboard-fixture';
import { fullSelfCheck } from './storyboard-self-check-fixture';
import { resolvePersonalWizardOptions } from '../options';
import { preparePersonalStoryboard, compilePersonalStoryboard } from '../storyboard';
import { STORYBOARD_MOMENTS_VERSION, isNoopRelationOverride } from '../storyboard-moments';
import { CLAIM_BASIS_CONTRACT_VERSION, claimBasisSectionsView, dropHiddenOverrides } from '../storyboard-claim-basis';
import { STORYBOARD_REFUSAL_RECOVERY_V1, assertEngineContinuityOptions } from '../engine-continuity-contracts';
import { storyboardReviewRefs } from '../storyboard-review-impact';
import { previewStoryEvidence } from '../../local-story-preview';

const options = resolvePersonalWizardOptions();
type Fixture = Awaited<ReturnType<typeof personalStoryboardFixture>>;
// Page 6: 'They climb inside the hut again, and the ribbon stays with נועה.' The drawn instant is its first clause.
const DRAWN = 'They climb inside the hut again', LATER = 'the ribbon stays with נועה';
/** A claim-basis source (moments, drawn instant, self-check, typed review); `recovery` adds storyboard-refusal-recovery/v1. */
const prep = (f: Fixture, recovery?: true, noBasis?: true) => preparePersonalStoryboard(f.request, f.result, options, undefined, true,
  undefined, undefined, undefined, undefined, undefined, true, undefined, true, true, noBasis ? undefined : true, undefined, undefined, undefined, undefined,
  recovery ? { refusalRecovery: STORYBOARD_REFUSAL_RECOVERY_V1 } : undefined);
/** The claim-basis draft of the existing suite: page 6 drawn at its first clause, both actors beside the hut, one requirement from its later clause. */
function basisDraft(f: Fixture, change?: (draft: any) => void) {
  const frames: any[] = Array.from({ length: f.result.manuscript.pages.length + 1 }, () => ({ requirements: [], depicted: null, staging: [] }));
  frames[6] = { staging: [], requirements: [{ kind: 'show', subject: 'the red ribbon still in the child\'s hand', evidence: LATER, entityId: null, revealPage: null }],
    depicted: { evidence: DRAWN, attributes: [], actorStates: [], relations: ['child', 'companion'].map(entityId => ({ entityId, value: { relation: 'beside', targetId: 'hut' }, evidence: DRAWN })) } };
  const draft: any = { ...structuredClone(f.draft), moments: { version: STORYBOARD_MOMENTS_VERSION, frames } };
  change?.(draft);
  return draft;
}
const textsOf = (source: ReturnType<typeof prep>) => previewStoryEvidence(source.story).texts;
const withCheck = (draft: any, source: ReturnType<typeof prep>) => ({ ...draft, selfCheck: fullSelfCheck(claimBasisSectionsView(draft), textsOf(source)) });
const errorOf = (run: () => unknown) => { try { run(); return null; } catch (e) { return (e as Error).message; } };

describe('storyboard-refusal-recovery/v1: a restated end-of-page relation is dropped and recorded instead of refusing the storyboard', { timeout: 120_000 }, () => {
  it('drops exactly the no-op (recorded, never a claim or review ref); absent the policy the same draft still refuses depicted_noop', async () => {
    const f = await personalStoryboardFixture(), plain = prep(f), recovered = prep(f, true);
    // The policy enters the source (a new context for new orders only); absent, the source is the existing one.
    expect(recovered.sourceDigest).not.toBe(plain.sourceDigest);
    expect(plain.engineContinuity).toBeUndefined();
    const base = compilePersonalStoryboard(recovered, withCheck(basisDraft(f), recovered));
    const ribbon = base.sequence.pages[5].states.find(s => s.entityId === 'ribbon')!;
    expect(ribbon).toBeTruthy();
    // The planner restates the ribbon's own end-of-page relation on page 6 (the cause of QA order cmx4cgsqx's stop).
    const noop = (d: any) => d.moments.frames[6].depicted.relations.push({ entityId: 'ribbon', value: structuredClone(ribbon.value), evidence: DRAWN });
    const draft = basisDraft(f, noop);
    expect(isNoopRelationOverride(base.sequence, 6, 'ribbon', ribbon.value)).toBe(true);
    expect(errorOf(() => compilePersonalStoryboard(plain, withCheck(draft, plain)))).toBe('storyboard_moments_depicted_noop');
    // The planner's own self-check lists the no-op claim: it is ignored like a dropped hidden override, never a coverage refusal.
    const check = fullSelfCheck(claimBasisSectionsView(draft), textsOf(recovered));
    expect(check.frames[6].claims.map((c: any) => c.ref)).toContain('p6:relation:ribbon');
    const book = compilePersonalStoryboard(recovered, { ...draft, selfCheck: check });
    expect(book.claimBasis).toEqual({ version: CLAIM_BASIS_CONTRACT_VERSION, hiddenOverridesDropped: [],
      noopOverridesDropped: [{ pageNumber: 6, kind: 'relation', entityId: 'ribbon' }] });
    expect(book.moments!.frames[6].depicted!.relations.map(r => r.entityId)).toEqual(['child', 'companion']);
    expect(storyboardReviewRefs(book)).not.toContain('p6:relation:ribbon');
    expect(book.selfCheck!.frames[6].claims.some(c => c.ref === 'p6:relation:ribbon')).toBe(false);
    // The drawn picture is the same as without the restatement: same moments, sequence and plan; only the record differs.
    expect(book.moments).toEqual(base.moments);
    expect([book.sequence, book.plan]).toEqual([base.sequence, base.plan]);
    expect(base.claimBasis).toEqual({ version: CLAIM_BASIS_CONTRACT_VERSION, hiddenOverridesDropped: [], noopOverridesDropped: [] });
    // Replay determinism: the same saved answer re-derives the same storyboard.
    expect(compilePersonalStoryboard(recovered, { ...draft, selfCheck: check }).storyboardDigest).toBe(book.storyboardDigest);
  });

  it('drops only a true no-op: a changed relation stays; two overrides of one entity are left for the validator; the cover never matches', async () => {
    const f = await personalStoryboardFixture(), recovered = prep(f, true);
    const base = compilePersonalStoryboard(recovered, withCheck(basisDraft(f), recovered));
    const ribbon = base.sequence.pages[5].states.find(s => s.entityId === 'ribbon')!;
    // The actors' own overrides differ from their end-of-page values: kept and validated exactly as before.
    for (const id of ['child', 'companion'])
      expect(isNoopRelationOverride(base.sequence, 6, id, { relation: 'beside', targetId: 'hut' })).toBe(false);
    expect(base.moments!.frames[6].depicted!.relations).toHaveLength(2);
    // A restatement next to a second override of the same entity is not dropped: the duplicate stays the validator's refusal.
    const twice = basisDraft(f, d => d.moments.frames[6].depicted.relations.push(
      { entityId: 'ribbon', value: structuredClone(ribbon.value), evidence: DRAWN }, { entityId: 'ribbon', value: { relation: 'beside', targetId: 'hut' }, evidence: DRAWN }));
    expect(errorOf(() => compilePersonalStoryboard(recovered, withCheck(twice, recovered)))).toBe('storyboard_moments_duplicate_override');
    // The pure step: no ledger page for the cover; an unknown entity is not a no-op; policy values are exact.
    expect(isNoopRelationOverride(base.sequence, 0, 'ribbon', ribbon.value)).toBe(false);
    expect(isNoopRelationOverride(base.sequence, 6, 'nobody', ribbon.value)).toBe(false);
    expect(errorOf(() => dropHiddenOverrides(base.moments!, base.plan, base.sequence, 'yes' as never))).toBe('storyboard_claim_basis_noop_override_policy');
    const off = dropHiddenOverrides(base.moments!, base.plan, base.sequence);
    expect(off).not.toHaveProperty('noopDropped');
  });

  it('needs the claim basis; the option value is exact', async () => {
    const f = await personalStoryboardFixture();
    expect(errorOf(() => prep(f, true, true))).toBe('personal_storyboard_refusal_recovery_policy');
    expect(() => assertEngineContinuityOptions({ refusalRecovery: 'storyboard-refusal-recovery/v0' })).toThrow('personal_storyboard_engine_continuity_policy');
    expect(assertEngineContinuityOptions({ refusalRecovery: STORYBOARD_REFUSAL_RECOVERY_V1 })).toEqual({ refusalRecovery: STORYBOARD_REFUSAL_RECOVERY_V1 });
  });
});
