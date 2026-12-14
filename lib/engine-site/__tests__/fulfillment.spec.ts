import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'module';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { resolve } from 'path';
import sharp from 'sharp';
import { NextRequest } from 'next/server';
import type { SavedPage } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { canonicalHash } from '@/lib/canonical-json';
import { claimDueDeliveries, processDelivery } from '@/lib/generation-chunked/delivery-outbox';
import { claimDueExceptionCases, fencedOutboxTerminalWithException } from '@/lib/generation-chunked/exception-case';
import { processExceptionCase, syncTerminalExceptionCases } from '@/lib/generation-chunked/exception-processor';
import { refundOrderPayment, prismaRefundFence } from '@/lib/payment-refunds';
import { syntheticMaterializedEngineBook } from './synthetic-book';
import { loadEngineReaderBook } from '../reader';
import { handleEngineBookRead, handleEngineBookStatus } from '../reader-http';
import { assetBytesSha256, loadEnginePrivateAsset } from '../private-assets';
import { ensureEngineLaunchPolicy, readEngineLaunchPolicy, changeEngineLaunchPolicy } from '../launch-policy';
import { policyDigest } from '../delivery-gate';
import { readEngineOperatorHistory } from '../operator-review-store';
import { engineRecoveryKey } from '../failure-policy';
import { ENGINE_BOOK_SCOPE, QA_EMAIL_MAX_CLAIMS, reconcileEngineBook, sendEngineQaBookEmail, engineQaBookEmailRetryDelay, recoverEnginePaidJob, decideEngineBook, readEngineFamilyReady, casEngineClaimSendSlot, failEngineOrder } from '../fulfillment';
import { handleEngineOperator } from '../operator-http';
import { admitEngineBookEvidence } from '../readmission';
import { parseEngineCheckpoint, runEngineDurableInvocation } from '../durable-worker';
import { engineTestDb } from './engine-test-db';
import { startEnginePersonalJob } from '../personal-jobs';
import { engineOrderSteps, engineRecipeSteps, type EngineSpendPolicy } from '../platform-policy';
import { evaluateAutomaticAcceptance } from '../delivery-gate';
import { ENGINE_CURRENT_CUSTOMER_V9 } from '../current-engine-policy';
import { NATIVE_RESIDUAL_REPORT, PAGE_DELIVERY_LADDER, PAGE_REDRAW_RECOVERY, SAVED_PAGE_RECOVERY } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { readBookDeferredFindings } from '../book-deferred-findings';
const entry = vi.hoisted(() => ({ db: null as any, storage: null as any }));
const queueRetry = vi.hoisted(() => vi.fn(async (_db: unknown, _orderId: string) => true));
const reconcileRetry = vi.hoisted(() => vi.fn(async (_db: unknown, _orderId: string) => true));
const deliveryKick = vi.hoisted(() => vi.fn(async (_db: unknown, _orderId: string) => 'idle'));
vi.mock('../qa-kick', async original => ({ ...await original<any>(), kickEngineQaDelivery: deliveryKick }));
vi.mock('../qa-queue', async original => ({ ...await original<any>(), enqueueEngineQaEmailRetry: queueRetry, enqueueEngineQaReconcileRetry: reconcileRetry }));
vi.mock('@/lib/prisma', () => ({ prisma: new Proxy({}, { get(_t,k) { if (entry.db) return entry.db[k]; throw Error('production_db_forbidden'); } }) }));
vi.mock('@/lib/engine-site/private-storage', async original => ({ ...await original<any>(), productionEnginePrivateStorage: () => entry.storage }));
vi.mock('@/lib/env', () => ({ env: {}, isFakePaymentEnabled: () => false, canUseFakePayments: () => false }));
vi.mock('@/backend/lib/email', () => ({ sendBookReadyEmail: () => { throw Error('production_email_forbidden'); },
  getBookReadyEmailDeliveryState: () => { throw Error('production_email_forbidden'); }, sendRefundNoticeEmail: () => { throw Error('production_email_forbidden'); } }));
