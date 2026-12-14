import 'server-only';
import {closeEnginePaymentProofCases} from './payment-proof-alert';
import type { Prisma, PrismaClient, DeliveryOutbox } from '@prisma/client';
import { z } from 'zod';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { canonicalHash } from '@/lib/canonical-json';
import { enqueueDelivery, hashPayload, deliveryDedupeKey, drainOutbox, type BookReadyPayload, type CasResult } from '@/lib/generation-chunked/delivery-outbox';
import { lockOrderForExceptionCase, openExceptionCase, fencedOutboxTerminalWithException } from '@/lib/generation-chunked/exception-case';
import type { sendBookReadyEmail } from '@/backend/lib/email';
import { bookDigest, authorityDigest, engineSiteFail, digestSchema } from './contract';
import { evaluateAutomaticAcceptance, evaluateLaunchDeliveryGate, launchDeliveryFenceDigest, policyDigest } from './delivery-gate';
import { readEngineOperatorHistoryInTx, recordEngineOperatorDecision } from './operator-review-store';
import { ensureEngineLaunchPolicy, readEngineLaunchPolicy } from './launch-policy';
import { inspectEngineOrderMeter, lockEngineOrder, readEngineAdmissionLedger, requireRegisteredEngineAuthority } from './order-meter';
import { parseEngineCheckpoint } from './durable-worker';
import { admitEngineBookEvidence } from './readmission';
import { engineDeterministicFailure, recordEngineInfrastructureFault, engineRecoveryDue, clearEngineInfrastructureFault, engineRecoveryKey,
  ENGINE_INFRA_MAX_FAILURES } from './failure-policy';
