import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalHash } from '@/lib/canonical-json';
import { engineTestDb } from './engine-test-db';
import { startEnginePersonalJob } from '../personal-jobs';
import { parseEngineCheckpoint, runEngineDurableInvocation, type EngineRuntime, type PreparedEngineCall, type EngineProviderResult } from '../durable-worker';
import type { EngineSpendPolicy } from '../platform-policy';
import type { EnginePrivateStorage } from '../private-storage';
import { prepareEngineOrder, resolveEngineWizardOptions } from '../personal-orders';
import { syntheticEngineOrderInput, syntheticEngineQaEnv, syntheticQaOrigin } from './synthetic-order';
import { handleQaAttemptImage, handleQaAttempts, type QaAttemptsPayload, type QaAttemptsPorts } from '../qa-attempts';

/**
 * The QA-only drawing-attempts view: real durable-worker receipts in the synthetic engine DB, real private storage reads.
 * No provider, no network, no key.
 */
const policy: EngineSpendPolicy = { version: 'engine-site-spend-policy/v1', sourceRevision: 'a'.repeat(40), maximumMicroUsd: 10_000_000,
  maximumCalls: 200, approvalReference: 'SYNTHETIC_TEST_ONLY', approvedBy: 'synthetic_test', approvedAt: '2026-11-04T00:00:00.000Z',
  paidProviderActivation: 'owner_approved_live_personal_orders' };
const stores: Awaited<ReturnType<typeof engineTestDb>>[] = [];
afterEach(async () => { for (const s of stores.splice(0)) await s.pg.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const png = (n: number) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, n)]);
const image = (bytes: Buffer): EngineProviderResult => ({ output: { b64: bytes.toString('base64') }, raw: { data: [{ b64_json: bytes.toString('base64') }] },
  estimatedMicroUsd: 20, usable: true, model: 'gpt-image-2' });
const checks = (defect: boolean) => ['composition', 'story', 'identity'].map((category, i) => ({ category,
  verdict: defect && i === 0 ? 'defect' : 'pass', observation: defect && i === 0 ? 'The companion stands behind the child, not beside him.' : 'Fine.',
  correction: defect && i === 0 ? 'Place the companion beside the child.' : '',
  issues: defect && i === 0 ? [{ impact: 'story', requirement: 'scene_link:companion_beside_child', note: 'Companion is behind the child.' }] : [] }));
const review = (defect: boolean): EngineProviderResult => ({ output: { candidateSha: 'c'.repeat(64), contextSha: 'd'.repeat(64), checks: checks(defect) },
  raw: { synthetic: true }, estimatedMicroUsd: 20, usable: true });
const identity: EngineProviderResult = { output: { status: 'passed', resemblanceScore: 0.82, threshold: 0.7, reasonCode: 'same_child' },
  raw: { synthetic: true }, estimatedMicroUsd: 5, usable: true };

