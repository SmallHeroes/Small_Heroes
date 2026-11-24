import { describe, expect, it } from 'vitest';
import { locationLandmarkOwnership, locationLandmarkOwnershipDirection, locationNeutralSurfaceDirection, locationsSheetDirection,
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