import { loadEnginePrivateAsset, loadEnginePrivateAssetBatch, readEnginePrivateBytes, type EnginePrivateAsset } from './private-assets';
import { decodeEngineAudio,validateEngineNarrationAudio } from './narration';
import { verifyEngineBookAsset } from './materialize';
import { loadEngineReaderBook, type EngineReaderContext } from './reader';
import type { EnginePrivateStorage } from './private-storage';
import { runAtomicOperation, hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { readEngineOperatorHistory } from './operator-review-store';

import { ENGINE_BOOK_SCOPE, engineFulfillmentEnabled } from './lifecycle-config';
import { ENGINE_QA_FAKE_PROVIDER, engineOrderPaymentAccepted, engineQaScope } from './qa-order-policy';
export { ENGINE_BOOK_SCOPE, engineFulfillmentEnabled } from './lifecycle-config';
export function engineSiteOrigin(value = process.env.NEXT_PUBLIC_APP_URL) {
  if (!value) engineSiteFail('engine_site_origin_required'); const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') engineSiteFail('engine_site_origin_invalid');
  return url.origin;
}
const automaticSchema = z.object({ version: z.literal('engine-site-automatic-acceptance/v1'), orderId: z.string(), authoritySha256: digestSchema,
  bookSha256: digestSchema, status: z.enum(['accepted', 'held']), holdReasons: z.array(z.string()) }).strict();
const evidenceSchema = z.object({ version: z.literal('engine-site-readiness/v1'), bookSha256: digestSchema, materializedAssetId: z.string().uuid(),
  automatic: automaticSchema, gateSha256: digestSchema, policySha256: digestSchema, inputVersion: z.number().int(),
  deliveryFenceVersion: z.number().int() }).strict();
type Tx = Prisma.TransactionClient;
/** Verified PayMe sale, or a simulated QA payment inside a valid fake-payment QA scope (never refundable). */
async function enginePaymentAcceptedInTx(db: Tx | PrismaClient, order: Parameters<typeof engineOrderPaymentAccepted>[0] & { wizardSessionId: string | null }) {
  if (order.paymentProvider === 'payme') return Boolean(order.paymeTransactionId);
  const session = order.wizardSessionId ? await db.wizardSession.findUnique({ where: { id: order.wizardSessionId }, select: { sessionId: true } }) : null;
  return engineOrderPaymentAccepted(order, session?.sessionId);
}
const isOwnReviewHold = (reason: string | null) => reason === 'engine_site_hold:operator_review';
function publicationPayload(context: EngineReaderContext, origin: string): BookReadyPayload {
  const readUrl = `${origin}/personal/orders/${encodeURIComponent(context.order.id)}`;
  return { to: context.order.customerEmail, customerName: context.order.customerName || context.book.childName,
    childName: context.book.childName, readUrl, pdfUrl: `${readUrl}#pdf` };
}
async function currentBinding(tx: Tx, c: EngineReaderContext) {
  await lockEngineOrder(tx, c.order.id); await requireRegisteredEngineAuthority(tx, c.checkpoint.authority);
  const order = await tx.order.findUnique({ where: { id: c.order.id } }), job = await tx.generationJob.findUnique({ where: { orderId: c.order.id } });
  const checkpoint = parseEngineCheckpoint(job?.pipelineCache);
  if (!order || !job || order.userId !== c.checkpoint.ownerId || order.storySourceHash !== c.inputSha256 ||
      order.inputVersion !== c.order.inputVersion || checkpoint.outputs.materialized_book !== c.checkpoint.outputs.materialized_book ||
      authorityDigest(checkpoint.authority) !== authorityDigest(c.checkpoint.authority)) engineSiteFail('engine_fulfillment_inputs_changed');
  return { order, job, checkpoint };
}
/** Current policy, decision history, immutable book pointer and readiness are all checked under the same locks as send. */
async function familyReadyInTx(tx: Tx, c: EngineReaderContext, lockPolicy = true) {
  const sent = await tx.deliveryOutbox.findFirst({ where: { orderId: c.order.id, scope: ENGINE_BOOK_SCOPE, status: 'sent', sentAt: { not: null } } });
  const policy = sent ? null : await readEngineLaunchPolicy(tx, lockPolicy);
  const { order, job } = await currentBinding(tx, c);
  if (order.status !== 'ready' || order.manualReviewRequired || order.deliveryHoldReason !== null ||
      !await enginePaymentAcceptedInTx(tx, order) || job.status !== 'done') return null;
  const delivered = await tx.deliveryOutbox.findFirst({ where: { orderId: order.id, scope: ENGINE_BOOK_SCOPE, status: 'sent', sentAt: { not: null } } });
  const readiness = await tx.bookReadiness.findUnique({ where: { orderId_scope: { orderId: order.id, scope: ENGINE_BOOK_SCOPE } } });
  if (readiness?.status !== 'passed' || !readiness.currentManifestId) return null;
  const manifest = await tx.bookReadinessManifest.findUnique({ where: { id: delivered?.manifestId ?? readiness.currentManifestId } });
  if (!manifest || manifest.orderId !== order.id || manifest.scope !== ENGINE_BOOK_SCOPE || manifest.status !== 'passed' || manifest.inputVersion !== order.inputVersion) return null;
  const evidence = evidenceSchema.parse(manifest.evidence);
  if (!delivered && !policy) return null;
  const gate = policy ? evaluateLaunchDeliveryGate({ authority: c.checkpoint.authority, manifest: c.book.manifest, automatic: evidence.automatic, policy,
    history: await readEngineOperatorHistoryInTx(tx, c.checkpoint.authority) }) : null;
  if ((!delivered && !gate?.eligible) || evidence.automatic.status !== 'accepted' || evidence.bookSha256 !== c.bookSha256 || evidence.materializedAssetId !== c.checkpoint.outputs.materialized_book ||
      (!delivered && (!policy || !gate || evidence.policySha256 !== policyDigest(policy) || evidence.gateSha256 !== launchDeliveryFenceDigest(gate))) ||
      evidence.deliveryFenceVersion !== order.deliveryFenceVersion || evidence.inputVersion !== order.inputVersion ||
      manifest.inputsHash !== canonicalHash(evidence)) return null;
  const liability = await tx.exceptionCase.findUnique({ where: { activeKey: `${order.id}:${ENGINE_BOOK_SCOPE}` } });
  if (liability?.status === 'refund_pending' || (liability?.resolution as { refundConfirmed?: boolean } | null)?.refundConfirmed) return null;
  return { order, manifest, evidence, gate };
}
export async function readEngineFamilyReady(db: PrismaClient, context: EngineReaderContext) {
  if (!engineFulfillmentEnabled()) return false;
  try { return !!await db.$transaction(tx => familyReadyInTx(tx, context)); } catch { return false; }
}
export type EngineFulfillmentPorts = { storage: EnginePrivateStorage; origin: string;
  /** qa-book-email-self-send: only the QA Preview workers pass the real sender; without it a ready book waits for the outbox cron. */
  sendBookEmail?: typeof sendBookReadyEmail;
  /** Who publishes the pending email's retry wake: 'caller' = a QA queue wake that publishes it before it acks; default = reconcile. */
  emailRetry?: 'caller';
  /** Synthetic test seams; production always uses the real compiler/raw-evidence admission and media decoder. */
  admit?: typeof admitEngineBookEvidence; decodeAudio?: typeof decodeEngineAudio;
  /** Time slice for resumable admission. The queue and cron leave headroom below their hard function limits. */
  acceptanceBudgetMs?: number;
  now?: () => number;
};
const admissionSchema = z.object({ version: z.literal('engine-site-admission/v1'), automatic: automaticSchema,
  bindings: z.array(z.object({ assetId: z.string().uuid(), sha256: digestSchema, bytes: z.number().int().positive() }).strict()).max(1000) }).strict();

async function checkArchiveInBatches<Item, Result>(items: readonly Item[], check: (item: Item) => Promise<Result>) {
  const results: Result[] = [];
  for (let offset = 0; offset < items.length; offset += 4) {
    // Cap simultaneous private downloads and preserve the previous archive order for refusals.
    const batch = await Promise.allSettled(items.slice(offset, offset + 4).map(check));
    for (const checked of batch) {
      if (checked.status === 'rejected') throw checked.reason;
      results.push(checked.value);
    }
  }
  return results;
}

function admissionInput(c: EngineReaderContext) {
  const cp = c.checkpoint, inputHash = canonicalHash({ authority: authorityDigest(cp.authority), bookSha256: c.bookSha256,
    outputs: cp.outputs, calls: cp.calls }), operationKey = `engine-site/v1/${c.order.id}/admission/${c.bookSha256}`;
  const ids = [...new Set([...Object.values(cp.outputs), ...Object.values(cp.calls).flatMap(x => [x.requestAssetId, ...(x.resultAssetId ? [x.resultAssetId] : [])]),
    ...c.book.pages.flatMap(p => [p.image.assetId, p.audio.assetId]), c.book.pdf.assetId])];
  return { inputHash, operationKey, ids };
}

async function admittedAutomatic(db: PrismaClient, c: EngineReaderContext, ports: EngineFulfillmentPorts) {
  const cp = c.checkpoint, { inputHash, operationKey, ids } = admissionInput(c);
  // Proofs are small binding digests scoped to this invocation. Any later invocation checks the bytes afresh.
  const verified = new Map<string, string>();
  const rememberVerified = (asset: EnginePrivateAsset) => {
    const binding = canonicalHash(asset), previous = verified.get(asset.assetId);
    if (previous && previous !== binding) engineSiteFail('engine_readmission_asset_changed');
    verified.set(asset.assetId, binding);
  };
  const confirmArchiveBytes = async (asset: EnginePrivateAsset) => {
    if (verified.has(asset.assetId)) rememberVerified(asset);
    else await readEnginePrivateBytes(ports.storage, asset, rememberVerified);
  };
  const existing = await db.atomicOperationReceipt.findUnique({ where: { operationKey } });
  let admitted: z.infer<typeof admissionSchema>;
  if (existing) {
    if (existing.kind !== 'engine_site_admission_v1' || existing.payloadHash !== canonicalHash({ inputHash, admitted: (existing.result as any)?.value })) engineSiteFail('engine_readmission_admission_changed');
    const parsed = admissionSchema.safeParse((existing.result as { value?: unknown } | null)?.value);
    if (!parsed.success) engineSiteFail('engine_readmission_admission_changed'); admitted = parsed.data;
  } else {
    const meter = await inspectEngineOrderMeter(db, cp.authority);
    const pages = ports.admit ? await ports.admit(db, ports.storage, c) :
      await admitEngineBookEvidence(db, ports.storage, c, rememberVerified);
    for (const page of c.book.pages) {
      const image = await verifyEngineBookAsset(db, ports.storage, c, page.image, 'page', rememberVerified), metadata = await sharp(image).metadata();
      if (metadata.format !== 'png' || metadata.width !== 1024 || metadata.height !== 1536) engineSiteFail('engine_final_image_invalid');
      const audio = await verifyEngineBookAsset(db, ports.storage, c, page.audio, 'audio', rememberVerified); await (ports.decodeAudio ?? validateEngineNarrationAudio)(audio);
    }
    const pdf = await PDFDocument.load(await verifyEngineBookAsset(db, ports.storage, c, c.book.pdf, 'pdf', rememberVerified));
    if (pdf.getPageCount() !== 9) engineSiteFail('engine_final_pdf_invalid');
    const automatic = evaluateAutomaticAcceptance({ authority: cp.authority, manifest: c.book.manifest,
      frames: pages.map(p => ({ pageNumber: p.pageNumber, attempt: p.chosen, ...(p.delivery ? { delivery: p.delivery } : {}) })), prerequisiteHolds: meter.blocked ? ['engine_meter_blocked'] : [] });
    if (automatic.status !== 'accepted') engineSiteFail('engine_automatic_acceptance_held');
    const bindings = await checkArchiveInBatches(ids, async id => {
      const asset = await loadEnginePrivateAsset(db, id);
      if (asset.ownerId !== cp.ownerId || asset.orderId !== c.order.id || asset.draftId !== cp.draftId) engineSiteFail('engine_readmission_asset_changed');
      await confirmArchiveBytes(asset);
      return { assetId: id, sha256: asset.sha256, bytes: asset.bytes };
    });
    admitted = admissionSchema.parse({ version: 'engine-site-admission/v1', automatic, bindings });
    admitted = admissionSchema.parse(await runAtomicOperation(db, { operationKey, orderId: c.order.id, kind: 'engine_site_admission_v1', payloadHash: canonicalHash({ inputHash, admitted }),
      beforeReceipt: async tx => { await currentBinding(tx, c); }, run: async () => admitted }));
  }
  const expected = [...ids].sort();
  if (canonicalHash(admitted.bindings.map(x => x.assetId).sort()) !== canonicalHash(expected) || admitted.automatic.orderId !== c.order.id ||
      admitted.automatic.bookSha256 !== c.bookSha256 || admitted.automatic.authoritySha256 !== authorityDigest(cp.authority) || admitted.automatic.status !== 'accepted')
    engineSiteFail('engine_readmission_admission_changed');
  await checkArchiveInBatches(admitted.bindings, async pin => {
    const asset = await loadEnginePrivateAsset(db, pin.assetId);
    if (asset.sha256 !== pin.sha256 || asset.bytes !== pin.bytes || asset.orderId !== c.order.id || asset.ownerId !== cp.ownerId)
      engineSiteFail('engine_readmission_asset_changed');
    await confirmArchiveBytes(asset);
  });
  if ((await inspectEngineOrderMeter(db, cp.authority)).blocked) engineSiteFail('engine_automatic_acceptance_held');
  return admitted.automatic;
}
const ACCEPTANCE_PROGRESS_KIND = 'engine_site_acceptance_checkpoint_v1';
const ACCEPTANCE_ARCHIVE_BATCH = 8;
const ACCEPTANCE_TX = { maxWait: 10_000, timeout: 20_000 } as const;
class AcceptanceTimeSliceEnded extends Error {}

async function acceptanceSnapshot(tx: Tx, c: EngineReaderContext, ids: readonly string[], storage: EnginePrivateStorage) {
  const { order, checkpoint } = await currentBinding(tx, c);
  if (admissionInput({ ...c, checkpoint }).inputHash !== admissionInput(c).inputHash)
    engineSiteFail('engine_readmission_admission_changed');
  if (!await enginePaymentAcceptedInTx(tx, order) || !['accept', 'done'].includes(checkpoint.phase))
    engineSiteFail('engine_fulfillment_inputs_changed');

  const photoId = c.snapshot.appearance.kind === 'private_photo' ? c.snapshot.appearance.assetId : null;
  const assetIds = photoId ? [...ids, photoId] : ids;
  const assets = await loadEnginePrivateAssetBatch(tx, assetIds);
  for (const [id, asset] of assets) {
    if (asset.ownerId !== checkpoint.ownerId || asset.draftId !== checkpoint.draftId ||
        (id === photoId ? asset.orderId !== null || asset.kind !== 'child_photo' : asset.orderId !== order.id))
      engineSiteFail('engine_readmission_asset_changed');
  }
  // The application database role has no access to Storage's internal tables. Read the current private
  // object stamps via the same scoped Storage client used for the SHA-checked downloads.
  if (!storage.archiveGenerations) engineSiteFail('engine_private_archive_metadata_unavailable');
  const registered = [...assets.values()];
  const versions = await storage.archiveGenerations(registered.map(asset => asset.key));
  if (versions.length !== registered.length) engineSiteFail('engine_private_archive_incomplete');
  if (versions.some((row, i) => row.name !== registered[i].key || row.size !== registered[i].bytes))
    engineSiteFail('engine_readmission_asset_changed');
  const ledger = await readEngineAdmissionLedger(tx, checkpoint.authority);
  if (ledger.blocked) engineSiteFail('engine_automatic_acceptance_held');
  const fingerprint = canonicalHash({ schema: ACCEPTANCE_PROGRESS_KIND,
    revision: process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.ENGINE_SITE_SOURCE_REVISION ?? null,
    input: admissionInput(c).inputHash, inputVersion: order.inputVersion, ledger: ledger.digest,
    assets: [...assets.values()], versions });
  return { assets, ledger, fingerprint };
}

async function resumableAutomatic(db: PrismaClient, c: EngineReaderContext, ports: EngineFulfillmentPorts, budgetMs: number) {
  const now = ports.now ?? Date.now;
  const stopAt = now() + budgetMs;
  const cp = c.checkpoint, { inputHash, operationKey, ids } = admissionInput(c);
  const readSnapshot = (tx: Tx) => acceptanceSnapshot(tx, c, ids, ports.storage);
  const snapshot = await db.$transaction(readSnapshot, ACCEPTANCE_TX);
  const prefix = `engine-site/v1/${c.order.id}/acceptance/${snapshot.fingerprint}/`;
  const rows = await db.atomicOperationReceipt.findMany({
    where: { orderId: c.order.id, kind: ACCEPTANCE_PROGRESS_KIND, operationKey: { startsWith: prefix } },
  });
  const proof = (step: string) => ({ fingerprint: snapshot.fingerprint, step });
  const completed = new Set(rows.map(row => {
    const step = row.operationKey.slice(prefix.length);
    const value = proof(step);
    if (row.payloadHash !== canonicalHash(value) || canonicalHash(row.result) !== canonicalHash({ value }))
      engineSiteFail('engine_readmission_progress_changed');
    return step;
  }));
  const save = async (step: string) => {
    const value = proof(step);
    await runAtomicOperation(db, {
      operationKey: prefix + step, orderId: c.order.id, kind: ACCEPTANCE_PROGRESS_KIND, payloadHash: canonicalHash(value),
      beforeReceipt: async tx => { await currentBinding(tx, c); },
      validateReplay: async (_tx, previous) => {
        if (canonicalHash(previous) !== canonicalHash(value)) engineSiteFail('engine_readmission_progress_changed');
      },
      run: async tx => {
        await tx.generationJob.updateMany({ where: { orderId: c.order.id, currentStage: 'engine_site_accept' },
          data: { updatedAt: new Date() } });
        return value;
      },
    });
    completed.add(step);
    if (now() >= stopAt) throw new AcceptanceTimeSliceEnded();
  };
  const verified = new Set<string>();
  const checkBytes = async (id: string) => {
    const asset = snapshot.assets.get(id);
    if (!asset) engineSiteFail('engine_readmission_asset_changed');
    if (!verified.has(id)) await readEnginePrivateBytes(ports.storage, asset);
  };

  const bindings = ids.map(id => {
    const { assetId, sha256, bytes } = snapshot.assets.get(id)!;
    return { assetId, sha256, bytes };
  });
  const existing = await db.atomicOperationReceipt.findUnique({ where: { operationKey } });
  let automatic: z.infer<typeof automaticSchema>;
  if (existing) {
    const parsed = admissionSchema.safeParse((existing.result as { value?: unknown } | null)?.value);
    if (!parsed.success || existing.kind !== 'engine_site_admission_v1' || existing.orderId !== c.order.id ||
        existing.payloadHash !== canonicalHash({ inputHash, admitted: parsed.data }) ||
        parsed.data.automatic.orderId !== c.order.id || parsed.data.automatic.authoritySha256 !== authorityDigest(cp.authority) ||
        parsed.data.automatic.bookSha256 !== c.bookSha256 || canonicalHash(parsed.data.bindings) !== canonicalHash(bindings))
      engineSiteFail('engine_readmission_admission_changed');
    automatic = parsed.data.automatic;
  } else {
    const pages = await (ports.admit ?? admitEngineBookEvidence)(db, ports.storage, c, asset => {
      if (canonicalHash(asset) !== canonicalHash(snapshot.assets.get(asset.assetId)))
        engineSiteFail('engine_readmission_asset_changed');
      verified.add(asset.assetId);
    }, { assets: snapshot.assets, results: snapshot.ledger.results, claims: snapshot.ledger.claims,
      progress: { has: step => completed.has(step), save } });
    automatic = evaluateAutomaticAcceptance({ authority: cp.authority, manifest: c.book.manifest,
      frames: pages.map(p => ({ pageNumber: p.pageNumber, attempt: p.chosen, ...(p.delivery ? { delivery: p.delivery } : {}) })), prerequisiteHolds: [] });
  }
  if (automatic.status !== 'accepted') engineSiteFail('engine_automatic_acceptance_held');

  const checkMedia = async (ref: typeof c.book.pdf, kind: 'page' | 'audio' | 'pdf') => {
    const step = `media-${ref.assetId}`;
    if (completed.has(step)) return;
    const bytes = await verifyEngineBookAsset(db, ports.storage, c, ref, kind, asset => {
      if (canonicalHash(asset) !== canonicalHash(snapshot.assets.get(asset.assetId)))
        engineSiteFail('engine_readmission_asset_changed');
      verified.add(asset.assetId);
    });
    if (kind === 'page') {
      const metadata = await sharp(bytes).metadata();
      if (metadata.format !== 'png' || metadata.width !== 1024 || metadata.height !== 1536) engineSiteFail('engine_final_image_invalid');
    } else if (kind === 'audio') {
      await (ports.decodeAudio ?? validateEngineNarrationAudio)(bytes);
    } else if ((await PDFDocument.load(bytes)).getPageCount() !== 9) engineSiteFail('engine_final_pdf_invalid');
    await save(step);
  };
  for (const page of c.book.pages) {
    await checkMedia(page.image, 'page');
    await checkMedia(page.audio, 'audio');
  }
  await checkMedia(c.book.pdf, 'pdf');

  const media = new Set([...c.book.pages.flatMap(page => [page.image.assetId, page.audio.assetId]), c.book.pdf.assetId]);
  const archive = ids.filter(id => !media.has(id));
  for (let offset = 0; offset < archive.length; offset += ACCEPTANCE_ARCHIVE_BATCH) {
    const step = `archive-${offset}`;
    if (completed.has(step)) continue;
    await checkArchiveInBatches(archive.slice(offset, offset + ACCEPTANCE_ARCHIVE_BATCH), checkBytes);
    await save(step);
  }
  const admitted = admissionSchema.parse({ version: 'engine-site-admission/v1', automatic, bindings });
  const stillCurrent = async (tx: Tx) => {
    if ((await readSnapshot(tx)).fingerprint !== snapshot.fingerprint) engineSiteFail('engine_fulfillment_evidence_changed');
  };
  await runAtomicOperation(db, { operationKey, orderId: c.order.id, kind: 'engine_site_admission_v1',
    payloadHash: canonicalHash({ inputHash, admitted }), beforeReceipt: stillCurrent,
    validateReplay: async (tx, previous) => {
      const row = await tx.atomicOperationReceipt.findUnique({ where: { operationKey } });
      if (row?.kind !== 'engine_site_admission_v1' || canonicalHash(previous) !== canonicalHash(admitted))
        engineSiteFail('engine_readmission_admission_changed');
    },
    run: async () => admitted });
  return { automatic, stillCurrent };
}

/** Reconcile a verified paid order whose webhook/redirect lost job creation. No provider call or key read here. */
export async function recoverEnginePaidJob(db: PrismaClient, orderId: string, start: (id: string) => Promise<unknown>, kick: (id: string) => void) {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order || order.frozenProductVersion !== 'engine-site/v1' || !['paid', 'generating'].includes(order.status) ||
      !await enginePaymentAcceptedInTx(db, order) || order.deliveryHoldReason !== null || order.manualReviewRequired)
    return { status: 'ineligible' as const };
  if (!await engineRecoveryDue(db,orderId,'paid_job')) return {status:'retry_scheduled' as const};
  if (!await db.generationJob.findUnique({ where: { orderId } })) {
    try { await start(orderId); } catch { /* Read back a possibly committed job before declaring a failure. */ }
  }
  const durable = await db.generationJob.findUnique({ where: { orderId } });
  if (!durable) return recordEngineInfrastructureFault(db, orderId, 'paid_job', Error('engine_paid_job_not_created'));
  kick(orderId); return { status: 'job_recovered' as const };
}
/** `guard` runs under the Order lock before any receipt; a throw with code engine_send_claim_lost refuses the failure (no receipt). */
export async function failEngineOrder(db: PrismaClient, orderId: string, reason: string, guard?: (tx: Tx) => Promise<void>) {
  return runAtomicOperation(db, { operationKey: `engine-site/v1/${orderId}/terminal-failure`, orderId, kind: 'engine_site_terminal_failure_v1',
    payloadHash: hashOperationPayload({ orderId, version: 'engine-site-terminal-failure/v1' }),
    beforeReceipt: async tx => {
      const o = await lockEngineOrder(tx, orderId);
      await guard?.(tx);
      if (o.deliveryHoldReason !== null && !o.deliveryHoldReason.startsWith('engine_site_hold:')) engineSiteFail('engine_terminal_external_hold');
    }, run: async tx => {
    const order = await lockEngineOrder(tx, orderId);
    if (order.deliveryHoldReason !== null && !order.deliveryHoldReason.startsWith('engine_site_hold:'))
      return { status: 'external_hold' as const };
    const lock = await lockOrderForExceptionCase(tx, orderId); if (!lock) engineSiteFail('engine_order_missing');
    await tx.order.update({ where: { id: orderId }, data: { status: 'failed', manualReviewRequired: true,
      deliveryHoldReason: 'engine_site_hold:failed', lastError: /^engine_[a-z_]+$/.test(reason) ? reason : 'engine_fulfillment_failed',
      deliveryFenceVersion: { increment: 1 } } });
    await closeEnginePaymentProofCases(tx,orderId);
    await tx.bookReadiness.updateMany({ where: { orderId, scope: ENGINE_BOOK_SCOPE }, data: { status: 'blocked', reason: 'engine_site_failed' } });
    await tx.generationJob.updateMany({ where: { orderId }, data: { status: 'failed', currentStage: 'engine_site_terminal', retryable: false,
      lastError: 'engine_site_failed', failedAt: new Date() } });
    await tx.deliveryOutbox.updateMany({ where: { orderId, sendAttempted: false, status: { in: ['scheduled', 'processing', 'delivery_blocked', 'superseded_by_manifest'] } },
      data: { status: 'delivery_revoked', attempts: { increment: 1 }, leaseExpiresAt: null, nextAttemptAt: null, lastError: 'engine_site_failed' } });
    // Only a genuinely paid new order has a refund liability. The existing provider fence owns external money actions.
    const priorCases = await tx.exceptionCase.findMany({ where: { orderId } });
    const existingLiability = priorCases.filter(c => !c.scope.startsWith('engine_site_extra_payment/')&&c.scope!=='engine_site_infrastructure'&&!c.scope.startsWith('engine_site_payment_proof/')).some(c => !['resolved', 'cancelled'].includes(c.status) || c.actionAttemptedAt !== null ||
      c.resolution && typeof c.resolution === 'object' && !Array.isArray(c.resolution) && c.resolution.refundConfirmed === true);
    if (!existingLiability && order.paymentProvider === 'payme' && order.paymeTransactionId) await openExceptionCase(tx, { orderId, scope: ENGINE_BOOK_SCOPE,
      kind: 'quality_failed', reason: /^engine_[a-z_]+$/.test(reason) ? reason : 'engine_fulfillment_failed',
      initialStatus: 'refund_pending', nextActionAt: new Date(), fenceExisting: true }, lock);
    return { status: 'failed' as const };
  } }).catch(error => {
    if (error?.code === 'engine_terminal_external_hold') return { status: 'external_hold' as const };
    if (error?.code === 'engine_send_claim_lost') return { status: 'send_claim_lost' as const };
    if (error?.code === 'engine_book_delivery_started') return { status: 'operator_reconciliation_required' as const };
    throw error;
  });
}
/**
 * A late free read (a stale reconcile whose materialized-book or evidence read fails after another worker sent the email) never fails
 * a book whose delivery began: the same rule recordEngineInfrastructureFault applies to transient faults. Checked under the Order lock,
 * which the send-time CAS also takes, so either the failure commits first (no send) or the send claim did (no failure).
 */
