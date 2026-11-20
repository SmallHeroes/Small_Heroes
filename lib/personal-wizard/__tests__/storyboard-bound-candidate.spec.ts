/** storyboard-bound-candidate/v1 with the REAL compiler: a diagnosed repair's accepted draft becomes the candidate of the new bound stage. Synthetic only. */
import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../request-acceptance';
import { QUALITY_CATEGORIES } from '../../local-preview-quality';
import { previewSha, previewStoryEvidence } from '../../local-story-preview';
import { CHILD_ANCHOR_TECHNIQUE_MANIFEST, CHILD_ANCHOR_MANIFEST_SHA256, CHILD_ANCHOR_STYLE_VERSION, CHILD_ANCHOR_INSPECTION_VERSION,
  CHILD_ANCHOR_REQUIRED_VISIBLE, childAnchorRecipeSchema, childAnchorDescriptionRequest, childAnchorInspectionContext, childAnchorInspectionContextSha,
  childAnchorRecipeSha, childAnchorInspectedAdoptionRecord } from '../child-anchor-style';
import { deriveExistingChildAppearance, existingChildAppearanceData } from '../existing-child-appearance';
import { prepareCurrentPersonalStoryboard, compilePersonalStoryboard, storyboardReviewDisposition, personalStoryboardReviewInput } from '../storyboard';
import { STORYBOARD_MOMENTS_VERSION } from '../storyboard-moments';
import { storyboardBoundCandidate, STORYBOARD_BOUND_CANDIDATE_VERSION } from '../storyboard-bound-candidate';
import { fullSelfCheck } from './storyboard-self-check-fixture';
import { replanFixture } from './storyboard-replan-fixture';

