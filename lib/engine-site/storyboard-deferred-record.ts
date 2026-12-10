import { z } from 'zod';
import type { StoryboardOwnerAcceptance } from '@/lib/personal-wizard/storyboard-owner-acceptance';

/**
 * book-storyboard-deferred/v2: the storyboard a book-record-continue/v1 book was drawn from, saved for EVERY such book beside prepared_source
 * and bound to its exact saved review (reviewSha256)
 * (held: true with its findings, or held: false when the board's review admitted it), so the finished-book operator view never infers the
 * storyboard's state: a missing record means only that the book was saved before the record existed. Derived (never chosen) from the
 * restored board and its saved review (bookContinuationStoryboardAcceptance). Operator-only: observations are reviewer text and never reach
 * the reader, the PDF or the parent. Building it never throws: long text is cut and the list is capped with its full count kept.
 */
// v2 (Codex HOLD 57643120): a new output name and tag, so a receipt written by an earlier local revision is never read or compared.
export const STORYBOARD_DEFERRED_OUTPUT = 'storyboard_record';
export const BOOK_STORYBOARD_DEFERRED_V1 = 'book-storyboard-deferred/v2' as const;
const MAX_FINDINGS = 120, MAX_OBSERVATION = 1200;

const findingSchema = z.object({
  scope: z.enum(['book', 'page']), pageNumber: z.number().int().min(0).max(16).optional(),
  category: z.string().max(80), verdict: z.string().max(40), observation: z.string().max(MAX_OBSERVATION),
}).strict();
type DeferredFinding = z.infer<typeof findingSchema>;
export const storyboardDeferredSchema = z.object({
  version: z.literal(BOOK_STORYBOARD_DEFERRED_V1), storyboardDigest: z.string().regex(/^[a-f0-9]{64}$/), reviewDigest: z.string().max(128),
  /** canonicalHash of the exact saved review (prepared_source.review) the record was derived from; the reader requires it. */
  reviewSha256: z.string().regex(/^[a-f0-9]{64}$/),
  /** The board's review held it and the book continued with it under the owner rule. */
  held: z.boolean(),
  /** The board's one bound repair was refused by the storyboard compiler (its input or its answer), so the held bound board was kept. */
  boundRepairRefused: z.boolean(),
  findingCount: z.number().int().min(0), findings: z.array(findingSchema).max(MAX_FINDINGS),
}).strict().refine(r => r.held
  ? r.findings.length >= 1 && r.findingCount >= r.findings.length
  : r.findingCount === 0 && r.findings.length === 0 && !r.boundRepairRefused, 'held_findings');
export type StoryboardDeferredRecord = z.infer<typeof storyboardDeferredSchema>;

const finding = (f: { scope: 'book' | 'page'; pageNumber?: number; category: string; verdict: string; observation: string }): DeferredFinding => ({
  scope: f.scope, ...(f.scope === 'page' ? { pageNumber: f.pageNumber } : {}),
  category: String(f.category).slice(0, 80), verdict: String(f.verdict).slice(0, 40), observation: String(f.observation).slice(0, MAX_OBSERVATION) });

/** The record of one restored board: its acceptance when its review held it (the book continued past it), otherwise a clean record. */
export function storyboardDeferredRecord(board: { storyboardDigest: string; reviewDigest: string; reviewSha256: string; acceptance?: StoryboardOwnerAcceptance;
  boundRepairRefused: boolean }): StoryboardDeferredRecord {
  const all = board.acceptance?.acceptedFindings ?? [];
  const held = all.length > 0;
  return { version: BOOK_STORYBOARD_DEFERRED_V1, storyboardDigest: String(board.storyboardDigest).slice(0, 128),
    reviewDigest: String(board.reviewDigest).slice(0, 128), reviewSha256: board.reviewSha256, held, boundRepairRefused: held && board.boundRepairRefused,
    findingCount: all.length, findings: all.slice(0, MAX_FINDINGS).map(finding) };
}

/**
 * book-storyboard-deferred/legacy: a book-record-continue/v1 book saved before STORYBOARD_DEFERRED_OUTPUT existed. Its board is not
 * recompiled here, so the saved review is NOT verified against the book and is never read as clean: the view lists every check the saved
 * review did not support (possibly non-blocking notes) and says plainly that this is not a confirmation, even when it lists none. Throws on
 * a review without the review shape (the reader maps that to unavailable). Only the validated fields are copied, never the raw check.
 */
export const BOOK_STORYBOARD_DEFERRED_LEGACY = 'book-storyboard-deferred/legacy' as const;
export type StoryboardDeferredLegacy = { version: typeof BOOK_STORYBOARD_DEFERRED_LEGACY; findingCount: number; findings: DeferredFinding[] };
const savedCheck = z.object({ category: z.string(), verdict: z.enum(['supported', 'contradiction', 'uncertain']), observation: z.string() }).passthrough();
const savedReview = z.object({ bookChecks: z.array(savedCheck),
  frames: z.array(z.object({ pageNumber: z.number().int().min(0).max(16), checks: z.array(savedCheck) }).passthrough()) }).passthrough();
export function storyboardDeferredLegacy(review: unknown): StoryboardDeferredLegacy {
  const r = savedReview.parse(review);
  const pick = (c: z.infer<typeof savedCheck>) => ({ category: c.category, verdict: c.verdict, observation: c.observation });
  const all = [...r.bookChecks.filter(c => c.verdict !== 'supported').map(c => ({ ...pick(c), scope: 'book' as const })),
    ...r.frames.flatMap(f => f.checks.filter(c => c.verdict !== 'supported').map(c => ({ ...pick(c), scope: 'page' as const, pageNumber: f.pageNumber })))];
  return { version: BOOK_STORYBOARD_DEFERRED_LEGACY, findingCount: all.length, findings: all.slice(0, MAX_FINDINGS).map(finding) };
}