function failUndeliveredEngineOrder(db: PrismaClient, orderId: string, reason: string) {
  return failEngineOrder(db, orderId, reason, async tx => {
    if (await tx.deliveryOutbox.findFirst({ where: { orderId, scope: ENGINE_BOOK_SCOPE, OR: [{ sendAttempted: true }, { status: 'sent' }] } }))
      engineSiteFail('engine_book_delivery_started');
  });
}
export async function reconcileEngineBook(db: PrismaClient, orderId: string, ports: EngineFulfillmentPorts) {
  let result: Awaited<ReturnType<typeof reconcileEngineBookAttempt>> | Awaited<ReturnType<typeof failEngineOrder>> |
    Awaited<ReturnType<typeof recordEngineInfrastructureFault>>;
  // A fault anywhere in the attempt (its first reads included) still reaches the QA follow-up below.
  try { result = await reconcileEngineBookAttempt(db, orderId, ports); }
  catch (error) {
    result = engineDeterministicFailure(error) ? await failUndeliveredEngineOrder(db, orderId, 'engine_acceptance_evidence_failed')
      : await recordEngineInfrastructureFault(db, orderId, 'fulfillment', error);
  }
  // qa-book-email-self-send/v3: on the fake-payment QA Preview a ready (or stalled-in-delivery) book sends its own email. Outside a
  // queue wake (operator approve), whatever is still pending afterwards gets a wake: the email's retry, or, for an approval whose
  // reconcile hit a transient fault, a reconcile retry (Preview has no cron for either). A failed lookup never skips that wake.
  const sendBookEmail = engineQaBookEmailEnvSender(ports);
  if (!sendBookEmail) return result;
  if (result.status === 'ready' || result.status === 'delivery_in_progress') {
    try {
      const order = await db.order.findUnique({ where: { id: orderId }, select: { paymentProvider: true } });
      if (order?.paymentProvider === ENGINE_QA_FAKE_PROVIDER) await drainEngineQaBookEmail(db, orderId, ports, sendBookEmail);
      // A send-time CAS refusal can fail the order (changed bytes), even when a later write of the drain throws; a send-time
      // infrastructure fault can park it for an operator. Report the committed state, not the earlier "ready".
      const committed = (await db.order.findUnique({ where: { id: orderId }, select: { status: true } }))?.status;
      if (committed === 'failed') return { status: 'failed' as const };
      if (committed !== 'ready') return { status: 'operator_reconciliation_required' as const };
    } catch (error) {
      console.error('[engine-qa-book-email]', orderId, error instanceof Error ? error.message.slice(0, 200) : 'unknown');
    }
  }
  if (ports.emailRetry !== 'caller') await scheduleEngineQaFollowUp(db, orderId, result.status);
  return result;
}

