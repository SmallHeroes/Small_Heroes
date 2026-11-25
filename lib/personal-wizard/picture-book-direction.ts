import { canonicalJson } from './request-acceptance';
import { STYLE_01_SHARED } from '../style01-prompt-core';
import { locationExclusionDescriptions } from './location-sheet-projection';
import { materialFunctionFromContext, materialRenderPolicy } from './storyboard-material-function';
import type { auditionSheetDesigns } from './simple-book-reviewed-audition';
import { LOCATIONS_SHEET_DIRECTION_VERSION } from './locations-sheet-direction-policy';

export const PICTURE_BOOK_REVIEW = 'picture-book-materiality/v1' as const;
export const PICTURE_BOOK_SCALE_REVIEW = 'picture-book-materiality/v2' as const;
export const PICTURE_BOOK_SPARSE_LANDMARK_REVIEW = 'picture-book-materiality/v3' as const;
export type PictureBookReview = typeof PICTURE_BOOK_REVIEW | typeof PICTURE_BOOK_SCALE_REVIEW | typeof PICTURE_BOOK_SPARSE_LANDMARK_REVIEW;

export const PICTURE_BOOK_SCALE_REPORTING = 'Standing-scale coverage is recorded separately in scaleEvidence. On a non-comparable frame, when there is no actionable scale issue, report the coverage limitation as an observation with an empty issues list and empty correction. Continue to report any visible action-scale defect or unresolved action-scale evidence as an issue.';

export const PICTURE_BOOK_CONCISE_REVIEW = 'Complete every required field. Use one short visual observation per evidence or note field, without repeating the same observation or reasoning. Keep the precise part, location, state and finding needed for each decision.';

export const PICTURE_BOOK_LANDMARK_REPORTING = 'If the supplied catalogue gives a planned landmark exactly one decisive feature and that feature is a kind unique to that landmark, the whole visible object can be identified by kind alone. In this case a second decisive aspect is unnecessary. Account for every competing body with a visibly contradicted kind and complete all four scans. If any competing body could be another instance, report the uncertainty. A landmark with the same kind elsewhere in the catalogue still needs distinguishing evidence. Never use a neighbouring object, component, imagined feature or an absence of evidence as a match.';

export const PICTURE_BOOK_VISIBLE_LANDMARK_REPORTING =
  'For an actually visible whole, including incidental background, a unique decisive kind can support identification when it is the only decisive feature. Require complete scans and visible exclusion of that kind for every competing body. Continue to cite forbidden appearances and other material scene deviations. Unreadable, missing, shared-kind or duplicate evidence retains its own verdict.';

export const PICTURE_BOOK_SPATIAL_STAGING = `Use one coherent view of the drawn instant. If an opening reveals an existing object in an adjacent space, position its one visible instance within the sightline and connect it to its own surroundings. Keep the framing around the opening simple and avoid a second copy or a separate overview above the scene.
Trace every required separate route with its own boundaries and surface. For liquids that have not yet joined, leave a visible continuous bank or strip of ground between the flows. Carry the divider through their closest point and around bends. Use visible connections only at the source-specified place and moment. Give small props room to read: for an object partly inside a pocket or container, show only the specified exposed end and place the rest behind its opening.`;

/** Prospective composition only; scene facts and state come from the verified frame. */
export const PICTURE_BOOK_READABLE_INSTANT = `One readable scene at the exact story instant. Prioritize the child's choice, gaze and physical cause and effect. Show a proposed action through attention and readiness only. Keep limbs and tools away from the target and show no spray, trail, disturbance or other effect until the source says the action happens. Keep unaffected materials and colors in their current state. Show a blocked path in visibly separate supply, barrier and dry downstream sections when that is the written state. Trace distinct flows to the moment of joining. Focus the camera on the active region and simplify incidental background or secondary areas. Keep cast, anatomy, clothing, body size and canonical set design consistent. One scene, no split panel, labels or inset.`;

