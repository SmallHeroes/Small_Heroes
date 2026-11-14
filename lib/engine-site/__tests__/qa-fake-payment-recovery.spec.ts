import { afterEach, describe, expect, it, vi } from 'vitest';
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

const route = vi.hoisted(() => ({
  db: null as PrismaClient | null,
  parent: 'synthetic_parent',
  wake: vi.fn(),
  start: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({ get prisma() { return route.db; } }));
vi.mock('@/lib/auth-session', () => ({ resolveUserFromRequest: async () => ({ user: { id: route.parent } }) }));
vi.mock('@/lib/generation-chunked/chain-worker', () => ({ chainGenerationWorker: route.wake }));
vi.mock('../personal-jobs', async importOriginal => {
  const jobs = await importOriginal<typeof import('../personal-jobs')>();
  return { ...jobs, startEnginePersonalJob: route.start.mockImplementation(jobs.startEnginePersonalJob) };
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
  route.wake.mockReset();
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
