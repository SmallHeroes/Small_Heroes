import 'server-only';
import { BOOK_RECORD_CONTINUE_V1 } from '@/lib/personal-wizard/book-continue-policy';
import { z } from 'zod';
import sharp from 'sharp';
import type { PrismaClient } from '@prisma/client';
import { narrationVoice, planBookNarration } from '@/scripts/personal-book-narration';
import type { ReviewedPersonalBookRequest } from '@/lib/personal-wizard/contract';
import type { PersonalWizardOptions } from '@/lib/personal-wizard/options';
import type { SavedPage } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { attemptStatus, localEvaluationEligible, pageDeliverable, pageShippable } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { authorityDigest, boundBookManifest, engineBookManifestSchema, engineSiteFail } from './contract';
import { assetBytesSha256, loadEnginePrivateAsset, persistEnginePrivateAsset, readEnginePrivateBytes, type EnginePrivateAsset } from './private-assets';
import type { EnginePrivateStorage } from './private-storage';
import type { EngineRuntime } from './durable-worker';
import {localEntitiesPreparedSource,localMediaRecovery,type LocalEntitiesPreparation} from './local-current-entities';
import { callEngineNarration,validateEngineNarrationAudio, type EngineNarrationPorts } from './narration';
import { buildEngineBookPdf } from './book-pdf';
import { FRAME_REVIEW_SWEEP, frameSweepRowsSchema } from '@/lib/personal-wizard/frame-review-sweep';
import { QA_FRAME_SWEEP_BOOK, QA_FRAME_SWEEP_COMPLETE, QA_FRAME_SWEEP_NATIVE } from './qa-frame-sweep-policy';
import { QA_FRAME_REPAIR_BOOK, QA_FRAME_REPAIR_COMPLETE, QA_FRAME_REPAIR_NATIVE, qaFrameRepairCanDisplay, qaFrameRepairResultSchema, qaFrameRepairStem } from './qa-frame-repair-policy';
import { canonicalHash } from '@/lib/canonical-json';

