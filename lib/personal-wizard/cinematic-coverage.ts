import type { PreviewPlan } from '@/lib/local-story-preview';

export const CINEMATIC_COVERAGE = 'cinematic-coverage/v1' as const;

export const CINEMATIC_STORYBOARD_DIRECTION = `Plan camera coverage across the book, including successive pages in one location. Keep the set geography fixed.
- For each page's composition, choose a physical camera position and viewing direction in relation to the main action. Describe the area it reveals and what occupies the foreground, focal area and background. Change the visible area, focus or perspective when the dramatic beat changes. Switching the height label alone can leave the same view.
- Let a wide shot establish a space or make a movement legible. Within the same scene, use a side view, a tighter view of the action, a look along the child's gaze, a reaction or a view from another side when it helps this beat. Reserve reuse of the same view for an intentional comparison the reader needs to see. Keep important faces and actions readable.
- In each frame's scene and composition, describe the area visible to that camera. Use visibleEntityIds for the cast, objects and landmarks actually in frame, including a meaningful visible part. A landmark elsewhere on the set can be behind the camera, behind another object or beyond the edge. Keep source-required actions, landmarks, cast, clues, concealments and physical relationships legible. A moving camera never moves the objects or changes the story.`;

export const CINEMATIC_REFERENCE_DIRECTION =
  'Keep fixed geography and the construction of visible objects. The location atlas, when attached, supplies geography. Render the area this frame sees. Keep landmarks outside the frame’s visible-entity list out of view, including partial and distant copies. Keep all source-required visual elements, action and story relationships legible. Use ordinary set dressing for depth in the selected view.';

export function cinematicFrameDirection(page: PreviewPlan['pages'][number], visibleLocationIds: readonly string[], visibleLandmarkIds: readonly string[]) {
  return [
    `CURRENT CAMERA AND COVERAGE — ${page.shot}, ${page.angle}. ${page.composition}`,
    `Location views in frame: ${visibleLocationIds.join(', ')}. Landmark instances in frame: ${visibleLandmarkIds.join(', ') || 'none'}.`,
    CINEMATIC_REFERENCE_DIRECTION,
  ].join('\n');
}

export const CINEMATIC_REVIEW_DIRECTION =
  'Read the current frame’s camera, composition and visible entities together. The full set design and older views describe physical continuity. An off-frame landmark can be absent, and an allowed partial landmark needs only its source-required visible parts. Treat camera and backdrop variety alone as detail. Apply the existing checks for source-required action and concealment, safety, identity, anatomy, geometry and real duplicate landmarks.';
