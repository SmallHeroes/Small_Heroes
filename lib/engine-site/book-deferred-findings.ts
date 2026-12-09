import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { NATIVE_RESIDUAL_REPORT, PAGE_DELIVERY_LADDER } from '@/lib/personal-wizard/saved-page-recovery-policy';
import type { parseEngineCheckpoint } from './durable-worker';
import { loadEnginePrivateAsset, readEnginePrivateBytes } from './private-assets';
import type { EnginePrivateStorage } from './private-storage';

type Checkpoint = ReturnType<typeof parseEngineCheckpoint>;

const residualSchema = z.object({
  requirement: z.string().max(160), category: z.string().max(80).optional(), impact: z.string().max(40).optional(),
  verdict: z.string().max(40).optional(), note: z.string().max(600),
}).passthrough();
const entrySchema = z.object({
  pageNumber: z.number().int().min(0).max(64), status: z.string().max(40), attempt: z.number().int().min(0).max(16).optional(),
  delivery: z.object({ reason: z.string().max(80).optional(), floor: z.string().max(80).optional() }).passthrough().nullable().optional(),
  identityScore: z.number().nullable().optional(), landmarkUnverified: z.unknown().optional(), scaleTolerated: z.boolean().optional(),
  residuals: z.array(residualSchema).max(40),
}).passthrough();
const reportSchema = z.object({ version: z.literal(PAGE_DELIVERY_LADDER), residualReport: z.array(entrySchema).max(64) }).passthrough();

export type BookDeferredPage = {
  pageNumber: number; status: string; attempt: number | null; deliveryReason: string | null; floor: boolean; identityScore: number | null;
  landmarkUnverified: boolean; scaleTolerated: boolean;
  residuals: Array<{ requirement: string; category: string | null; impact: string | null; note: string }>;
};
export type BookDeferredFindings = { version: typeof PAGE_DELIVERY_LADDER; pages: BookDeferredPage[] } | { version: 'none' } | { version: 'unavailable' };

/**
 * book-deferred-findings/v1: the operator sees what a finished book carried past its own gates (page delivery floors and the
 * non-detail findings each delivered illustration still has), from the order's own residual report. Operator-only: the notes are
 * reviewer text and never reach the reader, the PDF or the parent. No report under the ladder policy means nothing was carried.
 */
export async function readBookDeferredFindings(db: PrismaClient, storage: EnginePrivateStorage, orderId: string,
  checkpoint: Checkpoint): Promise<BookDeferredFindings> {
  if (checkpoint.authority.pageDeliveryPolicy !== PAGE_DELIVERY_LADDER) return { version: 'none' };
  const id = checkpoint.outputs[NATIVE_RESIDUAL_REPORT];
  if (!id) return { version: 'none' };
  try {
    const asset = await loadEnginePrivateAsset(db, id);
    if (asset.orderId !== orderId || asset.ownerId !== checkpoint.ownerId || asset.draftId !== checkpoint.draftId ||
        asset.kind !== 'receipt' || asset.contentType !== 'application/json') return { version: 'unavailable' };
    const raw = JSON.parse((await readEnginePrivateBytes(storage, asset)).toString('utf8'));
    if (raw === null) return { version: 'none' };
    const report = reportSchema.parse(raw);
    return { version: PAGE_DELIVERY_LADDER, pages: report.residualReport.map(entry => ({
      pageNumber: entry.pageNumber, status: entry.status, attempt: entry.attempt ?? null,
      deliveryReason: entry.delivery?.reason ?? null, floor: !!entry.delivery?.floor, identityScore: entry.identityScore ?? null,
      landmarkUnverified: !!entry.landmarkUnverified, scaleTolerated: entry.scaleTolerated === true,
      residuals: entry.residuals.map(r => ({ requirement: r.requirement, category: r.category ?? null, impact: r.impact ?? null, note: r.note })),
    })).sort((a, b) => a.pageNumber - b.pageNumber) };
  } catch { return { version: 'unavailable' }; }
}
