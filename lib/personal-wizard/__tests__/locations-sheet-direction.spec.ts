import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { MODIFIER_PREP, locationLandmarkOwnership, locationLandmarkOwnershipDirection, locationNeutralSurfaceDirection, locationsSheetDirection,
  pictureBookLocationCorrection } from '../picture-book-direction';
import { LOCATIONS_SHEET_DIRECTION_VERSION } from '../locations-sheet-direction-policy';

// The shape of cmwv1j7h's hold: two neighbouring views each also showed a landmark another view owns. The sibling data follows the
// projection spec's valid fixture (shared disjoint ownership, source-bound reference state).
const landmarkIds = ['screening_bush', 'moss_mound', 'root_tunnel', 'unplaced_stone'];
const referenceOwnership = { version: 'disjoint-reference-ownership/v1', assignments: [
  { entityId: 'toy_box', kind: 'prop', role: 'entities' },
  ...landmarkIds.map(entityId => ({ entityId, kind: 'landmark', role: 'locations' })),
] };
const referenceState = { version: 'source-bound-reference-state/v1', presentation: 'one_known_source_form_per_design_view', mutableAttributes: [], stableAttachments: [] };
const entities = { referenceOwnership, referenceState, pageDeferred: [], props: [{ id: 'toy_box', design: 'A container with two hinges.' }],
  entities: [{ id: 'toy_box', kind: 'prop', invariants: [{ attribute: 'design', value: 'A blue folding container.' }] }] } as never;
const design = {
  referenceOwnership, referenceState, pageDeferred: [], props: [],
  locations: [
    { id: 'forest_edge', design: 'Tall pines at the edge of the forest beside a fork-topped screening bush.' },
    { id: 'nest_site', design: 'A small nest on the ground just behind the screening bush, near a low moss mound.' },
    { id: 'moss_clearing', design: 'An open clearing around a low green moss mound.' },
    { id: 'burrow', design: 'A dark burrow reached via the root tunnel.' },
  ],
  landmarks: landmarkIds.map(id => ({ id, kind: 'landmark', invariants: [{ attribute: 'design', value: `The ${id.replace(/_/g, ' ')}.` }] })),
} as never;
const placements = [
  { entityId: 'screening_bush', relation: 'at', targetId: 'forest_edge' },
  { entityId: 'moss_mound', relation: 'at', targetId: 'moss_clearing' },
  { entityId: 'root_tunnel', relation: 'inside', targetId: 'forest_edge' },
  { entityId: 'nest', relation: 'at', targetId: 'nest_site' },
];

describe('location landmark ownership (locations-sheet-direction/v1)', () => {
  it('derives one owning view per placed landmark from the book data alone', () => {
    expect(locationLandmarkOwnership(design, placements)).toEqual([
      { landmarkId: 'screening_bush', owner: 'forest_edge', partial: [], absent: ['nest_site', 'moss_clearing', 'burrow'] },
      { landmarkId: 'moss_mound', owner: 'moss_clearing', partial: [], absent: ['forest_edge', 'nest_site', 'burrow'] },
      // The single view reached via the landmark owns its main depiction; its placed location keeps only the opening.
      { landmarkId: 'root_tunnel', owner: 'burrow', partial: ['forest_edge'], absent: ['nest_site', 'moss_clearing'] },
      { landmarkId: 'unplaced_stone', owner: undefined, partial: [], absent: [] },
    ]);
  });

  it('writes the first-draw block only for owned landmarks', () => {
    const block = locationLandmarkOwnershipDirection(design, placements);
    expect(block.startsWith('\nLANDMARK OWNERSHIP\n')).toBe(true);
    expect(block).toContain('- screening_bush: only in forest_edge; not in nest_site, moss_clearing, burrow.');
    expect(block).toContain('- root_tunnel: only in burrow; not in nest_site, moss_clearing; in forest_edge only the small opening or endpoint its description requires.');
    expect(block).not.toContain('unplaced_stone');
    expect(locationLandmarkOwnershipDirection({ ...(design as object), landmarks: [{ id: 'unplaced_stone', kind: 'landmark', invariants: [] }] } as never, placements)).toBe('');
  });

  it('the edit names the owner under the policy; without it the historical text is unchanged', () => {
    const requirements = ['landmark_unique:screening_bush', 'landmark_unique:root_tunnel', 'landmark_unique:unplaced_stone'];
    const before = pictureBookLocationCorrection(design, entities, requirements, placements);
    const after = pictureBookLocationCorrection(design, entities, requirements, placements, LOCATIONS_SHEET_DIRECTION_VERSION);
    expect(before).toContain('Show one readable main depiction of screening_bush in forest_edge. Remove other full depictions from the other tiles. Preserve a source-required opening or endpoint as a small partial view of this same connected feature.');
    expect(after).toContain('Draw screening_bush only in forest_edge, once and complete. Remove every other depiction of it from nest_site, moss_clearing, burrow, including cropped, partial and background copies and look-alikes of the same kind; reframe each of those views so it stays just outside the picture and paint that view\'s own terrain there.');
    expect(after).toContain('Draw root_tunnel only in burrow, once and complete.');
    expect(after).toContain('In forest_edge keep only the small opening or endpoint of this same feature that its description requires.');
    // A landmark without a placement keeps the historical instruction under the policy too.
    expect(after).toContain('Show one readable main depiction of unplaced_stone. Remove other full depictions from the other tiles.');
    expect(after.split('\n')[0]).toBe('FOCUSED SHEET EDIT');
  });
});

