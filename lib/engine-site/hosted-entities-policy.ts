import { hostedLocationsHoldSchema } from './hosted-locations-policy';

/**
 * Prospective, explicitly selected by the hosted QA spend policy at order creation (hosted-sheet-repair/v2).
 * - The props and supporting-cast sheet gets one focused edit of its saved first attempt and one fresh review of the exact edited
 *   image (its own two slots below). Absent: the historical single attempt.
 * - With hosted-locations-repair/v1 also selected, the locations sheet's one edit additionally covers unresolved (uncertain) bound
 *   findings, not only material ones. Its slots are unchanged.
 */
export const ENGINE_HOSTED_SHEET_REPAIR = 'hosted-sheet-repair/v2' as const;
export const HOSTED_ENTITIES_EDIT = 'sheet_entities_1' as const;
export const HOSTED_ENTITIES_REVIEW = 'sheet_entities_1_qa' as const;
export const HOSTED_ENTITIES_REPAIR_PARENT = 'hosted_entities_repair_parent' as const;
export const HOSTED_ENTITIES_HELD = 'engine_hosted_entities_sheet_held' as const;
export const HOSTED_ENTITIES_REPAIR_STEPS = [
  { id: HOSTED_ENTITIES_EDIT, maximumMicroUsd: 650_000 },
  { id: HOSTED_ENTITIES_REVIEW, maximumMicroUsd: 750_000 },
] as const;

/** The same bounded hold record as the locations sheet: the attempt, the reason and the material requirement/note pairs. */
export const hostedEntitiesHoldSchema = hostedLocationsHoldSchema;