const clothing = ['red shirt', 'blue shorts', 'teal shoes'];
const LATER = 'the ribbon stays with נועה';
type F = Awaited<ReturnType<typeof replanFixture>>;
function appearance(origin: { requestId: string; sourceDigest: string; storyboardDigest: string }) {
  const child = { age: 5, gender: 'girl' as const, design: 'An entirely fictional five-year-old girl with short curly dark hair, brown eyes and ordinary child proportions.',
    wardrobe: clothing.join('; ') };
  const request = childAnchorDescriptionRequest(child), context = childAnchorInspectionContext(child, request.prompt), contextSha = childAnchorInspectionContextSha(context);
  const candidateSha = previewSha('SYNTHETIC child bytes, not an image outcome');
  const recipe = childAnchorRecipeSchema.parse({ version: CHILD_ANCHOR_STYLE_VERSION, identitySource: 'description', manifestSha256: CHILD_ANCHOR_MANIFEST_SHA256,
    step: 'reference_child', referenceMode: 'style', references: CHILD_ANCHOR_TECHNIQUE_MANIFEST.map(e => ({ role: e.label, sha256: e.sha256 })),
    promptSha256: previewSha(request.prompt), requestedAge: 5 });
  const recipeSha = childAnchorRecipeSha(recipe);
  const style = { candidateSha, contextSha, recipeSha, assessable: true, style01Match: true, looksPhotoreal: false, looksPortrait: false, notes: 'Synthetic structural answer only' };
  const design = { candidateSha, contextSha, recipeSha, inspectionVersion: CHILD_ANCHOR_INSPECTION_VERSION,
    checks: QUALITY_CATEGORIES.map(category => ({ category, verdict: 'pass', observation: 'Synthetic structural answer only', correction: '' })),
    apparentAge: { requestedAge: 5, verdict: 'compatible', observation: 'Synthetic age answer', correction: '' },
    visibleEvidence: CHILD_ANCHOR_REQUIRED_VISIBLE.map(aspect => ({ aspect, verdict: 'matched', observation: 'Synthetic aspect' })), unobservedConditional: [] };
  const adoption = { name: 'child', context, candidate: { imageName: 'synthetic.png', imageSha: candidateSha }, anchor: childAnchorInspectedAdoptionRecord(context, recipe, style, design) };
  return deriveExistingChildAppearance({ ...origin, clothing }, { age: 5, gender: 'girl', design: child.design, acceptance: CHILD_ANCHOR_INSPECTION_VERSION }, adoption, candidateSha);
}
/** prepareCurrent...(request, writerResult, options, appearance=true, moments, ..., repair, ..., selfCheck, typed review impact, ..., existing appearance). */
const prepare = (f: F, existing?: ReturnType<typeof appearance>, repair?: unknown) => {
  const rest: unknown[] = Array(17).fill(undefined); rest[0] = true; rest[5] = repair; rest[8] = true; rest[9] = true; rest[16] = existing;
  return prepareCurrentPersonalStoryboard(...([f.request, f.writerResult, f.options, true, ...rest] as unknown as Parameters<typeof prepareCurrentPersonalStoryboard>));
};
const texts = (source: ReturnType<typeof prepare>) => previewStoryEvidence(source.story).texts;
/** The fixture draft with moments (page 6 carries one requirement) and a full self-check; for a diagnosed repair, one resolution per finding. */
function draftOf(f: F, source: ReturnType<typeof prepare>, change?: (d: any) => void, repair?: { diagnosis: unknown; parentDraft: unknown }) {
  const frames: any[] = Array.from({ length: 9 }, () => ({ requirements: [], depicted: null }));
  frames[6] = { requirements: [{ kind: 'show', subject: 'the red ribbon still in the child\'s hand', evidence: LATER }], depicted: null };
  const plain: any = { ...structuredClone(f.draft), moments: { version: STORYBOARD_MOMENTS_VERSION, frames } };
  plain.plan.actorAppearance.child.clothing = [...clothing];
  change?.(plain);
  return { ...plain, selfCheck: fullSelfCheck(plain, texts(source), repair) };
}
const reviewOf = (f: F, book: { sourceDigest: string; storyboardDigest: string }, held = false) => {
  const r: any = { ...structuredClone(f.f.review), sourceDigest: book.sourceDigest, storyboardDigest: book.storyboardDigest };
  for (const c of [...r.bookChecks, ...r.frames.flatMap((x: any) => x.checks)]) c.issues = [];
  if (held) Object.assign(r.frames[6].checks[0], { verdict: 'contradiction', observation: 'the ribbon state is not carried',
    issues: [{ impact: 'continuity', ref: 'p6:requirement:0', note: 'the ribbon state is not carried', whyNotMaterial: '' }] });
  return r;
};
/** The visual world of a compiled board: every field except provenance and the self-check resolutions. */
const world = (b: any) => { const { sourceDigest: _s, storyboardDigest: _d, repair: _r, existingChildAppearance: _c, ...rest } = b;
  return { ...rest, selfCheck: { ...rest.selfCheck, resolutions: [] } }; };

/** Initial held, first repair held, second repair diagnosed and supported: the engine's ordinary two-hold recovery. */
async function diagnosedChain() {
  const f = await replanFixture();
  const s0 = prepare(f), d0 = draftOf(f, s0), b0 = compilePersonalStoryboard(s0, d0), r0 = reviewOf(f, b0, true);
  const repair1 = { parentStoryboardDigest: b0.storyboardDigest, draft: d0, review: r0 };
  const s1 = prepare(f, undefined, repair1), d1 = draftOf(f, s1, d => { d.plan.pages[6].composition += ' The ribbon held up in the light.'; });
  const b1 = compilePersonalStoryboard(s1, d1), r1 = reviewOf(f, b1, true);
  const repair2 = { parentStoryboardDigest: b1.storyboardDigest, draft: d1, review: r1, parentRepair: repair1 };
  const s2 = prepare(f, undefined, repair2), diagnosis = (s2.planningInput as any).priorReviewedStoryboard.diagnosis;
  const d2 = draftOf(f, s2, d => { d.plan.pages[6].composition += ' The ribbon held up in the light, close to the child.'; }, { diagnosis, parentDraft: d1 });
  const accepted = compilePersonalStoryboard(s2, d2);
  return { f, s0, d0, b0, r0, s1, d1, b1, r1, s2, d2, diagnosis, accepted };
}

