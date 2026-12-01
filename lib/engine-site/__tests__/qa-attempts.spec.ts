import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as React from 'react';
import { QaAttemptsPages } from '@/app/personal/review/[orderId]/attempts/attempts';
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
import { engineSiteFail, ENGINE_SAVED_PAGE_HELD } from '../contract';
import { PAGE_DELIVERY_LADDER, PAGE_REDRAW_RECOVERY, pageLadderHoldSchema, SAVED_PAGE_HOLD_OUTPUT, SAVED_PAGE_RECOVERY, savedPageHoldSchema } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { ENGINE_CURRENT_CUSTOMER_V9 } from '../current-engine-policy';

/**
 * The QA-only drawing-attempts view: real durable-worker receipts in the synthetic engine DB, real private storage reads.
 * No provider, no network, no key.
 */
const policy: EngineSpendPolicy = { version: 'engine-site-spend-policy/v1', sourceRevision: 'a'.repeat(40), maximumMicroUsd: 10_000_000,
  maximumCalls: 200, approvalReference: 'SYNTHETIC_TEST_ONLY', approvedBy: 'synthetic_test', approvedAt: '2026-11-04T00:00:00.000Z',
  paidProviderActivation: 'owner_approved_live_personal_orders' };
// The hold variants run under the saved-page recovery + delivery ladder profile, the one that saves page holds.
const holdPolicy: EngineSpendPolicy = { ...policy, maximumMicroUsd: 12_000_000,
  engineProfile: { version: ENGINE_CURRENT_CUSTOMER_V9, imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' },
    savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY, pageDeliveryPolicy: PAGE_DELIVERY_LADDER } };
const { renderToStaticMarkup: renderMarkup } = createRequire(import.meta.url)('react-dom/server') as { renderToStaticMarkup(node: React.ReactNode): string };
// The repo's vitest JSX transform is the classic one: the component needs React in scope (as in story-hold-review.spec).
const renderToStaticMarkup = (node: React.ReactNode) => { vi.stubGlobal('React', React); return renderMarkup(node); };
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

type Variant = 'page-held' | 'ladder-held' | 'unusable-draw' | null;
async function setup(variant: Variant = null) {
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
  await startEnginePersonalJob(s.db, 'synthetic_order', variant ? holdPolicy : policy);
  const checkpoint = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
  const plan = (step: string, result: EngineProviderResult): PreparedEngineCall => {
    const wire = { synthetic: true, step };
    return { wire, call: { step, wireSha256: canonicalHash(wire), maximumMicroUsd: checkpoint.authority.budget.steps.find(x => x.id === step)!.maximumMicroUsd },
      requiredMs: 60_000, execute: async (_pending, _signal, guard) => { await guard(); return { kind: 'completed' as const, result }; } };
  };
  // Page 1: a held first drawing, then the chosen second one; page 2: one drawing still waiting for its review.
  const [first, second, third, fourth, fifth] = [png(1), png(2), png(3), png(4), png(5)];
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
    if (variant === 'unusable-draw') {
      // A known, accounted provider response with no usable image; the native recipe parks the page on it.
      try { await r.call(plan('page_2_0', { output: null, raw: { data: [] }, usable: false, estimatedMicroUsd: 20 })); } catch {
        await r.save(SAVED_PAGE_HOLD_OUTPUT, savedPageHoldSchema.parse({ version: SAVED_PAGE_RECOVERY, pageNumber: 2, attempts: 1,
          reason: 'unusable_evidence', candidateSha: null, rechecked: false, reviewEndedAtOutputLimit: false, requirements: [] }));
        engineSiteFail(ENGINE_SAVED_PAGE_HELD);
      }
      throw new Error('fixture_expected_unusable_draw');
    }
    await r.call(plan('page_2_0', image(third)));
    if (variant === 'page-held') {
      await r.save(SAVED_PAGE_HOLD_OUTPUT, savedPageHoldSchema.parse({ version: SAVED_PAGE_RECOVERY, pageNumber: 2, attempts: 1,
        reason: 'unusable_evidence', candidateSha: sha(third), rechecked: false, reviewEndedAtOutputLimit: true, reviewBudgetExhausted: true,
        requirements: ['moment_requirement:0'] }));
      engineSiteFail(ENGINE_SAVED_PAGE_HELD);
    }
    if (variant === 'ladder-held') {
      // The ladder floor: three drawings of page 2, each reviewed, the last one named by the hold.
      await r.call(plan('page_2_0_qa', review(true)));
      await r.call(plan('page_2_1', image(fourth)));
      await r.call(plan('page_2_1_qa', review(true)));
      await r.call(plan('page_2_2', image(fifth)));
      await r.call(plan('page_2_2_qa', review(true)));
      await r.call(plan('page_2_2_identity', { output: { status: 'failed', resemblanceScore: null, threshold: 0.7, reasonCode: 'subject_not_assessable' },
        raw: { synthetic: true }, estimatedMicroUsd: 5, usable: true }));
      await r.save(SAVED_PAGE_HOLD_OUTPUT, pageLadderHoldSchema.parse({ version: SAVED_PAGE_RECOVERY, pageNumber: 2, attempts: 3,
        reason: 'identity', candidateSha: sha(fifth), rechecked: false, reviewEndedAtOutputLimit: false,
        requirements: ['cast:child', 'anatomy:child'] }));
      engineSiteFail(ENGINE_SAVED_PAGE_HELD);
    }
    await r.advance('materialize');
  };
  for (let n = 0; n < 12; n++) {
    const state = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
    if (['materialize', 'operator', 'held'].includes(state.phase)) break;
    await runEngineDurableInvocation(s.db, 'synthetic_order', { storage, executor: 'chunk', recipe, assertAdmission: async () => {} });
  }
  const ports = (user: { id: string } | null = { id: s.parent.id }, extra: Partial<QaAttemptsPorts> = {}): QaAttemptsPorts =>
    ({ db: s.db, storage: () => storage, parent: async () => user, operatorIds: () => [], ...extra });
  return { ...s, storage, objects, ports, first, second, third, fourth, fifth };
}
const req = (path: string, origin = syntheticQaOrigin) => new NextRequest(`${origin}${path}`, { headers: { 'x-forwarded-for': `10.7.${Math.floor(Math.random() * 250)}.1` } });
const api = (order = 'synthetic_order') => `/api/engine-site/v1/qa/attempts/${order}`;

