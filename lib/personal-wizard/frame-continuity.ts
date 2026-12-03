import { z } from 'zod';
import { canonicalize } from '@/lib/canonical-json';
import { CINEMATIC_COVERAGE } from './cinematic-coverage';
import { previewQualityContextSha } from '@/lib/local-preview-quality';
import { FRAME_ART_LETTERING, frameDrawingBrief, type FrameSweepRow } from './frame-review-sweep';

export const FRAME_CONTINUITY_VERSION = 'frame-continuity/v1' as const;
const id = z.string().regex(/^[a-z][a-z0-9_]{0,49}$/);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const entity = z.object({ id, kind: z.string(), currentState: z.record(z.string()) });
const frame = z.object({ sourceDigest: sha, storyboardDigest: sha, pageNumber: z.number().int().nonnegative(),
  visual: z.object({
    page: z.object({ locationId: id, props: z.array(z.object({ id, state: z.string() })) }),
    continuity: z.object({ entities: z.array(entity) }),
  }),
  sequence: z.object({ sceneId: id, relations: z.array(z.object({ entityId: id,
    value: z.object({ relation: z.string(), targetId: id.nullable() }),
  })) }).nullable(),
});

const cameraPacket = z.object({
  cinematicCoverage: z.literal(CINEMATIC_COVERAGE),
  visual: z.object({
    page: z.object({ shot: z.string().min(1), angle: z.string().min(1), composition: z.string().trim().min(1) }),
    continuity: z.object({ page: z.object({ visibleLocationIds: z.array(id) }) }),
  }),
});

function cameraKey(packet: z.infer<typeof cameraPacket>) {
  return JSON.stringify(canonicalize({
    ...packet.visual.page,
    visibleLocationIds: [...packet.visual.continuity.page.visibleLocationIds].sort(),
  }));
}

type Packet = z.infer<typeof frame>;
type ApprovedComparison = { row: FrameSweepRow; context: unknown };

function framePacket(raw: unknown) {
  const context = raw as { packet?: unknown } | null;
  const parsed = frame.parse(context?.packet);
  const relations = parsed.sequence?.relations ?? [];
  const unique = (ids: string[]) => new Set(ids).size === ids.length;
  if (!unique(parsed.visual.continuity.entities.map(item => item.id)) || !unique(parsed.visual.page.props.map(p => p.id)) ||
      !unique(relations.map(r => r.entityId)))
    throw new Error('frame_continuity_entity_binding');
  return parsed;
}

function shownLandmarks(packet: Packet) {
  return packet.visual.continuity.entities.filter(item => item.kind === 'landmark');
}

/** Same source, same visit, same visible canonical instance IDs. An older view cannot add content to the current frame. */
export function frameContinuityComparison(context: unknown, earlier: ApprovedComparison) {
  const current = framePacket(context), prior = framePacket(earlier.context), row = earlier.row;
  if (row.status !== 'qa_supported' || row.withheld || !row.image || row.pageNumber !== prior.pageNumber ||
      previewQualityContextSha(earlier.context) !== row.contextSha) throw new Error('frame_continuity_comparison_binding');
  if (!current.sequence || !prior.sequence || prior.pageNumber >= current.pageNumber ||
      current.sourceDigest !== prior.sourceDigest || current.storyboardDigest !== prior.storyboardDigest ||
      current.sequence.sceneId !== prior.sequence.sceneId || current.visual.page.locationId !== prior.visual.page.locationId) return null;
  const currentIds = shownLandmarks(current).map(item => item.id);
  const earlierIds = new Set(shownLandmarks(prior).map(item => item.id));
  const currentRaw = (context as { packet: { cinematicCoverage?: unknown } }).packet;
  if (currentRaw.cinematicCoverage === CINEMATIC_COVERAGE) {
    const view = cameraPacket.safeParse(currentRaw);
    const previousView = cameraPacket.safeParse((earlier.context as { packet: unknown }).packet);
    if (!view.success || !previousView.success || cameraKey(view.data) !== cameraKey(previousView.data) ||
        currentIds.length !== earlierIds.size || currentIds.some(id => !earlierIds.has(id))) return null;
  }
  const sameInstances = currentIds.filter(id => earlierIds.has(id));
  return sameInstances.length ? { pageNumber: row.pageNumber, image: row.image, contextSha: row.contextSha, sameInstances } : null;
}

