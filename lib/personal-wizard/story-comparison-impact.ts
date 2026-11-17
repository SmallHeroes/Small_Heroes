/**
 * story-comparison-impact/v1: the draft-versus-edit comparison also states what a new regression does to the FINISHED story.
 * Prospective and opt-in per order authority. Absent, every packet, wire, schema and materiality decision is the historical one.
 */
export const STORY_COMPARISON_IMPACT_V1 = 'story-comparison-impact/v1' as const;
export type StoryComparisonImpactPolicy = typeof STORY_COMPARISON_IMPACT_V1;
export const FINISHED_STORY_IMPACTS = ['breaks_requirement', 'requirement_still_met', 'not_applicable'] as const;
export type FinishedStoryImpact = typeof FINISHED_STORY_IMPACTS[number];

/** Appended to the comparison packet only. The final-only reading keeps its own unchanged instructions. */
export const STORY_COMPARISON_IMPACT_INSTRUCTIONS = `
Finished-story impact (story-comparison-impact/v1): every finding also returns finishedStoryImpact. The revised version is the book this listener will hear.
For kind new_regression, use breaks_requirement when the revision leaves the finished story failing a need of this brief: the child's own consequential action or felt agency, a followable main want or trouble and its cause, the companion's needed distinctive role, a setup still promised without its payoff or a payoff without its setup, a stated world rule, or safety. Cite the revised passage that shows the failure. Deleting the child's important action or the companion's substantial role is breaks_requirement.
Use requirement_still_met when the revised story still meets that need and the draft only did it more richly, warmly or with an extra beat. Keep that finding, its severity for this listener and its explanation, and say in the explanation which revised passage still carries the need.
For improvement, preference and remaining_problem use not_applicable. finishedStoryImpact never excuses unsafe content, a contradiction or a remaining problem.`;

/** Which impact a finding of this kind may carry under the policy. */
export function finishedStoryImpactAllowed(kind: string, impact: unknown) {
  return kind === 'new_regression' ? impact === 'breaks_requirement' || impact === 'requirement_still_met' : impact === 'not_applicable';
}