async function setup() {
  const s = await engineTestDb(); stores.push(s);
  const objects = new Map<string, Buffer>();
  const storage: EnginePrivateStorage = { put: async (key, bytes) => { objects.set(key, bytes); }, read: async key => objects.get(key)!, sign: async () => { throw Error('not_used'); } };
  for (const [key, value] of Object.entries(syntheticEngineQaEnv())) vi.stubEnv(key, value);
  vi.stubEnv('ENGINE_SITE_QA_PAYMENT', 'fake');
  const qa = prepareEngineOrder({ ...syntheticEngineOrderInput('dad_v2'), fictionalQa: true }, s.parent, resolveEngineWizardOptions());
  await s.pg.query('UPDATE "WizardSession" SET "sessionId"=$1,data=$2 WHERE id=$3',
    [qa.sessionId, JSON.stringify({ ...qa.snapshot, inputSha256: qa.inputSha256 }), 'synthetic_session']);
  await s.pg.exec('ALTER TABLE "Order" ADD COLUMN "paymentId" text, ADD COLUMN "userId" text, ADD COLUMN "selectedVoice" text');
  await s.pg.query('UPDATE "Order" SET "paymentId"=$1, "userId"=$2, "selectedVoice"=$3 WHERE id=$4',
    ['qa_fake:synthetic_order', s.parent.id, 'dad_v2', 'synthetic_order']);
  await s.pg.query('UPDATE "Order" SET "paymentProvider"=$1, "paymeTransactionId"=NULL, data=data || $2::jsonb WHERE id=$3',
    ['qa_fake', JSON.stringify({ storySourceHash: qa.inputSha256, selectedVoice: 'dad_v2', paymentId: 'qa_fake:synthetic_order' }), 'synthetic_order']);
  await startEnginePersonalJob(s.db, 'synthetic_order', policy);
  const checkpoint = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
  const plan = (step: string, result: EngineProviderResult): PreparedEngineCall => {
    const wire = { synthetic: true, step };
    return { wire, call: { step, wireSha256: canonicalHash(wire), maximumMicroUsd: checkpoint.authority.budget.steps.find(x => x.id === step)!.maximumMicroUsd },
      requiredMs: 60_000, execute: async (_pending, _signal, guard) => { await guard(); return { kind: 'completed' as const, result }; } };
  };
  // Page 1: a held first drawing, then the chosen second one; page 2: one drawing still waiting for its review.
  const [first, second, third] = [png(1), png(2), png(3)];
  const saved = { pageNumber: 1, contextSha: 'd'.repeat(64), requirementIds: [], status: 'qa_supported',
    attempts: [
      { attempt: 0, candidate: { imageName: 'page_1_0.png', imageSha: sha(first) }, review: null, status: 'held',
        assessment: { findings: [{ category: 'composition', verdict: 'defect', impact: 'story', requirement: 'scene_link:companion_beside_child',
          note: 'Companion is behind the child.', bound: true }], counts: {}, safetyBlocked: false, invalidCitations: 0 },
        identity: { status: 'passed', resemblanceScore: 0.82, threshold: 0.7, reasonCode: 'same_child' } },
      { attempt: 1, candidate: { imageName: 'page_1_1.png', imageSha: sha(second) }, review: null, status: 'qa_supported',
        assessment: { findings: [], counts: {}, safetyBlocked: false, invalidCitations: 0 }, identity: null },
    ],
    chosen: { attempt: 1, candidate: { imageName: 'page_1_1.png', imageSha: sha(second) } } };
  const recipe = async (r: EngineRuntime) => {
    await r.call(plan('page_1_0', image(first)));
    await r.call(plan('page_1_0_qa', review(true)));
    await r.call(plan('page_1_0_identity', identity));
    await r.call(plan('page_1_1', image(second)));
    await r.call(plan('page_1_1_qa', review(false)));
    await r.save('native_page_1', saved);
    await r.call(plan('page_2_0', image(third)));
    await r.advance('materialize');
  };
  for (let n = 0; n < 12; n++) {
    const state = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
    if (state.phase === 'materialize') break;
    await runEngineDurableInvocation(s.db, 'synthetic_order', { storage, executor: 'chunk', recipe, assertAdmission: async () => {} });
  }
  const ports = (user: { id: string } | null = { id: s.parent.id }, extra: Partial<QaAttemptsPorts> = {}): QaAttemptsPorts =>
    ({ db: s.db, storage: () => storage, parent: async () => user, operatorIds: () => [], ...extra });
  return { ...s, storage, ports, first, second, third };
}
const req = (path: string, origin = syntheticQaOrigin) => new NextRequest(`${origin}${path}`, { headers: { 'x-forwarded-for': `10.7.${Math.floor(Math.random() * 250)}.1` } });
const api = (order = 'synthetic_order') => `/api/engine-site/v1/qa/attempts/${order}`;

