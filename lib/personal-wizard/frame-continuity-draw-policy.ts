/** frame-continuity-draw/v1: see `frame-continuity-draw.ts`. Kept dependency-free so the order contract can name it. */
export const FRAME_CONTINUITY_DRAW = 'frame-continuity-draw/v1' as const;
export const FRAME_ROUTE_DRAW = 'frame-continuity-draw/v2' as const;
export const FRAME_CONTINUITY_DRAW_POLICIES = [FRAME_CONTINUITY_DRAW, FRAME_ROUTE_DRAW] as const;
export type FrameContinuityDrawPolicy = typeof FRAME_CONTINUITY_DRAW_POLICIES[number];

export function isFrameContinuityDrawPolicy(value: unknown): value is FrameContinuityDrawPolicy {
  return value === FRAME_CONTINUITY_DRAW || value === FRAME_ROUTE_DRAW;
}