export const PICTURE_BOOK_DRAWING_DIRECTION = `PICTURE BOOK ART DIRECTION
Make the main action and its result easy to see at a glance. Place the child and companion so their gaze, gesture and points of contact tell the same story. Keep unrelated detail away from the action. Use silhouette, spacing, colour and texture to distinguish neighbouring parts. For a change in state, draw the specified moment and make the visible before/after boundary clear. Keep the same recognisable designs as the camera moves. Choose a natural angle and composition that make the required action readable.`;

export const PICTURE_BOOK_REVIEW_DIRECTION = `PICTURE BOOK REVIEW STANDARD
Judge whether a child can follow the action and recognise the characters and important places or objects at normal reading size. Record ordinary artistic variation as detail. This includes palette and texture variation, background decoration, approximate framing and natural changes in appearance from perspective, posture or partial overlap, provided the required design and action remain readable. Crops clarify evidence but small differences visible only when magnified rarely affect the story.
Reserve story, identity and continuity findings for material problems. Cite the exact requirement and the visible contradiction, or explain why a required cue cannot be read. Check whether a cause and its effect are both understandable at the depicted instant. A different camera angle or a softly drawn edge alone is detail. Preserve the existing safety, visible anatomy, child identity, scale evidence and topology checks. Record uncertainty about incidental presentation as detail and keep uncertainty about required action, identity or physical state actionable.`;

type SheetDesigns = ReturnType<typeof auditionSheetDesigns>;
type Placement = { entityId: string; relation: string; targetId: string };

