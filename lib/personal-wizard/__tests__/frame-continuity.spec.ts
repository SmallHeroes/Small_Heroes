import { describe, expect, it } from 'vitest';
import { previewQualityContextSha } from '@/lib/local-preview-quality';
import { frameContinuityComparison, frameContinuityCorrections, framePhysicalContinuity } from '../frame-continuity';
import type { FrameSweepRow } from '../frame-review-sweep';

const sourceDigest = 'a'.repeat(64), storyboardDigest = 'b'.repeat(64), imageSha = 'c'.repeat(64);
const entity = (id: string, kind: string, currentState: Record<string, string>) => ({ id, kind, currentState });
const structure = (id: string) => entity(id, 'landmark', { kind: 'bridge', design: 'one arched span' });

function context(pageNumber: number, sceneId = 'garden_visit') {
  return { packet: { pageNumber, sourceDigest, storyboardDigest,
    visual: { page: { locationId: 'garden', scene: 'Beside the path', composition: 'wide', childAction: 'looks at the bridge',
      companionAction: 'waits', props: [{ id: 'box', state: 'on the grass' }, { id: 'key', state: 'inside the transparent box' }] },
      continuity: { entities: [entity('box', 'prop', { form: 'transparent box', closure: 'closed' }),
        entity('key', 'prop', { form: 'simple key' }), structure('arched_bridge')] } },
    sequence: { sceneId, relations: [{ entityId: 'key', value: { relation: 'inside', targetId: 'box' } }] },
    moment: { requirements: [{ subject: 'A key inside the box' }] },
  } };
}

function comparison(earlier = context(1)) {
  const row: FrameSweepRow = { pageNumber: earlier.packet.pageNumber, contextSha: previewQualityContextSha(earlier),
    status: 'qa_supported', withheld: false, image: { imageName: 'page_1_0.png', imageSha },
    attempts: [{ attempt: 0, status: 'qa_supported', imageSha, identityScore: 0.9, findings: [] }] };
  return { row, context: earlier };
}

describe('effective physical frame continuity', () => {
  it('binds the closure and the visible contents to the current canon', () => {
    const state = framePhysicalContinuity(context(2));
    expect(state.closedContainers[0]).toMatchObject({ containerId: 'box', state: 'closed', visibleContents: [{ entityId: 'key' }] });
    expect(frameContinuityCorrections(context(2), [], null)).toContain('fitted cap, lid or stopper');
  });

  it('keeps a contained item offstage until it is visible at this instant', () => {
    const frame = context(2);
    frame.packet.visual.continuity.entities = frame.packet.visual.continuity.entities.filter(entity => entity.id !== 'key');
    frame.packet.visual.page.props = frame.packet.visual.page.props.filter(prop => prop.id !== 'key');
    frame.packet.moment.requirements = [];
    expect(framePhysicalContinuity(frame).closedContainers[0].visibleContents).toEqual([]);
    expect(frameContinuityCorrections(frame, [], null)).not.toContain('simple key');
  });

  it('follows the active open state and rejects contradictory override or duplicated relation', () => {
    const frame = context(2);
    frame.packet.visual.continuity.entities[0].currentState.closure = 'open';
    expect(framePhysicalContinuity(frame).closedContainers).toEqual([]);
    expect(() => framePhysicalContinuity(frame, ['box'])).toThrow('frame_continuity_closure_binding');
    frame.packet.sequence.relations.push({ entityId: 'key', value: { relation: 'beside', targetId: 'box' } });
    expect(() => framePhysicalContinuity(frame)).toThrow('frame_continuity_entity_binding');
  });

  it('allows an explicitly selected visible legacy prop to receive a closure', () => {
    const legacy = context(2);
    delete legacy.packet.visual.continuity.entities[0].currentState.closure;
    expect(framePhysicalContinuity(legacy).closedContainers).toEqual([]);
    expect(framePhysicalContinuity(legacy, ['box']).closedContainers).toHaveLength(1);
    expect(() => framePhysicalContinuity(legacy, ['missing'])).toThrow('frame_continuity_closure_binding');
  });

  it('compares only visible instances that are shared with the bound earlier view', () => {
    const frame = context(2), previous = comparison();
    frame.packet.visual.continuity.entities.push(structure('second_bridge'));
    const same = frameContinuityComparison(frame, previous);
    expect(same?.sameInstances).toEqual(['arched_bridge']);
    expect(frameContinuityCorrections(frame, [], same)).toContain('separate IDs');
    frame.packet.visual.continuity.entities = frame.packet.visual.continuity.entities.filter(item => item.id !== 'arched_bridge');
    expect(frameContinuityComparison(frame, previous)).toBeNull();
  });

  it('does not reuse an earlier visit or a different book, even for an identical design', () => {
    expect(frameContinuityComparison(context(2, 'next_visit'), comparison())).toBeNull();
    const frame = context(2);
    frame.packet.sourceDigest = 'd'.repeat(64);
    expect(frameContinuityComparison(frame, comparison())).toBeNull();
  });

  it('rejects a held comparison and a changed comparison context', () => {
    const prior = comparison();
    expect(() => frameContinuityComparison(context(2), { ...prior, row: { ...prior.row, status: 'held' } })).toThrow('frame_continuity_comparison_binding');
    prior.context.packet.sequence.sceneId = 'changed';
    expect(() => frameContinuityComparison(context(2), prior)).toThrow('frame_continuity_comparison_binding');
  });
});