describe('QA drawing attempts: every attempt with its review, for the QA order only', () => {
  it('lists each page\'s attempts in order, the rejected one with its review checks, findings and identity, and marks the chosen one', async () => {
    const s = await setup();
    const res = await handleQaAttempts(req(api()), 'synthetic_order', s.ports());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const body = await res.json() as QaAttemptsPayload;
    expect(body.pages.map(p => [p.pageNumber, p.complete, p.attempts.map(a => a.step)])).toEqual([
      [1, true, ['page_1_0', 'page_1_1']], [2, false, ['page_2_0']]]);
    const [held, chosen] = body.pages[0].attempts;
    expect(held).toMatchObject({ attempt: 0, status: 'held', chosen: false, imageUrl: '/api/engine-site/v1/qa/attempts/synthetic_order/image/page_1_0',
      identity: { status: 'passed', score: 0.82, threshold: 0.7, reason: 'same_child' },
      findings: [{ category: 'composition', verdict: 'defect', impact: 'story', requirement: 'scene_link:companion_beside_child' }] });
    expect(held.review).toHaveLength(1);
    expect(held.review[0].checks.find(c => c.verdict === 'defect')).toMatchObject({ category: 'composition',
      observation: 'The companion stands behind the child, not beside him.', correction: 'Place the companion beside the child.' });
    expect(chosen).toMatchObject({ attempt: 1, status: 'qa_supported', chosen: true });
    expect(chosen.review[0].checks.every(c => c.verdict === 'pass')).toBe(true);
    // Still being drawn: the image is listed, no review yet, no decision.
    expect(body.pages[1].attempts[0]).toMatchObject({ status: null, review: [], findings: null, chosen: false });
  });
  it('serves each drawing\'s exact bytes, including the rejected one and the one still awaiting review', async () => {
    const s = await setup();
    for (const [step, bytes] of [['page_1_0', s.first], ['page_1_1', s.second], ['page_2_0', s.third]] as const) {
      const res = await handleQaAttemptImage(req(`${api()}/image/${step}`), 'synthetic_order', step, s.ports());
      expect(res.status, step).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/png');
      expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
    }
  });
  it.each(['page_1_0_qa', 'page_1_0_identity', 'reference_child', 'page_1_7', 'page_9_0', '..%2Fpage_1_0', 'native_page_1'])(
    'refuses a non-drawing or unsettled step: %s', async step => {
      const s = await setup();
      expect((await handleQaAttemptImage(req(`${api()}/image/x`), 'synthetic_order', step, s.ports())).status).toBe(404);
    });
  it('refuses another order id (404) before reading anything', async () => {
    const s = await setup();
    const storage = vi.fn(() => s.storage);
    expect((await handleQaAttempts(req(api('other_order')), 'other_order', s.ports(undefined, { storage }))).status).toBe(404);
    expect((await handleQaAttemptImage(req(`${api('other_order')}/image/page_1_0`), 'other_order', 'page_1_0', s.ports(undefined, { storage }))).status).toBe(404);
    expect(storage).not.toHaveBeenCalled();
  });
  it('gate: no session 401, another account 403, an operator allowed; production, another host or the QA scope off 404 — all before storage', async () => {
    const s = await setup();
    const storage = vi.fn(() => s.storage);
    const status = async (ports: QaAttemptsPorts, origin = syntheticQaOrigin) => (await handleQaAttempts(req(api(), origin), 'synthetic_order', ports)).status;
    expect(await status(s.ports(null, { storage }))).toBe(401);
    expect(await status(s.ports({ id: 'someone_else' }, { storage }))).toBe(403);
    expect(await status(s.ports(undefined, { storage }), 'https://other.example.invalid')).toBe(404);
    expect(await status(s.ports(undefined, { storage, env: { ...process.env, VERCEL_ENV: 'production' } }))).toBe(404);
    expect(await status(s.ports(undefined, { storage, env: { ...process.env, ENGINE_SITE_ENVIRONMENT: 'production' } }))).toBe(404);
    expect(await status(s.ports(undefined, { storage, env: { ...process.env, ENGINE_SITE_QA_PARENT_USER_ID: '' } }))).toBe(404);
    expect(storage).not.toHaveBeenCalled();
    expect(await status(s.ports({ id: 'operator_1' }, { operatorIds: () => ['operator_1'] }))).toBe(200);
  });
  it('a non-QA (real payment) order is 404 even for the QA parent', async () => {
    const s = await setup();
    await s.pg.query('UPDATE "Order" SET "paymentProvider"=$1 WHERE id=$2', ['payme', 'synthetic_order']);
    expect((await handleQaAttempts(req(api()), 'synthetic_order', s.ports())).status).toBe(404);
  });
  it('the customer reader and its asset route are unchanged: final-book assets only', () => {
    const reader = readFileSync('lib/engine-site/reader-http.ts', 'utf8');
    expect(reader).toContain('/** Final-book assets only. Book permission can never resolve photos, references, raw candidates or receipts. */');
    expect(reader).not.toContain('qa-attempts');
  });
});