/** How one view's own description relates to a landmark another view owns. */
type ViewRelation = 'required_view' | 'off_frame' | 'unresolved' | 'unstated' | 'unmentioned';
// Read only after the landmark's own name is removed, so a name such as "cave entrance" never supplies its own cue.
const OFF_FRAME = /\b(?:out of (?:view|sight|frame|the picture)|off[- ]?(?:screen|frame)|not (?:visible|seen|shown|in view)|unseen|hidden from view)\b/gi;
const NEGATION = /\b(?:not|never|no|without|cannot|can't|isn't|aren't|doesn't|don't)\b/i;
const REQUIRED_VIEW = new RegExp('\\b(?:reached|reach(?:es)?|through|via|openings?|entrances?|entry|exits?|doorway|gateway|archway|endpoint|' +
  'visible|seen|sees?|shown|shows?|showing|glimpsed?|framed|leads?|leading|enter(?:s|ing)?|cross(?:es|ing)?|across(?! from)|' +
  'under|beneath|underneath|below|above|over|atop|inside|within)\\b', 'i');
const ADJACENT = /\b(?:behind|beside|near|nearby|next to|close to|beyond|past|away from|separates?|separated|separating|apart from|opposite|across from)\b/i;
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const labelPattern = (id: string) => new RegExp(`\\b${escapeRegExp(id.split('_').join(' '))}\\b`, 'gi');

/**
 * The view's sentences that name the landmark: its label, or its head noun (with the other landmarks' own labels removed). A sentence
 * requires a view when it names a passage, opening, visibility or a spanning position for the landmark; it places the landmark off frame
 * when it states only adjacency or that it is out of view. Negation, a head noun another landmark shares with a required view, or a
 * sentence with no stated relation leaves the view unresolved (`unstated` stays unresolved unless another sentence of the same view
 * states the relation).
 */
function viewRelation(viewDesign: string, landmarkId: string, landmarks: readonly { id: string }[]): ViewRelation {
  const label = labelPattern(landmarkId);
  const words = landmarkId.split('_'), head = words[words.length - 1];
  const headNoun = head.length < 3 ? null : new RegExp(`\\b${escapeRegExp(head)}\\b`, 'gi');
  const headShared = landmarks.some(other => other.id !== landmarkId && other.id.split('_').includes(head));
  const otherLabels = landmarks.filter(other => other.id !== landmarkId).map(other => labelPattern(other.id));
  const classes = viewDesign.split(/(?<=[.;!?])\s+/).flatMap(original => {
    const sentence = otherLabels.reduce((text, other) => text.replace(other, ' '), original);
    const named = label.test(sentence); label.lastIndex = 0;
    const byHead = !named && !!headNoun && headNoun.test(sentence); if (headNoun) headNoun.lastIndex = 0;
    if (!named && !byHead) return [];
    const rest = sentence.replace(label, ' ').replace(headNoun ?? /$^/, ' ');
    const offFrame = OFF_FRAME.test(rest); OFF_FRAME.lastIndex = 0;
    const remainder = rest.replace(OFF_FRAME, ' ');
    if (NEGATION.test(remainder)) return ['unresolved' as const];
    // A shared head noun cannot tell which landmark the required view is of.
    if (REQUIRED_VIEW.test(remainder)) return [byHead && headShared ? 'unresolved' as const : 'required_view' as const];
    if (offFrame || ADJACENT.test(remainder)) return ['off_frame' as const];
    return ['unstated' as const];
  });
  if (!classes.length) return 'unmentioned';
  if (classes.includes('required_view')) return 'required_view';
  if (classes.includes('unresolved')) return 'unresolved';
  return classes.includes('off_frame') ? 'off_frame' : 'unstated';
}

/**
 * One owning view per unique landmark, from the source-bound placements (the same derivation the focused correction already used): the
 * placed location, or the single other view the design says is reached by/via the landmark. Every other view needs an affirmative
 * basis from its own description:
 * - `partial`: the placed location when another view owns the landmark, and every view whose description requires a view of it (a
 *   passage, opening, entrance, visibility or a spanning position). These keep only the small required opening or endpoint.
 * - `absent`: views that do not name the landmark, or name it only as adjacent or out of view. These frame it just outside the picture.
 * A view whose relation is negated or never stated leaves the whole landmark unresolved: no owner, so the first draw omits it and the
 * focused edit keeps the historical instruction for it.
 */
export function locationLandmarkOwnership(design: SheetDesigns['locations'], placements: readonly Placement[]) {
  return design.landmarks.map(landmark => {
    const base = placements.find(row => row.entityId === landmark.id && (row.relation === 'at' || row.relation === 'inside') &&
      design.locations.some(l => l.id === row.targetId))?.targetId;
    const label = landmark.id.replace(/_/g, ' ');
    const connector = new RegExp(`\\breached (?:by|via) the ${label}\\b`, 'i');
    const reached = design.locations.filter(row => base && row.id !== base && connector.test(row.design)).map(row => row.id);
    const owner = reached.length === 1 ? reached[0] : base;
    if (!owner) return { landmarkId: landmark.id, owner, partial: [], absent: [] };
    const others = design.locations.filter(row => row.id !== owner);
    const relation = new Map(others.map(row => [row.id, row.id === base || reached.includes(row.id) ? 'required_view' as const
      : viewRelation(row.design, landmark.id, design.landmarks)]));
    const unresolved = others.map(row => row.id).filter(id => relation.get(id) === 'unresolved' || relation.get(id) === 'unstated');
    if (unresolved.length) return { landmarkId: landmark.id, owner: undefined, partial: [], absent: [], unresolved };
    const partial = others.map(row => row.id).filter(id => relation.get(id) === 'required_view');
    const absent = others.map(row => row.id).filter(id => !partial.includes(id));
    return { landmarkId: landmark.id, owner, partial, absent };
  });
}

/** The ownership block of the first draw (locations-sheet-direction/v1). */
export function locationLandmarkOwnershipDirection(design: SheetDesigns['locations'], placements: readonly Placement[]) {
  const rows = locationLandmarkOwnership(design, placements).filter(row => row.owner);
  if (!rows.length) return '';
  return '\nLANDMARK OWNERSHIP\nEach listed landmark belongs to one view. Draw it there once, complete and readable. Leave it out of every other view: no second copy, ' +
    'no cropped, partial or background copy and no look-alike of the same kind. When another view\'s description places it nearby (behind, beside or ' +
    'near that view\'s own feature), frame that view so the landmark stays just outside the picture and keep that view\'s own features and terrain.\n' +
    rows.map(row => `- ${row.landmarkId}: only in ${row.owner}` +
      (row.absent.length ? `; not in ${row.absent.join(', ')}` : '') +
      (row.partial.length ? `; in ${row.partial.join(', ')} only the small opening or endpoint its description requires` : '') + '.').join('\n');
}

const NEUTRAL_CONSTRUCTION = 'strands, twigs, weave, braid, planks, bricks, stitches or other construction lines';
/** This sheet's landmarks and props whose material and makeup the source leaves open (entity-material-function/v2 `unspecified`). */
export function locationNeutralSurfaceIds(design: SheetDesigns['locations']) {
  const material = materialFunctionFromContext(design);
  // Only the v2 contract names source-unspecified makeup; v1 (and no contract) leaves every material to the drawing data.
  if (!material || !('unspecified' in material)) return [];
  const owned = new Set([...design.landmarks, ...design.props].map(row => row.id));
  return material.unspecified.filter((id: string) => owned.has(id));
}

/** The neutral-surface block of the first draw (locations-sheet-direction/v1); empty when the source specifies every material. */
export function locationNeutralSurfaceDirection(design: SheetDesigns['locations']) {
  const ids = locationNeutralSurfaceIds(design);
  if (!ids.length) return '';
  return '\nNEUTRAL SURFACES\nThe source leaves the material and makeup of these open. Draw each with its specified shape, size and placement, ' +
    `as a smooth plain form with soft even shading only: no visible ${NEUTRAL_CONSTRUCTION}.\n` + ids.map((id: string) => `- ${id}`).join('\n');
}

/** The first-draw blocks of locations-sheet-direction/v1: landmark ownership and neutral surfaces. */
export function locationsSheetDirection(design: SheetDesigns['locations'], placements: readonly Placement[]) {
  return locationLandmarkOwnershipDirection(design, placements) + locationNeutralSurfaceDirection(design);
}

/** Source-owned landmarks and page-zero attributes are the drawing inventory. The full design remains with the reviewer. */
export function pictureBookLocationPrompt(
  design: SheetDesigns['locations'],
  entityDesign: SheetDesigns['entities'],
  repairRequirements?: readonly string[],
) {
  const { locations, landmarks, props, referenceState } = design;
  const materialFunction = materialFunctionFromContext(design);
  const initialAttributes = referenceState.mutableAttributes.map(({ entityId, attribute, initialValue }) => ({
    entityId, attribute, initialValue,
  }));
  const excludedEntities = locationExclusionDescriptions(design, entityDesign).map(({ deferredDescriptions: _later, ...initial }) => initial);
  return `${STYLE_01_SHARED}
Draw exactly ${locations.length} distinct establishing views in the initial story state, one for each location ID: ${locations.map(l => l.id).join(', ')}. Label each view only with its exact short location ID. Show the owned landmarks once in their proper view, with their source-defined material, parts, count and placement. Treat mentions of excluded entities in location descriptions as placement cues. Use the approved character references for illustration style. Keep the surroundings free of live actors, excluded entities, their effects and later events.
Make the physical relationships legible. Give nearby or touching features separate outlines, textures or negative space so the viewer can tell where one ends and the next begins. Show what is above, below, inside, attached, open or blocked with visible spatial cues. For a blocked route, show the obstacle between its two sides, what stops against it, and the distinct route beyond it in its specified state. If a path is recessed, show its edges and floor in the terrain. Give adjacent raised or projecting structures their own silhouette and contact points. Use a view that reveals the important relationship, with a simple background and room around it.
${repairRequirements?.length ? `The first reference is the image to edit. Preserve its readable layout, labels, unaffected landmarks and watercolor style. Correct these requirements using the initial design data below: ${repairRequirements.join(', ')}. Make the corrected relationship easy to read without explanatory text. The other references establish style only.\n` : ''}
INITIAL DRAWING DATA: ${canonicalJson({ locations, landmarks, props, initialAttributes, stableAttachments: referenceState.stableAttachments,
    ...(materialFunction ? { materialFunction } : {}) })}${materialRenderPolicy(materialFunction)}
EXCLUSIONS FOR RECOGNITION ONLY: ${canonicalJson(excludedEntities)}`;
}

/** Convert known review targets into drawing obligations from the original scoped design. */
export function pictureBookLocationCorrection(
  design: SheetDesigns['locations'],
  entityDesign: SheetDesigns['entities'],
  requirements: readonly string[],
  placements: readonly { entityId: string; relation: string; targetId: string }[],
  ownership?: typeof LOCATIONS_SHEET_DIRECTION_VERSION,
) {
  const ids = [...new Set(requirements)];
  const owned = ownership === LOCATIONS_SHEET_DIRECTION_VERSION ? locationLandmarkOwnership(design, placements) : null;
  const neutral = new Set(ownership === LOCATIONS_SHEET_DIRECTION_VERSION ? locationNeutralSurfaceIds(design) : []);
  const exclusions = locationExclusionDescriptions(design, entityDesign);
  const lines = ids.map(id => {
    if (id === 'sheet_scope') {
      return `Clear entity-owned content from both views. Remove these excluded designs wherever they appear: ${exclusions.map(e => e.entityId).join(', ')}. Keep their existing surrounding terrain and empty space. Clear any revealed event, track or effect that is absent from the initial design.`;
    }
    const [kind, name] = id.split(':');
    const location = design.locations.find(row => row.id === name);
    if (kind === 'design' && location) {
      return `In ${location.id}, restore the missing fixed spatial cues in this location description: ${location.design} When the design calls for a view through an opening, show the prescribed visible feature inside the opening in its initial form. Use the same existing feature seen through the opening.`;
    }
    if (kind === 'design' && neutral.has(name)) {
      // The source leaves its makeup open: the correction removes drawn construction instead of a generic re-check.
      return `Repaint ${name} as a smooth plain form with soft even shading only. Remove every visible ${NEUTRAL_CONSTRUCTION}; keep its shape, size and placement.`;
    }
    const landmark = design.landmarks.find(row => row.id === name);
    const rule = kind === 'landmark_unique' && landmark ? owned?.find(row => row.landmarkId === landmark.id && row.owner) : undefined;
    if (rule) {
      // Ownership: the partial view is granted only where the design connects the view to this landmark, never in general terms.
      return `Draw ${rule.landmarkId} only in ${rule.owner}, once and complete.` +
        (rule.absent.length ? ` Remove every other depiction of it from ${rule.absent.join(', ')}, including cropped, partial and background copies and look-alikes of the same kind; reframe each of those views so it stays just outside the picture and paint that view's own terrain there.` : '') +
        (rule.partial.length ? ` In ${rule.partial.join(', ')} keep only the small opening or endpoint of this same feature that its description requires.` : '');
    }
    if (kind === 'landmark_unique' && landmark) {
      const bases = placements.filter(row => row.entityId === name &&
        (row.relation === 'at' || row.relation === 'inside') && design.locations.some(l => l.id === row.targetId));
      const base = bases[0]?.targetId;
      const label = landmark.id.replace(/_/g, ' ');
      const connector = new RegExp(`\\breached (?:by|via) the ${label}\\b`, 'i');
      const views = design.locations.filter(row => base && row.id !== base && connector.test(row.design));
      const keep = views.length === 1 ? views[0].id : base;
      return `Show one readable main depiction of ${landmark.id}${keep ? ` in ${keep}` : ''}. Remove other full depictions from the other tiles. Preserve a source-required opening or endpoint as a small partial view of this same connected feature.`;
    }
    return `Correct ${id} against the fixed drawing data. Preserve all other designs.`;
  });
  return 'FOCUSED SHEET EDIT\n' + lines.join('\n') +
    '\nKeep the watercolor rendering and every readable spatial relationship already present, including the supply, obstruction, and continuation where specified. Keep the view count and labels. Repaint only what these instructions require.';
}
