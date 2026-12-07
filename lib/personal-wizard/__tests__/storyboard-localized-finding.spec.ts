/**
 * storyboard-localized-finding/v1 (owner rule 2026-12-07: "a small finding does not stop a whole book"). Synthetic only, provider-free.
 * C: EACH blocking finding whose material issues are all minor unsupported embellishments the reviewer positively justified, and whose refs all
 *    sit on one story frame, is a warning; a contradiction, a forced-material (timing / scene-relation) ref, a safety/story/identity impact, a
 *    finding spanning frames or any independent material finding still holds.
 * A: a bound repair of a frame-direction target may also restate the state of the props of that frame that the held finding names (binding
 *    only: whether direction and state now agree is meaning, left to the existing repair review).
 */
import { describe, expect, it } from 'vitest';
import { QUALITY_CATEGORIES } from '../../local-preview-quality';
import { previewSha, previewStoryEvidence } from '../../local-story-preview';
import { CHILD_ANCHOR_TECHNIQUE_MANIFEST, CHILD_ANCHOR_MANIFEST_SHA256, CHILD_ANCHOR_STYLE_VERSION, CHILD_ANCHOR_INSPECTION_VERSION,
  CHILD_ANCHOR_REQUIRED_VISIBLE, childAnchorRecipeSchema, childAnchorDescriptionRequest, childAnchorInspectionContext, childAnchorInspectionContextSha,
  childAnchorRecipeSha, childAnchorInspectedAdoptionRecord } from '../child-anchor-style';
import { deriveExistingChildAppearance } from '../existing-child-appearance';
import { preparePersonalStoryboard, prepareCurrentPersonalStoryboard, compilePersonalStoryboard, storyboardInstructions, storyboardReviewDisposition } from '../storyboard';
import { STORYBOARD_BOUND_REPAIR_VERSION, BOUND_REPAIR_FRAME_PROPS_RULE } from '../storyboard-repair';
import { boundRepairScope, boundRepairChangeScope, assertBoundRepairScope, namesObject, namedObjects } from '../storyboard-bound-repair-scope';
import { runSimpleStoryboardDiagnostic } from '../simple-storyboard-diagnostic';
import { storyboardImpactDisposition, localizedFindingPage, localizedMinorIssue, LOCALIZED_FINDING_REVIEW_ADDENDUM } from '../storyboard-review-impact';
import { severityMaterial } from '../storyboard-calibration';
import { claimBasisSectionsView } from '../storyboard-claim-basis';
import { STORYBOARD_LOCALIZED_FINDING_V1, engineContinuityOptionsSchema } from '../engine-continuity-contracts';
import { STORYBOARD_MOMENTS_VERSION } from '../storyboard-moments';
import { storyboardReviewInstructions } from '../simple-storyboard-diagnostic';
import { resolvePersonalWizardOptions } from '../options';
import { fullSelfCheck } from './storyboard-self-check-fixture';
import { replanFixture } from './storyboard-replan-fixture';
import { personalStoryboardFixture } from './personal-storyboard-fixture';

const L = STORYBOARD_LOCALIZED_FINDING_V1;
const WHY = 'the ribbon stays in her hand and the page action, order and timing are intact';
/** A calibrated issue: impact, ref, the reviewer's basis and its positive reason. */
const cal = (impact: string, ref: string, basis: string, whyNotMaterial = '', note = 'what the reviewer saw') => ({ impact, ref, note, whyNotMaterial, citation: '', basis }) as any;
const minor = (ref: string, impact = 'continuity') => cal(impact, ref, 'unsupported', WHY);
const never = () => false;