const QA_EMAIL_SEND_TIMEOUT_MS = 30_000;
/** Longer than the outbox's last backoff (16 min), so a retry wake is never due before its row. */
const QA_EMAIL_RETRY_MAX_SECONDS = 1800;
/** A row claimed this often without a send stops retrying on its own (a persistent pre-send failure); it stays for an operator. */
export const QA_EMAIL_MAX_CLAIMS = 24;

/**
 * qa-book-email-self-send/v2. Vercel crons do not run on Preview, so on the protected fake-payment QA Preview a ready engine book
 * sends its own email through the same outbox claim, send-time CAS, dedupe idempotency key and fenced terminal as the cron, limited
 * to this order's engine-book row. Returns the sender only for: an explicit port (QA workers + operator approve), VERCEL_ENV=preview,
 * the fake QA payment scope, fulfillment enabled and a qa_fake order. Production never passes the port and keeps the cron only.
 */
function engineQaBookEmailEnvSender(ports: EngineFulfillmentPorts) {
  const sendBookEmail = ports.sendBookEmail;
  return !sendBookEmail || process.env.VERCEL_ENV !== 'preview' || engineQaScope()?.payment !== 'fake' || !engineFulfillmentEnabled() ? null : sendBookEmail;
}
async function engineQaBookEmailSender(db: PrismaClient, orderId: string, ports: EngineFulfillmentPorts) {
  const sendBookEmail = engineQaBookEmailEnvSender(ports);
  if (!sendBookEmail) return null;
  const order = await db.order.findUnique({ where: { id: orderId }, select: { paymentProvider: true } });
  return order?.paymentProvider === ENGINE_QA_FAKE_PROVIDER ? sendBookEmail : null;
}

