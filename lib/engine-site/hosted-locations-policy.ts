import { z } from 'zod';

export const ENGINE_HOSTED_LOCATIONS_REPAIR = 'hosted-locations-repair/v1' as const;
export const HOSTED_LOCATIONS_EDIT = 'sheet_locations_1' as const;
export const HOSTED_LOCATIONS_REVIEW = 'sheet_locations_1_qa' as const;
export const HOSTED_LOCATIONS_REPAIR_PARENT = 'hosted_locations_repair_parent' as const;
export const HOSTED_LOCATIONS_HELD = 'engine_hosted_locations_sheet_held' as const;
export { LOCATIONS_SHEET_DIRECTION_VERSION as LOCATIONS_SHEET_DIRECTION, LOCATIONS_SHEET_DIRECTION_V2, LOCATIONS_SHEET_DIRECTION_V3,
  locationsSheetDirectionPolicySchema } from '@/lib/personal-wizard/locations-sheet-direction-policy';
export const LOCATION_STATE_PLAN_STEP = { id: 'locations_opening_state', maximumMicroUsd: 600_000 } as const;
export const HOSTED_LOCATIONS_REPAIR_STEPS = [
  { id: HOSTED_LOCATIONS_EDIT, maximumMicroUsd: 650_000 },
  { id: HOSTED_LOCATIONS_REVIEW, maximumMicroUsd: 750_000 },
] as const;

export const hostedLocationsHoldSchema = z.object({
  attempt: z.union([z.literal(0), z.literal(1)]),
  reason: z.enum(['material', 'uncertain', 'safety', 'invalid_review', 'budget', 'unchanged_image']),
  findings: z.array(z.object({
    requirement: z.string().min(1).max(180),
    note: z.string().min(1).max(600),
  }).strict()).max(48),
}).strict();
export type HostedLocationsHold = z.infer<typeof hostedLocationsHoldSchema>;