export const closedContainerIdsSchema = z.array(id).max(8).refine(ids => new Set(ids).size === ids.length);

/** All content links come from the frozen sequence at the drawn instant. A hidden object never becomes a render instruction. */
export function framePhysicalContinuity(context: unknown, ownerClosed: readonly string[] = []) {
  const packet = framePacket(context);
  const visible = new Map(packet.visual.continuity.entities.map(item => [item.id, item]));
  const props = new Map(packet.visual.page.props.map(prop => [prop.id, prop]));
  const closed = new Set(closedContainerIdsSchema.parse(ownerClosed));
  const closes = (state?: string) => ['closed', 'sealed', 'unopened'].includes(state?.trim().toLowerCase() ?? '');
  for (const key of closed) {
    const container = visible.get(key);
    if (container?.kind !== 'prop' || !props.has(key) || container.currentState.closure !== undefined && !closes(container.currentState.closure))
      throw new Error('frame_continuity_closure_binding');
  }
  for (const [key, item] of visible) {
    if (item.kind === 'prop' && props.has(key) && closes(item.currentState.closure)) closed.add(key);
  }
  const links = (packet.sequence?.relations ?? []).filter(({ entityId, value }) => value.relation === 'inside' &&
    value.targetId !== null && closed.has(value.targetId) && visible.has(entityId) && entityId !== value.targetId);
  return { version: FRAME_CONTINUITY_VERSION, pageNumber: packet.pageNumber,
    closedContainers: [...closed].sort().map(containerId => ({ containerId,
      state: 'closed' as const, design: visible.get(containerId)!.currentState,
      visibleContents: links.filter(link => link.value.targetId === containerId).map(({ entityId }) =>
        ({ entityId, state: visible.get(entityId)!.currentState, placement: props.get(entityId)?.state ?? null })),
    })),
    landmarks: shownLandmarks(packet).map(item => ({ instanceId: item.id, effectiveState: item.currentState,
      placement: packet.sequence?.relations.find(relation => relation.entityId === item.id)?.value ?? null })),
  };
}

export function frameContinuityCorrections(context: unknown, ownerClosed: readonly string[],
  comparison: ReturnType<typeof frameContinuityComparison>) {
  const { packet } = context as { packet: { visual: unknown; moment?: unknown } };
  const state = framePhysicalContinuity(context, ownerClosed);
  return [
    frameDrawingBrief(packet.visual, packet.moment),
    'EFFECTIVE PHYSICAL FRAME STATE (data, never labels): ' + JSON.stringify(canonicalize(state)),
    ...(state.closedContainers.length ? [
      'Clearly show an opaque or transparent fitted cap, lid or stopper meeting the whole rim of each required closed container. Do not show an uncovered opening, floating lid or an item protruding through the closure. Show a listed visible contained object entirely inside the closed container, readable through the specified transparent body when appropriate. Use plausible folding or rolling only where it preserves the visible clue. Keep any unlisted contents out of view.',
    ] : []),
    ...(state.landmarks.length ? [
      'Each listed landmark instance ID identifies one physical object. Place all of its visible features, attachments and changes on that same object. The new function or appearance of an existing object does not create a second object. Separate objects with separate IDs or explicit populations still follow the current frame. Keep source-supported growth, lighting, position changes and occlusion at this instant.',
    ] : []),
    ...(comparison ? [
      'SAME-SCENE COMPARISON (data): ' + JSON.stringify(canonicalize({ earlierPage: comparison.pageNumber, sameInstances: comparison.sameInstances })),
      'Use the attached earlier view only for the listed shared instances. Preserve the same physical identity, stable shape and site relationships. Follow this frame for pose, camera, visibility and all changes. Never inherit unrelated or now off-frame objects.',
    ] : []),
    FRAME_ART_LETTERING,
  ].join('\n');
}

export const FRAME_CONTINUITY_REVIEW_RULES = 'Use the effective physical frame state. A required closure must visibly meet the rim, and its listed contents stay fully inside. A shared landmark keeps one physical identity; check that its visible functions, attachments, and story changes all belong to that same instance. These requirements use the existing entity, scene, and unique-landmark IDs. Do not turn a small difference in camera, proportion, or construction detail into a defect unless it changes the action or intended state.';