/** One scoped outbox drain. A failure stays on the outbox row (retry/terminal as usual) and never changes the book's result. */
async function drainEngineQaBookEmail(db: PrismaClient, orderId: string, ports: EngineFulfillmentPorts, sendBookEmail: typeof sendBookReadyEmail) {
  const sendPorts = { storage: ports.storage, origin: ports.origin };
  try {
    return await drainOutbox(db, { limit: 1, only: { orderId, scope: ENGINE_BOOK_SCOPE } }, {
      cas: (row, token, leaseExpiresAt, now) => casEngineClaimSendSlot(db, row, token, leaseExpiresAt, now, sendPorts),
      // A bounded provider call; an answer without a provider message id is not a delivery (e.g. a stub EMAIL_PROVIDER).
      send: async (payload, idempotencyKey) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const sent = await Promise.race([sendBookEmail({ ...payload, idempotencyKey }), new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(Error('engine_qa_email_send_timeout')), QA_EMAIL_SEND_TIMEOUT_MS); })]);
          if (!sent?.providerMessageId?.trim()) throw Error('engine_qa_email_no_provider_message_id');
          return sent;
        } finally { if (timer) clearTimeout(timer); }
      },
      terminal: (row, token, outboxData, kind, reason, now) =>
        fencedOutboxTerminalWithException(db, { row, token, outboxData, kind, reason, now }),
    });
  } catch (error) {
    console.error('[engine-qa-book-email]', orderId, error instanceof Error ? error.message.slice(0, 200) : 'unknown');
    return null;
  }
}