let image: Buffer, audio: Buffer;
const stores: { pg: { close(): Promise<void> } }[] = [];
beforeAll(async () => {
  image = await sharp({ create: { width: 1024, height: 1536, channels: 3, background: '#397a81' } }).png().toBuffer();
  const dir = resolve('_review/engine-site-launch/m11-acceptance-delivery/synthetic-tmp'); mkdirSync(dir, { recursive: true }); writeFileSync(resolve(dir, '.gitignore'), '*\n');
  const load = createRequire(resolve('package.json')), file = resolve(dir, 'synthetic-tone.mp3');
  execFileSync(load('@ffmpeg-installer/ffmpeg').path, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2', '-b:a', '96k', file], { windowsHide: true }); audio = readFileSync(file);
});
beforeEach(() => { vi.stubEnv('ENGINE_SITE_FULFILLMENT_ENABLED', 'true'); vi.stubGlobal('fetch', () => { throw Error('external_network_forbidden'); }); });
afterEach(async () => { for (const s of stores.splice(0)) await s.pg.close(); queueRetry.mockClear(); reconcileRetry.mockClear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
async function setup() {
  const s = await syntheticMaterializedEngineBook(image, audio); stores.push(s); const c = await s.finish();
  // The engine's perception/compiler proof is tested independently. These SQL lifecycle tests inject admitted synthetic frames.
  const ports = { storage: s.storage, origin: 'https://app.example.invalid', admit: async () => s.pages as unknown as SavedPage[] };
  await ensureEngineLaunchPolicy(s.db);
  const command = async (decision: 'approve' | 'reject', idempotencyKey = 'synthetic_review_1') => ({ expectedBookSha256: c.bookSha256,
    expectedPolicySha256: policyDigest(await readEngineLaunchPolicy(s.db)), expectedPreviousDecisionSha256: null, idempotencyKey, decision, reason: 'Synthetic operator eye only' });
  const reconcile = () => reconcileEngineBook(s.db, 'synthetic_order', ports);
  const context = () => loadEngineReaderBook(s.db, s.storage, 'synthetic_order');
  const claim = async () => (await claimDueDeliveries(s.db, new Date(), 1))[0];
  const send = vi.fn(async () => ({ providerMessageId: 'synthetic_message' }));
  const deliver = async () => { const row = await claim(); return row ? processDelivery(s.db, row, { send,
    cas: (r, token, expiry, now) => casEngineClaimSendSlot(s.db, r, token, expiry, now, ports) }) : null; };
  return { ...s, c, ports, command, reconcile, context, claim, send, deliver };
}
describe('page-delivery-ladder/v1 reaches the customer through the real materialize and fulfillment path (Codex F7)', () => {
  const draft: EngineSpendPolicy = { version: 'engine-site-spend-policy/v1', sourceRevision: 'a'.repeat(40), maximumMicroUsd: 12_000_000,
    maximumCalls: 200, approvalReference: 'SYNTHETIC_TEST_ONLY', approvedBy: 'synthetic_test', approvedAt: '2026-11-04T00:00:00.000Z',
    paidProviderActivation: 'owner_approved_live_personal_orders',
    engineProfile: { version: ENGINE_CURRENT_CUSTOMER_V9, imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' },
      savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY, pageDeliveryPolicy: PAGE_DELIVERY_LADDER } };
  const ladder: EngineSpendPolicy = { ...draft, maximumCalls: engineOrderSteps(draft).length };
  const note = 'Synthetic residual: the child looks at the companion instead of the bucket.';
  const delivered = (pages: Record<string, any>[]) => pages.map(p => p.pageNumber !== 2 ? p : { ...p, status: 'held',
    delivery: { version: PAGE_DELIVERY_LADDER, reason: 'edit_exhausted', ladderAttempt: null },
    chosen: { ...p.chosen, status: 'held', assessment: { ...p.chosen.assessment,
      findings: [{ category: 'scene', verdict: 'defect', impact: 'story', requirement: 'scene_plan', note, bound: true }],
      counts: { ...p.chosen.assessment.counts, story: 1 } } } });
  const report = () => ({ version: PAGE_DELIVERY_LADDER, residualReport: [{ pageNumber: 2, status: 'held', imageSha: assetBytesSha256(image),
    residuals: [{ requirement: 'scene_plan', note }] }] });
  it('a complete book with a safe, still-held story page is materialized, accepted, ready and sent; the residual stays private', async () => {
    const s = await syntheticMaterializedEngineBook(image, audio, { policy: ladder, editPages: delivered, outputs: { [NATIVE_RESIDUAL_REPORT]: report() } });
    stores.push(s);
    const c = await s.finish();
    expect(c.book.pages).toHaveLength(9);
    expect(c.book.pages.every(p => p.audio && p.image)).toBe(true);
    expect(c.book.pdf).toBeTruthy();
    const cp = c.checkpoint;
    expect(cp.authority.pageDeliveryPolicy).toBe(PAGE_DELIVERY_LADDER);
    // The real automatic acceptance on the same admitted frames: the delivered frame passes only with its re-derived delivery,
    // only under the policy, and only while its chosen attempt stays deliverable.
    const frames = (edit: (p: any) => any = p => p) => (s.pages as any[]).map(p => edit({ pageNumber: p.pageNumber, attempt: p.chosen,
      ...(p.delivery ? { delivery: p.delivery } : {}) }));
    const evaluate = (f: any[]) => evaluateAutomaticAcceptance({ authority: cp.authority, manifest: c.book.manifest, frames: f, prerequisiteHolds: [] });
    expect(evaluate(frames())).toMatchObject({ status: 'accepted', holdReasons: [] });
    const only2 = (edit: (f: any) => any) => frames(f => f.pageNumber === 2 ? edit(f) : f);
    for (const variant of [
      only2(({ delivery: _d, ...f }) => f),
      only2(f => ({ ...f, delivery: { ...f.delivery, version: 'page-delivery-ladder/v0' } })),
      only2(f => ({ ...f, attempt: { ...f.attempt, identity: { ...f.attempt.identity, status: 'failed', resemblanceScore: .69, sameChild: false, reasonCode: 'different_child' } } })),
      only2(f => ({ ...f, attempt: { ...f.attempt, assessment: { ...f.attempt.assessment, safetyBlocked: true } } })),
      only2(f => ({ ...f, attempt: { ...f.attempt, assessment: { ...f.attempt.assessment, invalidCitations: 1 } } })),
      only2(f => ({ ...f, attempt: { ...f.attempt, assessment: { ...f.attempt.assessment, findings: [...f.attempt.assessment.findings,
        { category: 'anatomy', verdict: 'defect', impact: 'continuity', requirement: 'anatomy:child', note: 'extra limb', bound: true }] } } })),
    ]) expect(evaluate(variant)).toMatchObject({ status: 'held', holdReasons: ['engine_page_held'] });
    // The actual fulfillment entry: admission (synthetic frames), automatic acceptance, readiness, then the outbox send.
    const ports = { storage: s.storage, origin: 'https://app.example.invalid', admit: async () => s.pages as unknown as SavedPage[] };
    await ensureEngineLaunchPolicy(s.db);
    const p = await readEngineLaunchPolicy(s.db);
    await changeEngineLaunchPolicy(s.db, { expectedPolicySha256: policyDigest(p), idempotencyKey: 'u5_delivery_off', mode: 'off', reason: 'Synthetic' }, 'synthetic_guy');
    await reconcileEngineBook(s.db, 'synthetic_order', ports);
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.status).toBe('ready');
    const row = (await claimDueDeliveries(s.db, new Date(), 1))[0];
    expect(await processDelivery(s.db, row, { send: async () => ({ providerMessageId: 'synthetic_u5' }),
      cas: (r, token, expiry, now) => casEngineClaimSendSlot(s.db, r, token, expiry, now, ports) })).toBe('sent');
    // The residual note is private: present in the operator-only order output, absent from everything the reader serves.
    const reportAsset = await loadEnginePrivateAsset(s.db, cp.outputs[NATIVE_RESIDUAL_REPORT]);
    expect((await s.storage.read(reportAsset.key)).toString('utf8')).toContain(note);
    expect(JSON.stringify(c.book)).not.toContain(note);
    // book-deferred-findings/v1: the operator review lists the same residual from the order's own report, bound to this order.
    const images = new Map(c.book.pages.map(p => [p.pageNumber, p.image.sha256]));
    expect(await readBookDeferredFindings(s.db, s.storage, 'synthetic_order', cp, images)).toEqual({ version: PAGE_DELIVERY_LADDER,
      pages: [{ pageNumber: 2, status: 'held', attempt: null, deliveryReason: null, floor: false, identityScore: null,
        landmarkUnverified: false, scaleTolerated: false, residualCount: 1, residuals: [{ requirement: 'scene_plan', category: null, impact: null, verdict: null, note }] }] });
    expect(await readBookDeferredFindings(s.db, s.storage, 'another_order', cp, images)).toEqual({ version: 'unavailable' });
    // A report about another drawing of page 2 than the one this book delivers is never shown as this book's findings.
    expect(await readBookDeferredFindings(s.db, s.storage, 'synthetic_order', cp, new Map([...images, [2, 'f'.repeat(64)]]))).toEqual({ version: 'unavailable' });
    const { pageDeliveryPolicy: _p, ...noLadder } = cp.authority;
    expect(await readBookDeferredFindings(s.db, s.storage, 'synthetic_order', { ...cp, authority: noLadder } as typeof cp, images)).toEqual({ version: 'none' });
  }, 180_000);
  it('without the policy the same delivered page never reaches the reader (materialize refuses it)', async () => {
    const { pageDeliveryPolicy: _off, ...profile } = draft.engineProfile!;
    const policy = { ...draft, engineProfile: profile }, s = await syntheticMaterializedEngineBook(image, audio, { policy, editPages: delivered });
    stores.push(s);
    await expect(s.finish()).rejects.toThrow();
  }, 180_000);
});

function seedArchive(s: Awaited<ReturnType<typeof setup>>) {
  const versions = new Map([...s.objects].map(([name, bytes]) =>
    [name, { name, size: bytes.length, id: name, version: 'generation_1', updated: 'test_time', etag: canonicalHash(name) }]));
  s.storage.archiveGenerations = async keys => keys.flatMap(key => {
    const entry = versions.get(key);
    return entry ? [entry] : [];
  });
  return versions;
}
describe('resumable delivery admission', () => {
  it('resumes media and archive checks after each bounded invocation and publishes once', async () => {
    const s = await setup();
    seedArchive(s);
    const receipts = () => s.db.atomicOperationReceipt.findMany({ where: { kind: 'engine_site_acceptance_checkpoint_v1' } });
    const decode = vi.fn(async () => 1);
    const reads = vi.spyOn(s.storage, 'read');
    const callsBefore = (await s.db.atomicOperationReceipt.findMany({ where: { kind: 'engine_site_call_claim_v1' } })).length;
    const run = () => {
      let started = false;
      return reconcileEngineBook(s.db, 'synthetic_order', {
        ...s.ports, decodeAudio: decode, acceptanceBudgetMs: 1, now: () => started ? 2 : (started = true, 0),
      });
    };
    const original = await s.db.bookReadinessManifest.findMany();
    expect(await run()).toEqual({ status: 'acceptance_pending' });
    expect(await receipts()).toHaveLength(1);
    expect(await s.db.bookReadinessManifest.findMany()).toEqual(original);
    for (let n = 1; n < 19; n++) expect(await run()).toEqual({ status: 'acceptance_pending' });
    expect(decode).toHaveBeenCalledTimes(9);
    const cover = await loadEnginePrivateAsset(s.db, s.c.book.pages[0].image.assetId);
    expect(reads.mock.calls.filter(([key]) => key === cover.key)).toHaveLength(1);
    expect(await run()).toEqual({ status: 'acceptance_pending' });
    const policy = await readEngineLaunchPolicy(s.db);
    await changeEngineLaunchPolicy(s.db, { expectedPolicySha256: policyDigest(policy), idempotencyKey: 'synthetic_enable_delivery',
      mode: 'off', reason: 'Synthetic free delivery' }, 'synthetic_guy');
    let outcome = await run();
    for (let n = 0; n < 16 && outcome.status === 'acceptance_pending'; n++) outcome = await run();
    expect(outcome).toMatchObject({ status: 'ready' });
    expect(await run()).toMatchObject({ status: 'ready' });
    expect(await s.db.deliveryOutbox.findMany()).toHaveLength(1);
    expect((await s.db.atomicOperationReceipt.findMany({ where: { kind: 'engine_site_call_claim_v1' } })).length).toBe(callsBefore);
    expect(await readEngineFamilyReady(s.db, await s.context())).toBe(true);
  }, 90_000);

  it('never reuses a byte or media proof after the storage generation changed', async () => {
    const s = await setup();
    const generations = seedArchive(s);
    let started = false;
    expect(await reconcileEngineBook(s.db, 'synthetic_order', {
      ...s.ports, acceptanceBudgetMs: 1, now: () => started ? 2 : (started = true, 0),
    })).toEqual({ status: 'acceptance_pending' });
    const cover = await loadEnginePrivateAsset(s.db, s.c.book.pages[0].image.assetId);
    s.objects.set(cover.key, Buffer.from('changed after the first invocation'));
    generations.get(cover.key)!.version = 'generation_2';
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, acceptanceBudgetMs: 180_000 })).toMatchObject({ status: 'failed' });
    expect(await s.db.deliveryOutbox.findMany()).toEqual([]);
  }, 40_000);
});

