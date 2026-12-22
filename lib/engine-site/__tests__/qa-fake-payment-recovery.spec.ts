import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// engine-inline-poll/v1: these synthetic queues answer pending one wake at a time, so the worker must not wait 15 s inside an invocation.
beforeEach(() => { vi.stubEnv('ENGINE_QA_INLINE_POLL_MS', '0'); });
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';
import { POST } from '@/app/api/engine-site/v1/qa/fake-payment/route';
import { kickEngineQaOrder } from '../qa-kick';
import { engineTestDb } from './engine-test-db';
import { engineRecoveryKey } from '../failure-policy';
import { ENGINE_QA_FAKE_PROVIDER, engineQaFakePaymentId } from '../qa-order-policy';
import { prepareEngineOrder, resolveEngineWizardOptions } from '../personal-orders';
import { parseEngineCheckpoint } from '../durable-worker';
import { syntheticEngineActivationEnv, syntheticEngineOrderInput, syntheticEngineQaEnv, syntheticQaOrigin } from './synthetic-order';

import { canonicalHash } from '@/lib/canonical-json';
import { ENGINE_QA_QUEUE_DISPATCH, configuredEngineSpendPolicy, engineOrderSteps, engineQaQueueBinding } from '../platform-policy';
import { handleEngineQaQueueWake } from '../qa-queue';
import { runProductionPersonalWorker } from '../production-worker';
import { inspectEngineOrderMeter } from '../order-meter';
import type { EngineRecipe, PreparedEngineCall } from '../durable-worker';
import { ENGINE_STORYBOARD_HELD, ENGINE_STORYBOARD_PREPARATION_REFUSED, ENGINE_STORY_READING_HELD, ENGINE_STORY_READING_INVALID, engineSiteFail } from '../contract';
import { SimpleStoryboardDiagnosticError } from '@/lib/personal-wizard/simple-storyboard-diagnostic';
import { engineRefusalOutsideCalls } from '../failure-policy';

const route = vi.hoisted(() => ({
  db: null as PrismaClient | null,
  parent: 'synthetic_parent',
  wake: vi.fn(),
  start: vi.fn(),
  send: vi.fn(),
  // Pass-through spies: the refund path, the missing-job scheduler and the generation backstop.
  fail: vi.fn(),
  recover: vi.fn(),
  backstop: vi.fn(),
  reconcile: vi.fn(),
  emailSend: vi.fn(),
  emailDelay: vi.fn(),
  recipe: (async () => {}) as EngineRecipe,
  objects: new Map<string, Buffer>(),
}));
vi.mock('@/lib/prisma', () => ({ get prisma() { return route.db; } }));
vi.mock('@/lib/auth-session', () => ({ resolveUserFromRequest: async () => ({ user: { id: route.parent } }) }));
vi.mock('@/lib/generation-chunked/chain-worker', () => ({ chainGenerationWorker: route.wake }));
vi.mock('@vercel/queue', () => ({ send: route.send }));
vi.mock('../native-recipe', () => ({ createEngineNativeRecipe: () => route.recipe }));
vi.mock('../private-storage', async importOriginal => ({
  ...await importOriginal<typeof import('../private-storage')>(),
  productionEnginePrivateStorage: () => ({
    put: async (key: string, bytes: Buffer) => { route.objects.set(key, bytes); },
    read: async (key: string) => route.objects.get(key)!,
    archiveGenerations: async (keys: readonly string[]) => keys.flatMap(name => {
      const bytes = route.objects.get(name);
      return bytes ? [{ name, size: bytes.length, id: name, version: 'generation_1', updated: 'test_time', etag: canonicalHash(name) }] : [];
    }),
    sign: async () => { throw Error('external_storage_forbidden'); },
  }),
}));
vi.mock('../personal-jobs', async importOriginal => {
  const jobs = await importOriginal<typeof import('../personal-jobs')>();
  return { ...jobs, startEnginePersonalJob: route.start.mockImplementation(jobs.startEnginePersonalJob) };
});
vi.mock('../fulfillment', async importOriginal => {
  const actual = await importOriginal<typeof import('../fulfillment')>();
  return { ...actual, failEngineOrder: route.fail.mockImplementation(actual.failEngineOrder),
    recoverEnginePaidJob: route.recover.mockImplementation(actual.recoverEnginePaidJob),
    reconcileEngineBook: route.reconcile.mockImplementation(actual.reconcileEngineBook),
    sendEngineQaBookEmail: route.emailSend.mockImplementation(actual.sendEngineQaBookEmail),
    engineQaBookEmailRetryDelay: route.emailDelay.mockImplementation(actual.engineQaBookEmailRetryDelay) };
});
vi.mock('../generation-backstop', async importOriginal => {
  const actual = await importOriginal<typeof import('../generation-backstop')>();
  return { ...actual, reconcileEngineGeneration: route.backstop.mockImplementation(actual.reconcileEngineGeneration) };
});

const orderId = 'synthetic_order';
const stores: Awaited<ReturnType<typeof engineTestDb>>[] = [];
const payment = () => POST(new NextRequest(syntheticQaOrigin + '/api/engine-site/v1/qa/fake-payment', {
  method: 'POST',
  headers: { origin: syntheticQaOrigin, 'content-type': 'application/json' },
  body: JSON.stringify({ orderId }),
}));

async function setup() {
  const store = await engineTestDb();
  stores.push(store);
  const activation = syntheticEngineActivationEnv();
  const policy = JSON.parse(activation.ENGINE_SITE_SPEND_POLICY);
  for (const [name, value] of Object.entries({
    ...activation, ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake',
    ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...policy, maximumCalls: 121, maximumMicroUsd: 12_000_000,
      engineProfile: { version: 'customer-current-engine/v11',
        imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'low' } } }),
  })) vi.stubEnv(name, value);
  const { pg, db, parent } = store;
  await pg.exec(`ALTER TABLE "Order" ADD COLUMN "userId" text, ADD COLUMN "selectedVoice" text,
    ADD COLUMN "paymentId" text, ADD COLUMN "checkoutAttemptToken" text, ADD COLUMN "checkoutAttemptAt" timestamptz;`);
  const qa = prepareEngineOrder({ ...syntheticEngineOrderInput('dad_v2'), fictionalQa: true }, parent, resolveEngineWizardOptions());
  await pg.query('UPDATE "WizardSession" SET "sessionId"=$1, data=$2 WHERE id=$3',
    [qa.sessionId, JSON.stringify({ ...qa.snapshot, inputSha256: qa.inputSha256 }), 'synthetic_session']);
  await pg.query(`UPDATE "Order" SET status='draft', "paymentProvider"=NULL, "paymeTransactionId"=NULL,
    "userId"=$1, "selectedVoice"='dad_v2', data=data || $2::jsonb WHERE id=$3`,
    [parent.id, JSON.stringify({ storySourceHash: qa.inputSha256 }), orderId]);
  route.db = db;
  return { db, pg, parent, kick: () => kickEngineQaOrder(db, orderId, parent.id, route.wake) };
}

afterEach(async () => {
  for (const store of stores.splice(0)) await store.pg.close();
  route.db = null;
  route.parent = 'synthetic_parent';
  route.start.mockClear();
  route.fail.mockClear();
  route.recover.mockClear();
  route.backstop.mockClear();
  route.reconcile.mockClear();
  route.emailSend.mockClear();
  route.emailDelay.mockClear();
  route.wake.mockReset();
  route.send.mockReset();
  route.recipe = async () => {};
  route.objects.clear();
  vi.unstubAllEnvs();
});

