import { previewQualityContextSha } from '@/lib/local-preview-quality';
import { frameContinuityComparison, frameContinuityCorrections, framePhysicalContinuity, frameRouteFromBook } from './frame-continuity';
import type { AuditionImage } from './simple-book-illustrations';

/**
 * frame-continuity-draw/v1: the ordinary first drawing and fresh redraw of a page carry the frame's own drawing brief and effective
 * physical state (closed containers from the storyboard's own states; one physical object per landmark instance ID), and, when an
 * earlier page of the same scene already passed review and shows the same landmark instances, that page as a fifth render reference
 * ("the same place one moment earlier"). The reviewer judges against the same bound state, so drawing and review share one context.
 */
export { FRAME_CONTINUITY_DRAW } from './frame-continuity-draw-policy';

/** An earlier page of THIS run: its judged context and its chosen, supported image. */
export type ContinuityCandidate = { pageNumber: number; status: string; image: AuditionImage; context: unknown; contextSha: string };

/**
 * The page's continuity frame. The comparison is the latest earlier supported page that shares the scene, location and at least one
 * landmark instance (`frameContinuityComparison`); a page with none still gets its brief and physical state. Owner-chosen closures are
 * never added here: only the storyboard's own `closure` states count.
 */
export function frameContinuityDraw(context: unknown, earlier: readonly ContinuityCandidate[],
  routeBook?: Parameters<typeof frameRouteFromBook>[1]) {
  const physical = framePhysicalContinuity(context);
  let comparison: ReturnType<typeof frameContinuityComparison> = null;
  for (const page of [...earlier].sort((a, b) => b.pageNumber - a.pageNumber)) {
    if (page.status !== 'qa_supported') continue;
    comparison = frameContinuityComparison(context, { context: page.context,
      row: { pageNumber: page.pageNumber, contextSha: page.contextSha, image: { imageName: page.image.imageName, imageSha: page.image.imageSha },
        withheld: false, status: 'qa_supported', attempts: [{ attempt: 0, status: 'qa_supported', imageSha: page.image.imageSha,
          identityScore: null, findings: [] }] } });
    if (comparison) break;
  }
  const reference = comparison?.image ?? null;
  const predecessor = comparison
    ? { pageNumber: comparison.pageNumber, ...comparison.image, authority: 'comparison_only_not_canonical' as const }
    : null;
  const route = routeBook ? frameRouteFromBook(context, routeBook) : undefined;
  const bound = { ...(context as Record<string, unknown>), predecessor, frameContinuity: { ...physical, comparison },
    ...(route ? { frameRoute: route } : {}) };
  const prompt = frameContinuityCorrections(context, [], comparison, route);
  const canonicalPrompt = comparison ? frameContinuityCorrections(context, [], null, route) : prompt;
  return { context: bound, contextSha: previewQualityContextSha(bound), prompt, canonicalPrompt, reference };
}