describe('localizedFindingPage and localizedMinorIssue: location is not severity', () => {
  it('a frame ref, its fields and its ordinal claims name that frame; book-wide refs, the cover, two frames and story/identity/safety never do', () => {
    const f = (refs: string[], impact = 'continuity') => [{ issues: refs.map(ref => ({ impact, ref })) }];
    expect(localizedFindingPage(f(['p7']))).toBe(7);
    expect(localizedFindingPage(f(['p7:composition', 'p7:change:hat:state#2']))).toBe(7);
    expect(localizedFindingPage(f(['p12:instant']))).toBe(12);
    for (const refs of [['p0'], ['p0:composition'], ['p3', 'p7'], ['p7', 'book'], ['entity:hat'], ['prop:hat'], ['location:hill'], ['cast:companion'], ['book'], ['p7x'], ['p123']])
      expect(localizedFindingPage(f(refs)), refs.join(',')).toBeNull();
    for (const impact of ['safety', 'story', 'identity']) expect(localizedFindingPage(f(['p7'], impact)), impact).toBeNull();
    expect(localizedFindingPage([])).toBeNull();
    expect(localizedFindingPage([{ issues: [] }])).toBeNull();
  });
  it('minor is the reviewer\'s own typed answer: unsupported, a positive reason, a tolerable impact, not forced', () => {
    expect(localizedMinorIssue(minor('p7:composition'), never)).toBe(true);
    for (const impact of ['continuity', 'evidence', 'detail']) expect(localizedMinorIssue(minor('p7', impact), never), impact).toBe(true);
    expect(localizedMinorIssue(cal('continuity', 'p7:composition', 'contradiction', WHY), never)).toBe(false);
    expect(localizedMinorIssue(cal('continuity', 'p7:composition', 'unsupported'), never)).toBe(false);
    expect(localizedMinorIssue(cal('continuity', 'p7:composition', 'unsupported', '   '), never)).toBe(false);
    for (const impact of ['safety', 'story', 'identity']) expect(localizedMinorIssue(minor('p7', impact), never), impact).toBe(false);
    expect(localizedMinorIssue(minor('p7:concurrent:relation:hat'), i => i.ref.includes(':concurrent:'))).toBe(false);
    const { basis: _b, ...untyped } = minor('p7');
    expect(localizedMinorIssue(untyped as never, never)).toBe(false);
  });
});

describe('storyboardImpactDisposition under storyboard-localized-finding/v1 (Codex controls included)', () => {
  const refs = ['book', 'cast:child', 'cast:companion', 'entity:hat', 'p3', 'p3:composition', 'p7', 'p7:composition', 'p7:transition:hat', 'p7:concurrent:relation:hat',
    'p8', 'p8:composition'];
  const severity = (i: any, cited: boolean) => i.ref.includes(':concurrent:') || severityMaterial(i, cited);
  const rule = { policy: L, forced: (i: { ref: string }) => i.ref.includes(':concurrent:') };
  const check = (verdict: 'contradiction' | 'uncertain', issues: unknown[]) => ({ category: 'continuity', verdict, observation: 'synthetic', issues: issues as any });
  const page = (n: number, issues: unknown[], verdict: 'contradiction' | 'uncertain' = 'uncertain') => ({ scope: 'page' as const, pageNumber: n, check: check(verdict, issues) });
  const decide = (checks: ReturnType<typeof page>[], on = true) => storyboardImpactDisposition(checks, refs, undefined, severity, on ? rule : undefined);
  it('positive: one minor finding is a tolerated warning; independent minor findings on separate frames do not add up to a hold', () => {
    const one = decide([page(7, [minor('p7:composition')])]);
    expect([one.disposition, one.blocking.length]).toEqual(['review_supported_with_notes', 0]);
    expect(one.notes).toHaveLength(1);
    expect((one.notes[0] as { tolerated?: string }).tolerated).toBe(L);
    expect(one.notes[0].issues[0]).toMatchObject({ basis: 'unsupported', whyNotMaterial: WHY });
    const two = decide([page(7, [minor('p7:composition')]), page(8, [minor('p8:composition', 'detail')])]);
    expect([two.disposition, two.blocking.length, two.notes.length]).toEqual(['review_supported_with_notes', 0, 2]);
    // A book-scope check confined to frame 7 is tolerated the same way; a justified inference beside the minor issue stays a note.
    expect(decide([{ scope: 'book', check: check('uncertain', [minor('p7:composition'), cal('continuity', 'p7', 'inference', WHY)]) } as never]).disposition)
      .toBe('review_supported_with_notes');
    // Policy off: the same review holds exactly as before.
    expect(decide([page(7, [minor('p7:composition')])], false).disposition).toBe('held_uncertain');
    expect(storyboardImpactDisposition([page(7, [minor('p7:composition')])], refs, undefined, severity))
      .toEqual(storyboardImpactDisposition([page(7, [minor('p7:composition')])], refs, undefined, severity, undefined));
  });
  it('control 1: an explicit contradiction about one object on one frame holds (with or without a reason)', () => {
    for (const why of ['', WHY]) expect(decide([page(7, [cal('continuity', 'p7:composition', 'contradiction', why, 'borrowed_hat is already released but falls on page 8')], 'contradiction')]).disposition)
      .toBe('held_contradiction');
  });
  it('control 2: a forced-material (explicit timing) ref holds even when unsupported/inference with a reason', () => {
    for (const basis of ['unsupported', 'inference']) expect(decide([page(7, [cal('continuity', 'p7:concurrent:relation:hat', basis, WHY)])]).disposition, basis).toBe('held_uncertain');
  });
  it('still holds: no reason, story/identity/safety, one finding spanning frames, any independent material finding, a non-binding review', () => {
    expect(decide([page(7, [cal('continuity', 'p7:composition', 'unsupported')])]).disposition).toBe('held_uncertain');
    for (const impact of ['story', 'identity', 'safety']) expect(decide([page(7, [minor('p7', impact)])]).disposition, impact).toBe('held_uncertain');
    expect(decide([page(7, [minor('p7:composition'), minor('p8:composition')])]).disposition).toBe('held_uncertain');
    // An independent material finding keeps the hold; only it remains blocking (the minor one is a warning, never a repair target).
    const mixed = decide([page(7, [minor('p7:composition')]), page(3, [cal('continuity', 'p3:composition', 'contradiction')], 'contradiction')]);
    expect(mixed.disposition).toBe('held_contradiction');
    expect(mixed.blocking.map(f => f.pageNumber)).toEqual([3]);
    expect(mixed.notes.map(f => f.pageNumber)).toEqual([7]);
    // Unbound ref / no issues / issues on a supported check: the review does not bind, nothing is tolerated.
    expect(decide([page(7, [minor('p7:composition')]), page(8, [minor('p8:unknown')])]).disposition).toBe('held_uncertain');
    expect(decide([page(7, [minor('p7:composition')]), page(8, [])]).blocking).toHaveLength(2);
    expect(() => storyboardImpactDisposition([], refs, undefined, severity, { policy: 'storyboard-localized-finding/v0' as never, forced: never }))
      .toThrow('personal_storyboard_localized_finding_policy');
  });
});

