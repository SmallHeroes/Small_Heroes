import { beforeAll, describe, expect, it } from 'vitest';
import { planGPTImageRequest } from '@/lib/generate-image';
import { previewQualityContextSha } from '@/lib/local-preview-quality';
import { READER_PORTRAIT_FRAMING_VERSION } from '@/lib/storybook-scene-framing';
import { CINEMATIC_COVERAGE, CINEMATIC_REVIEW_DIRECTION, measureStoryboardCameraCoverage } from '../cinematic-coverage';
import { frameContinuityDraw } from '../frame-continuity-draw';
import { pageReviewRules } from '../page-review-rules';
import { auditionPageChecks } from '../simple-book-reviewed-audition';
import { compilePersonalStoryboard, currentPersonalStoryboardFrame, preparePersonalStoryboard, storyboardDraftSchema, storyboardInstructions } from '../storyboard';
import { personalStoryboardFixture } from './personal-storyboard-fixture';

const distantDesign = 'a copper-roof windmill next to the hut';
const referenceImages = ['child', 'friend', 'props', 'places'].map(role => 'data:image/png;base64,' + Buffer.from(role).toString('base64'));

describe('cinematic coverage in the storyboard-to-draw path', () => {
  let fixture: Awaited<ReturnType<typeof personalStoryboardFixture>>;

  beforeAll(async () => {
    fixture = await personalStoryboardFixture();
  });

  function run(enabled: boolean) {
    const draft = structuredClone(fixture.draft);
    draft.plan.locations[0].design += '. Behind the hut stands ' + distantDesign;
    draft.plan.continuity.entities.push({ id: 'windmill', kind: 'landmark', invariants: [{ attribute: 'material', value: 'copper' }] });
    draft.plan.continuity.pages[1].visibleEntityIds.push('windmill');
    draft.sequence.initialStates.push({ entityId: 'windmill', value: { relation: 'at', targetId: 'garden' } });
    draft.plan.pages[1].composition = 'View from the room toward the open window, with a distant windmill beyond the sill.';
    draft.plan.pages[2].composition = "Look back from the window toward the child's reaction, with the hut's inner wall behind her.";
    draft.plan.pages[2].scene = 'Amber light on the rough wooden wall and a dusty strip of the stone lane through the side window.';
    draft.plan.continuity.pages[2].visibleLocationIds.push('lane');
    const { options } = fixture.current;
    const source = preparePersonalStoryboard(fixture.request, fixture.result, options,
      undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined,
      enabled ? { cinematicCoverage: CINEMATIC_COVERAGE } : undefined);
    const book = compilePersonalStoryboard(source, draft);
    const review = { ...fixture.review, sourceDigest: book.sourceDigest, storyboardDigest: book.storyboardDigest };
    const current = { ...fixture.current, readerFraming: READER_PORTRAIT_FRAMING_VERSION };
    return { source, book, frame: (page: number) => currentPersonalStoryboardFrame(book, review, page, current) };
  }

  it('selects the manuscript moment before the camera and allows repeating a view to preserve it', () => {
    const instructions = storyboardInstructions(run(true).source);
    const moment = instructions.indexOf('First choose each story page’s depicted instant from its manuscript text');
    expect(moment).toBeGreaterThanOrEqual(0);
    expect(instructions.indexOf('Then choose camera coverage')).toBeGreaterThan(moment);
    expect(instructions).toContain('the central action, climax or punchline the page needs the reader to see');
    expect(instructions).toContain('Keep the selected sentence, action and timing fixed');
    expect(instructions).toContain('Reuse a suitable view when a different view would change or obscure the selected moment');
  });

  it('limits the pixel reviewer’s camera detail rule to the same readable action and instant', () => {
    const [instructions] = pageReviewRules({ cinematicCoveragePolicy: CINEMATIC_COVERAGE });
    expect(instructions).toContain('Treat camera and backdrop variation as detail only when the selected story moment and its required action remain intact and readable');
    expect(instructions).toContain('Judge a missing, obscured or substituted story action under the existing story-moment checks');
  });

  it('plans changing coverage in one scene and sends the second view, without reprinting the full set design', () => {
    const on = run(true), off = run(false), first = on.frame(1), second = on.frame(2);
    expect(storyboardInstructions(on.source)).toContain('successive pages in one location');
    expect(storyboardInstructions(off.source)).not.toContain('successive pages in one location');
    expect(storyboardDraftSchema(on.source)).toBe(storyboardDraftSchema(off.source));
    expect(on.source.sourceDigest).not.toBe(off.source.sourceDigest);
    expect(on.book.plan).toEqual(off.book.plan);
    expect(on.book.sequence).toEqual(off.book.sequence);
    expect(first.context.visual.page.locationId).toBe(second.context.visual.page.locationId);
    expect(first.context.sequence?.sceneId).toBe(second.context.sequence?.sceneId);
    expect(first.render.prompt).toContain('Landmark instances in frame: hut, windmill.');
    expect(second.render.prompt).toContain('Landmark instances in frame: hut.');
    expect(second.render.prompt).toContain("Look back from the window toward the child's reaction");
    expect(second.render.prompt).toContain('Visible setting: Amber light on the rough wooden wall and a dusty strip of the stone lane');
    expect(second.render.prompt).toContain('Location views in frame: garden, lane.');
    expect(second.render.prompt).not.toContain('stone lane beside the garden');
    expect(second.qa.context.visual.locations).toContainEqual({ id: 'lane', design: 'stone lane beside the garden' });
    expect(second.render.prompt).toContain('1024x1536');
    expect(second.render.prompt).not.toContain(distantDesign);
    expect(second.render.prompt).not.toContain('Pull the CAMERA BACK');
    expect(off.frame(2).render.prompt).toContain(distantDesign);
    expect(off.frame(2).render.prompt).toContain('Pull the CAMERA BACK');
    expect(off.frame(2).context).not.toHaveProperty('cinematicCoverage');
    expect(second.qa.context).toBe(second.context);
    expect(second.qa.contextSha).toBe(second.render.contextSha);
    const request = planGPTImageRequest({ finalPrompt: second.render.prompt, size: '1024x1536', referenceMode: 'book_identity', referenceImages },
      { defaultQuality: 'low', defaultModel: 'gpt-image-2', maxReferences: 4 });
    expect(request.finalPrompt).toContain('Image 4: canonical locations');
    expect(request.finalPrompt).toContain('CURRENT CAMERA AND COVERAGE');
    expect(request.finalPrompt).not.toContain(distantDesign);
  });

  it('counts planned views and wide streaks per visit, ignoring the cover and landmark list order', () => {
    const { plan, sequence } = run(true).book;
    const sample = { plan: structuredClone(plan), sequence: structuredClone(sequence) };
    for (const n of [0, 1, 2, 3]) {
      sample.plan.pages[n].shot = 'wide';
      sample.plan.pages[n].angle = 'eye_level';
      sample.plan.continuity!.pages[n].visibleEntityIds = n === 2 ? ['windmill', 'ribbon', 'hut'] : ['hut', 'windmill'];
    }
    // A different visit to the same geographical location must start its own count.
    const original = structuredClone(sample);
    const report = measureStoryboardCameraCoverage(sample);
    expect(report).toMatchObject({ scope: 'planned_shots_only', coverShot: 'wide', bodyFrames: 8, wideBodyFrames: 5, longestIdenticalWideRun: 2 });
    expect(report.scenes.slice(0, 2)).toEqual([
      expect.objectContaining({ sceneId: 'hut_first', locationId: 'garden', firstPage: 1, lastPage: 2, frames: 2,
        distinctViews: 1, wideFrames: 2, longestWideRun: 2, longestIdenticalWideRun: 2 }),
      expect.objectContaining({ sceneId: 'garden_first', locationId: 'garden', firstPage: 3, lastPage: 3, frames: 1, distinctViews: 1 }),
    ]);
    expect(sample).toEqual(original);
    sample.plan.continuity!.pages[2].visibleEntityIds = ['hut'];
    expect(measureStoryboardCameraCoverage(sample).scenes[0]).toMatchObject({
      distinctViews: 2, longestWideRun: 2, longestIdenticalWideRun: 1,
    });
  });

  it('keeps physical continuity and checks while removing the competing prior image from a changed view', () => {
    for (const enabled of [true, false]) {
      const edition = run(enabled);
      const earlier = { packet: edition.frame(1).context }, current = { packet: edition.frame(2).context };
      const prior = { pageNumber: 1, status: 'qa_supported', image: { imageName: 'earlier.png', imageSha: 'e'.repeat(64) },
        context: earlier, contextSha: previewQualityContextSha(earlier) };
      const bound = frameContinuityDraw(current, [prior]);
      expect(bound.context.frameContinuity.landmarks).toEqual([expect.objectContaining({ instanceId: 'hut' })]);
      expect(bound.reference).toEqual(enabled ? null : prior.image);
      expect(bound.contextSha).toBe(previewQualityContextSha(bound.context));
      const checks = auditionPageChecks(edition.book, 2, edition.frame(2).context.companion.description);
      expect(checks.requirementIds).toContain('landmark_unique:windmill');
      expect(checks.uniqueLandmarks).toContainEqual(expect.objectContaining({ id: 'windmill', plannedVisible: false }));
      expect(checks.requirementIds).toContain('safety');
      expect(checks.requirementIds).toContain('anatomy');
    }
    expect(pageReviewRules({ cinematicCoveragePolicy: CINEMATIC_COVERAGE })).toEqual([CINEMATIC_REVIEW_DIRECTION]);
    expect(pageReviewRules({})).toEqual([]);
  });
});