describe('personal automatic path + audited launch gate + existing readiness/outbox/refund (synthetic only)', () => {
  it('uses the verified final media once during a single acceptance invocation', async () => {
    const s = await setup();
    const refs = [...s.c.book.pages.flatMap(p => [p.image, p.audio]), s.c.book.pdf];
    const assets = await Promise.all(refs.map(ref => loadEnginePrivateAsset(s.db, ref.assetId)));
    const reads = vi.spyOn(s.storage, 'read');

    expect(await s.reconcile()).toMatchObject({ status: 'operator_review' });
    for (const asset of assets) expect(reads.mock.calls.filter(([key]) => key === asset.key)).toHaveLength(1);
    expect(await s.db.atomicOperationReceipt.findMany({ where: { orderId: 'synthetic_order', kind: 'engine_site_admission_v1' } })).toHaveLength(1);
  });
  it('still refuses unread archive bytes or changed metadata from a previously verified file', async () => {
    const unread = await setup();
    const archived = await loadEnginePrivateAsset(unread.db, unread.c.checkpoint.outputs.native_book);
    unread.objects.set(archived.key, Buffer.from('changed unread archive'));
    expect(await unread.reconcile()).toMatchObject({ status: 'failed' });
    expect(await unread.db.atomicOperationReceipt.findMany({ where: { kind: 'engine_site_admission_v1' } })).toEqual([]);

    const changed = await setup();
    const pdf = await loadEnginePrivateAsset(changed.db, changed.c.book.pdf.assetId);
    const read = changed.storage.read;
    changed.storage.read = async key => {
      if (key === pdf.key) await changed.db.wizardSession.update({ where: { sessionId: `engine-site-asset/v1/${pdf.assetId}` },
        data: { data: { ...pdf, bytes: pdf.bytes + 1 } } });
      return read(key);
    };
    expect(await changed.reconcile()).toMatchObject({ status: 'failed' });
    expect(await changed.db.atomicOperationReceipt.findMany({ where: { kind: 'engine_site_admission_v1' } })).toEqual([]);
  });

  it('M15 a delivered book cannot acquire a new infrastructure hold after a storage outage', async () => {
    const s = await setup(), policy = await readEngineLaunchPolicy(s.db);
    await changeEngineLaunchPolicy(s.db, { expectedPolicySha256: policyDigest(policy), idempotencyKey: 'm15_delivery_off',
      mode: 'off', reason: 'Synthetic publication control' }, 'synthetic_guy');
    await s.reconcile(); expect(await s.deliver()).toBe('sent');
    const before = await s.db.order.findUnique({ where: { id: 'synthetic_order' } }), read = s.storage.read;
    s.storage.read = async () => { throw Error('ECONNRESET'); };
    await expect(s.context()).rejects.toThrow('ECONNRESET');
    const now = Date.now();
    for (const delta of [0, 180_000, 900_000]) {
      vi.spyOn(Date, 'now').mockReturnValue(now + delta);
      await s.reconcile();
    }
    const after = await s.db.order.findUnique({ where: { id: 'synthetic_order' } });
    expect(after).toMatchObject({ status: 'ready', deliveryHoldReason: null, manualReviewRequired: false,
      deliveryFenceVersion: before!.deliveryFenceVersion });
    expect(await s.db.exceptionCase.findMany()).toHaveLength(0);
    expect((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.status).toBe('done');
    s.storage.read = read;
    expect(await readEngineFamilyReady(s.db, await s.context())).toBe(true);
  }, 120_000);
  it('R2 P3 a revoked personal outbox cannot reopen a refunded case after the notice window',async()=>{
    const s=await setup(),p=await readEngineLaunchPolicy(s.db);
    await changeEngineLaunchPolicy(s.db,{expectedPolicySha256:policyDigest(p),idempotencyKey:'r2_refunded_off',mode:'off',reason:'Synthetic'},'synthetic_guy');
    await s.reconcile();await failEngineOrder(s.db,'synthetic_order','engine_native_book_held');
    const liability=(await s.db.exceptionCase.findFirst())!;
    await s.db.exceptionCase.update({where:{id:liability.id},data:{status:'resolved',activeKey:null,resolution:{refundConfirmed:true},notificationMessageId:'synthetic_notice'}});
    await syncTerminalExceptionCases(s.db,new Date(Date.now()+72*60*60_000));
    expect(await s.db.exceptionCase.findMany()).toHaveLength(1);
  },120_000);
  it('R2 P3 a policy flip during an authorized in-flight send cannot re-gate its immutable manifest',async()=>{
    const s=await setup(),p=await readEngineLaunchPolicy(s.db);
    const off=await changeEngineLaunchPolicy(s.db,{expectedPolicySha256:policyDigest(p),idempotencyKey:'r2_inflight_off',mode:'off',reason:'Synthetic'},'synthetic_guy');
    await s.reconcile();const row=await s.claim(),original=row.manifestId;
    let complete!:(value:{providerMessageId:string})=>void,started!:()=>void;
    const begun=new Promise<void>(resolve=>{started=resolve;});
    const sending=processDelivery(s.db,row,{send:async()=>{started();return new Promise(resolve=>{complete=resolve;});},
      cas:(r,token,expiry,now)=>casEngineClaimSendSlot(s.db,r,token,expiry,now,s.ports)});
    await begun;
    try {
      await changeEngineLaunchPolicy(s.db,{expectedPolicySha256:policyDigest(off),idempotencyKey:'r2_inflight_on',mode:'required',reason:'Synthetic'},'synthetic_guy');
      const read=vi.spyOn(s.storage,'read');read.mockClear();
      await s.reconcile();
      expect(read).not.toHaveBeenCalled();
      expect((await s.db.order.findUnique({where:{id:'synthetic_order'}}))!.status).toBe('ready');
      expect((await s.db.bookReadiness.findFirst())!.currentManifestId).toBe(original);
    }finally{complete({providerMessageId:'synthetic_inflight'});await sending;}
    expect(await readEngineFamilyReady(s.db,await s.context())).toBe(true);
  },120_000);
  it('P3 an expired ambiguous email behind a closed gate parks for an operator and leaves the automatic claim queue',async()=>{
    const s=await setup(),p=await readEngineLaunchPolicy(s.db);
    const off=await changeEngineLaunchPolicy(s.db,{expectedPolicySha256:policyDigest(p),idempotencyKey:'p3_off',mode:'off',reason:'Synthetic'},'synthetic_guy');
    await s.reconcile();const row=await s.claim(),now=new Date();
    await fencedOutboxTerminalWithException(s.db,{row,token:row.attempts,kind:'send_ambiguous',reason:'synthetic_unknown',now,
      outboxData:{status:'failed',failureClass:'send_ambiguous',sendAttempted:true,firstSendAttemptAt:new Date(now.getTime()-72*60*60_000),leaseExpiresAt:null}});
    await changeEngineLaunchPolicy(s.db,{expectedPolicySha256:policyDigest(off),idempotencyKey:'p3_required',mode:'required',reason:'Synthetic'},'synthetic_guy');
    const c=(await claimDueExceptionCases(s.db,new Date(Date.now()+1000),1))[0], replay=vi.fn();
    expect(await processExceptionCase(s.db,c,{replayEmail:replay,personalDeliveryAllowed:async()=>false})).toBe('operator_required');
    expect(await claimDueExceptionCases(s.db,new Date(Date.now()+7*24*60*60_000),1)).toHaveLength(0);
    expect((await s.db.exceptionCase.findFirst())!.resolution).toMatchObject({operatorRequired:true});expect(replay).not.toHaveBeenCalled();
  },120_000);
  it('Q6 the actual reconcile cron revisits ready-but-unsent done jobs after a policy flip', async () => {
    const s = await setup(), p = await readEngineLaunchPolicy(s.db);
    const off = await changeEngineLaunchPolicy(s.db, { expectedPolicySha256: policyDigest(p), idempotencyKey: 'q6_off_cron', mode: 'off', reason: 'Synthetic' }, 'synthetic_guy');
    await s.reconcile(); expect((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.status).toBe('done');
    await changeEngineLaunchPolicy(s.db, { expectedPolicySha256: policyDigest(off), idempotencyKey: 'q6_required_cron', mode: 'required', reason: 'Synthetic' }, 'synthetic_guy');
    seedArchive(s);
    entry.db = s.db; entry.storage = s.storage;
    vi.stubEnv('CRON_SECRET', 'SYNTHETIC_CRON'); vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.invalid');
    const { GET } = await import('@/app/api/engine-site/v1/cron/reconcile/route');
    const response = await GET(new NextRequest('https://app.example.invalid/cron', { headers: { authorization: 'Bearer SYNTHETIC_CRON' } }));
    expect(response.status).toBe(200);
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.status).toBe('needs_human_qa');
    entry.db = null; entry.storage = null;
  },120_000);
  it('Q9 legacy terminal synchronization does not open a second base_book case for an engine failure', async () => {
    const s = await setup(); await failEngineOrder(s.db, 'synthetic_order', 'engine_native_book_held');
    const job = (await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!;
    vi.spyOn(s.db.generationJob, 'findMany').mockResolvedValue([{ ...job, updatedAt: new Date(), order: {
      frozenProductVersion: 'engine-site/v1', selectionFilename: null, visualPackageAuthority: null } }] as any);
    await syncTerminalExceptionCases(s.db, new Date());
    expect(await s.db.exceptionCase.findMany()).toHaveLength(1);
  }, 120_000);
  it('Q2 transient storage and admission failures retry without a refund; an admitted book is not re-decoded each review tick', async () => {
    const s = await setup(), read = s.storage.read;
    s.storage.read = vi.fn().mockRejectedValueOnce(Error('ECONNRESET')).mockImplementation(read);
    expect(await s.reconcile()).toMatchObject({ status: 'retry_scheduled' });
    expect(await s.db.exceptionCase.findMany()).toHaveLength(0);
    s.storage.read = read;
    const later = Date.now() + 180_000; vi.spyOn(Date, 'now').mockReturnValue(later);
    const admit = vi.fn(s.ports.admit); s.ports.admit = admit;
    await s.reconcile(); await s.reconcile(); expect(admit).toHaveBeenCalledTimes(1);
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.status).toBe('needs_human_qa');
    expect(await s.db.exceptionCase.findMany()).toHaveLength(0);
  }, 120_000);
  it('Q2 send-time infrastructure failure preserves the unsent book and creates no refund', async () => {
    const s = await setup(), p = await readEngineLaunchPolicy(s.db);
    await changeEngineLaunchPolicy(s.db, { expectedPolicySha256: policyDigest(p), idempotencyKey: 'q2_off', mode: 'off', reason: 'Synthetic' }, 'synthetic_guy');
    await s.reconcile(); const row = await s.claim(), original = s.storage.read;
    s.storage.read = async () => { throw Error('ECONNRESET'); };
    expect(await processDelivery(s.db, row, { send: s.send, cas: (r,t,e,n) => casEngineClaimSendSlot(s.db,r,t,e,n,s.ports) })).toBe('delivery_blocked');
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.status).toBe('ready');
    expect(await s.db.exceptionCase.findMany()).toHaveLength(0); s.storage.read = original;
    await s.reconcile(); expect(await s.deliver()).toBe('sent');
  }, 120_000);
  it('Q2 lost job creation after a transient database/infra error does not authorize a refund', async () => {
    const s=await engineTestDb();stores.push(s);
    expect(await recoverEnginePaidJob(s.db,'synthetic_order',async()=>{throw Error('ECONNRESET');},vi.fn())).toMatchObject({status:'retry_scheduled'});
    expect(await s.db.exceptionCase.findMany()).toHaveLength(0);
  });
  it('Q2 repeated infrastructure failures respect backoff and park for an operator without a refund',async()=>{
    const s=await engineTestDb();stores.push(s);const start=vi.fn(async()=>{throw Error('ECONNRESET');}),kick=vi.fn(),base=Date.now();
    const time=vi.spyOn(Date,'now').mockReturnValue(base);
    expect(await recoverEnginePaidJob(s.db,'synthetic_order',start,kick)).toMatchObject({status:'retry_scheduled'});
    time.mockReturnValue(base+60_000);
    expect(await recoverEnginePaidJob(s.db,'synthetic_order',start,kick)).toMatchObject({status:'retry_scheduled'});
    time.mockReturnValue(base+240_000);
    expect(await recoverEnginePaidJob(s.db,'synthetic_order',start,kick)).toMatchObject({status:'operator_reconciliation_required'});
    expect((await s.db.order.findUnique({where:{id:'synthetic_order'}}))!.deliveryHoldReason).toBe('engine_site_hold:infrastructure');
    expect((await s.db.exceptionCase.findFirst())!.resolution).toMatchObject({operatorRequired:true});expect(kick).not.toHaveBeenCalled();
  });
  it('Q6 a delivered book remains readable after a global review policy flip, including PDF and status', async () => {
    const s = await setup(); await s.reconcile();
    await decideEngineBook(s.db, 'synthetic_order', await s.command('approve'), 'synthetic_guy', s.ports);
    expect(await s.deliver()).toBe('sent');
    const p = await readEngineLaunchPolicy(s.db);
    await changeEngineLaunchPolicy(s.db, { expectedPolicySha256: policyDigest(p), idempotencyKey: 'q6_off', mode: 'off', reason: 'Synthetic' }, 'synthetic_guy');
    expect(await readEngineFamilyReady(s.db, await s.context())).toBe(true);
    const response = await handleEngineBookRead(new NextRequest('https://app.example.invalid/book'), 'synthetic_order', {
      ...s.ports, db: s.db, storage: () => s.storage, enabled: true, parent: async () => ({ id: s.parent.id }) });
    expect(response.status).toBe(200);
    const readerPorts={...s.ports,db:s.db,storage:()=>s.storage,enabled:true,proxyBytes:true,parent:async()=>({id:s.parent.id})};
    const status=await handleEngineBookStatus(new NextRequest('https://app.example.invalid/status'),'synthetic_order',readerPorts);
    expect(await status.json()).toMatchObject({status:'ready'});
    const pdf=await handleEngineBookRead(new NextRequest('https://app.example.invalid/pdf'),'synthetic_order',readerPorts,s.c.book.pdf.assetId);
    expect(pdf.status).toBe(200);expect(pdf.headers.get('content-type')).toBe('application/pdf');
    await failEngineOrder(s.db, 'synthetic_order', 'engine_explicit_revocation');
    expect(await readEngineFamilyReady(s.db, await s.context())).toBe(false);
  }, 120_000);
  it('P3 external hold is not permanently cached as the terminal-failure receipt', async () => {
    const s = await setup();
    await s.db.order.update({ where: { id: 'synthetic_order' }, data: { deliveryHoldReason: 'external_hold' } });
    expect(await failEngineOrder(s.db, 'synthetic_order', 'engine_native_book_held')).toMatchObject({ status: 'external_hold' });
    await s.db.order.update({ where: { id: 'synthetic_order' }, data: { deliveryHoldReason: null } });
    expect(await failEngineOrder(s.db, 'synthetic_order', 'engine_native_book_held')).toMatchObject({ status: 'failed' });
    expect(await s.db.exceptionCase.findMany()).toHaveLength(1);
  }, 120_000);
  it('reconciles paid-to-job loss, probes an ambiguous job commit and creates a refund liability when no job exists', async () => {
    const s = await engineTestDb(); stores.push(s); const kick = vi.fn();
    const policy: EngineSpendPolicy = { version: 'engine-site-spend-policy/v1', sourceRevision: 'a'.repeat(40), maximumMicroUsd: 10_000_000,
      maximumCalls: 200, approvalReference: 'SYNTHETIC_ONLY', approvedBy: 'synthetic', approvedAt: '2026-11-04T00:00:00.000Z', paidProviderActivation: 'owner_approved_live_personal_orders' };
    const start = vi.fn(async () => { await startEnginePersonalJob(s.db, 'synthetic_order', policy); throw Error('synthetic_ambiguous_commit'); });
    expect(await recoverEnginePaidJob(s.db, 'synthetic_order', start, kick)).toMatchObject({ status: 'job_recovered' });
    expect(start).toHaveBeenCalledTimes(1); expect(kick).toHaveBeenCalledTimes(1); expect(await s.db.exceptionCase.findMany()).toHaveLength(0);
    const missing = await engineTestDb(); stores.push(missing);
    expect(await recoverEnginePaidJob(missing.db, 'synthetic_order', async () => { throw Error('synthetic_no_job'); }, kick)).toMatchObject({ status: 'retry_scheduled' });
    expect(await missing.db.exceptionCase.findMany()).toHaveLength(0); expect(kick).toHaveBeenCalledTimes(1);
  }, 120_000);
  it('holds the automatic pass, authenticates eye approval, publishes and sends exactly once through the actual outbox', async () => {
    const s = await setup(); expect(await s.reconcile()).toMatchObject({ status: 'operator_review' });
    expect(await readEngineFamilyReady(s.db, await s.context())).toBe(false); expect(await s.claim()).toBeUndefined();
    const operatorPorts = { ...s.ports, db: s.db, storage: () => s.storage, operatorIds: ['synthetic_guy'], parent: async () => ({ id: 'synthetic_guy' }),
      fulfillmentEnabled: true, fulfillment: () => s.ports };
    const request = (body?: unknown) => new NextRequest('http://localhost/api/engine-site/v1/review/synthetic_order', body ? {
      method: 'POST', headers: { origin: 'http://localhost', 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
    expect((await handleEngineOperator(request(), 'synthetic_order', { ...operatorPorts, parent: async () => ({ id: s.parent.id }) })).status).toBe(404);
    const inspected = await (await handleEngineOperator(request(), 'synthetic_order', operatorPorts)).json();
    expect(inspected).toMatchObject({ bookSha256: s.c.bookSha256, readiness: 'blocked', previousDecisionSha256: null });
    // The review screen's read runs the QA delivery recovery (an approval interrupted in the operator's own tab).
    expect(deliveryKick).toHaveBeenCalledWith(s.db, 'synthetic_order');
    const command = await s.command('approve');
    expect((await handleEngineOperator(request({ ...command, actorId: 'forged_owner' }), 'synthetic_order', operatorPorts)).status).toBe(409);
    const accepted = await handleEngineOperator(request(command), 'synthetic_order', operatorPorts); expect(accepted.status).toBe(200); expect(await accepted.json()).toMatchObject({ status: 'ready' });
    const c = await s.context(); expect(await readEngineFamilyReady(s.db, c)).toBe(true);
    const history = await readEngineOperatorHistory(s.db, c.checkpoint.authority);
    expect(history).toHaveLength(1); expect(history[0]).toMatchObject({ actorId: 'synthetic_guy', decision: 'approve', bookSha256: c.bookSha256 });
    expect(Date.parse(history[0].decidedAt)).toBeGreaterThan(0);
    expect((await handleEngineBookRead(new NextRequest('http://localhost/book'), 'synthetic_order', { ...s.ports, db: s.db, storage: () => s.storage, enabled: true, parent: async () => ({ id: s.parent.id }) })).status).toBe(200);
    expect(await s.deliver()).toBe('sent'); expect(s.send).toHaveBeenCalledTimes(1);
    expect(s.send.mock.calls[0]).toEqual([{ to: 'parent@example.invalid', customerName: 'Synthetic', childName: 'סינתטי',
      readUrl: 'https://app.example.invalid/personal/orders/synthetic_order', pdfUrl: 'https://app.example.invalid/personal/orders/synthetic_order#pdf' }, 'book-ready/synthetic_order/engine_site_book/1']);
    const count = (await s.db.bookReadinessManifest.findMany()).length;
    await s.reconcile(); expect((await s.db.bookReadinessManifest.findMany()).length).toBe(count);
    expect(await s.deliver()).toBeNull(); expect(s.send).toHaveBeenCalledTimes(1); expect(s.fetchTts).toHaveBeenCalledTimes(9);
  }, 120_000);
  it('gate-off uses the same automatic pass, policy changes block stale sends, and off/on events are audited and replay-safe', async () => {
    const s = await setup(); await s.reconcile(); const original = (await s.db.bookReadinessManifest.findFirst())!.evidence as any;
    const policy = await readEngineLaunchPolicy(s.db), cmd = { idempotencyKey: 'synthetic_policy_off', expectedPolicySha256: policyDigest(policy), mode: 'off' as const, reason: 'Synthetic automatic mode' };
    const off = await changeEngineLaunchPolicy(s.db, cmd, 'synthetic_guy'); expect(off.changedBy).toBe('synthetic_guy');
    await s.reconcile(); expect(await readEngineFamilyReady(s.db, await s.context())).toBe(true);
    const pointer = (await s.db.bookReadiness.findFirst())!.currentManifestId!, passed = (await s.db.bookReadinessManifest.findUnique({ where: { id: pointer } }))!.evidence as any;
    expect(passed.automatic).toEqual(original.automatic); expect(await readEngineOperatorHistory(s.db, s.c.checkpoint.authority)).toEqual([]);
    const row = await s.claim();
    const required = await changeEngineLaunchPolicy(s.db, { ...cmd, mode: 'required', idempotencyKey: 'synthetic_policy_required', expectedPolicySha256: policyDigest(off) }, 'synthetic_guy');
    expect(await readEngineFamilyReady(s.db, await s.context())).toBe(false);
    expect(await processDelivery(s.db, row, { send: s.send, cas: (r, token, expiry, now) => casEngineClaimSendSlot(s.db, r, token, expiry, now, s.ports) })).toBe('delivery_blocked');
    expect(s.send).not.toHaveBeenCalled();
    await changeEngineLaunchPolicy(s.db, { ...cmd, idempotencyKey: 'synthetic_policy_off_again', expectedPolicySha256: policyDigest(required) }, 'synthetic_guy');
    await s.reconcile(); const rebound = await s.db.deliveryOutbox.findFirst(); expect(rebound!.id).toBe(row.id); expect(rebound!.dedupeKey).toBe(row.dedupeKey);
    await changeEngineLaunchPolicy(s.db, cmd, 'synthetic_guy'); expect((await readEngineLaunchPolicy(s.db)).revision).toBe('synthetic_policy_off_again');
    await expect(changeEngineLaunchPolicy(s.db, cmd, 'forged_actor')).rejects.toThrow('replay_conflict');
    expect(await s.deliver()).toBe('sent'); expect(s.send).toHaveBeenCalledTimes(1); expect(s.fetchTts).toHaveBeenCalledTimes(9);
  }, 120_000);
  it('rejects stale book approvals and binds audited approval to every delivered text/image/audio/PDF hash', async () => {
    const s = await setup(); await s.reconcile();
    const command = await s.command('approve');
    await expect(decideEngineBook(s.db, 'synthetic_order', { ...command, expectedBookSha256: 'f'.repeat(64) }, 'synthetic_guy', s.ports)).rejects.toThrow('changed');
    expect(await readEngineOperatorHistory(s.db, s.c.checkpoint.authority)).toEqual([]);
    await decideEngineBook(s.db, 'synthetic_order', command, 'synthetic_guy', s.ports);
    const c = await s.context(), artifact = await loadEnginePrivateAsset(s.db, c.checkpoint.outputs.materialized_book);
    const value = JSON.parse(s.objects.get(artifact.key)!.toString()); value.manifest.pdfSha256 = 'f'.repeat(64);
    s.objects.set(artifact.key, Buffer.from(JSON.stringify(value)));
    expect((await handleEngineBookRead(new NextRequest('http://localhost/book'), 'synthetic_order', { ...s.ports, db: s.db, storage: () => s.storage,
      enabled: true, parent: async () => ({ id: s.parent.id }) })).status).toBe(404);
    expect(await s.deliver()).toBe('lost_lease'); expect(s.send).not.toHaveBeenCalled();
  }, 120_000);
  it('detects changed private bytes before send, revokes the unsent intent and creates one durable refund liability', async () => {
    const s = await setup(); const policy = await readEngineLaunchPolicy(s.db);
    await changeEngineLaunchPolicy(s.db, { expectedPolicySha256: policyDigest(policy), idempotencyKey: 'synthetic_off', mode: 'off', reason: 'Synthetic' }, 'synthetic_guy');
    await s.reconcile(); const a = await loadEnginePrivateAsset(s.db, s.c.book.pages[3].image.assetId); s.objects.set(a.key, Buffer.from('changed'));
    expect(await s.deliver()).toBe('lost_lease'); expect(s.send).not.toHaveBeenCalled();
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.status).toBe('failed');
    expect((await s.db.exceptionCase.findMany()).length).toBe(1);
    await failEngineOrder(s.db, 'synthetic_order', 'engine_send_assets_changed'); await failEngineOrder(s.db, 'synthetic_order', 'engine_worker_failed');
    expect((await s.db.exceptionCase.findMany()).length).toBe(1); expect(await readEngineFamilyReady(s.db, await s.context())).toBe(false);
  }, 120_000);
  it('uses the existing PayMe refund fence and confirmed notice; terminal replay cannot create a second refund case', async () => {
    const s = await setup(); await s.reconcile(); await decideEngineBook(s.db, 'synthetic_order', await s.command('reject'), 'synthetic_guy', s.ports);
    const claimed = (await claimDueExceptionCases(s.db, new Date(Date.now() + 1000), 1))[0]; expect(claimed.status).toBe('refund_pending'); expect(claimed.scope).toBe(ENGINE_BOOK_SCOPE);
    let saleState: 'paid' | 'refunded' = 'paid';
    const query = vi.fn(async () => ({ state: saleState, rawStatus: saleState })), physicalRefund = vi.fn(async () => ({ state: 'pending' as const, providerActionId: 'synthetic_refund' }));
    const notice = vi.fn(async (_input: { idempotencyKey: string }) => ({ providerMessageId: 'synthetic_notice' }));
    const refund = vi.fn((...[order, key, prior, extra]: Parameters<typeof refundOrderPayment>) => refundOrderPayment(order, key, prior, { ...extra, queryPaymeSale: query, refundPaymeSale: physicalRefund }));
    expect(await processExceptionCase(s.db, claimed, { refund, refundNotice: notice })).toBe('refund_pending');
    expect(physicalRefund).toHaveBeenCalledTimes(1); expect(notice).not.toHaveBeenCalled();
    const next = (await claimDueExceptionCases(s.db, new Date(Date.now() + 300_000), 1))[0];
    expect(await processExceptionCase(s.db, next, { refund, refundNotice: notice })).toBe('refund_pending');
    expect(physicalRefund).toHaveBeenCalledTimes(1); expect(notice).not.toHaveBeenCalled();
    saleState = 'refunded'; const confirmed = (await claimDueExceptionCases(s.db, new Date(Date.now() + 600_000), 1))[0];
    expect(await processExceptionCase(s.db, confirmed, { refund, refundNotice: notice })).toBe('resolved');
    expect(physicalRefund).toHaveBeenCalledTimes(1); expect(notice).toHaveBeenCalledTimes(1);
    expect(notice.mock.calls[0][0].idempotencyKey).toMatch(/^refund-notice\/personal-sale\/synthetic_order\//);
    expect((await s.db.refundAttempt.findFirst())!.status).toBe('confirmed');
    const order = await s.db.order.findUnique({ where: { id: 'synthetic_order' } });
    await refundOrderPayment({ ...order!, payment: null }, 'refund/another_scope_case', null,
      { refundFence: prismaRefundFence(s.db), queryPaymeSale: query, refundPaymeSale: physicalRefund });
    expect(physicalRefund).toHaveBeenCalledTimes(1); expect(await s.db.refundAttempt.findMany()).toHaveLength(1);
    await failEngineOrder(s.db, 'synthetic_order', 'engine_worker_failed'); await s.reconcile();
    expect(await s.db.exceptionCase.findMany()).toHaveLength(1); expect((await s.db.exceptionCase.findFirst())!.status).toBe('resolved');
    expect(await s.claim()).toBeUndefined(); expect(await readEngineFamilyReady(s.db, await s.context())).toBe(false);
  }, 120_000);
  it('an ambiguous personal email cannot replay through a changed launch gate or legacy reissue/recovery', async () => {
    const s = await setup(), policy = await readEngineLaunchPolicy(s.db);
    const off = await changeEngineLaunchPolicy(s.db, { expectedPolicySha256: policyDigest(policy), idempotencyKey: 'synthetic_off', mode: 'off', reason: 'Synthetic' }, 'synthetic_guy');
    await s.reconcile(); const row = await s.claim(), now = new Date();
    await fencedOutboxTerminalWithException(s.db, { row, token: row.attempts, kind: 'send_ambiguous', reason: 'synthetic_unknown_send', now,
      outboxData: { status: 'failed', failureClass: 'send_ambiguous', sendAttempted: true, firstSendAttemptAt: now, leaseExpiresAt: null } });
    await changeEngineLaunchPolicy(s.db, { expectedPolicySha256: policyDigest(off), idempotencyKey: 'synthetic_required', mode: 'required', reason: 'Synthetic' }, 'synthetic_guy');
    const exception = (await claimDueExceptionCases(s.db, new Date(Date.now()+1000),1))[0], replay = vi.fn(), redrive = vi.fn();
    expect(await processExceptionCase(s.db, exception, { replayEmail: replay, redriveGeneration: redrive,
      personalDeliveryAllowed: async () => readEngineFamilyReady(s.db, await s.context()) })).toBe('retry_scheduled');
    expect(replay).not.toHaveBeenCalled(); expect(redrive).not.toHaveBeenCalled(); expect(await s.db.deliveryOutbox.findMany()).toHaveLength(1);
  }, 120_000);
  it('never upgrades a synthetic summary to real engine admission or lets an approve override a raw-evidence hold', async () => {
    const s = await setup(); await expect(admitEngineBookEvidence(s.db, s.storage, s.c)).rejects.toThrow('engine_readmission');
    expect((await reconcileEngineBook(s.db, 'synthetic_order', { storage: s.storage, origin: s.ports.origin })).status).toBe('failed');
    await expect(decideEngineBook(s.db, 'synthetic_order', await s.command('approve'), 'synthetic_guy', s.ports)).rejects.toThrow('held');
    expect(await s.db.exceptionCase.findMany()).toHaveLength(1); expect(s.fetchTts).toHaveBeenCalledTimes(9); expect(s.send).not.toHaveBeenCalled();
  }, 120_000);
  it('a cap stop enters the same failure/refund path without another provider call or a quality downgrade', async () => {
    const s = await engineTestDb(); stores.push(s); const policy: EngineSpendPolicy = { version: 'engine-site-spend-policy/v1', sourceRevision: 'a'.repeat(40),
      maximumMicroUsd: 1_300_000, maximumCalls: 200, approvalReference: 'SYNTHETIC_ONLY', approvedBy: 'synthetic', approvedAt: '2026-11-04T00:00:00.000Z', paidProviderActivation: 'owner_approved_live_personal_orders' };
    await startEnginePersonalJob(s.db, 'synthetic_order', policy);
    const objects = new Map<string, Buffer>(), storage = { put: async (k: string, b: Buffer) => { objects.set(k,b); }, read: async (k: string) => objects.get(k)!, sign: async () => '' };
    const execute = vi.fn(async () => ({ kind: 'completed' as const, result: { output: {}, raw: {}, estimatedMicroUsd: 1_000_000 } }));
    const recipe = async (r: any) => { for (const step of ['page_0_0','page_1_0']) { const wire = { step, quality: r.checkpoint.authority.imageQuality };
      await r.call({ wire, requiredMs: 1000, call: { step, wireSha256: canonicalHash(wire), maximumMicroUsd: engineRecipeSteps().find(s=>s.id===step)!.maximumMicroUsd },
        execute: async (_pending: string | undefined, _signal: AbortSignal, guard: () => Promise<void>) => { await guard(); return execute(); } }); } };
    const invoke = () => runEngineDurableInvocation(s.db, 'synthetic_order', { executor: 'chunk', storage, recipe, assertAdmission: async () => {} });
    expect((await invoke()).kind).toBe('progress'); expect((await invoke()).kind).toBe('held'); expect(execute).toHaveBeenCalledTimes(1);
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { storage, origin: 'https://app.example.invalid' })).toMatchObject({ status: 'failed' });
    expect((await s.db.exceptionCase.findFirst())!.status).toBe('refund_pending');
    expect(parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache).authority.imageQuality).toBe('low');
  }, 120_000);
});
describe('qa-book-email-self-send/v3: the protected fake-payment Preview sends its own ready email (no outbox cron on Preview)', () => {
  const qaPolicy: EngineSpendPolicy = { version: 'engine-site-spend-policy/v1', sourceRevision: 'a'.repeat(40), maximumMicroUsd: 12_000_000,
    maximumCalls: 200, approvalReference: 'SYNTHETIC_TEST_ONLY', approvedBy: 'synthetic_test', approvedAt: '2026-11-04T00:00:00.000Z',
    paidProviderActivation: 'owner_approved_live_personal_orders',
    engineProfile: { version: ENGINE_CURRENT_CUSTOMER_V9, imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' },
      savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY, pageDeliveryPolicy: PAGE_DELIVERY_LADDER } };
  /** A fictional QA order on the fake-payment Preview env (synthetic-book stubs it for a current-engine policy), launch review off. */
  const ready = async (key: string | null) => {
    const s = await syntheticMaterializedEngineBook(image, audio, { policy: { ...qaPolicy, maximumCalls: engineOrderSteps(qaPolicy).length } });
    stores.push(s); const c = await s.finish();
    const ports = { storage: s.storage, origin: 'https://app.example.invalid', admit: async () => s.pages as unknown as SavedPage[] };
    await ensureEngineLaunchPolicy(s.db); const p = await readEngineLaunchPolicy(s.db);
    if (key) await changeEngineLaunchPolicy(s.db, { expectedPolicySha256: policyDigest(p), idempotencyKey: key, mode: 'off', reason: 'Synthetic' }, 'synthetic_guy');
    const deliver = async () => { const r = (await claimDueDeliveries(s.db, new Date(), 1))[0]; return r ? processDelivery(s.db, r, {
      send: async () => ({ providerMessageId: 'synthetic_cron' }), cas: (x, t, e, n) => casEngineClaimSendSlot(s.db, x, t, e, n, ports) }) : null; };
    return { ...s, c, ports, deliver };
  };
  const row = (db: any) => db.deliveryOutbox.findFirst({ where: { orderId: 'synthetic_order', scope: ENGINE_BOOK_SCOPE } });
  it('a ready book is sent once through the outbox CAS with its dedupe key; a repeat reconcile never sends again', async () => {
    const s = await ready('self_send_on');
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.paymentProvider).toBe('qa_fake');
    const sendBookEmail = vi.fn(async () => ({ providerMessageId: 'synthetic_self_send' }));
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toMatchObject({ status: 'ready' });
    expect(sendBookEmail).toHaveBeenCalledTimes(1);
    const sent = await row(s.db);
    expect(sent).toMatchObject({ status: 'sent', providerMessageId: 'synthetic_self_send', sendAttempted: true, sendAttempts: 1 });
    expect((sendBookEmail.mock.calls[0] as any[])[0]).toMatchObject({ idempotencyKey: sent!.dedupeKey });
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toMatchObject({ status: 'ready' });
    expect(sendBookEmail).toHaveBeenCalledTimes(1);
    expect(await claimDueDeliveries(s.db, new Date(), 1)).toEqual([]);
  }, 120_000);
  it('without the port, outside Preview, off the fake QA payment, or for a non-QA order the ready row waits for the cron untouched', async () => {
    const s = await ready('self_send_refusals');
    const sendBookEmail = vi.fn(async () => ({ providerMessageId: 'never' }));
    expect(await reconcileEngineBook(s.db, 'synthetic_order', s.ports)).toMatchObject({ status: 'ready' });
    const untouched = async () => expect(await row(s.db)).toMatchObject({ status: 'scheduled', attempts: 0, sendAttempted: false });
    await untouched();
    const refused = async (env: Record<string, string>) => {
      for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
      expect(await sendEngineQaBookEmail(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toBeNull();
      vi.stubEnv('VERCEL_ENV', 'preview'); vi.stubEnv('ENGINE_SITE_QA_PAYMENT', 'fake'); vi.stubEnv('ENGINE_SITE_FULFILLMENT_ENABLED', 'true');
      await untouched();
    };
    await refused({ VERCEL_ENV: 'production' });
    await refused({ VERCEL_ENV: '' }); // the QA scope alone admits an unset env (local); the self-send needs the Preview
    await refused({ ENGINE_SITE_QA_PAYMENT: 'payme_sandbox' });
    await refused({ ENGINE_SITE_FULFILLMENT_ENABLED: 'false' });
    expect(await sendEngineQaBookEmail(s.db, 'synthetic_order', s.ports)).toBeNull(); await untouched();
    await s.pg.query('UPDATE "Order" SET "paymentProvider"=$1 WHERE id=$2', ['payme', 'synthetic_order']);
    expect(await sendEngineQaBookEmail(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toBeNull(); await untouched();
    await s.pg.query('UPDATE "Order" SET "paymentProvider"=$1 WHERE id=$2', ['qa_fake', 'synthetic_order']);
    expect(sendBookEmail).not.toHaveBeenCalled();
    expect(await sendEngineQaBookEmail(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toMatchObject({ claimed: 1, sent: 1 });
    expect(sendBookEmail).toHaveBeenCalledTimes(1);
  }, 120_000);
  it('claims only this order\'s engine-book row: an older due row of another scope or order stays for the cron', async () => {
    const s = await ready('self_send_scope');
    await s.db.deliveryOutbox.create({ data: { dedupeKey: 'book-ready/synthetic_order/base-book/0', orderId: 'synthetic_order', scope: 'base_book', status: 'scheduled',
      payload: {}, payloadHash: 'synthetic', manifestId: 'synthetic_manifest', inputVersion: 0, createdAt: new Date(Date.now() - 86_400_000) } });
    const sendBookEmail = vi.fn(async () => ({ providerMessageId: 'synthetic_scoped' }));
    await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail });
    expect(await row(s.db)).toMatchObject({ status: 'sent' });
    expect(await s.db.deliveryOutbox.findUnique({ where: { dedupeKey: 'book-ready/synthetic_order/base-book/0' } }))
      .toMatchObject({ status: 'scheduled', attempts: 0, sendAttempted: false });
    expect(await claimDueDeliveries(s.db, new Date(), 1, { orderId: 'another_order', scope: 'base_book' })).toEqual([]);
    expect((await claimDueDeliveries(s.db, new Date(), 1))[0]).toMatchObject({ scope: 'base_book' });
  }, 120_000);
  it('an operator-approved QA book (launch review on) sends once through the same path; the review hold itself sends nothing', async () => {
    const s = await ready(null);
    const sendBookEmail = vi.fn(async () => ({ providerMessageId: 'synthetic_approved' }));
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toMatchObject({ status: 'operator_review' });
    expect(sendBookEmail).not.toHaveBeenCalled();
    expect(await decideEngineBook(s.db, 'synthetic_order', { expectedBookSha256: s.c.bookSha256,
      expectedPolicySha256: policyDigest(await readEngineLaunchPolicy(s.db)), expectedPreviousDecisionSha256: null,
      idempotencyKey: 'self_send_approve', decision: 'approve', reason: 'Synthetic operator eye only' }, 'synthetic_guy',
      { ...s.ports, sendBookEmail })).toMatchObject({ status: 'ready' });
    expect(sendBookEmail).toHaveBeenCalledTimes(1);
    expect(await row(s.db)).toMatchObject({ status: 'sent', providerMessageId: 'synthetic_approved' });
  }, 120_000);
  const approve = async (s: Awaited<ReturnType<typeof ready>>, sendBookEmail: any, key = 'self_send_approve_blip') =>
    decideEngineBook(s.db, 'synthetic_order', { expectedBookSha256: s.c.bookSha256,
      expectedPolicySha256: policyDigest(await readEngineLaunchPolicy(s.db)), expectedPreviousDecisionSha256: null,
      idempotencyKey: key, decision: 'approve', reason: 'Synthetic operator eye only' }, 'synthetic_guy', { ...s.ports, sendBookEmail });
  it('a database blip in the sender lookup during approval still leaves one email retry wake (no silent skip)', async () => {
    const s = await ready(null);
    expect(await reconcileEngineBook(s.db, 'synthetic_order', s.ports)).toMatchObject({ status: 'operator_review' });
    const findUnique = s.db.order.findUnique.bind(s.db.order);
    let blip = true;
    vi.spyOn(s.db.order, 'findUnique').mockImplementation(((args: any) => {
      if (blip && args?.select?.paymentProvider && !args?.select?.status) { blip = false; return Promise.reject(Error('synthetic_db_blip')); }
      return findUnique(args);
    }) as any);
    const sendBookEmail = vi.fn(async () => ({ providerMessageId: 'synthetic_after_blip' }));
    expect(await approve(s, sendBookEmail)).toMatchObject({ status: 'ready' });
    expect(blip).toBe(false);
    expect(sendBookEmail).not.toHaveBeenCalled();
    expect(queueRetry).toHaveBeenCalledTimes(1);
    expect(await engineQaBookEmailRetryDelay(s.db, 'synthetic_order')).not.toBeNull();
    // The wake's ready branch then sends it.
    expect(await sendEngineQaBookEmail(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toMatchObject({ claimed: 1, sent: 1 });
  }, 120_000);
  it('an approval whose reconcile hits a transient read leaves one reconcile-retry wake; the retry readies and sends the book', async () => {
    const s = await ready(null);
    expect(await reconcileEngineBook(s.db, 'synthetic_order', s.ports)).toMatchObject({ status: 'operator_review' });
    const fence = (await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.deliveryFenceVersion;
    const read = s.storage.read;
    let fail = true;
    s.storage.read = async key => {
      if (fail && (await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.deliveryFenceVersion > fence) {
        fail = false; throw Error('synthetic_storage_timeout');
      }
      return read(key);
    };
    const sendBookEmail = vi.fn(async () => ({ providerMessageId: 'synthetic_after_retry' }));
    expect(await approve(s, sendBookEmail, 'self_send_approve_fault')).toMatchObject({ status: 'retry_scheduled' });
    expect(fail).toBe(false);
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.status).toBe('needs_human_qa');
    expect(reconcileRetry).toHaveBeenCalledTimes(1);
    expect(queueRetry).not.toHaveBeenCalled();
    // The wake runs once the fault's retry is due (caller mode, like the queue branch).
    const sessionId = engineRecoveryKey('synthetic_order', 'fulfillment');
    const fault = await s.db.wizardSession.findUnique({ where: { sessionId } });
    await s.db.wizardSession.update({ where: { sessionId }, data: { data: { ...(fault!.data as object), nextAt: 0 } } });
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail, emailRetry: 'caller' })).toMatchObject({ status: 'ready' });
    expect(sendBookEmail).toHaveBeenCalledTimes(1);
    expect(await row(s.db)).toMatchObject({ status: 'sent', providerMessageId: 'synthetic_after_retry' });
  }, 120_000);
  it('an approval whose reconcile faults on its first job read still leaves one reconcile-retry wake', async () => {
    const s = await ready(null);
    expect(await reconcileEngineBook(s.db, 'synthetic_order', s.ports)).toMatchObject({ status: 'operator_review' });
    const findUnique = s.db.generationJob.findUnique.bind(s.db.generationJob);
    let fail = true;
    vi.spyOn(s.db.generationJob, 'findUnique').mockImplementation((async (args: any) => {
      if (fail && (await s.db.atomicOperationReceipt.findMany({ where: { orderId: 'synthetic_order', kind: 'engine_site_operator_review_v1' } })).length) {
        fail = false; throw Error('synthetic_db_blip');
      }
      return findUnique(args);
    }) as any);
    const sendBookEmail = vi.fn(async () => ({ providerMessageId: 'never' }));
    expect(await approve(s, sendBookEmail, 'self_send_approve_job_blip')).toMatchObject({ status: 'retry_scheduled' });
    expect(fail).toBe(false);
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))).toMatchObject({ status: 'needs_human_qa',
      deliveryHoldReason: 'engine_site_hold:operator_review' });
    expect(reconcileRetry).toHaveBeenCalledTimes(1);
    expect(sendBookEmail).not.toHaveBeenCalled();
  }, 120_000);
  it('a provider failure stays on the outbox row (normal retry) and never changes the ready book', async () => {
    const s = await ready('self_send_fail');
    const sendBookEmail = vi.fn(async () => { throw Error('synthetic_provider_down'); });
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toMatchObject({ status: 'ready' });
    expect(sendBookEmail).toHaveBeenCalledTimes(1);
    const failed = await row(s.db);
    expect(failed).toMatchObject({ status: 'scheduled', sendAttempted: true, sentAt: null });
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.status).toBe('ready');
    expect(await s.db.exceptionCase.findMany()).toHaveLength(0);
    // Preview has no outbox cron: the failure publishes one QA-queue retry wake for this pending state (due = the row's retry time).
    expect(queueRetry).toHaveBeenCalledTimes(1);
    expect(queueRetry.mock.calls[0][1]).toBe('synthetic_order');
    const state = await engineQaBookEmailRetryDelay(s.db, 'synthetic_order');
    expect(state).toMatchObject({ dueMs: failed!.nextAttemptAt!.getTime(), claimVersion: failed!.attempts });
    expect(state!.seconds).toBeGreaterThanOrEqual(2); expect(state!.seconds).toBeLessThanOrEqual(1800);
    // The queued retry, once due, sends through the same scoped path; nothing stays pending afterwards.
    await s.db.deliveryOutbox.update({ where: { id: failed!.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    const recovered = vi.fn(async () => ({ providerMessageId: 'synthetic_retry_sent' }));
    expect(await sendEngineQaBookEmail(s.db, 'synthetic_order', { ...s.ports, sendBookEmail: recovered })).toMatchObject({ claimed: 1, sent: 1 });
    expect((recovered.mock.calls[0] as any[])[0]).toMatchObject({ idempotencyKey: failed!.dedupeKey });
    expect(await row(s.db)).toMatchObject({ status: 'sent', providerMessageId: 'synthetic_retry_sent' });
    expect(await engineQaBookEmailRetryDelay(s.db, 'synthetic_order')).toBeNull();
  }, 120_000);
  it('an answer without a provider message id (a stub EMAIL_PROVIDER) is not a delivery: the row stays pending with a retry', async () => {
    const s = await ready('self_send_stub');
    const stub = vi.fn(async () => ({}));
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail: stub })).toMatchObject({ status: 'ready' });
    expect(stub).toHaveBeenCalledTimes(1);
    expect(await row(s.db)).toMatchObject({ status: 'scheduled', sentAt: null, providerMessageId: null });
    expect(queueRetry).toHaveBeenCalledTimes(1);
    // Inside a queue wake (caller mode) the same pending email is the wake's to publish: reconcile publishes nothing itself.
    expect(await engineQaBookEmailRetryDelay(s.db, 'synthetic_order')).not.toBeNull();
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail: stub, emailRetry: 'caller' })).toMatchObject({ status: 'ready' });
    expect(queueRetry).toHaveBeenCalledTimes(1);
  }, 120_000);
  it('a send stranded in processing past its lease is reclaimed by the next QA reconcile (no delivery_in_progress dead end)', async () => {
    const s = await ready('self_send_stranded');
    expect(await reconcileEngineBook(s.db, 'synthetic_order', s.ports)).toMatchObject({ status: 'ready' });
    const r = await row(s.db);
    await s.db.deliveryOutbox.update({ where: { id: r!.id }, data: { status: 'processing', attempts: r!.attempts + 1, sendAttempted: true,
      sendAttempts: 1, firstSendAttemptAt: new Date(Date.now() - 120_000), leaseExpiresAt: new Date(Date.now() - 1000) } });
    expect(await engineQaBookEmailRetryDelay(s.db, 'synthetic_order')).toMatchObject({ seconds: 2 });
    const sendBookEmail = vi.fn(async () => ({ providerMessageId: 'synthetic_reclaimed' }));
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toMatchObject({ status: 'delivery_in_progress' });
    expect(sendBookEmail).toHaveBeenCalledTimes(1);
    expect((sendBookEmail.mock.calls[0] as any[])[0]).toMatchObject({ idempotencyKey: r!.dedupeKey });
    expect(await row(s.db)).toMatchObject({ status: 'sent', providerMessageId: 'synthetic_reclaimed' });
    expect(queueRetry).not.toHaveBeenCalled();
  }, 120_000);
  it('a send-time CAS that fails the order (bytes changed after acceptance) reports failed, sends nothing and schedules no retry', async () => {
    const s = await ready('self_send_changed');
    const read = s.storage.read, page = await loadEnginePrivateAsset(s.db, s.c.book.pages[3].image.assetId);
    // Valid bytes through acceptance; changed bytes only once the order has committed ready (the send-time reread).
    s.storage.read = async key => key === page.key &&
      (await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))?.status === 'ready' ? Buffer.from('changed') : read(key);
    const sendBookEmail = vi.fn(async () => ({ providerMessageId: 'never' }));
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toEqual({ status: 'failed' });
    expect(sendBookEmail).not.toHaveBeenCalled();
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.status).toBe('failed');
    expect(await engineQaBookEmailRetryDelay(s.db, 'synthetic_order')).toBeNull();
    expect(queueRetry).not.toHaveBeenCalled();
  }, 120_000);
  it('a transient storage error at the send-time CAS leaves a retry pending; the next reconcile rebinds the row and sends', async () => {
    const s = await ready('self_send_transient');
    const read = s.storage.read, page = await loadEnginePrivateAsset(s.db, s.c.book.pages[2].image.assetId);
    let fail = true;
    s.storage.read = async key => {
      if (fail && key === page.key && (await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))?.status === 'ready') {
        fail = false; throw Error('synthetic_storage_timeout');
      }
      return read(key);
    };
    const sendBookEmail = vi.fn(async () => ({ providerMessageId: 'synthetic_after_fault' }));
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toMatchObject({ status: 'ready' });
    expect(sendBookEmail).not.toHaveBeenCalled();
    expect(await row(s.db)).toMatchObject({ status: 'delivery_blocked', sendAttempted: false });
    const pending = await engineQaBookEmailRetryDelay(s.db, 'synthetic_order');
    expect(pending).not.toBeNull(); expect(pending!.seconds).toBeGreaterThan(2);
    expect(queueRetry).toHaveBeenCalledTimes(1);
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail, emailRetry: 'caller' })).toMatchObject({ status: 'ready' });
    expect(sendBookEmail).toHaveBeenCalledTimes(1);
    expect(await row(s.db)).toMatchObject({ status: 'sent', providerMessageId: 'synthetic_after_fault' });
    expect(await engineQaBookEmailRetryDelay(s.db, 'synthetic_order')).toBeNull();
    expect(queueRetry).toHaveBeenCalledTimes(1);   // caller mode: the queue wake owns the retry
  }, 120_000);
  it('a worker that no longer holds the claim (reclaimed and sent, or lease expired) never fails the book on changed bytes', async () => {
    const s = await ready('self_send_guard');
    expect(await reconcileEngineBook(s.db, 'synthetic_order', s.ports)).toMatchObject({ status: 'ready' });
    const read = s.storage.read, page = await loadEnginePrivateAsset(s.db, s.c.book.pages[3].image.assetId);
    s.storage.read = async key => key === page.key ? Buffer.from('changed') : read(key);
    const [a] = await claimDueDeliveries(s.db, new Date(), 1);
    const cas = (claimed: typeof a) => casEngineClaimSendSlot(s.db, claimed, claimed.attempts, new Date(Date.now() + 240_000), new Date(), s.ports);
    // B reclaimed the row after A's lease and sent it; A's late verification fails.
    await s.db.deliveryOutbox.update({ where: { id: a.id }, data: { attempts: a.attempts + 1, status: 'sent', sendAttempted: true,
      sendAttempts: 1, sentAt: new Date(), providerMessageId: 'synthetic_b' } });
    expect(await cas(a)).toBe('lost_lease');
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.status).toBe('ready');
    // A still has the token but its lease expired: it is not the owner either.
    await s.db.deliveryOutbox.update({ where: { id: a.id }, data: { attempts: a.attempts, status: 'processing', sendAttempted: false,
      sendAttempts: 0, sentAt: null, providerMessageId: null, leaseExpiresAt: new Date(Date.now() - 1000) } });
    expect(await cas(a)).toBe('lost_lease');
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.status).toBe('ready');
    expect(await s.db.exceptionCase.findMany()).toHaveLength(0);
    // The live owner does fail it (the existing changed-bytes path).
    await s.db.deliveryOutbox.update({ where: { id: a.id }, data: { leaseExpiresAt: new Date(Date.now() + 240_000) } });
    expect(await cas(a)).toBe('delivery_blocked');
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.status).toBe('failed');
  }, 120_000);
  it('a claim whose lease expired while it verified the book does not take the send slot (the CAS reads a fresh clock)', async () => {
    const s = await ready('self_send_fresh_clock');
    expect(await reconcileEngineBook(s.db, 'synthetic_order', s.ports)).toMatchObject({ status: 'ready' });
    const [a] = await claimDueDeliveries(s.db, new Date(), 1);
    await s.db.deliveryOutbox.update({ where: { id: a.id }, data: { leaseExpiresAt: new Date(Date.now() - 1000) } });
    // Claimed five minutes ago (its `now`); the lease ran out during verification.
    expect(await casEngineClaimSendSlot(s.db, a, a.attempts, new Date(Date.now() - 60_000), new Date(Date.now() - 300_000), s.ports)).toBe('lost_lease');
    expect(await row(s.db)).toMatchObject({ sendAttempted: false, sendAttempts: 0 });
  }, 120_000);
  it('a transient storage fault after a provider attempt keeps the claim; its lease expiry makes the email claimable again', async () => {
    const s = await ready('self_send_after_attempt');
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail: async () => { throw Error('synthetic_provider_down'); } }))
      .toMatchObject({ status: 'ready' });
    const first = await row(s.db);
    expect(first).toMatchObject({ status: 'scheduled', sendAttempted: true });
    await s.db.deliveryOutbox.update({ where: { id: first!.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    const read = s.storage.read, page = await loadEnginePrivateAsset(s.db, s.c.book.pages[2].image.assetId);
    let fail = true;
    s.storage.read = async key => { if (fail && key === page.key) { fail = false; throw Error('synthetic_storage_timeout'); } return read(key); };
    const sendBookEmail = vi.fn(async () => ({ providerMessageId: 'synthetic_second' }));
    expect(await sendEngineQaBookEmail(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toMatchObject({ claimed: 1, lost_lease: 1 });
    expect(sendBookEmail).not.toHaveBeenCalled();
    const kept = await row(s.db);
    expect(kept).toMatchObject({ status: 'processing', sendAttempted: true, sentAt: null });
    expect(await engineQaBookEmailRetryDelay(s.db, 'synthetic_order')).toMatchObject({ dueMs: kept!.leaseExpiresAt!.getTime() });
    await s.db.deliveryOutbox.update({ where: { id: kept!.id }, data: { leaseExpiresAt: new Date(Date.now() - 1000) } });
    expect(await sendEngineQaBookEmail(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toMatchObject({ claimed: 1, sent: 1 });
    expect(await row(s.db)).toMatchObject({ status: 'sent', providerMessageId: 'synthetic_second' });
  }, 120_000);
  it('the retry lookup is scoped to QA orders: a ready real-payment order with a pending row gets no QA wake', async () => {
    const s = await ready('self_send_scope');
    expect(await reconcileEngineBook(s.db, 'synthetic_order', s.ports)).toMatchObject({ status: 'ready' });
    expect(await engineQaBookEmailRetryDelay(s.db, 'synthetic_order')).not.toBeNull();
    await s.db.order.update({ where: { id: 'synthetic_order' }, data: { paymentProvider: 'payme' } });
    expect(await engineQaBookEmailRetryDelay(s.db, 'synthetic_order')).toBeNull();
  }, 120_000);
  it('a row claimed QA_EMAIL_MAX_CLAIMS times without a send stops retrying on its own', async () => {
    const s = await ready('self_send_claim_cap');
    expect(await reconcileEngineBook(s.db, 'synthetic_order', s.ports)).toMatchObject({ status: 'ready' });
    const r = await row(s.db);
    expect(await engineQaBookEmailRetryDelay(s.db, 'synthetic_order')).not.toBeNull();
    await s.db.deliveryOutbox.update({ where: { id: r!.id }, data: { attempts: QA_EMAIL_MAX_CLAIMS } });
    expect(await engineQaBookEmailRetryDelay(s.db, 'synthetic_order')).toBeNull();
  }, 120_000);
  it('a late deterministic read in reconcile never fails a book whose email was already sent', async () => {
    const s = await ready('self_send_late_read');
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail: async () => ({ providerMessageId: 'synthetic_b' }) }))
      .toMatchObject({ status: 'ready' });
    expect(await row(s.db)).toMatchObject({ status: 'sent' });
    s.storage.read = async () => Buffer.from('changed');
    expect(await reconcileEngineBook(s.db, 'synthetic_order', s.ports)).toEqual({ status: 'operator_reconciliation_required' });
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.status).toBe('ready');
  }, 120_000);
  it('a send-time fault that parks the order for an operator is reported as such, not as ready', async () => {
    const s = await ready('self_send_park');
    const sessionId = engineRecoveryKey('synthetic_order', 'send');
    await s.db.wizardSession.upsert({ where: { sessionId }, create: { sessionId, data: { attempts: 2, nextAt: 0 } }, update: { data: { attempts: 2, nextAt: 0 } } });
    const read = s.storage.read, page = await loadEnginePrivateAsset(s.db, s.c.book.pages[2].image.assetId);
    s.storage.read = async key => key === page.key &&
      (await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))?.status === 'ready' ? (() => { throw Error('synthetic_storage_timeout'); })() : read(key);
    const sendBookEmail = vi.fn(async () => ({ providerMessageId: 'never' }));
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toEqual({ status: 'operator_reconciliation_required' });
    expect((await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))!.status).toBe('needs_human_qa');
    expect(sendBookEmail).not.toHaveBeenCalled();
    expect(await engineQaBookEmailRetryDelay(s.db, 'synthetic_order')).toBeNull();
  }, 120_000);
  it('the committed failed status is reported even when a later write of the drain throws', async () => {
    const s = await ready('self_send_reread');
    const read = s.storage.read, page = await loadEnginePrivateAsset(s.db, s.c.book.pages[3].image.assetId);
    s.storage.read = async key => key === page.key &&
      (await s.db.order.findUnique({ where: { id: 'synthetic_order' } }))?.status === 'ready' ? Buffer.from('changed') : read(key);
    const updateMany = s.db.deliveryOutbox.updateMany.bind(s.db.deliveryOutbox);
    vi.spyOn(s.db.deliveryOutbox, 'updateMany').mockImplementation(((args: any) =>
      args?.data?.status === 'delivery_blocked' ? Promise.reject(Error('synthetic_write_lost')) : updateMany(args)) as any);
    const sendBookEmail = vi.fn(async () => ({ providerMessageId: 'never' }));
    expect(await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail })).toEqual({ status: 'failed' });
    expect(sendBookEmail).not.toHaveBeenCalled();
  }, 120_000);
  it('an expired claim that already used every provider attempt never reaches the provider again', async () => {
    const s = await ready('self_send_cap');
    expect(await reconcileEngineBook(s.db, 'synthetic_order', s.ports)).toMatchObject({ status: 'ready' });
    const r = await row(s.db);
    await s.db.deliveryOutbox.update({ where: { id: r!.id }, data: { status: 'processing', attempts: r!.attempts + 6, sendAttempted: true,
      sendAttempts: 6, firstSendAttemptAt: new Date(Date.now() - 600_000), leaseExpiresAt: new Date(Date.now() - 1000) } });
    const sendBookEmail = vi.fn(async () => ({ providerMessageId: 'seventh' }));
    await reconcileEngineBook(s.db, 'synthetic_order', { ...s.ports, sendBookEmail });
    expect(sendBookEmail).not.toHaveBeenCalled();
    expect(await row(s.db)).toMatchObject({ status: 'failed', sentAt: null, lastError: 'send_attempts_exhausted' });
    expect(await engineQaBookEmailRetryDelay(s.db, 'synthetic_order')).toBeNull();
  }, 120_000);
});