describe('the review instruction and the source policy', { timeout: 120_000 }, () => {
  const options = resolvePersonalWizardOptions();
  /** As the calibration spec: moments and drawn instant; self-check, typed review, claim basis and calibration; `localized` the engine policy. */
  const prep = (f: Awaited<ReturnType<typeof personalStoryboardFixture>>, localized?: true, uncalibrated?: true) =>
    preparePersonalStoryboard(f.request, f.result, options, undefined, true, undefined, undefined, undefined, undefined, undefined, true, undefined, true, true,
      uncalibrated ? undefined : true, uncalibrated ? undefined : true, undefined, undefined, undefined, localized ? { localizedFinding: L } : undefined);
  it('the reviewer is told when it may mark an unsupported embellishment minor, only under the policy; it needs the calibrated typed review', async () => {
    const f = await personalStoryboardFixture(), on = prep(f, true), off = prep(f);
    expect(on.sourceDigest).not.toBe(off.sourceDigest);
    const contracts = { momentContract: true, drawnInstantContract: true, selfCheckContract: true, reviewImpactPolicy: true, claimBasisContract: true, calibrationContract: true } as const;
    expect(storyboardReviewInstructions({ ...contracts, engineContinuity: { localizedFinding: L } })).toBe(storyboardReviewInstructions(contracts) + '\n' + LOCALIZED_FINDING_REVIEW_ADDENDUM);
    expect(LOCALIZED_FINDING_REVIEW_ADDENDUM).toMatch(/contradiction \(basis contradiction\), never minor/);
    expect(() => storyboardReviewInstructions({ ...contracts, calibrationContract: undefined, engineContinuity: { localizedFinding: L } }))
      .toThrow('simple_storyboard_diagnostic_localized_finding_policy');
    expect(() => prep(f, true, true)).toThrow('personal_storyboard_localized_finding_policy');
    expect(engineContinuityOptionsSchema.safeParse({ localizedFinding: L }).success).toBe(true);
    expect(engineContinuityOptionsSchema.safeParse({ localizedFinding: 'storyboard-localized-finding/v0' }).success).toBe(false);
  });
});

// ---- A: the bound repair's same-frame named-prop binding (structure only). ----
const clothing = ['red shirt', 'blue shorts', 'teal shoes'];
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
type F = Awaited<ReturnType<typeof replanFixture>>;
const prepareBound = (f: F, existing?: ReturnType<typeof appearance>, repair?: unknown) => {
  const rest: unknown[] = Array(17).fill(undefined); rest[0] = true; rest[5] = repair; rest[8] = true; rest[9] = true; rest[16] = existing;
  return prepareCurrentPersonalStoryboard(...([f.request, f.writerResult, f.options, true, ...rest] as unknown as Parameters<typeof prepareCurrentPersonalStoryboard>));
};
const texts = (source: ReturnType<typeof prepareBound>) => previewStoryEvidence(source.story).texts;
function draftOf(f: F, source: ReturnType<typeof prepareBound>, change?: (d: any) => void) {
  const frames: any[] = Array.from({ length: 9 }, () => ({ requirements: [], depicted: null }));
  const plain: any = { ...structuredClone(f.draft), moments: { version: STORYBOARD_MOMENTS_VERSION, frames } };
  plain.plan.actorAppearance.child.clothing = [...clothing];
  change?.(plain);
  return { ...plain, selfCheck: fullSelfCheck(plain, texts(source)) };
}
/** A frame of the fixture whose plan page carries the ribbon, plus a second prop (`coat`) added to that frame and the next. */
const withCoat = (d: any, n: number) => { for (const k of [n, n + 1]) d.plan.pages[k].props = [...(d.plan.pages[k].props ?? []), { id: 'coat', state: 'worn by the child' }]; };
const ribbonFrame = (d: any) => d.plan.pages.findIndex((p: any, n: number) => n >= 1 && n + 1 < d.plan.pages.length && p.props?.some((x: any) => x.id === 'ribbon'));

