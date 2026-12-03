import { describe, expect, it } from 'vitest';
import { previewQualityContextSha } from '@/lib/local-preview-quality';
import { planGPTImageRequest } from '@/lib/generate-image';
import { frameContinuityDraw, type ContinuityCandidate } from '../frame-continuity-draw';
import { CINEMATIC_COVERAGE } from '../cinematic-coverage';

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

  it('retains a comparison for an intentional repeat of the same shot, including its area and landmarks', () => {
    function camera(n: number, composition: string, locations = ['beach'], landmark = 'sand_tower') {
      const original = context(n);
      return { packet: { ...original.packet, cinematicCoverage: CINEMATIC_COVERAGE,
        visual: { page: { ...original.packet.visual.page, shot: 'medium', angle: 'eye_level', composition },
          continuity: { page: { visibleLocationIds: locations },
            entities: [...original.packet.visual.continuity.entities, ...(landmark === 'sand_tower' ? []
              : [{ id: landmark, kind: 'landmark', currentState: { form: 'an independent rock' } }])] } } } };
    }
    const before = camera(1, 'View along the tower wall from the water.');
    const prior = { ...supported(1), context: before, contextSha: previewQualityContextSha(before) };
    expect(frameContinuityDraw(camera(2, 'View along the tower wall from the water.'), [prior]).reference).toEqual(prior.image);
    expect(frameContinuityDraw(camera(2, 'View from the other side of the tower.'), [prior]).reference).toBeNull();
    expect(frameContinuityDraw(camera(2, 'View along the tower wall from the water.', ['beach', 'cliff']), [prior]).reference).toBeNull();
    expect(frameContinuityDraw(camera(2, 'View along the tower wall from the water.', ['beach'], 'big_rock'), [prior]).reference).toBeNull();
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
