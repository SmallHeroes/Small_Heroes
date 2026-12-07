import { z } from 'zod';

export const ENTITY_MATERIAL_FUNCTION_V2 = 'entity-material-function/v2' as const;
export type MaterialFunctionPolicy = typeof ENTITY_MATERIAL_FUNCTION_V2;
/**
 * Prospective only (storyboard-requirement-shape/v1): under the claim basis the planner's requirement is two explicit shapes on the wire
 * (show/avoid with entityId and revealPage null; withhold with both set), so a withhold-only field cannot be filled on show/avoid. The
 * compiler's own shape rule is unchanged and stays the check; absent, every schema, instruction, digest and wire byte is the existing one.
 */
export const STORYBOARD_REQUIREMENT_SHAPE_V1 = 'storyboard-requirement-shape/v1' as const;
export type RequirementShapePolicy = typeof STORYBOARD_REQUIREMENT_SHAPE_V1;
/**
 * Prospective only (storyboard-refusal-recovery/v1, needs the claim basis): a drawn-instant relation override that restates the page's own
 * end-of-page ledger value (the frame's only relation override of that entity) cannot change the picture, so the compiler drops and records it
 * like an override of a hidden entity instead of refusing the whole storyboard (storyboard_moments_depicted_noop). Absent, every source, digest,
 * compile and refusal is the existing one.
 */
export const STORYBOARD_REFUSAL_RECOVERY_V1 = 'storyboard-refusal-recovery/v1' as const;
export type RefusalRecoveryPolicy = typeof STORYBOARD_REFUSAL_RECOVERY_V1;
/**
 * Prospective only (storyboard-localized-finding/v1, owner rule 2026-12-07: "a small finding does not stop a whole book"; needs the typed
 * review). Two parts, both general:
 * - a bound repair's frame-direction target (a frame, its composition, a stageable plan field, its drawn instant or its scene relations) may
 *   also restate that SAME frame's page-prop states, so a corrected composition can never be left contradicting the frame's own prop state
 *   (the repair could otherwise change only one of two fields that describe the same visible object);
 * - a review whose blocking issues are all minor (never safety, story or identity) and all confined to ONE story frame (never the cover, never a
 *   book-wide, entity, prop, location or cast ref) admits the board with those issues as notes marked with this version; they travel to every
 *   frame's judge like any accepted note. Anything else blocks exactly as before.
 * Absent, every source, digest, scope, disposition and wire byte is the existing one.
 */
export const STORYBOARD_LOCALIZED_FINDING_V1 = 'storyboard-localized-finding/v1' as const;
export type LocalizedFindingPolicy = typeof STORYBOARD_LOCALIZED_FINDING_V1;
/** Prospective engine contracts only; existing sources/grants have no such field. */
export const engineContinuityOptionsSchema = z.object({ materialFunction: z.literal(true).optional(), companionScale: z.literal(true).optional(),
  materialFunctionPolicy: z.literal(ENTITY_MATERIAL_FUNCTION_V2).optional(), requirementShape: z.literal(STORYBOARD_REQUIREMENT_SHAPE_V1).optional(),
  refusalRecovery: z.literal(STORYBOARD_REFUSAL_RECOVERY_V1).optional(), localizedFinding: z.literal(STORYBOARD_LOCALIZED_FINDING_V1).optional(),
  sourceConcurrency:z.literal(true).optional(), sceneRelations:z.literal(true).optional(), workpieceEdges:z.literal(true).optional() })
  .strict().refine(v => Object.keys(v).length > 0 && (!v.materialFunctionPolicy || v.materialFunction === true) && (!v.workpieceEdges || v.sceneRelations === true && v.sourceConcurrency === true));
export type EngineContinuityOptions = z.infer<typeof engineContinuityOptionsSchema>;
/** Prospective native binding only: no cycle, grant, paid allowance or historical upgrade. */
export const NATIVE_BOOK_CONTINUITY_VERSION = 'native-book-continuity/v1' as const;
export const nativeBookContinuitySchema = z.object({version:z.literal(NATIVE_BOOK_CONTINUITY_VERSION),
  sample:z.array(z.number().int().min(1).max(8)).min(1).max(2).refine(a=>a.every((n,i)=>i===0||n>a[i-1]),'sample must be distinct and ascending')}).strict();
/** The whole native book names no sample: every frame is drawn. Accepted only by the contracts below, never by a sampled trial. */
export const nativeWholeBookContinuitySchema = z.object({version:z.literal(NATIVE_BOOK_CONTINUITY_VERSION),wholeBook:z.literal(true)}).strict();
export type NativeBookContinuity = z.infer<typeof nativeBookContinuitySchema>|z.infer<typeof nativeWholeBookContinuitySchema>;
/** Explicit caller authority, never inferred from a saved marker. All three contracts travel together in the native mode. */
export const storyboardContinuityAdmissionSchema = z.object({instanceDistinctionContract:z.literal(true),
  engineContinuity:z.object({materialFunction:z.literal(true),companionScale:z.literal(true),sourceConcurrency:z.literal(true).optional()}).strict()}).strict();
export type StoryboardContinuityAdmission = z.infer<typeof storyboardContinuityAdmissionSchema>;
export function nativeBookContinuityContracts(value?: NativeBookContinuity): StoryboardContinuityAdmission | undefined {
  if(value===undefined)return undefined;
  if('wholeBook' in value)nativeWholeBookContinuitySchema.parse(value);else nativeBookContinuitySchema.parse(value);
  return {instanceDistinctionContract:true,engineContinuity:{materialFunction:true,companionScale:true}};
}
export function assertEngineContinuityOptions(value: unknown, instances?: true): EngineContinuityOptions | undefined {
  if (value === undefined) return undefined;
  const p=engineContinuityOptionsSchema.safeParse(value);
  if (!p.success || p.data.materialFunction && instances !== true) throw Error('personal_storyboard_engine_continuity_policy');
  return p.data;
}