describe('A: the bound repair may restate only the named prop of the same frame', { timeout: 180_000 }, () => {
  it('namesObject reads ids as words; the scope unlocks only the named prop\'s state on that frame, and nothing without the option', async () => {
    expect([namesObject('borrowed_hat is released', 'borrowed_hat'), namesObject('the borrowed hat floats', 'borrowed_hat'), namesObject('the hats fly', 'borrowed_hat'),
      namesObject('a hatchet', 'borrowed_hat'), namesObject('the coat', 'borrowed_hat')]).toEqual([true, true, true, false, false]);
    const f = await replanFixture(), source = prepareBound(f), parent = draftOf(f, source), n = ribbonFrame(parent);
    expect(n).toBeGreaterThanOrEqual(1);
    withCoat(parent, n);
    const finding = (note: string, refs = [`p${n}:composition`]) => [{ observation: 'synthetic', issues: refs.map(ref => ({ ref, note })) }];
    const may = (note: string, options?: { frameProps: true }, refs?: string[]) => boundRepairChangeScope(boundRepairScope(finding(note, refs), parent, options)).flatMap(t => t.may);
    const base = [`plan.pages[${n}].composition`, `plan.pages[${n}].shot`, `plan.pages[${n}].angle`];
    expect(may('the ribbon is released a page early')).toEqual(base);
    expect(may('the ribbon is released a page early', { frameProps: true })).toEqual([...base, `plan.pages[${n}].props[id=ribbon].{state}`]);
    expect(may('the framing is too wide', { frameProps: true })).toEqual(base);
    expect(may('the ribbon and the coat disagree', { frameProps: true })).toEqual([...base, `plan.pages[${n}].props[id=coat].{state}`, `plan.pages[${n}].props[id=ribbon].{state}`]);
    // A non-direction target gains nothing.
    expect(may('the ribbon', { frameProps: true }, ['location:garden'])).toEqual(may('the ribbon', undefined, ['location:garden']));
    expect(() => boundRepairScope(finding('x'), parent, { frameProps: false } as never)).toThrow('personal_storyboard_repair_scope_options');
  });
  it('the gate: a coherent same-prop correction and an already-correct state kept are admitted; another prop, frame, entry or id is refused', async () => {
    const f = await replanFixture(), source = prepareBound(f), parent: any = draftOf(f, source), n = ribbonFrame(parent);
    withCoat(parent, n);
    const scope = (frameProps?: true) => boundRepairScope([{ issues: [{ ref: `p${n}:composition`, note: 'the ribbon leaves her hand a page early' }] }], parent, frameProps ? { frameProps } : undefined);
    const edit = (change: (d: any) => void) => { const d = structuredClone(parent); d.plan.pages[n].composition = 'The ribbon stays high in her hand, held by the wind.'; change(d); return d; };
    const ribbon = (d: any, k = n) => d.plan.pages[k].props.find((p: any) => p.id === 'ribbon');
    // Omer shape: direction and the named prop's state corrected together.
    const coherent = edit(d => { ribbon(d).state = 'held high in her hand, lifted by the wind'; });
    expect(() => assertBoundRepairScope(scope(true), parent, coherent)).not.toThrow();
    expect(() => assertBoundRepairScope(scope(), parent, coherent)).toThrow('personal_storyboard_bound_repair_scope');
    // Codex control: only the wrong direction is fixed, the already-correct state is kept byte-identical: admitted (no meaningless rewrite).
    expect(() => assertBoundRepairScope(scope(true), parent, edit(() => {}))).not.toThrow();
    // A byte-identical or reworded state proves nothing either way: the gate does not judge meaning (the existing repair review does).
    expect(() => assertBoundRepairScope(scope(true), parent, edit(d => { ribbon(d).state = ribbon(d).state + ' (restated)'; }))).not.toThrow();
    const cases: [string, (d: any) => void][] = [
      ['an unrelated prop on the same frame (coat)', d => { d.plan.pages[n].props.find((p: any) => p.id === 'coat').state = 'dropped on the grass'; }],
      ['the coat dropped from the frame', d => { d.plan.pages[n].props = d.plan.pages[n].props.filter((p: any) => p.id !== 'coat'); }],
      ['the named prop on the next frame', d => { ribbon(d, n + 1) ? ribbon(d, n + 1).state = 'falling' : d.plan.pages[n + 1].props[0].state = 'falling'; }],
      ['a new prop on the frame', d => { d.plan.pages[n].props.push({ id: 'ribbon', state: 'a second ribbon' }); }],
      ['the named prop removed', d => { d.plan.pages[n].props = d.plan.pages[n].props.filter((p: any) => p.id !== 'ribbon'); }],
      ['the named prop\'s id changed', d => { ribbon(d).id = 'hat'; }],
    ];
    for (const [name, change] of cases) expect(() => assertBoundRepairScope(scope(true), parent, edit(change)), name).toThrow('personal_storyboard_bound_repair_scope');
    // The state alone is not the target: the direction must really change.
    const onlyState = structuredClone(parent); ribbon(onlyState).state = 'held high';
    expect(() => assertBoundRepairScope(scope(true), parent, onlyState)).toThrow('personal_storyboard_bound_repair_target_unchanged');
  });
  it('Codex OMER-A1: only a whole-object mention binds; a substring, a shared descriptor or a shared head never does', async () => {
    // Genuine mentions: the full id as a phrase (plural allowed), or a distinctive head word.
    expect(namedObjects('The cap blew off her head.', ['cap'])).toEqual(['cap']);
    expect(namedObjects('both caps are loose', ['cap'])).toEqual(['cap']);
    expect(namedObjects('the red_ribbon is loose; the red ribbon again', ['red_ribbon'])).toEqual(['red_ribbon']);
    // Incidental substrings are not mentions.
    expect(namedObjects('The landscape should capture the far hill.', ['cap'])).toEqual([]);
    expect(namedObjects('that view is too wide', ['hat'])).toEqual([]);
    expect(namedObjects('a hatchet and a recap', ['hat', 'cap'])).toEqual([]);
    // Two on-frame props sharing a descriptor: the descriptor names neither; each distinctive head or full phrase names only its own.
    const shared = ['red_ribbon', 'red_balloon'];
    expect(namedObjects('the red sky is too dark', shared)).toEqual([]);
    expect(namedObjects('the red one is loose', shared)).toEqual([]);
    expect(namedObjects('the ribbon is loose', shared)).toEqual(['red_ribbon']);
    expect(namedObjects('the red balloon is loose', shared)).toEqual(['red_balloon']);
    // Two props sharing a head: the head alone names neither; the full phrase names its own.
    expect(namedObjects('the kite is too high', ['red_kite', 'blue_kite'])).toEqual([]);
    expect(namedObjects('the blue kite is too high', ['red_kite', 'blue_kite'])).toEqual(['blue_kite']);
    // The longest phrase wins ("hat box" is hat_box, not hat); a known object elsewhere in the book also competes for a head word.
    expect(namedObjects('the hat box is open', ['hat', 'hat_box'])).toEqual(['hat_box']);
    expect(namedObjects('the hat is open', ['hat', 'hat_box'])).toEqual(['hat']);
    expect(namedObjects('the ribbon is loose', ['red_ribbon'], ['red_ribbon', 'ribbon_spool'])).toEqual([]);
    // Codex's exact repro through the real scope: a prop identified as cap is NOT unlocked by "capture the hill", and its edit is refused.
    const f = await replanFixture(), source = prepareBound(f), parent: any = draftOf(f, source), n = ribbonFrame(parent);
    parent.plan.pages[n].props = [...parent.plan.pages[n].props, { id: 'cap', state: 'held by child' }];
    const held = [{ reason: 'blocking_impact', observation: 'A wide landscape view that should capture the hill.',
      issues: [{ ref: `p${n}:composition`, note: 'The landscape should capture the far hill.' }] }];
    const scope = boundRepairScope(held, parent, { frameProps: true });
    expect(boundRepairChangeScope(scope).flatMap(t => t.may).some(p => p.includes('props'))).toBe(false);
    const edit = structuredClone(parent); edit.plan.pages[n].composition = 'Revised angle';
    expect(() => assertBoundRepairScope(scope, parent, edit)).not.toThrow();
    edit.plan.pages[n].props.find((p: any) => p.id === 'cap').state = 'dropped by the path';
    expect(() => assertBoundRepairScope(scope, parent, edit)).toThrow('personal_storyboard_bound_repair_scope');
    // The same frame with a genuine mention of the cap unlocks exactly its state.
    const named = boundRepairScope([{ ...held[0], issues: [{ ref: `p${n}:composition`, note: 'The cap is drawn on the grass while she still wears it.' }] }], parent, { frameProps: true });
    expect(boundRepairChangeScope(named).flatMap(t => t.may).filter(p => p.includes('props'))).toEqual([`plan.pages[${n}].props[id=cap].{state}`]);
  });
  it('the planner rule says to keep an already-agreeing state and is added only with the policy', () => {
    expect(BOUND_REPAIR_FRAME_PROPS_RULE).toMatch(/keep it as it is when it already agrees/);
    expect(BOUND_REPAIR_FRAME_PROPS_RULE).not.toMatch(/refused before review/);
  });
});

