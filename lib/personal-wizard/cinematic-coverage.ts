import type { PreviewPlan } from '@/lib/local-story-preview';
import type { PersonalStoryboard } from './storyboard';

export const CINEMATIC_COVERAGE = 'cinematic-coverage/v1' as const;

export const CINEMATIC_STORYBOARD_DIRECTION = `First choose each story page’s depicted instant from its manuscript text, using the existing moment-selection rules. Choose the central action, climax or punchline the page needs the reader to see before considering any shot or angle.
- Then choose camera coverage across the book, including successive pages in one location. Keep the selected sentence, action and timing fixed, and preserve the set geography. Reuse a suitable view when a different view would change or obscure the selected moment, or when the existing view serves it better.
- In composition, name the camera's position, viewing direction, focal action and visible area. Use a different viewpoint or framing only when it helps show the same selected moment. Consider a wide view to establish the space, a side view, a closer view of the action or a look along the child's gaze. Keep required faces, gestures and objects legible.
- In scene, describe the visible setting briefly. Carry stable surfaces, materials and established light or palette across views. Include only the visible part of a secondary location.
- Use visibleCastIds for the story-page cast and visibleEntityIds for the registered entities the frame actually shows. Keep source-required landmark parts, clues, concealments and physical relationships legible. Other landmarks can sit beyond the frame or behind an occluder. Camera movement preserves the world's geometry and the selected story instant.`;

export const CINEMATIC_REFERENCE_DIRECTION =
  'Keep fixed geography and the construction of visible objects. Use the location atlas or, for an in-place correction, the image being edited as the geography reference. Follow the current frame’s visible setting and physical state. Keep landmarks outside its visible-entity list out of view, including partial and distant copies. Keep all source-required visual elements, action and story relationships legible. Use ordinary set dressing for depth in the selected view.';

export function cinematicFrameDirection(page: PreviewPlan['pages'][number], visibleLocationIds: readonly string[], visibleLandmarkIds: readonly string[]) {
  return [
    `CURRENT CAMERA AND COVERAGE — ${page.shot}, ${page.angle}. ${page.composition}`,
    `Location views in frame: ${visibleLocationIds.join(', ')}. Landmark instances in frame: ${visibleLandmarkIds.join(', ') || 'none'}.`,
    `Visible setting: ${page.scene}`,
    CINEMATIC_REFERENCE_DIRECTION,
  ].join('\n');
}

/** Descriptive storyboard measurements. The cover is reported separately and never joins a scene run. */
export function measureStoryboardCameraCoverage({ plan, sequence }: Pick<PersonalStoryboard, 'plan' | 'sequence'>) {
  const landmarks = new Set(plan.continuity?.entities.filter(entity => entity.kind === 'landmark').map(entity => entity.id));
  const sceneRuns: { sceneId: string; pages: number[] }[] = [];
  for (const { pageNumber, sceneId } of sequence.pages) {
    const current = sceneRuns[sceneRuns.length - 1];
    if (current?.sceneId === sceneId) current.pages.push(pageNumber);
    else sceneRuns.push({ sceneId, pages: [pageNumber] });
  }
  const scenes = sceneRuns.map(({ sceneId, pages }) => {
    const views = new Set<string>();
    let wideFrames = 0, wideRun = 0, longestWideRun = 0;
    let identicalWideRun = 0, longestIdenticalWideRun = 0;
    let previousWideView: string | undefined;
    for (const n of pages) {
      const { shot, angle } = plan.pages[n];
      const visibleLandmarks = plan.continuity?.pages[n].visibleEntityIds.filter(id => landmarks.has(id)).sort() ?? [];
      const view = JSON.stringify([shot, angle, visibleLandmarks]);
      views.add(view);
      if (shot === 'wide') {
        wideFrames++;
        wideRun++;
        identicalWideRun = view === previousWideView ? identicalWideRun + 1 : 1;
        previousWideView = view;
        longestWideRun = Math.max(longestWideRun, wideRun);
        longestIdenticalWideRun = Math.max(longestIdenticalWideRun, identicalWideRun);
      } else {
        wideRun = 0;
        identicalWideRun = 0;
        previousWideView = undefined;
      }
    }
    return { sceneId, locationId: plan.pages[pages[0]].locationId, firstPage: pages[0], lastPage: pages[pages.length - 1],
      frames: pages.length, distinctViews: views.size, wideFrames, longestWideRun, longestIdenticalWideRun };
  });
  return { version: 'storyboard-camera-coverage/v1' as const, scope: 'planned_shots_only' as const,
    coverShot: plan.pages[0].shot, bodyFrames: sequence.pages.length,
    wideBodyFrames: scenes.reduce((count, scene) => count + scene.wideFrames, 0),
    longestWideRun: Math.max(0, ...scenes.map(scene => scene.longestWideRun)),
    longestIdenticalWideRun: Math.max(0, ...scenes.map(scene => scene.longestIdenticalWideRun)), scenes };
}

export const CINEMATIC_REVIEW_DIRECTION =
  'Read the current frame’s camera, composition and visible entities together. The full set design and older views describe physical continuity. An off-frame landmark can be absent, and an allowed partial landmark needs only its source-required visible parts. Treat camera and backdrop variation as detail only when the selected story moment and its required action remain intact and readable. Judge a missing, obscured or substituted story action under the existing story-moment checks. Apply the other existing checks for concealment, safety, identity, anatomy, geometry and real duplicate landmarks.';