const assetRef = z.object({ assetId: z.string().uuid(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export const engineMaterializedBookSchema = z.object({ version: z.literal('engine-site-reader/v1'), manifest: engineBookManifestSchema,
  title: z.string().min(1).max(1000), childName: z.string().min(1).max(120),
  voiceId: z.string().min(1), pages: z.array(z.object({ pageNumber: z.number().int().min(0).max(8), text: z.string().min(1).max(5000),
    image: assetRef, audio: assetRef, duration: z.number().positive().max(180) }).strict()).length(9), pdf: assetRef }).strict();
export type EngineMaterializedBook = z.infer<typeof engineMaterializedBookSchema>;
const qaFrameSweepBookSchema = z.object({ version: z.literal(FRAME_REVIEW_SWEEP),
  book: engineMaterializedBookSchema, report: frameSweepRowsSchema }).strict();
export function validateQaFrameSweepBook(runtime: Pick<EngineRuntime, 'checkpoint'>, value: unknown) {
  const result = qaFrameSweepBookSchema.parse(value);
  const sweep = runtime.checkpoint.authority.qaFrameSweep;
  if (!sweep) engineSiteFail('engine_qa_frame_sweep_manifest_changed');
  const held = result.report[sweep.pageNumber];
  if (held.image?.imageSha !== sweep.candidateSha || held.image.imageName !== `page_${sweep.pageNumber}_1.png` ||
      held.status !== 'held' || held.withheld || held.attempts.length !== 2 ||
      result.report.some(row => row.attempts.some((attempt, i) => attempt.attempt !== i) ||
        !row.withheld && row.image?.imageSha !== result.book.pages[row.pageNumber].image.sha256 ||
        row.pageNumber < sweep.pageNumber && row.status !== 'qa_supported' ||
        row.pageNumber > sweep.pageNumber && (row.attempts.length !== 1 || !row.image)))
    engineSiteFail('engine_qa_frame_sweep_manifest_changed');
  return { ...result, book: validateEngineMaterializedBook(runtime, result.book) };
}

const qaFrameRepairBookSchema = qaFrameRepairResultSchema.extend({ version: z.literal('qa-frame-repair/v1'),
  book: engineMaterializedBookSchema }).strict();

function repairParent(runtime: Pick<EngineRuntime, 'checkpoint'>, value: unknown) {
  const { checkpoint } = runtime, repair = checkpoint.authority.qaFrameRepair, parent = checkpoint.qaFrameRepairParentAuthority;
  if (!repair || !parent || canonicalHash(value) !== repair.parentBookSha256) engineSiteFail('engine_qa_frame_repair_parent_changed');
  return validateQaFrameSweepBook({ checkpoint: { ...checkpoint, authority: parent } }, value);
}

export function validateQaFrameRepairBook(runtime: Pick<EngineRuntime, 'checkpoint'>, value: unknown, parentValue: unknown) {
  const record = qaFrameRepairBookSchema.parse(value), original = repairParent(runtime, parentValue);
  const book = validateEngineMaterializedBook(runtime, record.book), repair = runtime.checkpoint.authority.qaFrameRepair!;
  if (record.reviews.length !== repair.targets.length || book.title !== original.book.title || book.childName !== original.book.childName ||
      book.voiceId !== original.book.voiceId || book.manifest.sourceSha256 !== original.book.manifest.sourceSha256 ||
      book.manifest.storyboardSha256 !== original.book.manifest.storyboardSha256) engineSiteFail('engine_qa_frame_repair_manifest_changed');
  for (const [n, page] of book.pages.entries()) {
    const previous = original.book.pages[n], target = repair.targets.find(t => t.pageNumber === n), row = record.report[n];
    const oldRow = original.report[n], renewed = record.reviews.find(r => r.pageNumber === n);
    if (page.text !== previous.text || page.duration !== previous.duration || canonicalHash(page.audio) !== canonicalHash(previous.audio) ||
        !!target !== !!renewed || renewed && (renewed.attempts.length !== 1 || renewed.image?.imageName !== `${qaFrameRepairStem(target!)}.png`))
      engineSiteFail('engine_qa_frame_repair_manifest_changed');
    if (canonicalHash(row) === canonicalHash(oldRow)) {
      if (canonicalHash(page.image) !== canonicalHash(previous.image)) engineSiteFail('engine_qa_frame_repair_manifest_changed');
    } else if (!target || !renewed || canonicalHash(row) !== canonicalHash(renewed) || page.image.sha256 !== row.image?.imageSha ||
        !qaFrameRepairCanDisplay(target, row))
      engineSiteFail('engine_qa_frame_repair_manifest_changed');
  }
  return { ...record, book };
}
/** Internal test/operator storage port. Production always defaults to the private DB/storage implementation. */
export type EngineMaterializationAssets = {
  put: (kind: 'page' | 'audio' | 'pdf', contentType: string, bytes: Buffer) => Promise<z.infer<typeof assetRef>>;
  read: (ref: z.infer<typeof assetRef>, kind: 'page' | 'audio' | 'pdf') => Promise<Buffer>;
};
export function validateEngineMaterializedBook(runtime: Pick<EngineRuntime, 'checkpoint'>, value: unknown) {
  const book = engineMaterializedBookSchema.parse(value), manifest = boundBookManifest(runtime.checkpoint.authority, book.manifest);
  if (book.pdf.sha256 !== manifest.pdfSha256 || book.pages.some((p, i) => p.pageNumber !== i ||
      assetBytesSha256(Buffer.from(p.text, 'utf8')) !== manifest.pages[i].textSha256 || p.image.sha256 !== manifest.pages[i].imageSha256 ||
      p.audio.sha256 !== manifest.pages[i].audioSha256) || book.pages[0].text !== book.title) engineSiteFail('engine_reader_manifest_changed');
  return book;
}
export async function verifyEngineBookAsset(db: PrismaClient, storage: EnginePrivateStorage, runtime: Pick<EngineRuntime, 'checkpoint'>,
  ref: z.infer<typeof assetRef>, kind: 'page' | 'audio' | 'pdf', onVerified?: (asset: EnginePrivateAsset) => void) {
  const a = await loadEnginePrivateAsset(db, ref.assetId), c = runtime.checkpoint;
  if (a.ownerId !== c.ownerId || a.draftId !== c.draftId || a.orderId !== c.authority.orderId || a.kind !== kind || a.sha256 !== ref.sha256 ||
      a.contentType !== ({ page: 'image/png', audio: 'audio/mpeg', pdf: 'application/pdf' } as const)[kind]) engineSiteFail('engine_reader_asset_changed');
  return readEnginePrivateBytes(storage, a, onVerified);
}

async function materializeQaFrameRepair(runtime: EngineRuntime, args: { db: PrismaClient; storage: EnginePrivateStorage; pdf?: typeof buildEngineBookPdf; assets?: EngineMaterializationAssets }) {
  const parentValue = await runtime.load(QA_FRAME_SWEEP_BOOK), parent = repairParent(runtime, parentValue);
  const prior = await runtime.load(QA_FRAME_REPAIR_BOOK);
  if (prior) { validateQaFrameRepairBook(runtime, prior, parentValue); engineSiteFail(QA_FRAME_REPAIR_COMPLETE); }
  const result = qaFrameRepairResultSchema.parse(await runtime.load(QA_FRAME_REPAIR_NATIVE));
  const { checkpoint } = runtime;
  const read = (ref: z.infer<typeof assetRef>, kind: 'page' | 'pdf') => args.assets
    ? args.assets.read(ref, kind) : verifyEngineBookAsset(args.db, args.storage, runtime, ref, kind);
  const persist = async (name: string, kind: 'page' | 'pdf', contentType: string, bytes: Buffer) => {
    const old = await runtime.load(name);
    if (old) {
      const ref = assetRef.parse(old);
      if (ref.sha256 !== assetBytesSha256(bytes) || !bytes.equals(await read(ref, kind))) engineSiteFail('engine_qa_frame_repair_asset_changed');
      return ref;
    }
    runtime.check();
    const asset = args.assets ? await args.assets.put(kind, contentType, bytes) : await persistEnginePrivateAsset(args.db, args.storage,
      { ownerId: checkpoint.ownerId, draftId: checkpoint.draftId, orderId: checkpoint.authority.orderId, kind, contentType }, bytes);
    const ref = assetRef.parse({ assetId: asset.assetId, sha256: asset.sha256 });
    if (ref.sha256 !== assetBytesSha256(bytes)) engineSiteFail('engine_qa_frame_repair_asset_changed');
    await runtime.save(name, ref);
    return ref;
  };
  const pages: EngineMaterializedBook['pages'] = [], pdfPages: Parameters<typeof buildEngineBookPdf>[1] = [];
  for (const [n, previous] of parent.book.pages.entries()) {
    const row = result.report[n];
    const candidate = !row.withheld && row.image && row.image.imageSha !== previous.image.sha256 ? row.image : null;
    let image: Buffer, ref = previous.image;
    if (candidate) {
      const generated = await runtime.result(candidate.imageName.slice(0, -4));
      const output = z.object({ b64: z.string(), imageSha: z.literal(candidate.imageSha) }).parse(generated.output);
      image = Buffer.from(output.b64, 'base64');
      if (assetBytesSha256(image) !== candidate.imageSha) engineSiteFail('engine_qa_frame_repair_asset_changed');
      ref = await persist(`qa_frame_repair_image_${n}`, 'page', 'image/png', image);
    } else {
      image = await read(previous.image, 'page');
      if (assetBytesSha256(image) !== previous.image.sha256) engineSiteFail('engine_qa_frame_repair_asset_changed');
    }
    pages.push({ ...previous, image: ref });
    pdfPages.push({ pageNumber: n, text: previous.text, image });
  }
  const pdf = await persist('qa_frame_repair_pdf', 'pdf', 'application/pdf', await (args.pdf ?? buildEngineBookPdf)(parent.book.title, pdfPages));
  const book = { ...parent.book, pages, pdf, manifest: { ...parent.book.manifest, authoritySha256: authorityDigest(checkpoint.authority),
    pages: pages.map((page, n) => ({ ...parent.book.manifest.pages[n], imageSha256: page.image.sha256 })), pdfSha256: pdf.sha256 } };
  const record = validateQaFrameRepairBook(runtime, { ...result, version: 'qa-frame-repair/v1', book }, parentValue);
  await runtime.save(QA_FRAME_REPAIR_BOOK, record);
  engineSiteFail(QA_FRAME_REPAIR_COMPLETE);
}

export function createEngineMaterializer(args: { db: PrismaClient; storage: EnginePrivateStorage;
  snapshot: { request: ReviewedPersonalBookRequest; options: PersonalWizardOptions }; narration: EngineNarrationPorts;
  pdf?: typeof buildEngineBookPdf; assets?: EngineMaterializationAssets; localEvaluation?:{cap:LocalEntitiesPreparation;snapshot:Parameters<typeof localEntitiesPreparedSource>[2]} }) {
  return async (runtime: EngineRuntime) => {
    const authority = runtime.checkpoint.authority, survey = !!authority.qaFrameSweep;
    if (authority.qaFrameRepair) return materializeQaFrameRepair(runtime, args);
    const prior = await runtime.load(survey ? QA_FRAME_SWEEP_BOOK : 'materialized_book');
    const evaluation=args.localEvaluation?localMediaRecovery(args.localEvaluation.cap):undefined;
    if(evaluation?.localReaderCompletion){
      if(!args.assets||!args.localEvaluation)engineSiteFail('engine_local_evaluation_scope');
      const {cap,snapshot}=args.localEvaluation;
      const prepared=await runtime.load('prepared_source');
      if(!prepared||snapshot!==args.snapshot)engineSiteFail('engine_local_evaluation_scope');
      localEntitiesPreparedSource(cap,runtime.checkpoint,snapshot,prepared);
    }
    if (prior) {
      if (survey) { validateQaFrameSweepBook(runtime, prior); engineSiteFail(QA_FRAME_SWEEP_COMPLETE); }
      validateEngineMaterializedBook(runtime, prior); await runtime.advance('accept'); return;
    }
    const continuation = authority.bookContinuationPolicy === BOOK_RECORD_CONTINUE_V1;
    const prepared = await runtime.load('prepared_source') as any;
    const diagnostics = survey ? frameSweepRowsSchema.parse(await runtime.load(QA_FRAME_SWEEP_NATIVE)) : undefined;
    const native = survey ? null : await runtime.load('native_book') as { pages: SavedPage[] } | null;
    if (!prepared || !survey && (!native || native.pages.length !== 9 ||
        native.pages.some((p, i) => p.pageNumber !== i || !p.chosen || (evaluation?.localReaderCompletion ? !localEvaluationEligible(p.chosen)
          : p.status !== 'qa_supported' && !(authority.pageDeliveryPolicy && p.delivery && pageShippable(p.chosen, p.delivery, continuation))))))
      engineSiteFail('engine_materialization_incomplete');
    if (authority.coverContinuation && (!native || native.pages[0].attempts.length !== 3 || native.pages[0].chosen.attempt !== 2 ||
        native.pages[0].chosen.candidate.imageName !== 'page_0_2.png')) engineSiteFail('engine_materialization_frame_changed');
    const source = prepared.source, title = source.manuscript.title as string;
    const texts = [title, ...source.manuscript.pages.map((p: { text: string }) => p.text)];
    if (texts.length !== 9 || texts.some(t => typeof t !== 'string' || !t.trim())) engineSiteFail('engine_materialization_texts');
    const voiceId = args.snapshot.request.bookOptions.voiceId!, voice = narrationVoice(voiceId, args.snapshot.options.voices.map(v => v.id));
    // Plan all exact TTS wires before the first TTS claim. The order-wide meter still owns the cap.
    const plan = planBookNarration(texts.map((text, pageNumber) => ({ text, pageNumber })), voice,
      authority.budget.steps.filter(s => /^narration_[0-8]$/.test(s.id)).reduce((s, p) => s + p.maximumMicroUsd, 0));
    const persist = async (name: string, kind: 'page' | 'audio' | 'pdf', contentType: string, bytes: Buffer) => {
      const found = await runtime.load(name) as z.infer<typeof assetRef> | null;
      if (found) {
        if (assetBytesSha256(bytes) !== found.sha256) engineSiteFail('engine_materialization_bytes_changed');
        const saved = args.assets ? await args.assets.read(found, kind) : await verifyEngineBookAsset(args.db, args.storage, runtime, found, kind);
        if (assetBytesSha256(saved) !== found.sha256) engineSiteFail('engine_materialization_bytes_changed'); return found;
      }
      runtime.check(); const asset = args.assets ? await args.assets.put(kind, contentType, bytes) : await persistEnginePrivateAsset(args.db, args.storage, { ownerId: runtime.checkpoint.ownerId,
        draftId: runtime.checkpoint.draftId, orderId: authority.orderId, kind, contentType }, bytes);
      const ref = assetRef.parse({ assetId: asset.assetId, sha256: asset.sha256 });
      if (ref.sha256 !== assetBytesSha256(bytes)) engineSiteFail('engine_materialization_bytes_changed');
      await runtime.save(name, ref); return ref;
    };
    const pages: EngineMaterializedBook['pages'] = [], pdfPages: Parameters<typeof buildEngineBookPdf>[1] = [];
    for (let n = 0; n < texts.length; n++) {
      const row = diagnostics?.[n], chosen = native?.pages[n].chosen;
      // page-delivery-ladder/v1: a delivered page ships its deliverable chosen attempt (never unsafe, unverified or wrong-child).
      const delivered = !!authority.pageDeliveryPolicy && !!native?.pages[n].delivery && !!chosen && pageShippable(chosen, native!.pages[n].delivery, continuation);
      if (!row && (!chosen || (evaluation?.localReaderCompletion ? !localEvaluationEligible(chosen) : attemptStatus('page', chosen) !== 'qa_supported' && !delivered)))
        engineSiteFail('engine_materialization_page_held');
      const candidate = row ? row.withheld ? null : row.image : chosen!.candidate;
      let image: Buffer;
      if (candidate) {
        const step = candidate.imageName.replace(/\.png$/, '');
        if (!(new RegExp(`^page_${n}_[0-2]$`)).test(step) && !(step === `page_${n}_3` && chosen?.attempt === 3 &&
            chosen.sceneRepair?.version === 'audition-local-material-scene/v1' && authority.budget.steps.some(slot=>slot.id===step)) &&
            !(evaluation?.localReaderCompletion && evaluation.edit.page===n && step===`page_${n}_4` && chosen?.attempt===4 && authority.budget.steps.some(slot=>slot.id===step)))
          engineSiteFail('engine_materialization_frame_changed');
        const generated = await runtime.result(step), output = z.object({ b64: z.string(), imageSha: z.literal(candidate.imageSha) }).parse(generated.output);
        image = Buffer.from(output.b64, 'base64');
        if (assetBytesSha256(image) !== output.imageSha) engineSiteFail('engine_materialization_image_changed');
      } else {
        image = await sharp({ create: { width: 1024, height: 1536, channels: 3, background: '#edebe6' } }).png().toBuffer();
      }
      const imageRef = await persist(`reader_image_${n}`, 'page', 'image/png', image);
      const narrated = await callEngineNarration(runtime, authority, plan.rows[n].wire, args.narration);
      const audio = z.object({ b64: z.string(), audioSha256: z.string().length(64) }).parse(narrated.output);
      const bytes = Buffer.from(audio.b64, 'base64'); if (assetBytesSha256(bytes) !== audio.audioSha256) engineSiteFail('engine_materialization_audio_changed');
      const audioRef = await persist(`reader_audio_${n}`, 'audio', 'audio/mpeg', bytes);
      const verificationSchema=z.object({audioSha256:z.literal(audio.audioSha256),duration:z.number().positive().max(180)}).strict();
      const existing=await runtime.load(`reader_audio_verified_${n}`);
      const verified=existing?verificationSchema.parse(existing):{audioSha256:audio.audioSha256,duration:await validateEngineNarrationAudio(bytes,args.narration.probe)};
      if(!existing)await runtime.save(`reader_audio_verified_${n}`,verified);
      pages.push({ pageNumber: n, text: texts[n], image: imageRef, audio: audioRef, duration: verified.duration });
      pdfPages.push({ pageNumber: n, text: texts[n], image });
    }
    const pdf = await persist('reader_pdf', 'pdf', 'application/pdf', await (args.pdf ?? buildEngineBookPdf)(title, pdfPages));
    const book = validateEngineMaterializedBook(runtime, { version: 'engine-site-reader/v1', title,
      childName: args.snapshot.request.child.name, voiceId, pages, pdf, manifest: { version: 'engine-site-book/v1', orderId: authority.orderId,
        authoritySha256: authorityDigest(authority), sourceSha256: prepared.sourceDigest, storyboardSha256: prepared.storyboardDigest,
        imageQuality: authority.imageQuality, pages: pages.map(p => ({ pageNumber: p.pageNumber, textSha256: assetBytesSha256(Buffer.from(p.text, 'utf8')),
          imageSha256: p.image.sha256, audioSha256: p.audio.sha256 })), pdfSha256: pdf.sha256 } });
    if (diagnostics) {
      const surveyBook = validateQaFrameSweepBook(runtime, { version: FRAME_REVIEW_SWEEP, book, report: diagnostics });
      await runtime.save(QA_FRAME_SWEEP_BOOK, surveyBook);
      engineSiteFail(QA_FRAME_SWEEP_COMPLETE);
    }
    await runtime.save('materialized_book', book); await runtime.advance('accept');
  };
}
