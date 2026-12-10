import 'server-only';
import { canonicalHash } from '@/lib/canonical-json';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { NATIVE_RESIDUAL_REPORT, PAGE_DELIVERY_LADDER, RESIDUAL_REPORT_PAGE_CAP } from '@/lib/personal-wizard/saved-page-recovery-policy';
import type { parseEngineCheckpoint } from './durable-worker';
import { loadEnginePrivateAsset, readEnginePrivateBytes } from './private-assets';
import type { EnginePrivateStorage } from './private-storage';
import { BOOK_RECORD_CONTINUE_V1 } from '@/lib/personal-wizard/book-continue-policy';
import { STORYBOARD_DEFERRED_OUTPUT, storyboardDeferredLegacy, storyboardDeferredSchema, type StoryboardDeferredLegacy,
  type StoryboardDeferredRecord } from './storyboard-deferred-record';

type Checkpoint = ReturnType<typeof parseEngineCheckpoint>;

const residualSchema = z.object({
  requirement: z.string().max(160), category: z.string().max(80).optional(), impact: z.string().max(40).optional(),
  verdict: z.string().max(40).optional(), note: z.string().max(600),
}).passthrough();
// The producer's own bound (RESIDUAL_REPORT_PAGE_CAP) and the book's nine pages (cover 0 + eight spreads), each page at most once.
const entrySchema = z.object({
  pageNumber: z.number().int().min(0).max(8), status: z.string().max(40), attempt: z.number().int().min(0).max(16).optional(),
  imageSha: z.string().regex(/^[a-f0-9]{64}$/),
  delivery: z.object({ reason: z.string().max(80).optional(), floor: z.string().max(80).optional() }).passthrough().nullable().optional(),
  identityScore: z.number().nullable().optional(), landmarkUnverified: z.unknown().optional(), scaleTolerated: z.boolean().optional(),
  residuals: z.array(residualSchema).max(RESIDUAL_REPORT_PAGE_CAP),
  residualCount: z.number().int().min(0).optional(),
}).passthrough().refine(e => e.residualCount === undefined || e.residualCount > e.residuals.length, 'residual_count');
const reportSchema = z.object({ version: z.literal(PAGE_DELIVERY_LADDER), residualReport: z.array(entrySchema).max(9) }).passthrough()
  .refine(r => new Set(r.residualReport.map(e => e.pageNumber)).size === r.residualReport.length, 'residual_page_unique');

export type BookDeferredPage = {
  pageNumber: number; status: string; attempt: number | null; deliveryReason: string | null; floor: boolean; identityScore: number | null;
  landmarkUnverified: boolean; scaleTolerated: boolean; residualCount: number;
  /** verdict: the finding's own certainty ('defect' certain, 'uncertain' a suspicion); null in a report saved without it. */
  residuals: Array<{ requirement: string; category: string | null; impact: string | null; verdict: 'defect' | 'uncertain' | null; note: string }>;
};
export type BookDeferredFindings = { version: typeof PAGE_DELIVERY_LADDER; pages: BookDeferredPage[] } | { version: 'none' } | { version: 'unavailable' };

/**
 * book-deferred-findings/v1: the operator sees what a finished book carried past its own gates (page delivery floors and the
 * non-detail findings each delivered illustration still has), from the order's own residual report. Operator-only: the notes are
 * reviewer text and never reach the reader, the PDF or the parent. No report under the ladder policy means nothing was carried.
 * Each entry must describe the image the book actually delivers for that page (deliveredImages: page number -> image sha256); a report
 * about any other image is unavailable, never shown as this book's findings.
 */
export async function readBookDeferredFindings(db: PrismaClient, storage: EnginePrivateStorage, orderId: string,
  checkpoint: Checkpoint, deliveredImages: ReadonlyMap<number, string>): Promise<BookDeferredFindings> {
  if (checkpoint.authority.pageDeliveryPolicy !== PAGE_DELIVERY_LADDER) return { version: 'none' };
  const id = checkpoint.outputs[NATIVE_RESIDUAL_REPORT];
  if (!id) return { version: 'none' };
  try {
    const asset = await loadEnginePrivateAsset(db, id);
    if (asset.orderId !== orderId || asset.ownerId !== checkpoint.ownerId || asset.draftId !== checkpoint.draftId ||
        asset.kind !== 'receipt' || asset.contentType !== 'application/json') return { version: 'unavailable' };
    return bookDeferredFindingsFrom(JSON.parse((await readEnginePrivateBytes(storage, asset)).toString('utf8')), deliveredImages);
  } catch { return { version: 'unavailable' }; }
}