describe('storyboard-bound-candidate/v1 (a diagnosed repair binds to the admitted child as a new plan)', { timeout: 180_000 }, () => {
  it('the diagnosed accepted draft cannot be the bound board; its candidate is, with the same visual world, the child pinned and a new review input', async () => {
    const c = await diagnosedChain();
    expect([c.diagnosis.consecutiveFailures, c.diagnosis.allowance.nextAttempt]).toEqual([2, 3]);
    expect(storyboardReviewDisposition(c.b0, c.r0).disposition).toMatch(/^held_/);
    expect(storyboardReviewDisposition(c.b1, c.r1).disposition).toMatch(/^held_/);
    expect(c.accepted.selfCheck!.resolutions.length).toBe(c.diagnosis.findings.length);
    const existing = appearance({ requestId: c.accepted.requestId, sourceDigest: c.accepted.sourceDigest, storyboardDigest: c.accepted.storyboardDigest });
    const boundSource = prepare(c.f, existing);
    // The defect: the accepted raw draft carries its own diagnosis's answers into a stage with no diagnosis.
    expect(() => compilePersonalStoryboard(boundSource, structuredClone(c.d2))).toThrow('storyboard_self_check_resolutions_without_diagnosis');
    const before = canonicalJson(c.d2), derived = storyboardBoundCandidate(c.d2)!;
    expect(STORYBOARD_BOUND_CANDIDATE_VERSION).toBe('storyboard-bound-candidate/v1');
    // Only the resolutions are set aside: the raw draft is unchanged and every other byte of the candidate is the raw draft's.
    expect(canonicalJson(c.d2)).toBe(before);
    expect(canonicalJson(derived.resolutions)).toBe(canonicalJson(c.d2.selfCheck.resolutions));
    expect(canonicalJson(derived.candidate)).toBe(canonicalJson({ ...c.d2, selfCheck: { ...c.d2.selfCheck, resolutions: [] } }));
    const bound = compilePersonalStoryboard(boundSource, derived.candidate);
    expect(canonicalJson(world(bound))).toBe(canonicalJson(world(c.accepted)));
    expect(canonicalJson(bound.selfCheck!.frames)).toBe(canonicalJson(c.accepted.selfCheck!.frames));
    expect(canonicalJson(bound.existingChildAppearance)).toBe(canonicalJson(existingChildAppearanceData(existing)));
    expect([bound.storyboardDigest === c.accepted.storyboardDigest, 'repair' in bound]).toEqual([false, false]);
    // The bound review judges the exact new board: its digest, the admitted child, and no prior diagnosis answers.
    const input = personalStoryboardReviewInput(bound) as any;
    expect([input.storyboardDigest, input.selfCheck.resolutions, input.existingChildAppearance]).toEqual([bound.storyboardDigest, [], bound.existingChildAppearance]);
    // Save/reload: the candidate through JSON compiles to the same bound board.
    expect(compilePersonalStoryboard(prepare(c.f, existing), JSON.parse(JSON.stringify(derived.candidate))).storyboardDigest).toBe(bound.storyboardDigest);
  });

  it('a draft without resolutions is its own candidate, and unbound or fabricated history still stops in the compiler', async () => {
    const c = await diagnosedChain();
    // A first plan and an undiagnosed first repair carry no resolutions: no candidate is derived (the same draft and bytes bind).
    expect([storyboardBoundCandidate(c.d0), storyboardBoundCandidate(c.d1), storyboardBoundCandidate({}), storyboardBoundCandidate(null)])
      .toEqual([undefined, undefined, undefined, undefined]);
    // The resolutions without the repair chain that diagnosed them: the plain source and the undiagnosed first repair both refuse.
    expect(() => compilePersonalStoryboard(c.s0, structuredClone(c.d2))).toThrow('storyboard_self_check_resolutions_without_diagnosis');
    expect(() => compilePersonalStoryboard(c.s1, structuredClone(c.d2))).toThrow('storyboard_self_check_resolutions_without_diagnosis');
    // The candidate is not an accepted diagnosed plan: under the diagnosis it lacks the required answers.
    expect(() => compilePersonalStoryboard(c.s2, storyboardBoundCandidate(c.d2)!.candidate)).toThrow('storyboard_self_check_resolution_coverage');
  });
});
