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

/**
 * book-storyboard-deferred/legacy: a book-record-continue/v1 book saved before STORYBOARD_DEFERRED_OUTPUT existed. Without the restored
 * board its review disposition is not re-derived here, so this lists every check the SAVED storyboard review did not support, labelled
 * as such (some may be notes that did not hold the board). Undefined when the saved review supports every check; throws on a review that
 * does not have the review shape (the reader maps that to unavailable).
 */
export const BOOK_STORYBOARD_DEFERRED_LEGACY = 'book-storyboard-deferred/legacy' as const;
export type StoryboardDeferredLegacy = { version: typeof BOOK_STORYBOARD_DEFERRED_LEGACY; findingCount: number; findings: z.infer<typeof findingSchema>[] };
const savedCheck = z.object({ category: z.string(), verdict: z.enum(['supported', 'contradiction', 'uncertain']), observation: z.string() }).passthrough();
const savedReview = z.object({ bookChecks: z.array(savedCheck),
  frames: z.array(z.object({ pageNumber: z.number().int().min(0).max(8), checks: z.array(savedCheck) }).passthrough()) }).passthrough();
export function storyboardDeferredLegacy(review: unknown): StoryboardDeferredLegacy | undefined {
  const r = savedReview.parse(review);
  const all = [...r.bookChecks.filter(c => c.verdict !== 'supported').map(c => ({ scope: 'book' as const, ...c })),
    ...r.frames.flatMap(f => f.checks.filter(c => c.verdict !== 'supported').map(c => ({ scope: 'page' as const, pageNumber: f.pageNumber, ...c })))];
  if (!all.length) return undefined;
  return { version: BOOK_STORYBOARD_DEFERRED_LEGACY, findingCount: all.length,
    findings: all.slice(0, MAX_FINDINGS).map(f => ({ scope: f.scope, ...(f.scope === 'page' ? { pageNumber: f.pageNumber } : {}),
      category: f.category.slice(0, 80), verdict: f.verdict, observation: f.observation.slice(0, MAX_OBSERVATION) })) };
}

export function storyboardDeferredRecord(acceptance: StoryboardOwnerAcceptance, boundRepairRefused: boolean): StoryboardDeferredRecord {
  const all = acceptance.acceptedFindings;
  return { version: BOOK_STORYBOARD_DEFERRED_V1, storyboardDigest: String(acceptance.storyboardDigest).slice(0, 128),
    reviewDigest: String(acceptance.reviewDigest).slice(0, 128), boundRepairRefused, findingCount: all.length,
    findings: all.slice(0, MAX_FINDINGS).map(f => ({ scope: f.scope, ...(f.scope === 'page' ? { pageNumber: f.pageNumber } : {}),
      category: String(f.category).slice(0, 80), verdict: String(f.verdict).slice(0, 40), observation: String(f.observation).slice(0, MAX_OBSERVATION) })) };
}
