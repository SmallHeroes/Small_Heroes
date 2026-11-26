import { z } from 'zod';
import { storyPlanningReceiptSchema } from './story-planning-contract';

// Whole-story planning data, NOT a render contract or approved story source.
const line = z.string().trim().min(1).max(700);
export const personalStoryPlanSchema = z.object({
  requestId: z.string(),
  title: line,
  childGoal: line,
  companionWant: line,
  comicPromise: line,
  resilience: z.object({
    mode: z.enum(['chosen_topic', 'adventure_only']),
    // Editorial evidence proposed by the writer, not proof of psychological benefit.
    moments: z.array(z.object({
      pageNumber: z.number().int(),
      childChoice: line,
      whatHelps: line,
    }).strict()).min(1).max(4),
  }).strict(),
  beats: z.array(z.object({
    pageNumber: z.number().int(),
    location: line,
    transitionReason: line,
    childAction: line,
    companionAction: line,
    consequence: line,
    factIds: z.array(z.string()).max(8),
    continuity: line,
  }).strict()).min(8).max(16),
  ending: line,
}).strict();

export const personalManuscriptSchema = z.object({
  requestId: z.string(),
  planDigest: z.string(),
  title: z.string().trim().min(1).max(120),
  pages: z.array(z.object({
    pageNumber: z.number().int(),
    text: z.string().trim().min(20).max(1500),
  }).strict()).min(8).max(16),
}).strict();

export type PersonalStoryPlan = z.infer<typeof personalStoryPlanSchema>;
export type PersonalManuscript = z.infer<typeof personalManuscriptSchema>;
export type StoryUsage = { inputTokens: number; outputTokens: number } | null;
// Plan-only model HOLD. Never admitted as a manuscript or render source.
export const storyPlanningHoldSchema = z.object({
  version: z.literal('personal-story-plan-hold/diagnostic-v1'), status: z.literal('planning_held'),
  requestId: z.string().min(1), plan: personalStoryPlanSchema,
  planDigest: z.string().regex(/^[a-f0-9]{64}$/),
  displayPages: z.union([z.literal(16), z.literal(24), z.literal(32)]),
  containsFixtureData: z.boolean(), planning: storyPlanningReceiptSchema, runtimeEligible: z.literal(false),
}).strict().superRefine((result, ctx) => {
  const count = result.displayPages / 2, selection = result.planning.selection;
  const checks = Object.values(selection.outlineChecks);
  const used = new Set(result.plan.beats.flatMap(beat => beat.factIds));
  const selected = selection.candidates.find(candidate => candidate.id === selection.selectedId);
  if (result.plan.requestId !== result.requestId || result.planning.sourcePlanDigest !== result.planDigest ||
      result.plan.beats.length !== count || result.plan.beats.some((beat, i) => beat.pageNumber !== i + 1) ||
      result.plan.resilience.moments.some(moment => moment.pageNumber < 1 || moment.pageNumber > count) ||
      new Set(result.plan.resilience.moments.map(moment => moment.pageNumber)).size !== result.plan.resilience.moments.length ||
      selection.candidates[0].id !== 'A' || selection.candidates[1].id !== 'B' || !selected ||
      selected.personalFactUses.some(use => !used.has(use.factId)) ||
      checks.some(check => check.evidenceSpreads.some(n => n > count) || new Set(check.evidenceSpreads).size !== check.evidenceSpreads.length) ||
      !selection.outlineChecks.earned_payoff.evidenceSpreads.includes(count) ||
      !checks.some(check => check.outcome === 'needs_work')) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'story_plan_hold_binding' });
  }
});
export type StoryPlanningHold = z.infer<typeof storyPlanningHoldSchema>;
const usageSchema = z.object({ inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() }).strict().nullable();
export const personalStoryResultObjectSchema = z.object({
  status: z.literal('manuscript_preview'),
  requestId: z.string().min(1),
  manuscript: personalManuscriptSchema,
  plan: personalStoryPlanSchema,
  planDigest: z.string().regex(/^[a-f0-9]{64}$/),
  displayPages: z.union([z.literal(16), z.literal(24), z.literal(32)]),
  containsFixtureData: z.boolean(),
  editorialStatus: z.literal('pending_product_review'),
  runtimeEligible: z.literal(false),
  // Archive reading only may omit this. New editing/storyboard require exact current authority.
  characterDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  // Optional only for archived/offline compatibility. Current writer requires it.
  // Bound to the ORIGINAL outline; an editor may legitimately change the final plot.
  planning: storyPlanningReceiptSchema.optional(),
  accounting: z.object({
    model: z.string().min(1), providerCalls: z.number().int().min(0).max(2),
    reservedUsd: z.number().finite().nonnegative(), estimatedUsd: z.number().finite().nonnegative().nullable(),
    usage: z.array(usageSchema).max(2), kind: z.literal('usage_estimate_not_invoice'),
  }).strict(),
}).strict();
function assertStoryResultBinding(result: z.infer<typeof personalStoryResultObjectSchema>, ctx: z.RefinementCtx) {
  const count = result.displayPages / 2;
  if (result.plan.requestId !== result.requestId || result.manuscript.requestId !== result.requestId || result.manuscript.planDigest !== result.planDigest ||
      result.plan.beats.length !== count || result.manuscript.pages.length !== count ||
      result.plan.beats.some((beat, i) => beat.pageNumber !== i + 1) || result.manuscript.pages.some((page, i) => page.pageNumber !== i + 1)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'story_result_binding' });
  }
  if (result.planning && result.planning.sourcePlanDigest !== result.planDigest) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'story_planning_binding' });
  }
}
export const personalStoryResultSchema = personalStoryResultObjectSchema.superRefine(assertStoryResultBinding);
/** Repaired manuscripts use an explicit three-writing-call envelope. The ordinary and archive schemas retain their existing shape. */
export const personalSimpleRepairResultObjectSchema = personalStoryResultObjectSchema.extend({
  accounting: personalStoryResultObjectSchema.shape.accounting.extend({ providerCalls: z.literal(3),
    usage: personalStoryResultObjectSchema.shape.accounting.shape.usage.max(3).length(3) }),
});
export const personalSimpleRepairResultSchema = personalSimpleRepairResultObjectSchema.superRefine(assertStoryResultBinding);
export const personalSimpleContinuationResultObjectSchema = personalSimpleRepairResultObjectSchema.extend({
  accounting: personalSimpleRepairResultObjectSchema.shape.accounting.extend({ providerCalls: z.literal(4),
    usage: personalStoryResultObjectSchema.shape.accounting.shape.usage.max(4).length(4) }),
});
export const personalSimpleContinuationResultSchema = personalSimpleContinuationResultObjectSchema.superRefine(assertStoryResultBinding);
export type PersonalStoryResult = z.infer<typeof personalStoryResultSchema>;
