import { frameRouteFromBook, FRAME_ROUTE_REVIEW_RULES } from '../frame-continuity';
import { FRAME_CONTINUITY_DRAW, FRAME_ROUTE_DRAW } from '../frame-continuity-draw-policy';
import { pageReviewRules } from '../page-review-rules';
import { describe, expect, it } from 'vitest';
import { previewQualityContextSha } from '@/lib/local-preview-quality';
import { planGPTImageRequest } from '@/lib/generate-image';
import { frameContinuityDraw, type ContinuityCandidate } from '../frame-continuity-draw';

// frame-continuity-draw/v1: the helper that binds a page's physical state and its same-scene earlier page, and the image mode that
// carries that page as a fifth reference.
const sourceDigest = 'a'.repeat(64), storyboardDigest = 'b'.repeat(64);
function context(pageNumber: number, sceneId = 'beach_day', closure: string | null = 'closed') {
  return { packet: { pageNumber, sourceDigest, storyboardDigest,
    visual: { page: { locationId: 'beach', scene: 'At the tower', composition: 'wide', childAction: 'builds', companionAction: 'digs',
      props: [{ id: 'bottle', state: 'on the sand' }] },
      continuity: { entities: [{ id: 'bottle', kind: 'prop', currentState: { form: 'glass bottle', ...(closure ? { closure } : {}) } },
        { id: 'sand_tower', kind: 'landmark', currentState: { form: 'tall cone' } }] } },
    sequence: { sceneId, relations: [] }, moment: { requirements: [] } } };
}
const image = (n: number) => ({ imageName: `page_${n}_0.png`, imageSha: String(n).repeat(64) });
const supported = (n: number, sceneId = 'beach_day', status = 'qa_supported'): ContinuityCandidate => {
  const judged = frameContinuityDraw(context(n, sceneId), []).context;
  return { pageNumber: n, status, image: image(n), context: judged, contextSha: previewQualityContextSha(judged) };
};

describe('frameContinuityDraw', () => {
  it('binds the physical state into the judged context and the prompt, with no comparison when nothing earlier qualifies', () => {
    const drawn = frameContinuityDraw(context(1), []);
    expect(drawn.reference).toBeNull();
    expect(drawn.context).toMatchObject({ frameContinuity: { comparison: null, closedContainers: [{ containerId: 'bottle' }],
      landmarks: [{ instanceId: 'sand_tower' }] } });
    expect(drawn.contextSha).toBe(previewQualityContextSha(drawn.context));
    expect(drawn.contextSha).not.toBe(previewQualityContextSha(context(1)));
    expect(drawn.prompt).toContain('fitted cap, lid or stopper');
    expect(drawn.prompt).toContain('one physical object');
  });

  it('picks the LATEST earlier supported page of the same scene and returns its exact image', () => {
    const drawn = frameContinuityDraw(context(4), [supported(1), supported(3), supported(2)]);
    expect(drawn.reference).toEqual(image(3));
    expect(drawn.context).toMatchObject({ frameContinuity: { comparison: { pageNumber: 3, sameInstances: ['sand_tower'] } } });
    expect(drawn.prompt).toContain('SAME-SCENE COMPARISON');
  });

  it('skips held pages and other scenes, and never looks forward', () => {
    expect(frameContinuityDraw(context(4), [supported(1, 'beach_day', 'held'), supported(3, 'night')]).reference).toBeNull();
    expect(frameContinuityDraw(context(4), [supported(1), supported(3, 'night')]).reference).toEqual(image(1));
    // An earlier page in this list with a later number is not "earlier": comparison refuses a non-preceding page.
    expect(frameContinuityDraw(context(2), [supported(5)]).reference).toBeNull();
  });

  it('adds no closure the storyboard does not state', () => {
    const open = frameContinuityDraw(context(1, 'beach_day', null), []);
    expect(open.context).toMatchObject({ frameContinuity: { closedContainers: [] } });
    expect(open.prompt).not.toContain('fitted cap');
  });

  it('refuses a candidate whose recorded context changed', () => {
    const changed = { ...supported(1), contextSha: 'f'.repeat(64) };
    expect(() => frameContinuityDraw(context(2), [changed])).toThrow('frame_continuity_comparison_binding');
  });
});

