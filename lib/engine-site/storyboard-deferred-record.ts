import { z } from 'zod';
import type { StoryboardOwnerAcceptance } from '@/lib/personal-wizard/storyboard-owner-acceptance';

/**
 * book-storyboard-deferred/v1: the held storyboard a book-record-continue/v1 book was drawn from, saved once beside prepared_source so the
 * finished-book operator view lists it with the page findings. Derived (never chosen) from the order's own standing acceptance
 * (bookContinuationStoryboardAcceptance of the restored board and its saved review). Operator-only: observations are reviewer text and never
 * reach the reader, the PDF or the parent. Building it never throws: long text is cut and the list is capped with its full count kept.
 */
export const STORYBOARD_DEFERRED_OUTPUT = 'storyboard_deferred';
export const BOOK_STORYBOARD_DEFERRED_V1 = 'book-storyboard-deferred/v1' as const;
const MAX_FINDINGS = 120, MAX_OBSERVATION = 1200;

const findingSchema = z.object({
  scope: z.enum(['book', 'page']), pageNumber: z.number().int().min(0).max(8).optional(),
  category: z.string().max(80), verdict: z.string().max(40), observation: z.string().max(MAX_OBSERVATION),
}).strict();
export const storyboardDeferredSchema = z.object({
  version: z.literal(BOOK_STORYBOARD_DEFERRED_V1), storyboardDigest: z.string().max(128), reviewDigest: z.string().max(128),
  /** The board's one bound repair was refused by the storyboard compiler (its input or its answer), so the held bound board was kept. */
  boundRepairRefused: z.boolean(),
  findingCount: z.number().int().min(1), findings: z.array(findingSchema).min(1).max(MAX_FINDINGS),
}).strict().refine(r => r.findingCount >= r.findings.length, 'finding_count');
export type StoryboardDeferredRecord = z.infer<typeof storyboardDeferredSchema>;

export function storyboardDeferredRecord(acceptance: StoryboardOwnerAcceptance, boundRepairRefused: boolean): StoryboardDeferredRecord {
  const all = acceptance.acceptedFindings;
  return { version: BOOK_STORYBOARD_DEFERRED_V1, storyboardDigest: String(acceptance.storyboardDigest).slice(0, 128),
    reviewDigest: String(acceptance.reviewDigest).slice(0, 128), boundRepairRefused, findingCount: all.length,
    findings: all.slice(0, MAX_FINDINGS).map(f => ({ scope: f.scope, ...(f.scope === 'page' ? { pageNumber: f.pageNumber } : {}),
      category: String(f.category).slice(0, 80), verdict: String(f.verdict).slice(0, 40), observation: String(f.observation).slice(0, MAX_OBSERVATION) })) };
}