describe('hosted simulated payment and missing-job recovery', () => {
  it('persists one payment, navigates to status after failed creation and recovers under the exact runtime policy', async () => {
    const { db, kick } = await setup();
    route.start.mockRejectedValueOnce(Error('synthetic_start_failed'));
    const paid = await payment();
    expect(paid.status).toBe(200);
    expect(await paid.json()).toEqual({ status: 'paid', orderId, next: '/personal/orders/synthetic_order' });
    const proof = { paymentProvider: ENGINE_QA_FAKE_PROVIDER, paymentId: engineQaFakePaymentId(orderId), paymeTransactionId: null };
    expect(await db.order.findUnique({ where: { id: orderId } })).toMatchObject({ ...proof, status: 'paid' });
    expect(await db.generationJob.findUnique({ where: { orderId } })).toBeNull();
    expect(route.wake).not.toHaveBeenCalled();
    expect(await kick()).toBe('retry_scheduled');
    expect(route.start).toHaveBeenCalledTimes(1);

    const sessionId = engineRecoveryKey(orderId, 'paid_job');
    const state = await db.wizardSession.findUnique({ where: { sessionId } });
    expect(state?.data).toMatchObject({ attempts: 1, code: 'engine_paid_job_not_created' });
    await db.wizardSession.update({ where: { sessionId }, data: { data: { attempts: 1, nextAt: 0 } } });
    expect(await kick()).toBe('job_recovered');
    expect(route.start).toHaveBeenLastCalledWith(db, orderId, expect.objectContaining({ maximumCalls: 121 }));
    expect(route.wake).toHaveBeenCalledOnce();
    const job = await db.generationJob.findUnique({ where: { orderId } });
    expect(parseEngineCheckpoint(job?.pipelineCache).authority).toMatchObject({
      currentEngine: 'customer-current-engine/v11',
      imageModelPolicy: { model: 'gpt-image-2.6-sunburst', complexity: 'low' },
      budget: { maximumCalls: 121, maximumMicroUsd: 12_000_000 },
    });
    expect(await db.order.findUnique({ where: { id: orderId } })).toMatchObject({ ...proof, status: 'generating' });
    expect(await (await payment()).json()).toMatchObject({ status: 'already_paid' });
    expect(await db.generationJob.findUnique({ where: { orderId } })).toEqual(job);
    expect(route.start).toHaveBeenCalledTimes(2);
    expect(route.wake).toHaveBeenCalledOnce();
  });

  it('creates exactly one job when replay and status polling race, before any worker call', async () => {
    const { pg, db, parent, kick } = await setup();
    const { confirmEngineQaFakePayment } = await import('../qa-fake-payment');
    await confirmEngineQaFakePayment(db, orderId, parent.id);
    const results = await Promise.all([payment(), kick(), kick()]);
    expect(results[0].status).toBe(200);
    expect(await results[0].json()).toMatchObject({ status: 'already_paid' });
    expect((await pg.query('SELECT id FROM "GenerationJob"')).rows).toHaveLength(1);
    expect((await pg.query('SELECT kind FROM "AtomicOperationReceipt"')).rows).toHaveLength(1);
  });

  it('refuses recovery for a foreign parent, mixed payment proof, held order or disabled checkout', async () => {
    const { pg, db, parent, kick } = await setup();
    const { confirmEngineQaFakePayment } = await import('../qa-fake-payment');
    await confirmEngineQaFakePayment(db, orderId, parent.id);
    route.parent = 'another_parent';
    expect((await payment()).status).toBe(403);
    expect(await kickEngineQaOrder(db, orderId, route.parent, route.wake)).toBe('not_qa');
    route.parent = parent.id;
    await pg.exec(`UPDATE "Order" SET "paymeTransactionId"='unexpected_sale'`);
    expect(await kick()).toBe('idle');
    expect((await payment()).status).toBe(409);
    await pg.exec(`UPDATE "Order" SET "paymeTransactionId"=NULL, "manualReviewRequired"=true`);
    expect(await kick()).toBe('idle');
    await pg.exec(`UPDATE "Order" SET "manualReviewRequired"=false`);
    vi.stubEnv('ENGINE_SITE_CHECKOUT_ENABLED', 'false');
    expect(await kick()).toBe('idle');
    expect((await payment()).status).toBe(404);
    expect(route.start).not.toHaveBeenCalled();
    expect(route.wake).not.toHaveBeenCalled();
  });
});

function queueEnv() {
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticQARun');
  vi.stubEnv('GENERATION_SECRET', 'SYNTHETIC_QUEUE_SIGNING_KEY');
  vi.stubEnv('ENGINE_SITE_SPEND_POLICY', JSON.stringify({
    ...configuredEngineSpendPolicy(), qaWorkerDispatch: ENGINE_QA_QUEUE_DISPATCH,
  }));
  const pending = new Map<string, unknown>();
  route.send.mockImplementation(async (_topic: string, payload: unknown, options: { idempotencyKey: string }) => {
    if (!pending.has(options.idempotencyKey)) pending.set(options.idempotencyKey, payload);
  });
  return pending;
}

function fakeProviderCall(execute: PreparedEngineCall['execute']): PreparedEngineCall {
  const step = 'story_author', wire = { step, synthetic: true };
  const slot = engineOrderSteps(configuredEngineSpendPolicy()).find(s => s.id === step)!;
  return { wire, call: { maximumMicroUsd: slot.maximumMicroUsd, step, wireSha256: canonicalHash(wire) }, requiredMs: 20_000, completionDeadlineMs: 3_600_000,
    async execute(pendingId, signal, guard) {
      await guard();
      return execute(pendingId, signal, guard);
    } };
}

const providerId = 'msgbatch_synthetic';
const queuedProviderAnswer = { kind: 'pending' as const, id: providerId, raw: { id: providerId } };