describe('book_identity_continuity image mode', () => {
  const refs = (n: number) => Array.from({ length: n }, (_, i) => `data:image/png;base64,${Buffer.from(String(i)).toString('base64')}`);
  const plan = (mode: 'book_identity' | 'book_identity_continuity', count: number, roles?: string[]) => planGPTImageRequest({
    finalPrompt: 'PAGE', size: '1024x1536', referenceMode: mode, referenceImages: refs(count), ...(roles ? { referenceRoles: roles as never } : {}),
  }, { defaultQuality: 'medium', defaultModel: 'gpt-image-2', maxReferences: 4 });

  it('passes all five references and names image 5 as the same place one moment earlier', () => {
    const continuity = plan('book_identity_continuity', 5), identity = plan('book_identity', 4);
    expect(continuity.referenceCountPassed).toBe(5);
    expect(continuity.finalPrompt).toContain('Image 4: canonical locations and landmark topology atlas.');
    expect(continuity.finalPrompt).toContain('Image 5: The SAME place one moment earlier in this book');
    // The historical prefix is unchanged byte for byte.
    expect(continuity.finalPrompt.startsWith(identity.finalPrompt.split('\n')[0])).toBe(true);
    expect(identity.finalPrompt).not.toContain('Image 5');
  });

  it('refuses anything but exactly five references, and any explicit roles', () => {
    expect(() => plan('book_identity_continuity', 4)).toThrow('exactly five references');
    expect(() => plan('book_identity_continuity', 6)).toThrow('exactly five references');
    expect(() => plan('book_identity_continuity', 5, ['child_design_authority', 'companion_design_authority', 'entity_design_authority',
      'location_scoped_authority', 'scene_continuity_reference'])).toThrow('Invalid explicit book design reference roles');
    // The ordinary mode still truncates at its historical cap.
    expect(plan('book_identity', 5).referenceCountPassed).toBe(4);
  });
});

describe('frame-continuity-draw/v2 route authority', () => {
  const referenceBook = {
    sourceDigest, storyboardDigest,
    plan: { pages: [
      { locationId: 'home' }, { locationId: 'home' }, { locationId: 'bridge' },
      { locationId: 'bridge' }, { locationId: 'home' },
    ] },
    sequence: { pages: [
      { pageNumber: 1, sceneId: 'first_home', sceneChangeEvidence: null },
      { pageNumber: 2, sceneId: 'bridge_visit', sceneChangeEvidence: 'They crossed the threshold.' },
      { pageNumber: 3, sceneId: 'bridge_visit', sceneChangeEvidence: null },
      { pageNumber: 4, sceneId: 'return_home', sceneChangeEvidence: 'The lantern broke on the way back.' },
    ] },
    moments: { frames: [null, null, null, { depicted: { evidence: 'They looked down through the opening.' } }] },
  } as Parameters<typeof frameRouteFromBook>[1];

  const onBridge = (n: number) => {
    const ctx = context(n, 'bridge_visit');
    ctx.packet.visual.page.locationId = 'bridge';
    return ctx;
  };

  it('binds an authorized crossing to the exact active and prior places without importing a previous image', () => {
    const past = supported(1, 'first_home');
    const drawn = frameContinuityDraw(onBridge(2), [past], referenceBook);
    expect(drawn.reference).toBeNull();
    expect(drawn.context).toMatchObject({ frameRoute: {
      version: FRAME_ROUTE_DRAW,
      current: { pageNumber: 2, sceneId: 'bridge_visit', locationId: 'bridge' },
      previous: { pageNumber: 1, sceneId: 'first_home', locationId: 'home' },
      sceneChangeEvidence: 'They crossed the threshold.',
    } });
    expect(drawn.prompt).toContain('Keep the action in the current frame location');
    expect(drawn.prompt).not.toContain('The lantern broke');
    expect(drawn.contextSha).toBe(previewQualityContextSha(drawn.context));
  });

  it('preserves a before/after evidence anchor, and retains the route after removing an image reference for a canonical redraw', () => {
    const prior = frameContinuityDraw(onBridge(2), [], referenceBook);
    const drawn = frameContinuityDraw(onBridge(3), [{ pageNumber: 2, image: image(2),
      status: 'qa_supported', context: prior.context, contextSha: prior.contextSha }], referenceBook);
    expect(drawn.reference).toEqual(image(2));
    expect(drawn.prompt).toContain('SAME-SCENE COMPARISON');
    expect(drawn.canonicalPrompt).not.toContain('SAME-SCENE COMPARISON');
    expect(drawn.canonicalPrompt).toContain('They looked down through the opening.');
    expect(drawn.context).toMatchObject({ frameRoute: { sceneChangeEvidence: null } });
  });

  it('refuses to project another storyboard or to accept a premature location change in the bound packet', () => {
    expect(() => frameContinuityDraw(onBridge(3), [], { ...referenceBook, storyboardDigest: 'c'.repeat(64) }))
      .toThrow('frame_route_binding');
    const early = onBridge(3);
    early.packet.visual.page.locationId = 'home';
    expect(() => frameContinuityDraw(early, [], referenceBook)).toThrow('frame_route_binding');
  });

  it('adds route instructions only to the new policy', () => {
    const original = frameContinuityDraw(onBridge(2), []);
    const revised = frameContinuityDraw(onBridge(2), [], referenceBook);
    expect(original.context).not.toHaveProperty('frameRoute');
    expect(original.prompt).not.toContain('BOUND FRAME ROUTE');
    expect(original.contextSha).not.toBe(revised.contextSha);
    expect(pageReviewRules({ frameContinuityDrawPolicy: FRAME_CONTINUITY_DRAW })).not.toContain(FRAME_ROUTE_REVIEW_RULES);
    expect(pageReviewRules({ frameContinuityDrawPolicy: FRAME_ROUTE_DRAW })).not.toContain(FRAME_ROUTE_REVIEW_RULES);
    expect(pageReviewRules({ frameContinuityDrawPolicy: FRAME_ROUTE_DRAW }, true)).toContain(FRAME_ROUTE_REVIEW_RULES);
  });
});