// C10-F1 (Codex): a view whose own description requires an opening of a landmark placed elsewhere must keep that small view, an incidental
// mention stays off frame, and an unresolved relation keeps the historical instruction. Codex's verified fixture: the stone bridge is placed
// on the south bank, the mill yard is entered through its opening and the orchard is merely near it.
describe('source-required views of a landmark owned elsewhere (C10-F1)', () => {
  type Extra = { id: string; kind: 'landmark'; invariants: never[] };
  const scopeFor = (extra: readonly Extra[]) => ({ version: 'disjoint-reference-ownership/v1', assignments: [
    { entityId: 'toy_box', kind: 'prop', role: 'entities' },
    ...['stone_bridge', ...extra.map(row => row.id)].map(entityId => ({ entityId, kind: 'landmark', role: 'locations' })),
  ] });
  const entitiesFor = (extra: readonly Extra[] = []) => ({ ...entities as object, referenceOwnership: scopeFor(extra) }) as never;
  const bridgeEntities = entitiesFor();
  const THROUGH = 'Enter the mill yard through the stone bridge opening.';
  const VISIBLE = 'The stone bridge opening must be visible in the mill yard view because it is the only entrance.';
  const ORCHARD = 'An orchard near the stone bridge, with the route out of view.';
  const ROPE: Extra[] = [{ id: 'rope_bridge', kind: 'landmark', invariants: [] }];
  const bridgeDesign = (yard: string, orchard = ORCHARD, bank = 'The south bank beside the stone bridge.', extra: readonly Extra[] = []) => ({
    ...design as object, referenceOwnership: scopeFor(extra),
    locations: [{ id: 'south_bank', design: bank }, { id: 'mill_yard', design: yard }, { id: 'orchard', design: orchard }],
    landmarks: [{ id: 'stone_bridge', kind: 'landmark', invariants: [{ attribute: 'design', value: 'One bridge with a distinctive opening.' }] }, ...extra],
  }) as never;
  const placed = [{ entityId: 'stone_bridge', relation: 'at', targetId: 'south_bank' }];
  const findings = ['design:mill_yard', 'landmark_unique:stone_bridge'];
  const HISTORICAL = 'Show one readable main depiction of stone_bridge in south_bank. Remove other full depictions from the other tiles. Preserve a source-required opening or endpoint as a small partial view of this same connected feature.';

  it.each([
    ['Codex\'s two-sentence description', `${THROUGH} ${VISIBLE}`],
    ['the "through" phrasing alone', THROUGH],
    ['the "must be visible" phrasing alone', VISIBLE],
    ['the head noun alone ("the bridge opening")', 'The only way in is through the bridge opening.'],
    ['a spanning position', 'The mill yard lies under the stone bridge.'],
  ])('keeps the required opening for %s, in the first draw and in the edit', (_name, yard) => {
    const value = bridgeDesign(yard);
    expect(locationLandmarkOwnership(value, placed)).toEqual([{ landmarkId: 'stone_bridge', owner: 'south_bank', partial: ['mill_yard'], absent: ['orchard'] }]);
    expect(locationLandmarkOwnershipDirection(value, placed).split('\n').pop())
      .toBe('- stone_bridge: only in south_bank; not in orchard; in mill_yard only the small opening or endpoint its description requires.');
    const edit = pictureBookLocationCorrection(value, bridgeEntities, findings, placed, LOCATIONS_SHEET_DIRECTION_VERSION);
    expect(edit).toContain(`In mill_yard, restore the missing fixed spatial cues in this location description: ${yard}`);
    expect(edit).toContain('Draw stone_bridge only in south_bank, once and complete. Remove every other depiction of it from orchard, including cropped');
    expect(edit).toContain('In mill_yard keep only the small opening or endpoint of this same feature that its description requires.');
    expect(edit).not.toMatch(/Remove every other depiction of it from [^.]*mill_yard/);
  });

  it('keeps the existing explicit reached-via connector (Codex\'s positive control)', () => {
    const value = bridgeDesign('The yard is reached via the stone bridge.', ORCHARD, 'The south bank with the entrance of the stone bridge.');
    expect(locationLandmarkOwnership(value, placed)).toEqual([
      { landmarkId: 'stone_bridge', owner: 'mill_yard', partial: ['south_bank'], absent: ['orchard'] },
    ]);
  });

  it.each([
    ['adjacency', 'An orchard near the stone bridge, with the route out of view.'],
    ['an explicit out-of-view statement', 'The stone bridge is not visible from the orchard rows.'],
    ['no mention at all', 'Apple trees in tidy rows.'],
    ['a different bridge named by its own label', 'Apple trees beside the rope bridge, which leads to the hills.'],
  ])('frames the landmark out of a view that names it only by %s', (_name, orchard) => {
    const row = locationLandmarkOwnership(bridgeDesign(THROUGH, orchard, undefined, orchard.includes('rope bridge') ? ROPE : []), placed)[0];
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: 'south_bank', partial: ['mill_yard'], absent: ['orchard'] });
  });

  it.each([
    ['a negated relation', 'No path leads from the mill yard to the stone bridge.'],
    ['a relation the description never states', 'The mill yard keeps the stone bridge in its story.'],
    ['a required view through a head noun two landmarks share', 'Enter the mill yard through the bridge.'],
  ])('leaves %s on the historical instruction instead of emitting a contradiction', (_name, yard) => {
    const extra = yard.endsWith('through the bridge.') ? ROPE : [];
    const value = bridgeDesign(yard, ORCHARD, undefined, extra);
    const stone = locationLandmarkOwnership(value, placed).find(row => row.landmarkId === 'stone_bridge');
    expect(stone).toEqual({ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['mill_yard'], main: 'south_bank' });
    expect(locationLandmarkOwnershipDirection(value, placed)).toBe('');
    const edit = pictureBookLocationCorrection(value, entitiesFor(extra), findings, placed, LOCATIONS_SHEET_DIRECTION_VERSION);
    expect(edit).toContain(HISTORICAL);
    expect(edit).not.toContain('Draw stone_bridge only');
  });

  // C11-F1 (Codex): a visibility or off-frame cue counts only when it refers to this landmark, and an ambiguous joint reference stays off
  // the categorical paths. Each case is checked in the first draw and the focused edit.
  const firstDrawLine = (value: never, rows: typeof placed) => locationLandmarkOwnershipDirection(value, rows).split('\n').pop();
  const ownLine = (edit: string, id: string) => edit.split('\n').find(line => line.startsWith(`Draw ${id} only`) || line.startsWith(`Show one readable main depiction of ${id}`));

  it('keeps an expressly off-frame bridge out of the yard although the yard\'s own doorway is visible (Codex C11 case 1)', () => {
    const yard = "The stone bridge is out of view, but the mill yard's doorway is visible.";
    const value = bridgeDesign(yard, 'An orchard near the stone bridge.', 'The south bank with the stone bridge.');
    expect(locationLandmarkOwnership(value, placed)).toEqual([{ landmarkId: 'stone_bridge', owner: 'south_bank', partial: [], absent: ['mill_yard', 'orchard'] }]);
    expect(firstDrawLine(value, placed)).toBe('- stone_bridge: only in south_bank; not in mill_yard, orchard.');
    const edit = pictureBookLocationCorrection(value, bridgeEntities, findings, placed, LOCATIONS_SHEET_DIRECTION_VERSION);
    expect(edit).toContain(yard);
    expect(ownLine(edit, 'stone_bridge')).toBe('Draw stone_bridge only in south_bank, once and complete. Remove every other depiction of it from mill_yard, orchard, including cropped, partial and background copies and look-alikes of the same kind; reframe each of those views so it stays just outside the picture and paint that view\'s own terrain there.');
    expect(edit).not.toContain('keep only the small opening or endpoint');
  });

  it('never excludes the endpoints a view requires of both bridges together (Codex C11 case 2)', () => {
    const yard = 'The endpoints of both bridges must be visible from this yard.';
    const timber: Extra = { id: 'timber_bridge', kind: 'landmark', invariants: [] };
    const value = { ...(bridgeDesign(yard, undefined, 'The south bank with the stone bridge.', [timber]) as object), locations: [
      { id: 'south_bank', design: 'The south bank with the stone bridge.' }, { id: 'north_bank', design: 'A hill with the timber bridge.' },
      { id: 'mill_yard', design: yard }] } as never;
    const rows = [...placed, { entityId: 'timber_bridge', relation: 'at', targetId: 'north_bank' }];
    expect(locationLandmarkOwnership(value, rows)).toEqual([
      { landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['mill_yard'], main: 'south_bank' },
      { landmarkId: 'timber_bridge', owner: undefined, partial: [], absent: [], unresolved: ['mill_yard'], main: 'north_bank' },
    ]);
    expect(locationLandmarkOwnershipDirection(value, rows)).toBe('');
    const edit = pictureBookLocationCorrection(value, entitiesFor([timber]), ['design:mill_yard', 'landmark_unique:stone_bridge', 'landmark_unique:timber_bridge'],
      rows, LOCATIONS_SHEET_DIRECTION_VERSION);
    expect(edit).toContain(yard);
    expect(ownLine(edit, 'stone_bridge')).toBe(HISTORICAL);
    expect(ownLine(edit, 'timber_bridge')).toBe('Show one readable main depiction of timber_bridge in north_bank. Remove other full depictions from the other tiles. Preserve a source-required opening or endpoint as a small partial view of this same connected feature.');
    expect(edit).not.toMatch(/Remove every other depiction/);
  });

  it.each([
    ['a pronoun that may carry the visibility', 'The stone bridge is out of view, but its opening is visible.'],
    ['a bare opening without an owner', 'The stone bridge is out of view, but the opening is visible.'],
    ['an opening owned by a pronoun', 'The stone bridge is out of view, but we pass through the opening of it.'],
    ['an owned doorway visible in the landmark\'s own clause', "The mill yard's doorway is visible beside the stone bridge."],
    ['an attached opening said to be out of view', 'The stone bridge opening is out of view.'],
    ['a required preposition governing a pronoun', 'The stone bridge is nearby, and the path runs under it.'],
    ['a joint singular reference', 'The endpoint of either bridge is visible.'],
    ['a plural of the landmark\'s own label', 'Both stone bridges are visible from the yard.'],
    ['the landmark present in full', 'The stone bridge stands in the yard, near the mill.'],
    ['the landmark held by the view', 'A busy yard with the stone bridge.'],
    ['the landmark in the background', 'The stone bridge is in the background.'],
  ])('leaves %s on the historical instruction, in the first draw and in the edit', (_name, yard) => {
    const value = bridgeDesign(yard);
    expect(locationLandmarkOwnership(value, placed)).toEqual([{ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['mill_yard'], main: 'south_bank' }]);
    expect(locationLandmarkOwnershipDirection(value, placed)).toBe('');
    const edit = pictureBookLocationCorrection(value, bridgeEntities, findings, placed, LOCATIONS_SHEET_DIRECTION_VERSION);
    expect(edit).toContain(yard);
    expect(ownLine(edit, 'stone_bridge')).toBe(HISTORICAL);
  });

  it.each([
    ['a required cue that names another object in another clause', 'Apple trees under the open sky, near the stone bridge.'],
    ['another landmark\'s visible opening in another clause', 'The rope bridge opening is visible, while the stone bridge lies beyond the hedge.'],
  ])('still frames the landmark out for %s', (_name, orchard) => {
    const extra = orchard.includes('rope bridge') ? ROPE : [];
    const row = locationLandmarkOwnership(bridgeDesign(THROUGH, orchard, undefined, extra), placed).find(r => r.landmarkId === 'stone_bridge');
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: 'south_bank', partial: ['mill_yard'], absent: ['orchard'] });
  });

  it('reads a mention by kind alone as ambiguous: the view may describe its own look-alike', () => {
    const value = { ...(bridgeDesign(THROUGH, 'Willows near a small bridge.') as object),
      landmarks: [{ id: 'stone_arch', kind: 'landmark', invariants: [{ attribute: 'kind', value: 'bridge' }] }],
      locations: [{ id: 'south_bank', design: 'The south bank with the stone arch.' }, { id: 'mill_yard', design: 'Enter the yard through the stone arch.' },
        { id: 'orchard', design: 'Willows near a small bridge.' }] } as never;
    const arch = [{ entityId: 'stone_arch', relation: 'at', targetId: 'south_bank' }];
    expect(locationLandmarkOwnership(value, arch)).toEqual([{ landmarkId: 'stone_arch', owner: undefined, partial: [], absent: [], unresolved: ['orchard'], main: 'south_bank' }]);
    const plain = { ...(value as object), locations: [{ id: 'south_bank', design: 'The south bank with the stone arch.' },
      { id: 'mill_yard', design: 'Enter the yard through the stone arch.' }, { id: 'orchard', design: 'Willows in tidy rows.' }] } as never;
    expect(locationLandmarkOwnership(plain, arch)).toEqual([{ landmarkId: 'stone_arch', owner: 'south_bank', partial: ['mill_yard'], absent: ['orchard'] }]);
  });

  // C12-F1 (Codex): every view that would show the landmark is checked against its own description before it gets the depiction. The
  // first draw and the edit share that one decision; the edit never re-derives an owner the decision refused.
  const ROUTE = 'The mill yard is reached via the stone bridge.';
  const decisionFor = (value: never) => ({
    row: locationLandmarkOwnership(value, placed)[0],
    firstDraw: locationLandmarkOwnershipDirection(value, placed),
    edit: pictureBookLocationCorrection(value, bridgeEntities, findings, placed, LOCATIONS_SHEET_DIRECTION_VERSION),
  });

  it('keeps the affirmative reached-via owner (Codex C12 positive control)', () => {
    const { row, firstDraw, edit } = decisionFor(bridgeDesign(ROUTE, 'An orchard near the stone bridge.'));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: 'mill_yard', partial: ['south_bank'], absent: ['orchard'] });
    expect(firstDraw.split('\n').pop()).toBe('- stone_bridge: only in mill_yard; not in orchard; in south_bank only the small opening or endpoint its description requires.');
    expect(ownLine(edit, 'stone_bridge')).toBe('Draw stone_bridge only in mill_yard, once and complete. Remove every other depiction of it from orchard, including cropped, partial and background copies and look-alikes of the same kind; reframe each of those views so it stays just outside the picture and paint that view\'s own terrain there. In south_bank keep only the small opening or endpoint of this same feature that its description requires.');
  });

  it.each([
    ['negated access', 'The mill yard cannot be reached via the stone bridge. The stone bridge is out of view from the yard.'],
    ['a route followed by its camera constraint', 'The mill yard is reached via the stone bridge. The stone bridge must stay out of view from the yard.'],
    ['a route whose view never sees the landmark', 'The mill yard is reached via the stone bridge, which can never be seen from the yard.'],
  ])('never gives the reached view the landmark for %s (Codex C12), in the first draw and in the edit', (_name, yard) => {
    const { row, firstDraw, edit } = decisionFor(bridgeDesign(yard, 'An orchard near the stone bridge.'));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['mill_yard'], main: 'south_bank' });
    expect(firstDraw).toBe('');
    expect(edit).toContain(yard);
    expect(ownLine(edit, 'stone_bridge')).toBe(HISTORICAL);
    expect(edit).not.toMatch(/stone_bridge (?:only )?in mill_yard/);
  });

  it.each([
    ['an off-frame statement', 'The south bank, where the stone bridge is out of view.'],
    ['a negated visibility', 'The stone bridge can never be seen from the south bank.'],
  ])('never gives the placed location the landmark when its own description makes %s', (_name, bank) => {
    const { row, firstDraw, edit } = decisionFor(bridgeDesign(THROUGH, 'An orchard near the stone bridge.', bank));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['south_bank'], main: undefined });
    expect(firstDraw).toBe('');
    expect(ownLine(edit, 'stone_bridge')).toBe('Show one readable main depiction of stone_bridge. Remove other full depictions from the other tiles. Preserve a source-required opening or endpoint as a small partial view of this same connected feature.');
    // A reached view's endpoint cannot stay at a placed location that puts it out of view either.
    const routed = decisionFor(bridgeDesign(ROUTE, 'An orchard near the stone bridge.', bank));
    expect(routed.row).toEqual({ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['south_bank'], main: 'mill_yard' });
    expect(ownLine(routed.edit, 'stone_bridge')).toBe('Show one readable main depiction of stone_bridge in mill_yard. Remove other full depictions from the other tiles. Preserve a source-required opening or endpoint as a small partial view of this same connected feature.');
  });

  it('names the qualified route as the main view when another view leaves the landmark unresolved', () => {
    const { row, edit } = decisionFor(bridgeDesign(ROUTE, 'No path leads to the stone bridge.'));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['orchard'], main: 'mill_yard' });
    expect(ownLine(edit, 'stone_bridge')).toBe('Show one readable main depiction of stone_bridge in mill_yard. Remove other full depictions from the other tiles. Preserve a source-required opening or endpoint as a small partial view of this same connected feature.');
  });

  it('checks every reached view when two views are reached via the landmark', () => {
    const both = bridgeDesign(ROUTE, 'The orchard is reached via the stone bridge.');
    expect(locationLandmarkOwnership(both, placed)).toEqual([{ landmarkId: 'stone_bridge', owner: 'south_bank', partial: ['mill_yard', 'orchard'], absent: [] }]);
    const { row, edit } = decisionFor(bridgeDesign(ROUTE, 'The orchard is reached via the stone bridge. The stone bridge stays out of view from the orchard.'));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['orchard'], main: 'south_bank' });
    expect(ownLine(edit, 'stone_bridge')).toBe(HISTORICAL);
  });

  // C13-F1 (Codex): both candidate checks bind a camera cue (an off-frame phrase or a visibility predicate) to the object it is about. A cue
  // that names another object leaves the decision alone; one about the landmark, or a pronoun or unstated object that may be it, counts.
  it.each([
    ['a camera instruction referring back with "it"', `${ROUTE} Keep it out of frame in this view.`],
    ['a camera instruction with no stated object', `${ROUTE} Keep out of frame.`],
    ['a pronoun that must stay hidden', `${ROUTE} It must stay hidden from view.`],
    ['a pronoun visibility in another sentence', `${ROUTE} It is never visible from the yard.`],
  ])('never gives the reached view the landmark after %s, in the first draw and in the edit', (_name, yard) => {
    const { row, firstDraw, edit } = decisionFor(bridgeDesign(yard, 'An orchard near the stone bridge.'));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['mill_yard'], main: 'south_bank' });
    expect(firstDraw).toBe('');
    expect(edit).toContain(yard);
    expect(ownLine(edit, 'stone_bridge')).toBe(HISTORICAL);
    expect(edit).not.toMatch(/stone_bridge (?:only )?in mill_yard/);
  });

  it.each([
    ['in another sentence', `${ROUTE} Keep the mill gate out of frame in this view.`],
    ['in the route\'s own sentence', 'The mill yard is reached via the stone bridge, with the mill gate out of view.'],
  ])('keeps the qualified route when the camera cue names another object %s (Codex C13 control)', (_name, yard) => {
    const { row, firstDraw, edit } = decisionFor(bridgeDesign(yard, 'An orchard near the stone bridge.'));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: 'mill_yard', partial: ['south_bank'], absent: ['orchard'] });
    expect(firstDraw).toContain('- stone_bridge: only in mill_yard;');
    expect(ownLine(edit, 'stone_bridge')).toMatch(/^Draw stone_bridge only in mill_yard, once and complete\./);
  });

  it('keeps the placed location when another object alone is out of view, in one sentence or two (Codex C13 case)', () => {
    const yard = 'The mill yard is a flat open court around the old mill.';
    const split = decisionFor(bridgeDesign(yard, 'An orchard near the stone bridge.', 'The south bank view shows the whole stone bridge clearly. The mill gate is out of view.'));
    const joined = decisionFor(bridgeDesign(yard, 'An orchard near the stone bridge.', 'The south bank view shows the whole stone bridge clearly, but the mill gate is out of view.'));
    expect(split.row).toEqual({ landmarkId: 'stone_bridge', owner: 'south_bank', partial: [], absent: ['mill_yard', 'orchard'] });
    expect(joined.row).toEqual(split.row);
    expect(joined.firstDraw).toBe(split.firstDraw);
    expect(joined.edit).toBe(split.edit);
    expect(ownLine(joined.edit, 'stone_bridge')).toMatch(/^Draw stone_bridge only in south_bank, once and complete\./);
  });

  it.each([
    ['the landmark itself out of view (Codex C13 control)', 'The south bank view shows the mill gate clearly, but the stone bridge is out of view.'],
    ['a back-reference with "it"', 'The south bank beside the stone bridge. Keep it out of frame.'],
  ])('leaves the placed location unqualified for %s, with no main view named', (_name, bank) => {
    const { row, firstDraw, edit } = decisionFor(bridgeDesign('The mill yard is a flat open court around the old mill.', 'An orchard near the stone bridge.', bank));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['south_bank'], main: undefined });
    expect(firstDraw).toBe('');
    expect(ownLine(edit, 'stone_bridge')).toBe('Show one readable main depiction of stone_bridge. Remove other full depictions from the other tiles. Preserve a source-required opening or endpoint as a small partial view of this same connected feature.');
  });

  it('lets an off-frame back-reference stand in a view that already frames the landmark out, but not a visibility one', () => {
    expect(locationLandmarkOwnership(bridgeDesign(THROUGH, 'An orchard near the stone bridge. Keep it out of view.'), placed)[0])
      .toEqual({ landmarkId: 'stone_bridge', owner: 'south_bank', partial: ['mill_yard'], absent: ['orchard'] });
    expect(locationLandmarkOwnership(bridgeDesign(THROUGH, 'An orchard near the stone bridge. It is visible from the rows.'), placed)[0])
      .toEqual({ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['orchard'], main: 'south_bank' });
  });

  // C14-F1 (Codex): a camera cue is foreign only on affirmative evidence of another subject. Modifiers ("at the bend", "from this angle")
  // are skipped on the way back to the subject, and the cue's effective direction (after a negation) decides agreement.
  it.each([
    ['an angle modifier (Codex C14 case)', 'The mill yard is reached via the stone bridge, which from this angle is out of view.'],
    ['a bare word before the cue', `${ROUTE} Mostly out of view.`],
    ['a possessive pronoun', `${ROUTE} Keep its arch out of frame.`],
  ])('never gives the reached view the landmark when the camera cue\'s subject is not affirmatively another object: %s', (_name, yard) => {
    const { row, firstDraw, edit } = decisionFor(bridgeDesign(yard, 'An orchard near the stone bridge.'));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['mill_yard'], main: 'south_bank' });
    expect(firstDraw).toBe('');
    expect(ownLine(edit, 'stone_bridge')).toBe(HISTORICAL);
    expect(edit).not.toMatch(/stone_bridge (?:only )?in mill_yard/);
  });

  it('keeps the qualified route when a modified noun phrase affirmatively names another object (Codex C14 control)', () => {
    const { row, firstDraw, edit } = decisionFor(bridgeDesign('The mill yard is reached via the stone bridge, with the mill gate at the bend out of view.', 'An orchard near the stone bridge.'));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: 'mill_yard', partial: ['south_bank'], absent: ['orchard'] });
    expect(firstDraw).toContain('- stone_bridge: only in mill_yard;');
    expect(ownLine(edit, 'stone_bridge')).toMatch(/^Draw stone_bridge only in mill_yard, once and complete\./);
  });

  it('never gives the placed location the landmark when a location modifier sits between them and the cue (Codex C14 case)', () => {
    const { row, firstDraw, edit } = decisionFor(bridgeDesign('The mill yard is a flat open court around the old mill.', 'An orchard near the stone bridge.',
      'The stone bridge at the bend is out of view from the south bank.'));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['south_bank'], main: undefined });
    expect(firstDraw).toBe('');
    expect(edit).not.toMatch(/stone_bridge (?:only )?in south_bank/);
  });

  it('reads the effective direction of a negated off-frame cue at the placed location', () => {
    const { row } = decisionFor(bridgeDesign('The mill yard is a flat open court around the old mill.', 'An orchard near the stone bridge.',
      'The south bank, where the stone bridge is never out of view.'));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: 'south_bank', partial: [], absent: ['mill_yard', 'orchard'] });
  });

  it('keeps an agreeing off-frame back-reference and refuses one whose negation asks for visibility (Codex C14 pair)', () => {
    const yard = 'The mill yard is a flat open court around the old mill.';
    const matching = decisionFor(bridgeDesign(yard, 'An orchard near the stone bridge. Keep it out of frame.'));
    expect(matching.row).toEqual({ landmarkId: 'stone_bridge', owner: 'south_bank', partial: [], absent: ['mill_yard', 'orchard'] });
    const opposing = decisionFor(bridgeDesign(yard, 'An orchard near the stone bridge. Make sure it is not out of frame.'));
    expect(opposing.row).toEqual({ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['orchard'], main: 'south_bank' });
    expect(opposing.firstDraw).toBe('');
    expect(opposing.edit).not.toMatch(/Remove every other depiction of it from [^.]*orchard/);
    expect(ownLine(opposing.edit, 'stone_bridge')).toBe(HISTORICAL);
  });

  // C15-F1 (Codex): one boundary contract for the modifier prepositions. Each one ends a noun phrase, so the modifier check always sees it
  // and a possessive inside its phrase ("the river's edge") never makes the cue foreign. Checked for every supported preposition.
  const PREPOSITIONS = [...MODIFIER_PREP];
  it('supports a non-empty modifier set that includes Codex\'s boundary cases', () => {
    expect(PREPOSITIONS).toEqual(expect.arrayContaining(['at', 'along', 'from', 'beyond', 'alongside', 'toward', 'upon']));
  });

  it.each(PREPOSITIONS)('never gives the placed location the landmark through a modifier introduced by "%s"', prep => {
    const bank = `The stone bridge ${prep} the river's edge is out of view from the south bank.`;
    const { row, firstDraw, edit } = decisionFor(bridgeDesign('The mill yard is a flat open court around the old mill.', 'An orchard near the stone bridge.', bank));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['south_bank'], main: undefined });
    expect(firstDraw).toBe('');
    expect(edit).not.toMatch(/stone_bridge (?:only )?in south_bank/);
  });

  it.each(PREPOSITIONS)('never gives the reached view the landmark through a modifier introduced by "%s"', prep => {
    const yard = `The mill yard is reached via the stone bridge, which ${prep} the river's edge is out of view.`;
    const { row, firstDraw, edit } = decisionFor(bridgeDesign(yard, 'An orchard near the stone bridge.'));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: undefined, partial: [], absent: [], unresolved: ['mill_yard'], main: 'south_bank' });
    expect(firstDraw).toBe('');
    expect(edit).toContain(yard);
    expect(ownLine(edit, 'stone_bridge')).toBe(HISTORICAL);
  });

  it.each(PREPOSITIONS)('keeps the reached view when the modified cue names another object ("%s", Codex C15 control)', prep => {
    const { row } = decisionFor(bridgeDesign(`The mill yard is reached via the stone bridge, with the mill gate ${prep} the river's edge out of view.`, 'An orchard near the stone bridge.'));
    expect(row).toEqual({ landmarkId: 'stone_bridge', owner: 'mill_yard', partial: ['south_bank'], absent: ['orchard'] });
  });

  it('keeps the historical route-derived text without the policy (Codex C12 cases)', () => {
    for (const yard of [ROUTE, 'The mill yard cannot be reached via the stone bridge. The stone bridge is out of view from the yard.',
      'The mill yard is reached via the stone bridge. The stone bridge must stay out of view from the yard.']) {
      const before = pictureBookLocationCorrection(bridgeDesign(yard), bridgeEntities, findings, placed);
      expect(ownLine(before, 'stone_bridge')).toBe('Show one readable main depiction of stone_bridge in mill_yard. Remove other full depictions from the other tiles. Preserve a source-required opening or endpoint as a small partial view of this same connected feature.');
    }
  });

  it('without the policy the edit is the historical text for every case', () => {
    for (const yard of [THROUGH, VISIBLE, 'The yard is reached via the stone bridge.']) {
      const value = bridgeDesign(yard);
      const before = pictureBookLocationCorrection(value, bridgeEntities, findings, placed);
      expect(before).not.toContain('Draw stone_bridge only');
      expect(before).toMatch(/Show one readable main depiction of stone_bridge in (?:south_bank|mill_yard)\. Remove other full depictions/);
    }
  });

  // cmwv1j7h's own locations design (its saved first-draw prompt). The first-draw blocks must stay byte-identical to the e48dba08 blocks
  // the passing sheet proof used: the bush is named only as adjacent ("behind the same screening bush") and its later "nest and bush
  // relationship" sentence refers back to that stated relation.
  it('keeps order cmwv1j7h\'s first-draw blocks byte-identical to the blocks its passing proof used', () => {
    const order = {
      ...design as object, props: [],
      locations: [
        { id: 'forest_edge', design: 'Oak woodland at the opening play area in Odem Forest. The fork-topped screening bush separates this view from the nest-side space. Uneven natural ground and scattered oak leaves complete the setting without adding obstacles.' },
        { id: 'nest_site', design: 'Ground-nest space behind the same screening bush. A low oval nest rests directly on the ground among oaks and fallen oak leaves. The small moss clearing is nearby; no barrier or long route separates them. Preserve the nest and bush relationship on every visit.' },
        { id: 'moss_clearing', design: 'A small clearing near the nest, surrounded by oak trees, with the single low green moss mound as its fixed focal object. Keep a shared open viewing and play space around the mound; do not turn it into an artificial trampoline.' },
      ],
      landmarks: [
        { id: 'screening_bush', kind: 'landmark', invariants: [{ attribute: 'kind', value: 'shrub' }, { attribute: 'form', value: 'Rounded foliage with a shallow fork in its upper silhouette' }] },
        { id: 'ground_nest', kind: 'landmark', invariants: [{ attribute: 'kind', value: 'nest' }, { attribute: 'form', value: 'Low shallow oval resting directly on the ground; visually neutral surface without a specified component inventory' }] },
        { id: 'moss_mound', kind: 'landmark', invariants: [{ attribute: 'kind', value: 'mound' }, { attribute: 'form', value: 'Low rounded green moss surface, broad enough for the depicted individual jumps' }] },
      ],
      materialFunction: { entities: [], unspecified: ['ground_nest'], version: 'entity-material-function/v2' },
    } as never;
    const orderPlacements = [
      { entityId: 'screening_bush', relation: 'at', targetId: 'forest_edge' },
      { entityId: 'ground_nest', relation: 'at', targetId: 'nest_site' },
      { entityId: 'moss_mound', relation: 'at', targetId: 'moss_clearing' },
    ];
    const block = locationsSheetDirection(order, orderPlacements);
    expect(createHash('sha256').update(block).digest('hex')).toBe('2a0cdd10964647e7d9f59941e78d97ee7181aab949d0d4c7e99f9aea9a46b2f4');
    expect(block).toContain('- screening_bush: only in forest_edge; not in nest_site, moss_clearing.\n- ground_nest: only in nest_site; not in forest_edge, moss_clearing.\n- moss_mound: only in moss_clearing; not in forest_edge, nest_site.\n');
  });
});