describe('deployment-bound hosted QA queue', () => {
  it('qa-book-email-self-send/v3: one pending email state is one wake for every publisher; a ready wake reconciles and re-publishes before it acks', async () => {
    const { db, pg, parent, kick } = await setup();
    const pending = queueEnv();
    const { confirmEngineQaFakePayment } = await import('../qa-fake-payment');
    const { enqueueEngineQaEmailRetry } = await import('../qa-queue');
    await confirmEngineQaFakePayment(db, orderId, parent.id, engineQaQueueBinding(configuredEngineSpendPolicy())!);
    route.send.mockClear(); pending.clear();
    const due = 1_900_000_000_000, state = (seconds: number, dueMs: number) => ({ seconds, dueMs, claimVersion: 3 });
    route.emailDelay.mockResolvedValueOnce(state(61, due));
    expect(await enqueueEngineQaEmailRetry(db, orderId)).toBe(true);
    expect(route.send.mock.calls[0][2]).toMatchObject({ delaySeconds: 61 });
    const retry = [...pending.values()][0] as { wake: Record<string, unknown> };
    expect(retry.wake).toMatchObject({ orderId, hop: 0, epoch: due });
    // The parent's status kick of a ready order republishes the same wake: one idempotency key (no fork); a lost publish is recreated.
    await pg.query(`UPDATE "Order" SET status='ready' WHERE id=$1`, [orderId]);
    route.emailDelay.mockResolvedValueOnce(state(61, due));
    expect(await kick()).toBe('enqueued');
    expect(route.send.mock.calls[1][2].idempotencyKey).toBe(route.send.mock.calls[0][2].idempotencyKey);
    // A ready wake runs reconcile (the cron's rebind path) with the real sender in caller mode, then publishes the next pending state.
    route.reconcile.mockResolvedValueOnce({ status: 'ready' });
    route.emailDelay.mockResolvedValueOnce(state(45, due + 60_000));
    route.send.mockClear();
    await handleEngineQaQueueWake(db, retry);
    expect(route.reconcile).toHaveBeenCalledTimes(1);
    expect(route.reconcile.mock.calls[0][1]).toBe(orderId);
    expect(route.reconcile.mock.calls[0][2]).toMatchObject({ sendBookEmail: expect.any(Function), emailRetry: 'caller' });
    expect(route.send).toHaveBeenCalledTimes(1);
    expect(route.send.mock.calls[0][1]).toMatchObject({ wake: { orderId, hop: 0, epoch: due + 60_000 } });
    expect(route.send.mock.calls[0][2]).toMatchObject({ delaySeconds: 45 });
    // A wake that arrived before its row was due (same pending state) continues on the next hop, never on its spent key.
    route.reconcile.mockResolvedValueOnce({ status: 'ready' });
    route.emailDelay.mockResolvedValueOnce(state(5, due));
    route.send.mockClear();
    await handleEngineQaQueueWake(db, retry);
    expect(route.send.mock.calls[0][1]).toMatchObject({ wake: { orderId, hop: 1, epoch: due } });
    // A failed publish fails the wake (the queue redelivers it) instead of acking a lost retry.
    route.reconcile.mockResolvedValueOnce({ status: 'ready' });
    route.emailDelay.mockResolvedValueOnce(state(45, due + 60_000));
    route.send.mockRejectedValueOnce(Error('synthetic_queue_unavailable'));
    await expect(handleEngineQaQueueWake(db, retry)).rejects.toThrow('synthetic_queue_unavailable');
    // Sent or terminal: nothing pending ends the chain, and the kick publishes nothing.
    route.reconcile.mockResolvedValueOnce({ status: 'ready' });
    route.emailDelay.mockResolvedValueOnce(null);
    route.send.mockClear();
    await handleEngineQaQueueWake(db, retry);
    route.emailDelay.mockResolvedValueOnce(null);
    expect(await kick()).toBe('idle');
    expect(route.send).not.toHaveBeenCalled();
    // A redelivered acceptance wake whose book already committed ready (no longer sealed-acceptable) continues as its email wake.
    const { enqueueSealedQaAcceptance } = await import('../qa-queue');
    pending.clear();
    await enqueueSealedQaAcceptance(orderId, engineQaQueueBinding(configuredEngineSpendPolicy())!, 7);
    const acceptance = [...pending.values()][0];
    route.reconcile.mockClear(); route.reconcile.mockResolvedValueOnce({ status: 'ready' });
    route.emailDelay.mockResolvedValueOnce(state(9, due + 90_000));
    route.send.mockClear();
    await handleEngineQaQueueWake(db, acceptance);
    expect(route.reconcile).toHaveBeenCalledTimes(1);
    expect(route.send.mock.calls[0][1]).toMatchObject({ wake: { orderId, hop: 0, epoch: due + 90_000 } });
    expect((route.send.mock.calls[0][1] as { wake: Record<string, unknown> }).wake.acceptanceOnly).toBeUndefined();
    await pg.query(`UPDATE "Order" SET status='generating' WHERE id=$1`, [orderId]);
    route.reconcile.mockClear(); route.send.mockClear();
    await handleEngineQaQueueWake(db, acceptance);
    expect(route.reconcile).not.toHaveBeenCalled(); expect(route.send).not.toHaveBeenCalled();
    await pg.query(`UPDATE "Order" SET status='ready' WHERE id=$1`, [orderId]);
    // An approved book still on its review hold (its approval's reconcile hit a transient fault) reruns reconcile, backing off while
    // the fault's retry is pending; an infrastructure-held book runs nothing.
    await pg.query(`UPDATE "Order" SET status='needs_human_qa', "deliveryHoldReason"='engine_site_hold:operator_review' WHERE id=$1`, [orderId]);
    route.reconcile.mockClear(); route.reconcile.mockResolvedValueOnce({ status: 'retry_scheduled' });
    route.send.mockClear();
    await handleEngineQaQueueWake(db, retry);
    expect(route.reconcile).toHaveBeenCalledTimes(1);
    expect(route.send.mock.calls[0][1]).toMatchObject({ wake: { orderId, hop: 1, epoch: due } });
    expect(route.send.mock.calls[0][2]).toMatchObject({ delaySeconds: 30 });
    await pg.query(`UPDATE "Order" SET "deliveryHoldReason"='engine_site_hold:infrastructure' WHERE id=$1`, [orderId]);
    route.reconcile.mockClear(); route.send.mockClear();
    await handleEngineQaQueueWake(db, retry);
    expect(route.reconcile).not.toHaveBeenCalled(); expect(route.send).not.toHaveBeenCalled();
    await pg.query(`UPDATE "Order" SET status='ready', "deliveryHoldReason"=NULL WHERE id=$1`, [orderId]);
    // The status kick of an approved book still on its review hold (its approval's reconcile faulted, or the request died after the
    // commit) publishes one reconcile wake keyed by the approval; an unapproved or rejected book gets none.
    await pg.query(`UPDATE "Order" SET status='needs_human_qa', "deliveryHoldReason"='engine_site_hold:operator_review' WHERE id=$1`, [orderId]);
    route.send.mockClear();
    expect(await kick()).toBe('idle');
    const review = (sequence: number, decision: string) => db.atomicOperationReceipt.create({ data: { orderId,
      operationKey: `synthetic-review-${sequence}`, kind: 'engine_site_operator_review_v1', payloadHash: 'synthetic',
      result: { value: { decision: { sequence, decision } } }, createdAt: new Date(Date.now() - 600_000 + sequence) } });
    await review(1, 'approve');
    expect(await kick()).toBe('enqueued');
    expect(await kick()).toBe('enqueued');
    expect(route.send).toHaveBeenCalledTimes(2);
    expect(route.send.mock.calls[1][2].idempotencyKey).toBe(route.send.mock.calls[0][2].idempotencyKey);
    expect(route.send.mock.calls[0][1]).toMatchObject({ wake: { orderId, hop: 0 } });
    expect(route.send.mock.calls[0][2]).toMatchObject({ delaySeconds: 1 });
    // A pending fault changes only when the wake is due, never its key (no fork at the fault's boundary); the operator review
    // screen's read publishes the same wake, and never touches a generating order.
    const { engineRecoveryKey } = await import('../failure-policy');
    const { kickEngineQaDelivery } = await import('../qa-kick');
    await db.wizardSession.create({ data: { sessionId: engineRecoveryKey(orderId, 'fulfillment'), data: { attempts: 1, nextAt: Date.now() + 20_000 } } });
    expect(await kick()).toBe('enqueued');
    expect(route.send.mock.calls[2][2].idempotencyKey).toBe(route.send.mock.calls[0][2].idempotencyKey);
    expect(route.send.mock.calls[2][2].delaySeconds).toBeGreaterThanOrEqual(20);
    expect(await kickEngineQaDelivery(db, orderId)).toBe('enqueued');
    expect(route.send.mock.calls[3][2].idempotencyKey).toBe(route.send.mock.calls[0][2].idempotencyKey);
    await pg.query(`DELETE FROM "WizardSession" WHERE "sessionId"=$1`, [engineRecoveryKey(orderId, 'fulfillment')]);
    await pg.query(`UPDATE "Order" SET status='generating', "deliveryHoldReason"=NULL WHERE id=$1`, [orderId]);
    route.send.mockClear();
    expect(await kickEngineQaDelivery(db, orderId)).toBe('idle');
    expect(route.send).not.toHaveBeenCalled();
    await pg.query(`UPDATE "Order" SET status='needs_human_qa', "deliveryHoldReason"='engine_site_hold:operator_review' WHERE id=$1`, [orderId]);
    await review(2, 'reject');
    route.send.mockClear();
    expect(await kick()).toBe('idle');
    expect(route.send).not.toHaveBeenCalled();
    await pg.query(`DELETE FROM "AtomicOperationReceipt" WHERE "orderId"=$1 AND kind='engine_site_operator_review_v1'`, [orderId]);
    await pg.query(`UPDATE "Order" SET status='ready', "deliveryHoldReason"=NULL WHERE id=$1`, [orderId]);
    // A replacement Preview (a new deployment binding) still delivers a ready book's email; generation stays pinned to the payment's.
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_replacementQA');
    route.emailDelay.mockResolvedValueOnce(state(3, due + 120_000));
    pending.clear();
    expect(await enqueueEngineQaEmailRetry(db, orderId)).toBe(true);
    const replacement = [...pending.values()][0];
    route.reconcile.mockClear(); route.reconcile.mockResolvedValueOnce({ status: 'ready' });
    route.emailDelay.mockResolvedValueOnce(null);
    await handleEngineQaQueueWake(db, replacement);
    expect(route.reconcile).toHaveBeenCalledTimes(1);
    await pg.query(`UPDATE "Order" SET status='generating' WHERE id=$1`, [orderId]);
    route.reconcile.mockClear(); route.send.mockClear();
    await handleEngineQaQueueWake(db, replacement);
    expect(route.reconcile).not.toHaveBeenCalled(); expect(route.send).not.toHaveBeenCalled();
  });  it('redelivers one prepared request after an expired lease before dispatch and keeps the same job and meter', async () => {
    const { db, parent } = await setup();
    const pending = queueEnv();
    const { confirmEngineQaFakePayment } = await import('../qa-fake-payment');
    const { enqueueEngineQaOrder } = await import('../qa-queue');
    const binding = engineQaQueueBinding(configuredEngineSpendPolicy())!;
    const execute = vi.fn<PreparedEngineCall['execute']>().mockResolvedValue({ kind: 'completed',
      result: { output: { synthetic: true }, raw: {}, estimatedMicroUsd: 20 } });
    const plan = fakeProviderCall(execute);
    let interruptionInjected = false;
    route.recipe = async runtime => {
      await runtime.call({ ...plan, async execute(pendingId, signal, guard) {
        if (!interruptionInjected) {
          interruptionInjected = true;
          await db.generationJob.update({ where: { orderId }, data: { lockedBy: 'retired_worker', leaseExpiresAt: new Date(0) } });
        }
        return plan.execute(pendingId, signal, guard);
      } });
      engineSiteFail(ENGINE_STORY_READING_HELD);
    };
    await confirmEngineQaFakePayment(db, orderId, parent.id, binding);
    await enqueueEngineQaOrder(orderId, binding);
    await handleEngineQaQueueWake(db, [...pending.values()][0]);  // creates the durable job
    await handleEngineQaQueueWake(db, [...pending.values()][1]);  // preparation loses its lease
    const before = await db.generationJob.findUnique({ where: { orderId } });
    const checkpoint = parseEngineCheckpoint(before?.pipelineCache);
    expect(checkpoint.calls.story_author).toMatchObject({ preparedBeforeClaim: true, settled: false });
    expect(await inspectEngineOrderMeter(db, checkpoint.authority)).toMatchObject({ pendingCalls: 0, logicalCalls: 0 });
    expect(execute).not.toHaveBeenCalled();
    expect(pending.size).toBe(3);
    const redelivery = [...pending.values()][2];
    await handleEngineQaQueueWake(db, redelivery);
    await handleEngineQaQueueWake(db, redelivery);
    const after = await db.generationJob.findUnique({ where: { orderId } });
    expect(after?.id).toBe(before?.id);
    const finished = parseEngineCheckpoint(after?.pipelineCache);
    expect(finished.calls.story_author).toMatchObject({ requestAssetId: checkpoint.calls.story_author.requestAssetId, settled: true });
    expect(await inspectEngineOrderMeter(db, finished.authority)).toMatchObject({ pendingCalls: 0, logicalCalls: 1, knownEstimateMicroUsd: 20 });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(after?.lastError).toBe(ENGINE_STORY_READING_HELD);
    expect(pending.size).toBe(3);
  });

  it('advances from the real payment route through 14 independent callbacks and a quality hold, without a status poll', async () => {
    const { db } = await setup();
    const pending = queueEnv();
    let polls = 0;
    const execute = vi.fn<PreparedEngineCall['execute']>().mockImplementation(async pendingId => {
      if (pendingId) expect(pendingId).toBe(providerId);
      if (polls++ < 12) return queuedProviderAnswer;
      return { kind: 'completed', result: { output: {}, raw: {}, estimatedMicroUsd: 123 } };
    });
    route.recipe = async runtime => {
      await runtime.call(fakeProviderCall(execute));
      throw Error('engine_reference_sheet_held');
    };
    const initial = await payment();
    expect(initial.status).toBe(200);
    expect(await db.generationJob.findUnique({ where: { orderId } })).toBeNull();
    const delivered = new Set<string>();
    for (const [key, payload] of pending) {
      expect(delivered.size).toBeLessThan(15);
      delivered.add(key);
      await handleEngineQaQueueWake(db, payload);
    }
    expect(delivered.size).toBe(14);
    expect(route.send.mock.calls.every(([topic]) => topic === 'engine-qa-book-v1')).toBe(true);
    expect(route.wake).not.toHaveBeenCalled();
    expect(execute.mock.calls.map(([prior]) => prior)).toEqual([undefined, ...Array(12).fill(providerId)]);
    const job = await db.generationJob.findUnique({ where: { orderId } });
    const checkpoint = parseEngineCheckpoint(job?.pipelineCache);
    expect(checkpoint.phase).toBe('held');
    expect(await inspectEngineOrderMeter(db, checkpoint.authority)).toMatchObject({ logicalCalls: 1, pendingCalls: 0, knownEstimateMicroUsd: 123 });
    expect(await db.order.findUnique({ where: { id: orderId } })).toMatchObject({ status: 'failed', lastError: 'engine_reference_sheet_held' });
    const lastDelivery = [...pending.values()].slice(-1)[0];
    await handleEngineQaQueueWake(db, lastDelivery);
    expect(route.send).toHaveBeenCalledTimes(14);
  });

  it('returns 503 if the initial enqueue fails and retries the same payment and key on the original deployment', async () => {
    const { db, kick } = await setup();
    queueEnv();
    route.send.mockRejectedValueOnce(Error('synthetic_queue_unavailable'));
    expect((await payment()).status).toBe(503);
    const paid = await db.order.findUnique({ where: { id: orderId } });
    expect(paid).toMatchObject({ status: 'paid', paymentId: engineQaFakePaymentId(orderId) });
    const receipts = await db.atomicOperationReceipt.findMany({ where: { orderId } });
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ kind: 'engine_site_qa_queue_payment_v1',
      result: { version: ENGINE_QA_QUEUE_DISPATCH, deploymentId: 'dpl_syntheticQARun' } });
    // Inside the first minute the poll waits for the Wizard's retry (the restart case is covered below).
    expect(await kick()).toBe('running');
    expect(route.send).toHaveBeenCalledTimes(1);
    expect(await db.generationJob.findUnique({ where: { orderId } })).toBeNull();
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_foreignQA');
    expect((await payment()).status).toBe(409);
    expect(route.send).toHaveBeenCalledTimes(1);
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticQARun');
    expect(await (await payment()).json()).toMatchObject({ status: 'already_paid' });
    expect(route.send.mock.calls[0]).toEqual(route.send.mock.calls[1]);
    expect(await db.order.findUnique({ where: { id: orderId } })).toEqual(paid);
    expect(await db.atomicOperationReceipt.findMany({ where: { orderId } })).toEqual(receipts);
    expect(route.wake).not.toHaveBeenCalled();
  });

  it('reschedules an active lease without provider work, and rejects a forged, foreign or HTTP delivery', async () => {
    const { db } = await setup();
    const pending = queueEnv();
    await payment();
    const first = [...pending.values()][0] as { wake: { hop: number }; mac: string };
    await handleEngineQaQueueWake(db, { wake: { ...first.wake, hop: 2 }, mac: first.mac });
    expect(await db.generationJob.findUnique({ where: { orderId } })).toBeNull();
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_foreignQA');
    await handleEngineQaQueueWake(db, first);
    expect(await db.generationJob.findUnique({ where: { orderId } })).toBeNull();
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticQARun');
    await handleEngineQaQueueWake(db, first);
    const execute = vi.fn<EngineRecipe>();
    route.recipe = execute;
    await db.generationJob.update({ where: { orderId }, data: { lockedBy: 'owned_elsewhere', leaseExpiresAt: new Date(Date.now() + 60_000) } });
    await handleEngineQaQueueWake(db, [...pending.values()][1]);
    expect(pending.size).toBe(3);
    expect(route.send.mock.calls[2][2]).toMatchObject({ delaySeconds: 15 });
    expect(await runProductionPersonalWorker(db, orderId)).toMatchObject({ kind: 'skipped', code: 'engine_qa_queue_transport_mismatch' });
    expect(execute).not.toHaveBeenCalled();
    expect(await db.generationJob.findUnique({ where: { orderId } })).toMatchObject({ lockedBy: 'owned_elsewhere' });
  });

  it('redelivers a lost successor enqueue without re-dispatching the same paid call', async () => {
    const { db } = await setup();
    const pending = queueEnv();
    const execute = vi.fn<PreparedEngineCall['execute']>().mockResolvedValue(queuedProviderAnswer);
    route.recipe = async runtime => { await runtime.call(fakeProviderCall(execute)); };
    await payment();
    await handleEngineQaQueueWake(db, [...pending.values()][0]);
    const firstWork = [...pending.values()][1];
    route.send.mockRejectedValueOnce(Error('synthetic_successor_enqueue_lost'));
    await expect(handleEngineQaQueueWake(db, firstWork)).rejects.toThrow('synthetic_successor_enqueue_lost');
    await handleEngineQaQueueWake(db, firstWork);
    expect(route.send.mock.calls[2]).toEqual(route.send.mock.calls[3]);
    expect(execute.mock.calls.map(([prior]) => prior)).toEqual([undefined, providerId]);
    const cp = parseEngineCheckpoint((await db.generationJob.findUnique({ where: { orderId } }))?.pipelineCache);
    expect(await inspectEngineOrderMeter(db, cp.authority)).toMatchObject({ logicalCalls: 1, pendingCalls: 1, blocked: true });
  });

  it('parks an ambiguous provider result and preserves the reservation across queue deliveries', async () => {
    const { db } = await setup();
    const pending = queueEnv();
    const execute = vi.fn<PreparedEngineCall['execute']>().mockRejectedValue(Error('synthetic_provider_ambiguous'));
    const plan = fakeProviderCall(execute);
    route.recipe = async runtime => { await runtime.call(plan); };
    await payment();
    for (const payload of pending.values()) {
      expect(pending.size).toBeLessThanOrEqual(3);
      await handleEngineQaQueueWake(db, payload);
    }
    // The committed operator park ends the chain: the payment wake and the one worker wake, no successor.
    expect(pending.size).toBe(2);
    expect(route.send).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledTimes(1);
    const cp = parseEngineCheckpoint((await db.generationJob.findUnique({ where: { orderId } }))?.pipelineCache);
    expect(cp.phase).toBe('operator');
    expect(await inspectEngineOrderMeter(db, cp.authority)).toMatchObject({
      logicalCalls: 1, pendingCalls: 1, blocked: true, accountedMicroUsd: plan.call.maximumMicroUsd,
    });
    expect(await db.order.findUnique({ where: { id: orderId } })).toMatchObject({ status: 'needs_human_qa', manualReviewRequired: true });
  });

  it.each([ENGINE_STORY_READING_HELD, ENGINE_STORY_READING_INVALID, ENGINE_STORYBOARD_HELD])(
    'ends the queue chain once the %s operator park is committed, with no successor wake', async code => {
      const { db } = await setup();
      const pending = queueEnv();
      const execute = vi.fn<PreparedEngineCall['execute']>().mockResolvedValue({ kind: 'completed',
        result: { output: { synthetic: true }, raw: {}, estimatedMicroUsd: 20 } });
      route.recipe = async runtime => { await runtime.call(fakeProviderCall(execute)); engineSiteFail(code); };
      await payment();
      for (const payload of pending.values()) await handleEngineQaQueueWake(db, payload);
      expect(pending.size).toBe(2);
      expect(route.send).toHaveBeenCalledTimes(2);
      expect((route.send.mock.calls as unknown as [string, { wake: { hop: number } }][]).map(([, p]) => p.wake.hop)).toEqual([0, 1]);
      expect(execute).toHaveBeenCalledTimes(1);
      const cp = parseEngineCheckpoint((await db.generationJob.findUnique({ where: { orderId } }))?.pipelineCache);
      expect(cp.phase).toBe('operator');
      expect(cp.recovery).toBeUndefined();
      expect(await db.order.findUnique({ where: { id: orderId } })).toMatchObject({ status: 'needs_human_qa',
        manualReviewRequired: true, deliveryHoldReason: 'engine_site_hold:infrastructure', lastError: code });
      // A redelivered final wake stays inert: no worker call, no refund path, no successor.
      await handleEngineQaQueueWake(db, [...pending.values()][1]);
      expect(route.send).toHaveBeenCalledTimes(2);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(await db.order.findUnique({ where: { id: orderId } })).toMatchObject({ status: 'needs_human_qa', lastError: code });
    });

  it('keeps the retry when the text hold cannot be written because the lease was lost', async () => {
    const { db } = await setup();
    const pending = queueEnv();
    const execute = vi.fn<PreparedEngineCall['execute']>().mockResolvedValue({ kind: 'completed',
      result: { output: { synthetic: true }, raw: {}, estimatedMicroUsd: 20 } });
    route.recipe = async runtime => {
      await runtime.call(fakeProviderCall(execute));
      await db.generationJob.update({ where: { orderId }, data: { lockedBy: 'another_worker', leaseExpiresAt: new Date(Date.now() + 60_000) } });
      engineSiteFail(ENGINE_STORY_READING_HELD);
    };
    await payment();
    await handleEngineQaQueueWake(db, [...pending.values()][0]);
    await handleEngineQaQueueWake(db, [...pending.values()][1]);
    expect(route.send).toHaveBeenCalledTimes(3);
    expect(route.send.mock.calls[2][2]).toMatchObject({ delaySeconds: 30 });
    const cp = parseEngineCheckpoint((await db.generationJob.findUnique({ where: { orderId } }))?.pipelineCache);
    expect(cp.phase).not.toBe('operator');
    expect(await db.order.findUnique({ where: { id: orderId } })).toMatchObject({ manualReviewRequired: false, deliveryHoldReason: null });
  });

  type Lease = { lockedBy: string | null; leaseExpiresAt: Date | null };
  const db = () => route.db!;
  // Only the two lease fields (the in-memory test client returns whole rows).
  const liveLease = async (): Promise<Lease | null> => {
    const job = await db().generationJob.findUnique({ where: { orderId } });
    return job && { lockedBy: job.lockedBy, leaseExpiresAt: job.leaseExpiresAt };
  };
  const rows = async () => ({ order: await db().order.findUnique({ where: { id: orderId } }), job: await db().generationJob.findUnique({ where: { orderId } }) });

  it.each([ENGINE_STORY_READING_HELD, ENGINE_STORY_READING_INVALID, ENGINE_STORYBOARD_HELD])(
    'a wake redelivered after the %s park commits but before the worker releases its lease ends the chain: no successor, worker, scheduler or refund',
    async code => {
      await setup();
      const pending = queueEnv();
      const execute = vi.fn<PreparedEngineCall['execute']>().mockResolvedValue({ kind: 'completed',
        result: { output: { synthetic: true }, raw: {}, estimatedMicroUsd: 20 } });
      const seen: { lease?: Lease | null } = {};
      const recipe = vi.fn<EngineRecipe>(async runtime => {
        await runtime.call(fakeProviderCall(execute));
        seen.lease = await liveLease();  // the parking worker's own lease, live until its separate release write
        engineSiteFail(code);
      });
      route.recipe = recipe;
      await payment();
      for (const payload of pending.values()) await handleEngineQaQueueWake(db(), payload);
      expect(route.send).toHaveBeenCalledTimes(2);
      // The release window: the park committed (operator checkpoint, needs_human_qa, the recorded hold) and the worker's lease still live.
      expect(seen.lease?.lockedBy).toEqual(expect.any(String));
      expect(seen.lease!.leaseExpiresAt!.getTime()).toBeGreaterThan(Date.now());
      await db().generationJob.update({ where: { orderId }, data: seen.lease! });
      const before = await rows();
      expect(parseEngineCheckpoint(before.job?.pipelineCache).phase).toBe('operator');
      expect(before.order).toMatchObject({ status: 'needs_human_qa', manualReviewRequired: true,
        deliveryHoldReason: 'engine_site_hold:infrastructure', lastError: code });
      const scheduler = () => [route.start.mock.calls.length, route.recover.mock.calls.length, route.backstop.mock.calls.length];
      const scheduled = scheduler();
      await handleEngineQaQueueWake(db(), [...pending.values()][1]);
      expect(route.send).toHaveBeenCalledTimes(2);
      expect([recipe.mock.calls.length, execute.mock.calls.length, route.fail.mock.calls.length]).toEqual([1, 1, 0]);
      expect(scheduler()).toEqual(scheduled);
      expect(await rows()).toEqual(before);
    });

  it('a terminal hold redelivered before the worker releases its lease still waits for it, then finalizes exactly once', async () => {
    await setup();
    const pending = queueEnv();
    const seen: { lease?: Lease | null } = {};
    route.recipe = async () => { seen.lease = await liveLease(); throw Error('engine_reference_sheet_held'); };
    await payment();
    await handleEngineQaQueueWake(db(), [...pending.values()][0]);
    // The worker commits its terminal checkpoint and releases; its own finalization is lost, so this wake stays unacknowledged.
    route.fail.mockRejectedValueOnce(Error('synthetic_finalization_lost'));
    await expect(handleEngineQaQueueWake(db(), [...pending.values()][1])).rejects.toThrow('synthetic_finalization_lost');
    expect(await db().order.findUnique({ where: { id: orderId } })).toMatchObject({ status: 'needs_human_qa',
      deliveryHoldReason: 'engine_site_hold:worker_failed' });
    // Redelivered while the lease is live: it waits for the worker and does not finalize or refund itself.
    await db().generationJob.update({ where: { orderId }, data: seen.lease! });
    await handleEngineQaQueueWake(db(), [...pending.values()][1]);
    expect(route.send).toHaveBeenCalledTimes(3);
    expect(route.send.mock.calls[2][2]).toMatchObject({ delaySeconds: 15 });
    expect(route.fail).toHaveBeenCalledTimes(1);
    // After the release its successor finalizes once; a further redelivery changes nothing.
    await db().generationJob.update({ where: { orderId }, data: { lockedBy: null, leaseExpiresAt: new Date() } });
    const last = [...pending.values()][2];
    await handleEngineQaQueueWake(db(), last);
    await handleEngineQaQueueWake(db(), last);
    expect(route.fail).toHaveBeenCalledTimes(2);
    expect(route.send).toHaveBeenCalledTimes(3);
    expect(await db().order.findUnique({ where: { id: orderId } })).toMatchObject({ status: 'failed',
      deliveryHoldReason: 'engine_site_hold:failed', lastError: 'engine_reference_sheet_held' });
  });

  it('a refusal of the saved storyboard ends the chain on its first delivery with the exact refusal, not three identical replays', async () => {
    const { parent } = await setup();
    const pending = queueEnv();
    const { confirmEngineQaFakePayment } = await import('../qa-fake-payment');
    const { enqueueEngineQaOrder } = await import('../qa-queue');
    const binding = engineQaQueueBinding(configuredEngineSpendPolicy())!;
    const execute = vi.fn<PreparedEngineCall['execute']>().mockResolvedValue({ kind: 'completed',
      result: { output: { synthetic: true }, raw: {}, estimatedMicroUsd: 20 } });
    route.recipe = async runtime => engineRefusalOutsideCalls(runtime, ENGINE_STORYBOARD_PREPARATION_REFUSED, async stage => {
      await stage.call(fakeProviderCall(execute)); throw new SimpleStoryboardDiagnosticError('input_limit'); });
    // The payment route's own two steps, without its per-process HTTP rate limit (this file already spends it).
    await confirmEngineQaFakePayment(db(), orderId, parent.id, binding);
    await enqueueEngineQaOrder(orderId, binding);
    for (const payload of pending.values()) await handleEngineQaQueueWake(db(), payload);
    expect(route.send).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledTimes(1);
    const cp = parseEngineCheckpoint((await db().generationJob.findUnique({ where: { orderId } }))?.pipelineCache);
    expect(cp).toMatchObject({ phase: 'operator', failure: { chain: [{ name: 'EngineSiteError', code: ENGINE_STORYBOARD_PREPARATION_REFUSED },
      { name: 'Error', code: 'simple_storyboard_diagnostic_input_limit' }] } });
    expect(cp.recovery).toBeUndefined();
    expect(await db().order.findUnique({ where: { id: orderId } })).toMatchObject({ status: 'needs_human_qa',
      deliveryHoldReason: 'engine_site_hold:infrastructure', lastError: ENGINE_STORYBOARD_PREPARATION_REFUSED });
    expect(route.fail).not.toHaveBeenCalled();
  });

  it('runs the first new call behind a 100 s replay in the queue invocation budget, which a 270 s chunk deferred on every delivery', async () => {
    const { parent } = await setup();
    const pending = queueEnv();
    const { confirmEngineQaFakePayment } = await import('../qa-fake-payment');
    const { enqueueEngineQaOrder } = await import('../qa-queue');
    const binding = engineQaQueueBinding(configuredEngineSpendPolicy())!;
    const clock = Date.now.bind(Date);
    let replayed = 0;
    const time = vi.spyOn(Date, 'now').mockImplementation(() => clock() + replayed);
    try {
      const execute = vi.fn<PreparedEngineCall['execute']>().mockResolvedValue({ kind: 'completed',
        result: { output: { synthetic: true }, raw: {}, estimatedMicroUsd: 20 } });
      // The 2026-11-18 shape: an image-sized first call (180 s + 45 s) behind the replay of the order's settled calls.
      const plan = { ...fakeProviderCall(execute), requiredMs: 180_000 };
      route.recipe = async runtime => { replayed += 100_000; await runtime.call(plan); throw Error('engine_reference_sheet_held'); };
      // The payment route's own two steps, without its per-process HTTP rate limit (this file already spends it).
      await confirmEngineQaFakePayment(db(), orderId, parent.id, binding);
      await enqueueEngineQaOrder(orderId, binding);
      const delivered = new Set<string>();
      for (const [key, payload] of pending) {
        expect(delivered.size).toBeLessThan(3);
        delivered.add(key);
        await handleEngineQaQueueWake(db(), payload);
      }
      expect(execute.mock.calls.map(([prior]) => prior)).toEqual([undefined]);
      expect(delivered.size).toBe(2);
      expect(await db().order.findUnique({ where: { id: orderId } })).toMatchObject({ status: 'failed', lastError: 'engine_reference_sheet_held' });
    } finally { time.mockRestore(); }
  });

  it('the queue route, its Vercel function limit and the worker budget agree: budget < limit < lease < visibility', async () => {
    const { readFileSync } = await import('node:fs');
    const routeFile = 'app/api/queues/engine-qa-book/route.ts';
    const source = readFileSync(routeFile, 'utf8');
    const vercel = JSON.parse(readFileSync('vercel.json', 'utf8')) as { functions: Record<string, { maxDuration: number }> };
    const { ENGINE_QA_QUEUE_BUDGET_MS } = await import('../durable-worker');
    const limitSeconds = Number(/export const maxDuration = (\d+);/.exec(source)?.[1]);
    const visibilitySeconds = Number(/visibilityTimeoutSeconds: (\d+)/.exec(source)?.[1]);
    expect(vercel.functions[routeFile].maxDuration).toBe(limitSeconds);
    expect(limitSeconds).toBeLessThanOrEqual(800);
    expect(ENGINE_QA_QUEUE_BUDGET_MS + 60_000).toBeLessThanOrEqual(limitSeconds * 1000);
    expect(limitSeconds * 1000).toBeLessThan(ENGINE_QA_QUEUE_BUDGET_MS + 120_000);
    expect(ENGINE_QA_QUEUE_BUDGET_MS + 120_000).toBeLessThan(visibilitySeconds * 1000);
    expect(visibilitySeconds).toBeLessThanOrEqual(3600);
  });

  it('restarts a lost first wake from the QA parent\'s status poll, once per stalled state', async () => {
    const { parent } = await setup();
    const pending = queueEnv();
    const { confirmEngineQaFakePayment } = await import('../qa-fake-payment');
    const binding = engineQaQueueBinding(configuredEngineSpendPolicy())!;
    await confirmEngineQaFakePayment(db(), orderId, parent.id, binding);
    // Production's createdAt column defaults to now(); the reduced test table has no default.
    await db().atomicOperationReceipt.updateMany({ where: { orderId, kind: 'engine_site_qa_queue_payment_v1' }, data: { createdAt: new Date() } });
    // The first wake was never published (the 503 case), so nothing would ever run this paid order.
    const later = Date.now() + 61_000;
    expect(await kickEngineQaOrder(db(), orderId, parent.id, route.wake, Date.now())).toBe('running');
    expect(await kickEngineQaOrder(db(), orderId, parent.id, route.wake, later)).toBe('enqueued');
    expect(await kickEngineQaOrder(db(), orderId, parent.id, route.wake, later)).toBe('enqueued');
    expect(pending.size).toBe(1);
    const [restart] = [...pending.values()] as { wake: { hop: number; epoch?: number } }[];
    const paid = await db().atomicOperationReceipt.findFirst({ where: { orderId, kind: 'engine_site_qa_queue_payment_v1' } });
    expect(restart.wake).toMatchObject({ hop: 0, epoch: paid!.createdAt!.getTime() });
    await handleEngineQaQueueWake(db(), restart);
    expect(await db().generationJob.findUnique({ where: { orderId } })).not.toBeNull();
    // The successor keeps the restart's epoch, so it never collides with the original chain's keys.
    expect(([...pending.values()][1] as { wake: { hop: number; epoch?: number } }).wake).toMatchObject({ hop: 1, epoch: restart.wake.epoch });
    expect(route.wake).not.toHaveBeenCalled();
  });

  it('restarts a stalled job chain without re-dispatching its unresolved paid call', async () => {
    const { parent } = await setup();
    const pending = queueEnv();
    const { confirmEngineQaFakePayment } = await import('../qa-fake-payment');
    const { enqueueEngineQaOrder } = await import('../qa-queue');
    const binding = engineQaQueueBinding(configuredEngineSpendPolicy())!;
    const execute = vi.fn<PreparedEngineCall['execute']>().mockResolvedValue(queuedProviderAnswer);
    route.recipe = async runtime => { await runtime.call(fakeProviderCall(execute)); };
    await confirmEngineQaFakePayment(db(), orderId, parent.id, binding);
    await enqueueEngineQaOrder(orderId, binding);
    await handleEngineQaQueueWake(db(), [...pending.values()][0]);
    await handleEngineQaQueueWake(db(), [...pending.values()][1]);
    expect(execute.mock.calls.map(([prior]) => prior)).toEqual([undefined]);
    // The successor (hop 2) is lost. Before the stale window nothing happens; after it one restart is published.
    expect(pending.size).toBe(3);
    const job = await db().generationJob.findUnique({ where: { orderId } });
    expect(await kickEngineQaOrder(db(), orderId, parent.id, route.wake, Date.now() + 60_000)).toBe('running');
    const stale = job!.updatedAt.getTime() + 15 * 60_000 + 1;
    expect(await kickEngineQaOrder(db(), orderId, parent.id, route.wake, stale)).toBe('enqueued');
    expect(await kickEngineQaOrder(db(), orderId, parent.id, route.wake, stale + 60_000)).toBe('enqueued');
    expect(pending.size).toBe(4);
    const restart = [...pending.values()][3] as { wake: { hop: number; epoch?: number } };
    expect(restart.wake).toMatchObject({ hop: 0, epoch: job!.updatedAt.getTime() });
    await handleEngineQaQueueWake(db(), restart);
    // The same claim is polled by its saved provider id: no second dispatch, the reservation is unchanged.
    expect(execute.mock.calls.map(([prior]) => prior)).toEqual([undefined, providerId]);
    const cp = parseEngineCheckpoint((await db().generationJob.findUnique({ where: { orderId } }))?.pipelineCache);
    expect(await inspectEngineOrderMeter(db(), cp.authority)).toMatchObject({ logicalCalls: 1, pendingCalls: 1 });
  });

  it('a held or terminal order is never restarted by a status poll', async () => {
    const { parent } = await setup();
    queueEnv();
    const { confirmEngineQaFakePayment } = await import('../qa-fake-payment');
    const binding = engineQaQueueBinding(configuredEngineSpendPolicy())!;
    await confirmEngineQaFakePayment(db(), orderId, parent.id, binding);
    await db().order.update({ where: { id: orderId }, data: { status: 'needs_human_qa', manualReviewRequired: true,
      deliveryHoldReason: 'engine_site_hold:infrastructure' } });
    expect(await kickEngineQaOrder(db(), orderId, parent.id, route.wake, Date.now() + 3_600_000)).toBe('idle');
    expect(await kickEngineQaOrder(db(), orderId, 'foreign_parent', route.wake, Date.now() + 3_600_000)).toBe('not_qa');
    expect(route.send).not.toHaveBeenCalled();
  });

  it('an operator resume of an infrastructure park publishes a fresh wake that runs the order again', async () => {
    const { parent } = await setup();
    const pending = queueEnv();
    const { confirmEngineQaFakePayment } = await import('../qa-fake-payment');
    const { enqueueEngineQaOrder } = await import('../qa-queue');
    const { recordEngineInfrastructureFault } = await import('../failure-policy');
    const { readEngineInfrastructureReview, decideEngineInfrastructure } = await import('../infrastructure-review');
    const binding = engineQaQueueBinding(configuredEngineSpendPolicy())!;
    route.recipe = async () => {};
    await confirmEngineQaFakePayment(db(), orderId, parent.id, binding);
    await enqueueEngineQaOrder(orderId, binding);
    await handleEngineQaQueueWake(db(), [...pending.values()][0]);
    for (const delta of [-900_000, -720_000, 0])
      await recordEngineInfrastructureFault(db(), orderId, 'native', Error('synthetic_offline_fault'), Date.now() + delta);
    expect(await db().order.findUnique({ where: { id: orderId } })).toMatchObject({ status: 'needs_human_qa',
      deliveryHoldReason: 'engine_site_hold:infrastructure' });
    const before = pending.size;
    const view = (await readEngineInfrastructureReview(db(), orderId))!;
    expect(view.canResume).toBe(true);
    const decision = { action: 'resume' as const, expectedHoldSha256: view.holdSha256, idempotencyKey: 'synthetic_resume', reason: 'Synthetic fixed fault' };
    const resumed = await decideEngineInfrastructure(db(), orderId, decision, parent.id);
    expect(resumed).toMatchObject({ status: 'resumed', queued: true });
    expect(pending.size).toBe(before + 1);
    const restart = [...pending.values()][before] as { wake: { hop: number; epoch?: number } };
    expect(restart.wake).toMatchObject({ hop: 0, epoch: Date.parse(resumed.action.decidedAt) });
    // A replay of the same decision publishes the same key.
    expect(await decideEngineInfrastructure(db(), orderId, decision, parent.id)).toMatchObject({ status: 'resumed', queued: true });
    expect(pending.size).toBe(before + 1);
    let ran = 0;
    route.recipe = async () => { ran++; };
    await handleEngineQaQueueWake(db(), restart);
    expect(ran).toBe(1);
  });

  // Codex QA F2 reproducers: a Preview other than the one the payment receipt names never publishes or acknowledges a restart.
  it('declines a stalled order on a Preview different from the payment receipt', async () => {
    const { parent } = await setup();
    const pending = queueEnv();
    const { confirmEngineQaFakePayment } = await import('../qa-fake-payment');
    const original = engineQaQueueBinding(configuredEngineSpendPolicy())!;
    await confirmEngineQaFakePayment(db(), orderId, parent.id, original);
    const now = Date.now();
    await db().atomicOperationReceipt.updateMany({ where: { orderId, kind: 'engine_site_qa_queue_payment_v1' }, data: { createdAt: new Date(now - 61_000) } });
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticReplacement');
    expect(await kickEngineQaOrder(db(), orderId, parent.id, route.wake, now)).toBe('deployment_changed');
    expect(pending.size).toBe(0);
    expect(await db().generationJob.findUnique({ where: { orderId } })).toBeNull();
    // The deployment the payment names still restarts it.
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticQARun');
    expect(await kickEngineQaOrder(db(), orderId, parent.id, route.wake, now)).toBe('enqueued');
    expect(pending.size).toBe(1);
  });

  it('the operator resume refuses a mismatched deployment before acknowledging dispatch, and the matching one resumes', async () => {
    const { parent } = await setup();
    const pending = queueEnv();
    const { confirmEngineQaFakePayment } = await import('../qa-fake-payment');
    const { enqueueEngineQaOrder } = await import('../qa-queue');
    const { recordEngineInfrastructureFault } = await import('../failure-policy');
    const { readEngineInfrastructureReview, decideEngineInfrastructure } = await import('../infrastructure-review');
    const original = engineQaQueueBinding(configuredEngineSpendPolicy())!;
    await confirmEngineQaFakePayment(db(), orderId, parent.id, original);
    await enqueueEngineQaOrder(orderId, original);
    await handleEngineQaQueueWake(db(), [...pending.values()][0]);
    for (const delta of [-900_000, -720_000, 0])
      await recordEngineInfrastructureFault(db(), orderId, 'native', Error('synthetic_offline_fault'), Date.now() + delta);
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticReplacement');
    const foreign = (await readEngineInfrastructureReview(db(), orderId))!;
    expect(foreign).toMatchObject({ canResume: false, resumeBlockedReason: 'engine_operator_queue_deployment_changed' });
    const before = pending.size;
    await expect(decideEngineInfrastructure(db(), orderId, { action: 'resume', expectedHoldSha256: foreign.holdSha256,
      idempotencyKey: 'synthetic_foreign_resume', reason: 'Synthetic fixed fault' }, parent.id)).rejects.toThrow('engine_operator_queue_deployment_changed');
    expect(pending.size).toBe(before);
    expect(await db().order.findUnique({ where: { id: orderId } })).toMatchObject({ status: 'needs_human_qa',
      deliveryHoldReason: 'engine_site_hold:infrastructure' });
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticQARun');
    const view = (await readEngineInfrastructureReview(db(), orderId))!;
    expect(view.canResume).toBe(true);
    const resumed = await decideEngineInfrastructure(db(), orderId, { action: 'resume', expectedHoldSha256: view.holdSha256,
      idempotencyKey: 'synthetic_matching_resume', reason: 'Synthetic fixed fault' }, parent.id);
    expect(resumed).toMatchObject({ status: 'resumed', queued: true });
    expect(([...pending.values()][before] as { wake: { epoch?: number } }).wake.epoch).toBe(Date.parse(resumed.action.decidedAt));
  });

  it('seals the book before scheduling acceptance in its own signed queue callback', async () => {
    const { parent } = await setup();
    const pending = queueEnv();
    const { confirmEngineQaFakePayment } = await import('../qa-fake-payment');
    const { enqueueEngineQaOrder } = await import('../qa-queue');
    const binding = engineQaQueueBinding(configuredEngineSpendPolicy())!;
    await confirmEngineQaFakePayment(db(), orderId, parent.id, binding);
    await enqueueEngineQaOrder(orderId, binding);
    await handleEngineQaQueueWake(db(), [...pending.values()][0]);
    const recipe = vi.fn<EngineRecipe>(async runtime => {
      await runtime.save('materialized_book', { synthetic: 'sealed book' });
      await runtime.advance('accept');
    });
    route.recipe = recipe;
    route.reconcile.mockResolvedValueOnce({ status: 'retry_scheduled' }).mockResolvedValueOnce({ status: 'operator_review' });

    await handleEngineQaQueueWake(db(), [...pending.values()][1]);
    expect(route.reconcile).not.toHaveBeenCalled();
    expect(recipe).toHaveBeenCalledTimes(1);
    expect(pending.size).toBe(3);
    const job = (await db().generationJob.findUnique({ where: { orderId } }))!;
    expect(job).toMatchObject({ currentStage: 'engine_site_accept', lockedBy: null });
    const sealed = parseEngineCheckpoint(job.pipelineCache);
    expect(sealed.phase).toBe('accept');
    expect(sealed.outputs.materialized_book).toBeTruthy();

    await handleEngineQaQueueWake(db(), [...pending.values()][2]);
    expect(route.reconcile).toHaveBeenCalledTimes(1);
    expect(pending.size).toBe(4); // A transient, free acceptance failure gets its normal retry.
    await handleEngineQaQueueWake(db(), [...pending.values()][3]);
    expect(route.reconcile).toHaveBeenCalledTimes(2);
    expect(recipe).toHaveBeenCalledTimes(1);
    expect(pending.size).toBe(4);
    expect(parseEngineCheckpoint((await db().generationJob.findUnique({ where: { orderId } }))!.pipelineCache)).toEqual(sealed);
    expect(await db().atomicOperationReceipt.findMany({ where: { orderId, kind: 'engine_site_call_claim_v1' } })).toEqual([]);
  });

  // Codex QA F3 reproducer: a sealed book whose last wake was lost gets one free acceptance wake; no generation, no provider claim.
  it.each(['original', 'replacement', 'held'] as const)('recovers sealed acceptance without generation (%s)', async scenario => {
    const replacement = scenario !== 'original';
    const { parent } = await setup();
    const pending = queueEnv();
    const { confirmEngineQaFakePayment } = await import('../qa-fake-payment');
    const { enqueueEngineQaOrder } = await import('../qa-queue');
    const { persistEnginePrivateAsset } = await import('../private-assets');
    const binding = engineQaQueueBinding(configuredEngineSpendPolicy())!;
    await confirmEngineQaFakePayment(db(), orderId, parent.id, binding);
    await enqueueEngineQaOrder(orderId, binding);
    await handleEngineQaQueueWake(db(), [...pending.values()][0]);
    const job = (await db().generationJob.findUnique({ where: { orderId } }))!;
    const checkpoint = parseEngineCheckpoint(job.pipelineCache);
    const asset = await persistEnginePrivateAsset(db(), { put: async (key, bytes) => { route.objects.set(key, bytes); },
      read: async key => route.objects.get(key)!, sign: async () => { throw Error('synthetic storage sign denied'); } },
    { ownerId: checkpoint.ownerId, draftId: checkpoint.draftId, orderId, kind: 'receipt', contentType: 'application/json' },
    Buffer.from('{"synthetic":"materialized book checkpoint"}'));
    checkpoint.outputs.materialized_book = asset.assetId; checkpoint.phase = 'accept';
    await db().order.update({ where: { id: orderId }, data: { status: 'generating' } });
    await db().generationJob.update({ where: { orderId }, data: { status: 'running', currentStage: 'engine_site_accept', lockedBy: null,
      leaseExpiresAt: null, pipelineCache: { engineSite: checkpoint } as never } });
    const at = (await db().generationJob.findUnique({ where: { orderId } }))!.updatedAt.getTime() + 15 * 60_000 + 1;
    const before = pending.size;
    if (replacement) {
      vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticReplacement');
      const grant = { orderId, authoritySha256: canonicalHash(checkpoint.authority), materializedAssetId: asset.assetId, previousDispatch: binding };
      vi.stubEnv('ENGINE_SITE_QA_SEALED_ACCEPTANCE', JSON.stringify({ ...grant, authoritySha256: '9'.repeat(64) }));
      expect(await kickEngineQaOrder(db(), orderId, parent.id, route.wake, at)).toBe('deployment_changed');
      expect(pending.size).toBe(before);
      vi.stubEnv('ENGINE_SITE_QA_SEALED_ACCEPTANCE', JSON.stringify(grant));
    }
    if (scenario === 'held') {
      const { recordEngineInfrastructureFault } = await import('../failure-policy');
      const { decideEngineInfrastructure, readEngineInfrastructureReview } = await import('../infrastructure-review');
      for (const delta of [-600_000, -300_000, 0])
        await recordEngineInfrastructureFault(db(), orderId, 'fulfillment', Error('synthetic_storage_fault'), Date.now() + delta);
      expect(await kickEngineQaOrder(db(), orderId, parent.id, route.wake, at)).toBe('idle');
      const held = await readEngineInfrastructureReview(db(), orderId);
      expect(held).toMatchObject({ canResume: true });
      expect(await decideEngineInfrastructure(db(), orderId, { action: 'resume', expectedHoldSha256: held!.holdSha256,
        idempotencyKey: 'synthetic_sealed_resume', reason: 'Storage now responds' }, parent.id)).toMatchObject({ status: 'resumed', queued: true });
    } else {
      expect(await kickEngineQaOrder(db(), orderId, parent.id, route.wake, at)).toBe('enqueued');
    }
    expect(pending.size).toBe(before + 1);
    // The restart reaches the existing queued acceptance entry (fulfillment's reconcile) exactly once, never the recipe.
    let generated = 0;
    route.recipe = async () => { generated++; };
    if (replacement) {
      expect([...pending.values()][before]).toMatchObject({ wake: { acceptanceOnly: true, deploymentId: 'dpl_syntheticReplacement' } });
      route.reconcile.mockResolvedValueOnce({ status: 'acceptance_pending' });
    }
    route.reconcile.mockResolvedValueOnce({ status: 'accepted' } as never);
    const claimsBefore = (await db().atomicOperationReceipt.findMany({ where: { orderId, kind: 'engine_site_call_claim_v1' } })).length;
    await handleEngineQaQueueWake(db(), [...pending.values()][before]);
    if (replacement) {
      expect([...pending.values()][before + 1]).toMatchObject({ wake: { acceptanceOnly: true, hop: 1 } });
      await handleEngineQaQueueWake(db(), [...pending.values()][before + 1]);
    }
    expect(route.reconcile).toHaveBeenCalledTimes(replacement ? 2 : 1);
    expect(generated).toBe(0);
    expect((await db().atomicOperationReceipt.findMany({ where: { orderId, kind: 'engine_site_call_claim_v1' } })).length).toBe(claimsBefore);
    // An accept-stage row that is held (operator fail) or has no sealed book is never restarted.
    await db().order.update({ where: { id: orderId }, data: { deliveryHoldReason: 'engine_site_hold:worker_failed' } });
    expect(await kickEngineQaOrder(db(), orderId, parent.id, route.wake, at)).toBe('idle');
    await db().order.update({ where: { id: orderId }, data: { deliveryHoldReason: null } });
    delete checkpoint.outputs.materialized_book;
    await db().generationJob.update({ where: { orderId }, data: { pipelineCache: { engineSite: checkpoint } as never } });
    expect(await kickEngineQaOrder(db(), orderId, parent.id, route.wake, Date.now() + 16 * 60_000)).toBe('idle');
  });

  it.each(['production', 'development'])('rejects queue configuration on %s outside the protected Preview', async mode => {
    await setup();
    queueEnv();
    vi.stubEnv('VERCEL_ENV', mode);
    expect(() => configuredEngineSpendPolicy()).toThrow('engine_qa_order_scope_required');
    expect((await payment()).status).toBe(404);
    expect(route.send).not.toHaveBeenCalled();
  });
});