/** Gate + one scoped drain (null when the QA self-send does not apply). */
export async function sendEngineQaBookEmail(db: PrismaClient, orderId: string, ports: EngineFulfillmentPorts) {
  try {
    const sender = await engineQaBookEmailSender(db, orderId, ports);
    return sender ? await drainEngineQaBookEmail(db, orderId, ports, sender) : null;
  } catch (error) {
    console.error('[engine-qa-book-email]', orderId, error instanceof Error ? error.message.slice(0, 200) : 'unknown');
    return null;
  }
}

/**
 * When this ready order's unsent engine-book email is next due, or null when nothing is pending (sent, terminal, no row, or the order
 * is no longer ready). Pending: a scheduled/failed row's retry time, a processing row's lease expiry, or a delivery_blocked row's open
 * infrastructure fault (send or fulfillment, bounded by ENGINE_INFRA_MAX_FAILURES; reconcile rebinds the row). `dueMs` names the
 * pending state: every publisher of its retry wake uses it as the epoch, so they share one queue idempotency key.
 */
export async function engineQaBookEmailRetryDelay(db: PrismaClient, orderId: string, now = new Date()) {
  const [order, row] = await Promise.all([db.order.findUnique({ where: { id: orderId }, select: { status: true, paymentProvider: true } }),
    db.deliveryOutbox.findFirst({ where: { orderId, scope: ENGINE_BOOK_SCOPE } })]);
  if (order?.status !== 'ready' || order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER || !row || row.attempts >= QA_EMAIL_MAX_CLAIMS) return null;
  let due: Date | null | undefined = row.status === 'processing' ? row.leaseExpiresAt
    : row.status === 'scheduled' ? row.nextAttemptAt
    : row.status === 'failed' && row.nextAttemptAt ? row.nextAttemptAt : undefined;
  if (row.status === 'delivery_blocked' && !row.sendAttempted) {
    const faults = await db.wizardSession.findMany({ where: { sessionId: { in: [engineRecoveryKey(orderId, 'send'), engineRecoveryKey(orderId, 'fulfillment')] } } });
    const open = faults.map(f => f.data as { attempts?: number; nextAt?: number } | null)
      .filter(d => d && (d.attempts ?? 0) > 0 && (d.attempts ?? 0) < ENGINE_INFRA_MAX_FAILURES && typeof d.nextAt === 'number')
      .map(d => d!.nextAt!);
    if (open.length) due = new Date(Math.max(...open));
  }
  if (due === undefined) return null;
  const at = due ?? now;
  const seconds = Math.ceil((at.getTime() - now.getTime()) / 1000) + 1;
  return { seconds: Math.min(Math.max(seconds, 2), QA_EMAIL_RETRY_MAX_SECONDS), dueMs: Math.max(1, at.getTime()), claimVersion: row.attempts };
}

/**
 * Outside a queue wake (operator approve): publish the pending email's retry wake, or, when this reconcile ended on a transient fault
 * (an approved book still on its review hold), one reconcile-retry wake. A lost email publish is also recovered by the status kick.
 */
async function scheduleEngineQaFollowUp(db: PrismaClient, orderId: string, status: string) {
  try {
    const transient = ['retry_scheduled', 'busy', 'acceptance_pending'].includes(status);
    if (!transient && !await engineQaBookEmailRetryDelay(db, orderId)) return false;
    const { enqueueEngineQaEmailRetry, enqueueEngineQaReconcileRetry } = await import('./qa-queue');
    return transient ? await enqueueEngineQaReconcileRetry(db, orderId) : await enqueueEngineQaEmailRetry(db, orderId);
  } catch (error) {
    console.error('[engine-qa-book-email-retry]', orderId, error instanceof Error ? error.message.slice(0, 200) : 'unknown');
    return null;
  }
}

