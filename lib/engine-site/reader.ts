import 'server-only';
import type { PrismaClient } from '@prisma/client';
import type { ReaderBookPayload } from '@/lib/reader-book-source';
import { identifierSchema, bookDigest, engineSiteFail } from './contract';
import { loadEngineOrderSnapshot } from './personal-jobs';
import { parseEngineCheckpoint } from './durable-worker';
import { requireRegisteredEngineAuthority } from './order-meter';
import { loadEnginePrivateAsset, readEnginePrivateBytes } from './private-assets';
import { validateEngineMaterializedBook, validateQaFrameRepairBook, validateQaFrameSweepBook, type EngineMaterializedBook } from './materialize';
import type { EnginePrivateStorage } from './private-storage';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaScope } from './qa-order-policy';
import { QA_FRAME_SWEEP_BOOK, QA_FRAME_SWEEP_COMPLETE } from './qa-frame-sweep-policy';
import { QA_FRAME_REPAIR_BOOK, QA_FRAME_REPAIR_COMPLETE } from './qa-frame-repair-policy';

export function engineReaderEnabled(env: Readonly<Record<string, string | undefined>> = process.env) { return env.ENGINE_SITE_READER_ENABLED === 'true'; }
/** Stable session user IDs, supplied by deployment configuration. No client-supplied actor or shared secret. */
export function engineOperatorIds(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
  try { const ids = JSON.parse(env.ENGINE_SITE_OPERATOR_USER_IDS ?? '[]');
    return Array.isArray(ids) && ids.length <= 30 && ids.every(id => identifierSchema.safeParse(id).success) ? ids : []; } catch { return []; }
}
export function engineQaCanReadFrameSweep(actorId: string, origin: string) {
  const qa = engineQaScope();
  return qa?.payment === 'fake' && qa.parentId === actorId && qa.origin === origin;
}

export async function loadEngineReaderBook(db: PrismaClient, storage: EnginePrivateStorage, orderId: string, allowFrameSweep = false) {
  const loaded = await loadEngineOrderSnapshot(db, orderId), job = await db.generationJob.findUnique({ where: { orderId } });
  const checkpoint = parseEngineCheckpoint(job?.pipelineCache);
  if (checkpoint.authority.orderId !== orderId || checkpoint.snapshotSha256 !== loaded.inputSha256 || checkpoint.ownerId !== loaded.snapshot.ownerId)
    engineSiteFail('engine_reader_order_changed');
  const sweep = !!checkpoint.authority.qaFrameSweep;
  const repair = !!checkpoint.authority.qaFrameRepair;
  if (sweep && (!allowFrameSweep || loaded.order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER ||
      !engineOrderPaymentAccepted(loaded.order, loaded.order.wizardSession?.sessionId) ||
      loaded.order.status !== 'needs_human_qa' || loaded.order.lastError !== (repair ? QA_FRAME_REPAIR_COMPLETE : QA_FRAME_SWEEP_COMPLETE) ||
      checkpoint.phase !== 'operator')) engineSiteFail('engine_reader_not_materialized');
  await db.$transaction(tx => requireRegisteredEngineAuthority(tx, checkpoint.authority));
  const read = async (name: string) => {
    const id = checkpoint.outputs[name]; if (!id) engineSiteFail('engine_reader_not_materialized');
    const asset = await loadEnginePrivateAsset(db, id);
    if (asset.ownerId !== checkpoint.ownerId || asset.draftId !== checkpoint.draftId || asset.orderId !== orderId || asset.kind !== 'receipt')
      engineSiteFail('engine_reader_order_changed');
    return JSON.parse((await readEnginePrivateBytes(storage, asset)).toString('utf8'));
  };
  const bytes = await read(repair ? QA_FRAME_REPAIR_BOOK : sweep ? QA_FRAME_SWEEP_BOOK : 'materialized_book');
  const diagnostic = repair ? validateQaFrameRepairBook({ checkpoint }, bytes, await read(QA_FRAME_SWEEP_BOOK))
    : sweep ? validateQaFrameSweepBook({ checkpoint }, bytes) : null;
  const book = diagnostic?.book ?? validateEngineMaterializedBook({ checkpoint }, bytes);
  return { ...loaded, job: job!, checkpoint, book, bookSha256: bookDigest(book.manifest), ...(diagnostic ? { diagnostic: diagnostic.report } : {}),
    ...(diagnostic && 'reviews' in diagnostic ? { repairReviews: diagnostic.reviews } : {}) };
}
export type EngineReaderContext = Awaited<ReturnType<typeof loadEngineReaderBook>>;
/** Same current-policy/history/byte-bound publication predicate used by the outbox send CAS. */
export async function engineFamilyBookReady(db: PrismaClient, context: EngineReaderContext): Promise<boolean> {
  if (context.checkpoint.authority.qaFrameSweep) return false;
  return (await import('./fulfillment')).readEngineFamilyReady(db, context);
}
export function engineReaderPayload(orderId: string, book: EngineMaterializedBook, preview: boolean): ReaderBookPayload {
  const assetUrl = (id: string) => `/api/engine-site/v1/books/${encodeURIComponent(orderId)}/assets/${id}${preview ? '?preview=1' : ''}`;
  return { id: orderId, status: 'ready', childName: book.childName, storyLength: 'short', powerCard: null,
    book: { title: book.title, coverText: book.title, narrationVoiceId: book.voiceId, pages: book.pages.map(p => ({ pageNumber: p.pageNumber, text: p.text,
      title: p.pageNumber === 0 ? book.title : null, isCover: p.pageNumber === 0, narrationText: p.text,
      imageUrl: assetUrl(p.image.assetId), presentationImageUrl: assetUrl(p.image.assetId), audioUrl: assetUrl(p.audio.assetId),
      layout: 'standard', illustrationAspect: 'portrait', textTreatment: 'standard' })) } };
}