describe('end to end through the real compiler and review gate (calibrated, bound)', { timeout: 180_000 }, () => {
  const options = resolvePersonalWizardOptions();
  type PF = Awaited<ReturnType<typeof personalStoryboardFixture>>;
  const prep = (f: PF, localized?: true, repair?: unknown, existing?: unknown) => preparePersonalStoryboard(f.request, f.result, options, undefined, true, undefined, undefined,
    undefined, undefined, repair as never, true, undefined, true, true, true, true, undefined, undefined, undefined, localized ? { localizedFinding: L } : undefined, existing as never);
  const draft = (f: PF, change?: (d: any) => void) => {
    const frames: any[] = Array.from({ length: f.result.manuscript.pages.length + 1 }, () => ({ requirements: [], depicted: null, staging: [] }));
    const d: any = { ...structuredClone(f.draft), moments: { version: STORYBOARD_MOMENTS_VERSION, frames } };
    change?.(d); return d;
  };
  const withCheck = (d: any, source: ReturnType<typeof prep>) => ({ ...d, selfCheck: { ...fullSelfCheck(claimBasisSectionsView(d), previewStoryEvidence(source.story).texts), visualStates: [] } });
  const reviewOf = (f: PF, book: { sourceDigest: string; storyboardDigest: string }, change?: (r: any) => void) => {
    const r: any = { ...structuredClone(f.review), sourceDigest: book.sourceDigest, storyboardDigest: book.storyboardDigest };
    for (const c of [...r.bookChecks, ...r.frames.flatMap((x: any) => x.checks)]) c.issues = [];
    change?.(r); return r;
  };
  const set = (check: any, verdict: string, issues: unknown[]) => Object.assign(check, { verdict, observation: 'synthetic observation', issues });
  it('one minor finding admits the board with a tolerated note; the conflicting state and the policy-off order hold; replay is identical', async () => {
    const f = await personalStoryboardFixture();
    for (const localized of [true, undefined] as const) {
      const source = prep(f, localized), book = compilePersonalStoryboard(source, withCheck(draft(f), source));
      const decide = (change: (r: any) => void) => storyboardReviewDisposition(book, reviewOf(f, book, change));
      const minorReview = (r: any) => set(r.frames[3].checks[0], 'uncertain', [cal('continuity', 'p3:composition', 'unsupported', WHY, 'the ribbon sits a little higher than the text says')]);
      const minorOne = decide(minorReview);
      expect(minorOne.disposition).toBe(localized ? 'review_supported_with_notes' : 'held_uncertain');
      // Independent minor findings on two frames: warnings under the policy.
      const twoFrames = decide(r => { set(r.frames[3].checks[0], 'uncertain', [cal('continuity', 'p3:composition', 'unsupported', WHY)]);
        set(r.frames[5].checks[0], 'uncertain', [cal('detail', 'p5:composition', 'unsupported', WHY)]); });
      expect(twoFrames.disposition).toBe(localized ? 'review_supported_with_notes' : 'held_uncertain');
      // Control 1: an explicit state contradiction about the same object holds under either policy.
      expect(decide(r => set(r.frames[3].checks[0], 'contradiction', [cal('continuity', 'p3:composition', 'contradiction', '', 'the ribbon is stated released and held')])).disposition)
        .toBe('held_contradiction');
      // Story impact holds.
      expect(decide(r => set(r.frames[3].checks[0], 'uncertain', [cal('story', 'p3:composition', 'unsupported', WHY)])).disposition).toBe('held_uncertain');
      // Replay: a JSON round trip of the source and review gives the identical decision.
      const replayedSource = prep(f, localized), replayedBook = compilePersonalStoryboard(replayedSource, JSON.parse(JSON.stringify(withCheck(draft(f), replayedSource))));
      expect(replayedBook.storyboardDigest).toBe(book.storyboardDigest);
      const raw = JSON.parse(JSON.stringify(reviewOf(f, book, minorReview)));
      expect(storyboardReviewDisposition(replayedBook, raw)).toEqual(minorOne);
      if (localized) expect((minorOne.impact!.notes as any[]).filter(n => n.tolerated === L)).toHaveLength(1);
    }
  });
  it('the bound repair: a material hold naming the prop gives the planner that prop\'s state on that frame, the rule and a compile that admits it (policy only)', async () => {
    const r = await replanFixture();
    /** The current (actor-owned) source with moments, drawn instant, self-check, typed review, claim basis and calibration. */
    const current = (localized?: true, repair?: unknown, existing?: unknown) => {
      const rest: unknown[] = Array(17).fill(undefined); rest[0] = true; rest[5] = repair; rest[6] = true; rest[8] = true; rest[9] = true; rest[10] = true; rest[11] = true;
      rest[15] = localized ? { localizedFinding: L } : undefined; rest[16] = existing;
      return prepareCurrentPersonalStoryboard(...([r.request, r.writerResult, r.options, true, ...rest] as unknown as Parameters<typeof prepareCurrentPersonalStoryboard>));
    };
    const ownedDraft = (source: ReturnType<typeof current>, change?: (d: any) => void) => {
      const frames: any[] = Array.from({ length: r.draft.plan.pages.length }, () => ({ requirements: [], depicted: null, staging: [] }));
      const d: any = { ...structuredClone(r.draft), moments: { version: STORYBOARD_MOMENTS_VERSION, frames } };
      d.plan.actorAppearance.child.clothing = [...clothing]; change?.(d);
      return { ...d, selfCheck: { ...fullSelfCheck(claimBasisSectionsView(d), previewStoryEvidence(source.story).texts), visualStates: [] } };
    };
    for (const localized of [true, undefined] as const) {
      const plain = current(localized), accepted = compilePersonalStoryboard(plain, ownedDraft(plain));
      const existing = appearance({ requestId: accepted.requestId, sourceDigest: accepted.sourceDigest, storyboardDigest: accepted.storyboardDigest });
      const boundSource = current(localized, undefined, existing), parentDraft = ownedDraft(boundSource);
      const bound = compilePersonalStoryboard(boundSource, parentDraft);
      const n = parentDraft.plan.pages.findIndex((p: any, k: number) => k >= 1 && p.props?.some((x: any) => x.id === 'ribbon'));
      expect(n).toBeGreaterThanOrEqual(1);
      // A genuine material hold (a contradiction) whose note names the ribbon.
      const review = reviewOf(r.f, bound, v => set(v.frames[n].checks[0], 'contradiction', [cal('continuity', `p${n}:composition`, 'contradiction', '', 'the ribbon is drawn loose while the text keeps it in her hand')]));
      expect(storyboardReviewDisposition(bound, review).disposition).toBe('held_contradiction');
      const repair = { parentStoryboardDigest: bound.storyboardDigest, draft: structuredClone(parentDraft), review, binding: STORYBOARD_BOUND_REPAIR_VERSION };
      const source = current(localized, repair, existing);
      const may = (source.planningInput as any).priorReviewedStoryboard.changeScope.flatMap((t: any) => t.may);
      expect(may.includes(`plan.pages[${n}].props[id=ribbon].{state}`)).toBe(!!localized);
      expect(storyboardInstructions(source).includes(BOUND_REPAIR_FRAME_PROPS_RULE)).toBe(!!localized);
      const candidate = ownedDraft(source, d => { d.plan.pages[n].composition += ' The ribbon stays in her hand.';
        d.plan.pages[n].props.find((p: any) => p.id === 'ribbon').state = 'held in her hand'; });
      if (localized) expect(compilePersonalStoryboard(source, candidate).repair).toEqual({ version: 'storyboard-repair/v1', parentStoryboardDigest: bound.storyboardDigest });
      else expect(() => compilePersonalStoryboard(source, candidate)).toThrow('personal_storyboard_bound_repair_scope');
    }
  });
  it('pre-review limit (Codex): the scope admits a half-repair, which reaches the existing repair review and, held there, prepares no frame (stub ports)', async () => {
    const r = await replanFixture(), L1 = { localizedFinding: L };
    const STALE = 'Released and loose above the hill.';
    const current = (repair?: unknown, existing?: unknown) => {
      const rest: unknown[] = Array(17).fill(undefined); rest[0] = true; rest[5] = repair; rest[6] = true; rest[8] = true; rest[9] = true; rest[10] = true; rest[11] = true;
      rest[15] = L1; rest[16] = existing;
      return prepareCurrentPersonalStoryboard(...([r.request, r.writerResult, r.options, true, ...rest] as unknown as Parameters<typeof prepareCurrentPersonalStoryboard>));
    };
    const ownedDraft = (source: ReturnType<typeof current>, change?: (d: any) => void) => {
      const frames: any[] = Array.from({ length: r.draft.plan.pages.length }, () => ({ requirements: [], depicted: null, staging: [] }));
      const d: any = { ...structuredClone(r.draft), moments: { version: STORYBOARD_MOMENTS_VERSION, frames } };
      d.plan.actorAppearance.child.clothing = [...clothing]; change?.(d);
      return { ...d, selfCheck: { ...fullSelfCheck(claimBasisSectionsView(d), previewStoryEvidence(source.story).texts), visualStates: [] } };
    };
    const n = r.draft.plan.pages.findIndex((p: any, k: number) => k >= 1 && p.props?.some((x: any) => x.id === 'ribbon'));
    const ribbon = (d: any) => d.plan.pages[n].props.find((p: any) => p.id === 'ribbon');
    // The Omer shape: the held board says the ribbon is released while the text keeps it in her hand.
    const stale = (d: any) => { ribbon(d).state = STALE; };
    const plain = current(), accepted = compilePersonalStoryboard(plain, ownedDraft(plain, stale));
    const existing = appearance({ requestId: accepted.requestId, sourceDigest: accepted.sourceDigest, storyboardDigest: accepted.storyboardDigest });
    const boundSource = current(undefined, existing), parentDraft = ownedDraft(boundSource, stale), bound = compilePersonalStoryboard(boundSource, parentDraft);
    const heldReview = reviewOf(r.f, bound, v => set(v.frames[n].checks[0], 'contradiction', [cal('continuity', `p${n}:composition`, 'contradiction', '', 'the ribbon is drawn loose while the text keeps it in her hand')]));
    const repair = { parentStoryboardDigest: bound.storyboardDigest, draft: structuredClone(parentDraft), review: heldReview, binding: STORYBOARD_BOUND_REPAIR_VERSION };
    const source = current(repair, existing);
    const direction = (d: any) => { d.plan.pages[n].composition += ' The ribbon stays in her hand.'; };
    // The half-repair: the direction corrected, the named prop's state left contradicting it (also a paraphrase that keeps it released).
    const half = ownedDraft(source, d => { stale(d); direction(d); });
    const paraphrase = ownedDraft(source, d => { stale(d); direction(d); ribbon(d).state = 'Let go, loose in the air above the hill.'; });
    const coherent = ownedDraft(source, d => { stale(d); direction(d); ribbon(d).state = 'Held in her hand, lifted by the wind.'; });
    // Structure cannot tell them apart: a prop state is free text with no typed relation to compare, so all three compile (the documented limit).
    for (const c of [half, paraphrase, coherent]) expect(compilePersonalStoryboard(source, c).repair?.parentStoryboardDigest).toBe(bound.storyboardDigest);
    // Stub ports: the planner returns the candidate; the stub reviewer reads the candidate's own review input and holds a contradiction it shows.
    const run = async (candidate: unknown) => {
      const seen: { stage: string; input?: string }[] = [];
      const out = await runSimpleStoryboardDiagnostic({ request: r.request, writerResult: r.writerResult, options: r.options, signal: new AbortController().signal,
        actorOwnedAppearance: true, momentContract: true, drawnInstantContract: true, selfCheckContract: true, reviewImpactPolicy: true, claimBasisContract: true,
        calibrationContract: true, engineContinuity: L1, existingChildAppearance: existing, repair: repair as any,
        generate: async (call: any) => {
          seen.push({ stage: call.stage, ...(call.stage === 'review' ? { input: call.input } : {}) });
          if (call.stage === 'storyboard') return structuredClone(candidate);
          const ctx = call.context, released = /released|let go/i.test(JSON.stringify(JSON.parse(call.input)?.plan?.pages?.[n]?.props ?? []));
          return reviewOf(r.f, ctx, released ? v => set(v.frames[n].checks[0], 'contradiction',
            [cal('continuity', `p${n}:composition`, 'contradiction', '', 'the composition keeps the ribbon in her hand while its state says it is released')]) : undefined);
        } } as any);
      return { stages: seen.map(s => s.stage), reviewInput: seen.find(s => s.stage === 'review')?.input ?? '', status: out.status, frames: out.framePackets.length };
    };
    for (const candidate of [half, paraphrase]) {
      const got = await run(candidate);
      // It reaches the ONE existing repair review (no new step, no extra call), the reviewer sees the contradicting state, and no frame is prepared.
      expect(got.stages).toEqual(['storyboard', 'review']);
      expect(got.reviewInput).toContain(ribbon(candidate).state);
      expect({ status: got.status, frames: got.frames }).toEqual({ status: 'held_contradiction', frames: 0 });
    }
    const good = await run(coherent);
    expect(good.stages).toEqual(['storyboard', 'review']);
    expect(good.status).toBe('review_supported');
    expect(good.frames).toBeGreaterThan(0);
  });
});
