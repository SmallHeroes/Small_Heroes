/**
 * storyboard-bound-candidate/v1: the candidate draft of a NEW plan stage (the child binding) made from an accepted storyboard.
 *
 * The self-check resolutions of a diagnosed repair answer THAT repair's diagnosis: they are the accepted plan's own troubleshooting history,
 * validated against its diagnosis and its parent draft. A new plan has no diagnosis, so the self-check compiler rightly refuses resolutions
 * there (storyboard_self_check_resolutions_without_diagnosis). The candidate is the verified accepted draft with ONLY its resolutions emptied:
 * every plan, sequence, moment, claim, event, grounding and design byte is the accepted draft's. The caller keeps the raw draft and its
 * resolutions as history. A draft without resolutions is its own candidate (undefined here: the same object and bytes are used).
 */
export const STORYBOARD_BOUND_CANDIDATE_VERSION = 'storyboard-bound-candidate/v1' as const;

export function storyboardBoundCandidate(draft: unknown): { candidate: unknown; resolutions: unknown[] } | undefined {
  const selfCheck = draft && typeof draft === 'object' ? (draft as { selfCheck?: unknown }).selfCheck : undefined;
  const resolutions = selfCheck && typeof selfCheck === 'object' ? (selfCheck as { resolutions?: unknown }).resolutions : undefined;
  if (!Array.isArray(resolutions) || !resolutions.length) return undefined;
  const candidate = structuredClone(draft) as { selfCheck: { resolutions: unknown[] } };
  candidate.selfCheck.resolutions = [];
  return { candidate, resolutions: structuredClone(resolutions) };
}