// Each case runs the real durable worker over a fresh synthetic DB (2-6 s alone); headroom for parallel suites.
describe('QA drawing attempts: every attempt with its review, for the QA order only', { timeout: 30_000 }, () => {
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
    // Drawn, no review on this run, no decision; the run has moved past drawing, so it is not presented as active.
    expect(body.pages.map(p => [p.state, p.hold])).toEqual([['complete', null], ['in_progress', null]]);
    expect(body.drawing).toBe(false);
    expect(body.pages[1].attempts[0]).toMatchObject({ draw: 'drawn', heldCandidate: false, status: null, review: [], findings: null, chosen: false });
  });

  // Codex ATTEMPTS-F1: a page the worker parked on a saved hold is shown as stopped, with the saved cause, not as in progress.
  it('a parked page is "stopped" with the exact saved hold cause, its drawing still visible and marked as the held candidate', async () => {
    const s = await setup('page-held');
    const body = await (await handleQaAttempts(req(api()), 'synthetic_order', s.ports())).json() as QaAttemptsPayload;
    expect(body.phase).toBe('operator');
    expect(body.drawing).toBe(false);
    const page = body.pages.find(p => p.pageNumber === 2)!;
    expect(page).toMatchObject({ state: 'stopped', complete: false, status: 'held', hold: { reason: 'unusable_evidence', attempts: 1,
      candidateSha: sha(s.third), rechecked: false, reviewEndedAtOutputLimit: true, reviewBudgetExhausted: true, correctionBudgetExhausted: false,
      requirements: ['moment_requirement:0'] } });
    expect(page.attempts[0]).toMatchObject({ draw: 'drawn', heldCandidate: true, imageUrl: `${api()}/image/page_2_0` });
    expect(body.pages[0]).toMatchObject({ state: 'complete', hold: null });
    const img = await handleQaAttemptImage(req(`${api()}/image/page_2_0`), 'synthetic_order', 'page_2_0', s.ports());
    expect(Buffer.from(await img.arrayBuffer()).equals(s.third)).toBe(true);
  });
  it('the ladder floor (three drawings) shows the identity cause and marks the third drawing as the held one', async () => {
    const s = await setup('ladder-held');
    const body = await (await handleQaAttempts(req(api()), 'synthetic_order', s.ports())).json() as QaAttemptsPayload;
    const page = body.pages.find(p => p.pageNumber === 2)!;
    expect(page).toMatchObject({ state: 'stopped', hold: { reason: 'identity', attempts: 3, requirements: ['cast:child', 'anatomy:child'] } });
    expect(page.attempts.map(a => [a.step, a.heldCandidate, a.review.length])).toEqual([
      ['page_2_0', false, 1], ['page_2_1', false, 1], ['page_2_2', true, 1]]);
    expect(page.attempts[2].identity).toEqual({ status: 'failed', score: null, threshold: 0.7, reason: 'subject_not_assessable' });
  });
  it('an operator sees the same saved cause as the QA parent', async () => {
    const s = await setup('page-held');
    const parent = await (await handleQaAttempts(req(api()), 'synthetic_order', s.ports())).json() as QaAttemptsPayload;
    const operator = await (await handleQaAttempts(req(api()), 'synthetic_order',
      s.ports({ id: 'operator_1' }, { operatorIds: () => ['operator_1'] }))).json() as QaAttemptsPayload;
    expect(operator.pages).toEqual(parent.pages);
    expect(operator.pages.find(p => p.pageNumber === 2)!.hold?.reason).toBe('unusable_evidence');
  });
  it('no hold is shown unless the order itself is parked on the illustration-page hold (same order checks as the continuations)', async () => {
    const s = await setup('page-held');
    await s.pg.query('UPDATE "Order" SET "lastError"=$1 WHERE id=$2', ['engine_story_reading_held', 'synthetic_order']);
    const body = await (await handleQaAttempts(req(api()), 'synthetic_order', s.ports())).json() as QaAttemptsPayload;
    expect(body.pages.find(p => p.pageNumber === 2)).toMatchObject({ state: 'in_progress', hold: null });
  });
  it('a hold receipt bound to another order is not projected', async () => {
    const s = await setup('page-held');
    const cp = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
    await s.pg.query(`UPDATE "WizardSession" SET data = jsonb_set(data::jsonb, '{orderId}', '"other_order"') WHERE "sessionId"=$1`,
      [`engine-site-asset/v1/${cp.outputs[SAVED_PAGE_HOLD_OUTPUT]}`]);
    const body = await (await handleQaAttempts(req(api()), 'synthetic_order', s.ports())).json() as QaAttemptsPayload;
    expect(body.pages.find(p => p.pageNumber === 2)!.hold).toBeNull();
  });

  // Codex ATTEMPTS-F2: a settled draw without a usable image is "unavailable", with no image link (the handler 404s it).
  it('a settled drawing with no usable image is unavailable: no link, a reason, and the page stopped on its saved cause', async () => {
    const s = await setup('unusable-draw');
    const body = await (await handleQaAttempts(req(api()), 'synthetic_order', s.ports())).json() as QaAttemptsPayload;
    const page = body.pages.find(p => p.pageNumber === 2)!;
    expect(page).toMatchObject({ state: 'stopped', hold: { reason: 'unusable_evidence', candidateSha: null } });
    expect(page.attempts[0]).toMatchObject({ step: 'page_2_0', draw: 'unavailable', imageUrl: null, error: 'image_unavailable', heldCandidate: false });
    expect((await handleQaAttemptImage(req(`${api()}/image/page_2_0`), 'synthetic_order', 'page_2_0', s.ports())).status).toBe(404);
  });

  // The display of the same API payloads (F1 + F2): stopped page with its cause, no "in progress", no dead image link.
  const render = (data: QaAttemptsPayload) => renderToStaticMarkup(React.createElement(QaAttemptsPages, { data, onOpen: () => {} }));
  it('display: a stopped page shows "נעצר", its saved cause and the identity reason; nothing says "בתהליך"', async () => {
    const held = await (await handleQaAttempts(req(api()), 'synthetic_order', (await setup('ladder-held')).ports())).json() as QaAttemptsPayload;
    const heldHtml = render(held);
    expect(heldHtml).toContain('עמוד 2 · נעצר');
    expect(heldHtml).toContain('הספר נעצר בעמוד הזה: זהות הילד לא אומתה');
    expect(heldHtml).toContain('3 ציורים');
    expect(heldHtml).toContain('הציור שעליו נעצר העמוד');
    expect(heldHtml).toContain('subject_not_assessable');
    expect(heldHtml).toContain('הפנים לא ניתנות להערכה');
    expect(heldHtml).not.toContain('בתהליך');
  });
  it('display: a failed draw shows no image link and is not "waiting for review"', async () => {
    const failed = await (await handleQaAttempts(req(api()), 'synthetic_order', (await setup('unusable-draw')).ports())).json() as QaAttemptsPayload;
    const failedHtml = render(failed);
    expect(failedHtml).toContain('הציור נכשל (לא התקבלה תמונה)');
    expect(failedHtml).toContain('אין תמונה: הציור הסתיים בלי תמונה שמישה');
    expect(failedHtml).not.toContain('/image/page_2_0');
    expect(failedHtml).not.toContain('ממתין לביקורת');
    expect(failedHtml).not.toContain('בתהליך');
  });
  it('display: while the run is still drawing, an unfinished page is "בתהליך" and its drawing is waiting for review', () => {
    const data: QaAttemptsPayload = { orderId: 'synthetic_order', orderStatus: 'generating', phase: 'native', drawing: true, pages: [
      { pageNumber: 3, state: 'in_progress', complete: false, status: null, hold: null, attempts: [{ step: 'page_3_0', attempt: 0, draw: 'drawn',
        heldCandidate: false, imageUrl: `${api()}/image/page_3_0`, review: [], status: null, error: null, findings: null, identity: null, chosen: false }] }] };
    const html = renderToStaticMarkup(React.createElement(QaAttemptsPages, { data, onOpen: () => {} }));
    expect(html).toContain('עמוד 3 · בתהליך');
    expect(html).toContain('ממתין לביקורת');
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
