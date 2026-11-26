import { z } from 'zod';

/**
 * Prospective, explicitly selected by the hosted QA spend policy. Two derivations from the book's own data shape the hosted locations sheet
 * and its one focused edit:
 * - landmark ownership: from the placement data, the one view that owns each unique landmark and the views that must leave it out (no
 *   cropped, partial or background copy); the edit grants a partial view only in the views the design connects to that landmark;
 * - neutral surfaces: a landmark or prop whose material the source leaves open (entity-material-function/v2 `unspecified`) is drawn, and
 *   corrected, as a plain shape with soft shading and no visible construction (strands, weave, planks...).
 * Absent: the historical prompt and correction, byte-identical.
 */
export const LOCATIONS_SHEET_DIRECTION_VERSION = 'locations-sheet-direction/v1' as const;
/** Keep v1 geography, draw from location inputs alone, and redraw a materially contaminated sheet once. */
export const LOCATIONS_SHEET_DIRECTION_V2 = 'locations-sheet-direction/v2' as const;
export const LOCATIONS_SHEET_DIRECTION_V3 = 'locations-sheet-direction/v3' as const;
export const locationsSheetDirectionPolicySchema = z.enum([
  LOCATIONS_SHEET_DIRECTION_VERSION, LOCATIONS_SHEET_DIRECTION_V2, LOCATIONS_SHEET_DIRECTION_V3,
]);