async function reconcileEngineBookAttempt(db: PrismaClient, orderId: string, ports: EngineFulfillmentPorts) {
  await ensureEngineLaunchPolicy(db);
  const job = await db.generationJob.findUnique({ where: { orderId } });
  if (!job) return { status: 'preparing' as const };
  if (!await engineRecoveryDue(db, orderId, 'fulfillment')) return { status: 'retry_scheduled' as const };
  const checkpoint = parseEngineCheckpoint(job.pipelineCache);
  if (checkpoint.phase === 'held') return failEngineOrder(db, orderId, 'engine_worker_failed');
  if (job.status === 'failed') return recordEngineInfrastructureFault(db, orderId, 'fulfillment', Error('engine_generation_unknown_failure'));
  if (!['accept', 'done'].includes(checkpoint.phase)) return { status: 'preparing' as const };
  if(await db.deliveryOutbox.findFirst({where:{orderId,scope:ENGINE_BOOK_SCOPE,status:'processing',sendAttempted:true}}))
    return {status:'delivery_in_progress' as const};
  let c: EngineReaderContext;
  try { c = await loadEngineReaderBook(db, ports.storage, orderId); } catch (error) {
    return engineDeterministicFailure(error) ? failUndeliveredEngineOrder(db, orderId, 'engine_materialized_book_unavailable')
      : recordEngineInfrastructureFault(db, orderId, 'fulfillment', error);
  }
  // Successful send is an immutable publication. Policy changes only govern unsent books.
  if (await db.deliveryOutbox.findFirst({ where: { orderId, scope: ENGINE_BOOK_SCOPE, status: 'sent', sentAt: { not: null } } }))
    return { status: await readEngineFamilyReady(db, c) ? 'ready' as const : 'operator_reconciliation_required' as const, bookSha256: c.bookSha256 };
  const history = await readEngineOperatorHistory(db, c.checkpoint.authority);
  if (history[history.length - 1]?.decision === 'reject') return failEngineOrder(db, orderId, 'engine_operator_rejected');
  let automatic: ReturnType<typeof evaluateAutomaticAcceptance>, stillCurrent: ((tx: Tx) => Promise<void>) | undefined;
  try {
    if (ports.acceptanceBudgetMs === undefined) automatic = await admittedAutomatic(db, c, ports);
    else ({ automatic, stillCurrent } = await resumableAutomatic(db, c, ports, ports.acceptanceBudgetMs));
  } catch (error) {
    if (error instanceof AcceptanceTimeSliceEnded) return { status: 'acceptance_pending' as const };
    return engineDeterministicFailure(error) ? failUndeliveredEngineOrder(db, orderId, 'engine_acceptance_evidence_failed')
      : recordEngineInfrastructureFault(db, orderId, 'fulfillment', error);
  }
  if (automatic.status !== 'accepted') return failUndeliveredEngineOrder(db, orderId, 'engine_automatic_acceptance_held');
  // No provider action inside the transaction. A retry after ambiguous commit simply observes this same readiness.
  return db.$transaction(async tx => {
    const policy = await readEngineLaunchPolicy(tx, true), { order, job: freshJob, checkpoint: fresh } = await currentBinding(tx, c);
    // Once the external send has begun, its authorized manifest stays pinned until the send settles.
    // The actual send CAS and this guard share Order/policy locks, including the race after preflight.
    const inFlight=await tx.deliveryOutbox.findFirst({where:{orderId,scope:ENGINE_BOOK_SCOPE,status:'processing',sendAttempted:true}});
    if(inFlight)return {status:'delivery_in_progress' as const,bookSha256:c.bookSha256};
    const liability = await tx.exceptionCase.findUnique({ where: { activeKey: `${orderId}:${ENGINE_BOOK_SCOPE}` } });
    if (liability && !['resolved', 'cancelled'].includes(liability.status)) engineSiteFail('engine_fulfillment_liability_active');
    if (!['generating', 'paid', 'ready', 'needs_human_qa'].includes(order.status) ||
        (order.deliveryHoldReason !== null && !isOwnReviewHold(order.deliveryHoldReason)) ||
        order.manualReviewRequired && !isOwnReviewHold(order.deliveryHoldReason)) engineSiteFail('engine_fulfillment_order_held');
    if (freshJob.lockedBy && freshJob.leaseExpiresAt && freshJob.leaseExpiresAt > new Date()) engineSiteFail('engine_fulfillment_worker_busy');
    await stillCurrent?.(tx);
    await clearEngineInfrastructureFault(tx,orderId,'fulfillment');
    const gate = evaluateLaunchDeliveryGate({ authority: fresh.authority, manifest: c.book.manifest, automatic, policy,
      history: await readEngineOperatorHistoryInTx(tx, fresh.authority) });
    if (gate.holdReasons.includes('operator_rejected')) engineSiteFail('engine_operator_rejected');
    const state = await tx.bookReadiness.findUnique({ where: { orderId_scope: { orderId, scope: ENGINE_BOOK_SCOPE } } });
    const prior = state?.currentManifestId ? await tx.bookReadinessManifest.findUnique({ where: { id: state.currentManifestId } }) : null;
    const evidenceWithoutFence = { version: 'engine-site-readiness/v1' as const, bookSha256: c.bookSha256,
      materializedAssetId: fresh.outputs.materialized_book, automatic, gateSha256: launchDeliveryFenceDigest(gate),
      policySha256: policyDigest(policy), inputVersion: order.inputVersion };
    const old = prior ? evidenceSchema.safeParse(prior.evidence) : null;
    if (old?.success && canonicalHash({ ...old.data, deliveryFenceVersion: 0 }) === canonicalHash({ ...evidenceWithoutFence, deliveryFenceVersion: 0 }) &&
        old.data.deliveryFenceVersion === order.deliveryFenceVersion && (gate.eligible ? order.status === 'ready' : isOwnReviewHold(order.deliveryHoldReason))) {
      // Rotate an unchanged review wait to the back of the free reconciler queue; it must not starve other books.
      await tx.generationJob.update({ where: { orderId }, data: { lastError: null } });
      const intent = await tx.deliveryOutbox.findUnique({ where: { dedupeKey: deliveryDedupeKey(orderId, ENGINE_BOOK_SCOPE, order.fulfillmentVersion) } });
      if (gate.eligible && !intent?.sendAttempted && prior) await enqueueDelivery(tx, { orderId, scope: ENGINE_BOOK_SCOPE, fulfillmentVersion: order.fulfillmentVersion,
        manifestId: prior.id, inputVersion: order.inputVersion, deliveryFenceVersion: order.deliveryFenceVersion, payload: publicationPayload(c, ports.origin), now: new Date() });
      return { status: gate.eligible ? 'ready' as const : 'operator_review' as const, bookSha256: c.bookSha256 };
    }
    const fence = order.deliveryFenceVersion + 1, evidence = evidenceSchema.parse({ ...evidenceWithoutFence, deliveryFenceVersion: fence });
    const latest = await tx.bookReadinessManifest.findFirst({ where: { orderId, scope: ENGINE_BOOK_SCOPE }, orderBy: { revision: 'desc' } });
    const manifest = await tx.bookReadinessManifest.create({ data: { orderId, scope: ENGINE_BOOK_SCOPE, revision: (latest?.revision ?? 0) + 1,
      status: gate.eligible ? 'passed' : 'blocked', inputsHash: canonicalHash(evidence), inputVersion: order.inputVersion,
      evidence: evidence as unknown as Prisma.InputJsonValue, reason: gate.eligible ? null : 'operator_review_required' } });
    await tx.bookReadiness.upsert({ where: { orderId_scope: { orderId, scope: ENGINE_BOOK_SCOPE } },
      create: { orderId, scope: ENGINE_BOOK_SCOPE, status: manifest.status, currentManifestId: manifest.id, reason: manifest.reason },
      update: { status: manifest.status, currentManifestId: manifest.id, reason: manifest.reason } });
    await tx.order.update({ where: { id: orderId }, data: { status: gate.eligible ? 'ready' : 'needs_human_qa',
      manualReviewRequired: !gate.eligible, deliveryHoldReason: gate.eligible ? null : 'engine_site_hold:operator_review', deliveryFenceVersion: fence } });
    fresh.phase = gate.eligible ? 'done' : 'accept';
    await tx.generationJob.update({ where: { orderId }, data: { status: gate.eligible ? 'done' : 'running', currentStage: gate.eligible ? 'done' : 'engine_site_review',
      completedAt: gate.eligible ? new Date() : null, textDone: true, imagesDone: true, audioDone: true, packaged: true,
      pipelineCache: { engineSite: fresh } as unknown as Prisma.InputJsonValue } });
    if (gate.eligible) {
      const existing = await tx.deliveryOutbox.findUnique({ where: { dedupeKey: deliveryDedupeKey(orderId, ENGINE_BOOK_SCOPE, order.fulfillmentVersion) } });
      if (existing?.sendAttempted && (!old?.success || old.data.bookSha256 !== c.bookSha256)) engineSiteFail('engine_changed_book_after_send');
      if (!existing?.sendAttempted) await enqueueDelivery(tx, { orderId, scope: ENGINE_BOOK_SCOPE, fulfillmentVersion: order.fulfillmentVersion,
        manifestId: manifest.id, inputVersion: order.inputVersion, deliveryFenceVersion: fence, payload: publicationPayload(c, ports.origin), now: new Date() });
    }
    return { status: gate.eligible ? 'ready' as const : 'operator_review' as const, bookSha256: c.bookSha256 };
  }, ACCEPTANCE_TX);
}
export async function decideEngineBook(db: PrismaClient, orderId: string, command: { expectedBookSha256: string; expectedPreviousDecisionSha256: string | null;
  expectedPolicySha256: string; idempotencyKey: string; decision: 'approve' | 'reject'; reason: string }, actorId: string, ports: EngineFulfillmentPorts) {
  await ensureEngineLaunchPolicy(db); const c = await loadEngineReaderBook(db, ports.storage, orderId), policy = await readEngineLaunchPolicy(db);
  if (policyDigest(policy) !== command.expectedPolicySha256 || c.bookSha256 !== command.expectedBookSha256) engineSiteFail('engine_operator_book_or_policy_changed');
  await recordEngineOperatorDecision(db, { ...command, authority: c.checkpoint.authority, manifest: c.book.manifest, policy, actorId }, {
    beforeOrderLock: async tx => { if (policyDigest(await readEngineLaunchPolicy(tx, true)) !== policyDigest(policy)) engineSiteFail('engine_operator_policy_changed'); },
    onFreshDecision: async tx => {
      const { order } = await currentBinding(tx, c);
      const liability = await tx.exceptionCase.findUnique({ where: { activeKey: `${orderId}:${ENGINE_BOOK_SCOPE}` } });
      if (liability || order.status === 'failed' || (order.deliveryHoldReason !== null && !isOwnReviewHold(order.deliveryHoldReason))) engineSiteFail('engine_operator_order_held');
      const sent = await tx.deliveryOutbox.findFirst({ where: { orderId, sendAttempted: true } });
      if (sent) engineSiteFail('engine_operator_delivery_started');
      await tx.order.update({ where: { id: orderId }, data: { status: 'needs_human_qa', manualReviewRequired: true,
        deliveryHoldReason: 'engine_site_hold:operator_review', deliveryFenceVersion: { increment: 1 } } });
      await tx.bookReadiness.updateMany({ where: { orderId, scope: ENGINE_BOOK_SCOPE }, data: { status: 'blocked', reason: 'engine_operator_decision_changed' } });
    } });
  if (command.decision === 'reject') return failEngineOrder(db, orderId, 'engine_operator_rejected');
  return reconcileEngineBook(db, orderId, ports);
}
export async function casEngineClaimSendSlot(db: PrismaClient, row: DeliveryOutbox, token: number, leaseExpiresAt: Date, now: Date, ports: EngineFulfillmentPorts): Promise<CasResult> {
  if (!engineFulfillmentEnabled() || row.scope !== ENGINE_BOOK_SCOPE) return 'delivery_blocked';
  // A deterministic failure is committed only by the worker that still holds this row's live claim (row locked under the Order lock):
  // a worker whose lease expired, or whose row a replacement reclaimed and sent, never fails the book.
  const failOwned = async (reason: string): Promise<CasResult> => {
    const failed = await failEngineOrder(db, row.orderId, reason, async tx => {
      const held = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "DeliveryOutbox" WHERE "id" = ${row.id}
        AND "attempts" = ${token} AND "status" = 'processing' AND "leaseExpiresAt" > ${new Date()} FOR UPDATE`;
      if (held.length !== 1) engineSiteFail('engine_send_claim_lost');
    });
    return failed.status === 'send_claim_lost' ? 'lost_lease' : 'delivery_blocked';
  };
  // A transient read fault. Before any provider attempt the row is delivery_blocked and the next reconcile rebinds it (bounded by the
  // infrastructure-fault counter). After one, rebind is refused (sendAttempted), so the claim is kept: the row stays processing and its
  // lease expiry makes it claimable again (bounded by the provider-attempt cap, the idempotency window and the QA claim cap).
  const transientSendFault = async (error: unknown): Promise<CasResult> => {
    if (row.sendAttempted) return 'lost_lease';
    await recordEngineInfrastructureFault(db, row.orderId, 'send', error);
    return 'delivery_blocked';
  };
  let c: EngineReaderContext; try { c = await loadEngineReaderBook(db, ports.storage, row.orderId); }
  catch (error) {
    if (engineDeterministicFailure(error)) return failOwned('engine_send_manifest_unavailable');
    return transientSendFault(error);
  }
  try {
    const assets = [...c.book.pages.flatMap(p => [{ ref: p.image, kind: 'page' as const }, { ref: p.audio, kind: 'audio' as const }]), { ref: c.book.pdf, kind: 'pdf' as const }];
    for (let n = 0; n < assets.length; n += 6) await Promise.all(assets.slice(n, n + 6).map(a => verifyEngineBookAsset(db, ports.storage, c, a.ref, a.kind)));
  } catch (error) {
    if (engineDeterministicFailure(error)) return failOwned('engine_send_assets_changed');
    return transientSendFault(error);
  }
  return db.$transaction(async tx => {
    const ready = await familyReadyInTx(tx, c); if (!ready) return 'delivery_blocked';
    const current = await tx.deliveryOutbox.findUnique({ where: { id: row.id } });
    // The claim must still be live after verification (a fresh clock, not the claim time); the renewed lease starts now.
    const at = new Date();
    if (!current || current.status !== 'processing' || current.attempts !== token || !current.leaseExpiresAt || current.leaseExpiresAt <= at) return 'lost_lease';
    if (current.manifestId !== ready.manifest.id || current.inputVersion !== ready.order.inputVersion || current.deliveryFenceVersion !== ready.order.deliveryFenceVersion) return 'superseded_by_manifest';
    if (hashPayload(current.payload) !== row.payloadHash || current.payloadHash !== row.payloadHash ||
        hashPayload(publicationPayload(c, ports.origin)) !== row.payloadHash ||
        current.dedupeKey !== deliveryDedupeKey(row.orderId, ENGINE_BOOK_SCOPE, ready.order.fulfillmentVersion)) return 'delivery_blocked';
    await clearEngineInfrastructureFault(tx,row.orderId,'send');
    const moved = await tx.deliveryOutbox.updateMany({ where: { id: row.id, attempts: token, status: 'processing', payloadHash: row.payloadHash,
      manifestId: row.manifestId, inputVersion: row.inputVersion, deliveryFenceVersion: row.deliveryFenceVersion }, data: {
        sendAttempted: true, sendAttempts: { increment: 1 }, firstSendAttemptAt: current.firstSendAttemptAt ?? at,
        leaseExpiresAt: new Date(at.getTime() + Math.max(0, leaseExpiresAt.getTime() - now.getTime())) } });
    return moved.count === 1 ? 'ok' : 'lost_lease';
  });
}