// cmwv1j7h's sheet proof: the ground nest's material is source-unspecified, the image model draws a woven nest and the generic
// re-check of `design:ground_nest` kept the weave.
describe('neutral surfaces (locations-sheet-direction/v1)', () => {
  const material = { version: 'entity-material-function/v2', entities: [], unspecified: ['moss_mound', 'toy_box'] };
  const withMaterial = { ...(design as object), materialFunction: material } as never;
  it('lists only this sheet\'s own unspecified-material landmarks and props', () => {
    const block = locationNeutralSurfaceDirection(withMaterial);
    expect(block.startsWith('\nNEUTRAL SURFACES\n')).toBe(true);
    expect(block).toContain('no visible strands, twigs, weave, braid, planks, bricks, stitches or other construction lines.');
    expect(block).toContain('- moss_mound');
    expect(block).not.toContain('toy_box');
    expect(locationNeutralSurfaceDirection(design)).toBe('');
    expect(locationsSheetDirection(withMaterial, placements)).toBe(locationLandmarkOwnershipDirection(withMaterial, placements) + block);
  });
  it('corrects a neutral surface explicitly under the policy, and keeps the generic re-check without it', () => {
    const requirements = ['design:moss_mound', 'design:screening_bush'];
    const before = pictureBookLocationCorrection(withMaterial, entities, requirements, placements);
    const after = pictureBookLocationCorrection(withMaterial, entities, requirements, placements, LOCATIONS_SHEET_DIRECTION_VERSION);
    expect(before).toContain('Correct design:moss_mound against the fixed drawing data. Preserve all other designs.');
    expect(after).toContain('Repaint moss_mound as a smooth plain form with soft even shading only. Remove every visible strands, twigs, weave, braid, planks, bricks, stitches or other construction lines; keep its shape, size and placement.');
    // A landmark whose material the source specifies keeps the generic re-check.
    expect(after).toContain('Correct design:screening_bush against the fixed drawing data. Preserve all other designs.');
  });
});