export type BookStoryboardDeferred = StoryboardDeferredRecord | StoryboardDeferredLegacy | { version: 'none' } | { version: 'unavailable' };
/**
 * book-storyboard-deferred/v2: the storyboard a book-record-continue/v1 book was drawn from (STORYBOARD_DEFERRED_OUTPUT), for the
 * finished-book operator view, bound to the storyboard the delivered book's manifest names (bookStoryboardDigest). 'none' ONLY from a
 * record of this exact board and this exact saved review (reviewSha256) whose review admitted it (held: false). A record of another board or another review, one that does not parse, or one bound to
 * another order is unavailable. A book with no record (saved before it existed) gets the unverified legacy view of its own saved
 * prepared_source review (same board digest required), never 'none'; a missing or unreadable prepared_source is unavailable.
 */
export async function readBookStoryboardDeferred(db: PrismaClient, storage: EnginePrivateStorage, orderId: string,
  checkpoint: Checkpoint, bookStoryboardDigest: string): Promise<BookStoryboardDeferred> {
  if (checkpoint.authority.bookContinuationPolicy !== BOOK_RECORD_CONTINUE_V1) return { version: 'none' };
  const read = async (id: string) => {
    const asset = await loadEnginePrivateAsset(db, id);
    if (asset.orderId !== orderId || asset.ownerId !== checkpoint.ownerId || asset.draftId !== checkpoint.draftId ||
        asset.kind !== 'receipt' || asset.contentType !== 'application/json') throw Error('engine_storyboard_deferred_binding');
    return JSON.parse((await readEnginePrivateBytes(storage, asset)).toString('utf8')) as unknown;
  };
  try {
    // Both views start from the book's own saved prepared_source: its board and its inner review must both name the delivered board.
    const preparedId = checkpoint.outputs.prepared_source;
    if (!preparedId) return { version: 'unavailable' };
    const prepared = await read(preparedId) as { storyboardDigest?: unknown; review?: { storyboardDigest?: unknown } };
    if (prepared.storyboardDigest !== bookStoryboardDigest || prepared.review?.storyboardDigest !== bookStoryboardDigest) return { version: 'unavailable' };
    const id = checkpoint.outputs[STORYBOARD_DEFERRED_OUTPUT];
    if (id) return bookStoryboardDeferredFrom(await read(id), bookStoryboardDigest, canonicalHash(prepared.review));
    return storyboardDeferredLegacy(prepared.review);
  } catch { return { version: 'unavailable' }; }
}
/** A record counts only for the delivered board AND the exact saved review it was derived from (reviewSha256); anything else is unavailable. */
export function bookStoryboardDeferredFrom(raw: unknown, bookStoryboardDigest: string, savedReviewSha256: string): BookStoryboardDeferred {
  const parsed = storyboardDeferredSchema.safeParse(raw);
  if (!parsed.success || parsed.data.storyboardDigest !== bookStoryboardDigest || parsed.data.reviewSha256 !== savedReviewSha256)
    return { version: 'unavailable' };
  return parsed.data.held ? parsed.data : { version: 'none' };
}

/** The pure read of an order's saved residual report against the images its book delivers (null: the ladder carried nothing). */
export function bookDeferredFindingsFrom(raw: unknown, deliveredImages: ReadonlyMap<number, string>): BookDeferredFindings {
  if (raw === null) return { version: 'none' };
  const parsed = reportSchema.safeParse(raw);
  if (!parsed.success || parsed.data.residualReport.some(e => deliveredImages.get(e.pageNumber) !== e.imageSha)) return { version: 'unavailable' };
  return { version: PAGE_DELIVERY_LADDER, pages: parsed.data.residualReport.map(entry => ({
    pageNumber: entry.pageNumber, status: entry.status, attempt: entry.attempt ?? null,
    deliveryReason: entry.delivery?.reason ?? null, floor: !!entry.delivery?.floor, identityScore: entry.identityScore ?? null,
    landmarkUnverified: !!entry.landmarkUnverified, scaleTolerated: entry.scaleTolerated === true,
    residualCount: entry.residualCount ?? entry.residuals.length,
    residuals: entry.residuals.map(r => ({ requirement: r.requirement, category: r.category ?? null, impact: r.impact ?? null,
      verdict: r.verdict === 'defect' ? 'defect' as const : r.verdict === 'uncertain' ? 'uncertain' as const : null, note: r.note })),
  })).sort((a, b) => a.pageNumber - b.pageNumber) };
}
