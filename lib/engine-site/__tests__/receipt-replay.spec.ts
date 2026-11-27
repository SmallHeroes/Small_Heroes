import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { canonicalHash } from '@/lib/canonical-json';
import { SimpleStoryboardDiagnosticError } from '@/lib/personal-wizard/simple-storyboard-diagnostic';
import { engineTestDb } from './engine-test-db';
import { syntheticEngineOrderInput, syntheticEngineQaEnv, syntheticQaOrigin } from './synthetic-order';
import { authorityDigest, ENGINE_STORYBOARD_PREPARATION_REFUSED, EngineSiteError, engineQualityHoldDomain } from '../contract';
import { engineErrorCode, engineRefusalOutsideCalls } from '../failure-policy';
import { prepareEngineStoryboard } from '../story-preparation';
import { parseEngineCheckpoint, runEngineDurableInvocation, type EngineRuntime, type PreparedEngineCall } from '../durable-worker';
import { readEngineCallResult } from '../order-meter';
import { startEnginePersonalJob } from '../personal-jobs';
import { prepareEngineOrder, resolveEngineWizardOptions } from '../personal-orders';
import { enginePolicyDigest, type EngineSpendPolicy } from '../platform-policy';
import { loadEnginePrivateAsset, readEnginePrivateBytes } from '../private-assets';
import type { EnginePrivateStorage } from '../private-storage';
import { admitReplayEvidence, replayEngineOrderReceipts, replayRuntime, type ReplayEvidence, type ReplayReceipt } from '../receipt-replay';

const policy: EngineSpendPolicy = { version: 'engine-site-spend-policy/v1', sourceRevision: 'a'.repeat(40), maximumMicroUsd: 10_000_000,
  maximumCalls: 200, approvalReference: 'SYNTHETIC_TEST_ONLY', approvedBy: 'synthetic_test', approvedAt: '2026-11-04T00:00:00.000Z',
  paidProviderActivation: 'owner_approved_live_personal_orders' };
const STEPS = ['page_0_0', 'page_1_0'];
const stores: Awaited<ReturnType<typeof engineTestDb>>[] = [];
afterEach(async () => { for (const s of stores.splice(0)) await s.pg.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

/** A fictional QA order whose two calls were settled by the real worker; the evidence is what an operator would export. */
async function settledOrder() {
  const s = await engineTestDb(); stores.push(s);
  const objects = new Map<string, Buffer>();
  const storage: EnginePrivateStorage = { put: async (key, bytes) => { objects.set(key, bytes); }, read: async key => objects.get(key)!,
    sign: async () => { throw Error('not_used'); } };
  for (const [key, value] of Object.entries(syntheticEngineQaEnv())) vi.stubEnv(key, value);
  vi.stubEnv('ENGINE_SITE_QA_PAYMENT', 'fake');
  const qa = prepareEngineOrder({ ...syntheticEngineOrderInput('dad_v2'), fictionalQa: true }, s.parent, resolveEngineWizardOptions());
  await s.pg.query('UPDATE "WizardSession" SET "sessionId"=$1,data=$2 WHERE id=$3',
    [qa.sessionId, JSON.stringify({ ...qa.snapshot, inputSha256: qa.inputSha256 }), 'synthetic_session']);
  await s.pg.exec('ALTER TABLE "Order" ADD COLUMN "paymentId" text, ADD COLUMN "userId" text, ADD COLUMN "selectedVoice" text');
  await s.pg.query('UPDATE "Order" SET "paymentId"=$1, "userId"=$2, "selectedVoice"=$3 WHERE id=$4', ['qa_fake:synthetic_order', s.parent.id, 'dad_v2', 'synthetic_order']);
  await s.pg.query('UPDATE "Order" SET "paymentProvider"=$1, "paymeTransactionId"=NULL, data=data || $2::jsonb WHERE id=$3',
    ['qa_fake', JSON.stringify({ storySourceHash: qa.inputSha256, selectedVoice: 'dad_v2', paymentId: 'qa_fake:synthetic_order' }), 'synthetic_order']);
  await startEnginePersonalJob(s.db, 'synthetic_order', policy);
  const started = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
  const execute = vi.fn<PreparedEngineCall['execute']>(async () => ({ kind: 'completed' as const, result: { output: { synthetic: true }, raw: { synthetic: true }, estimatedMicroUsd: 20 } }));
  const plan = (step: string, wireExtra: Record<string, unknown> = {}): PreparedEngineCall => {
    const wire = { synthetic: true, step, ...wireExtra };
    return { wire, call: { step, wireSha256: canonicalHash(wire), maximumMicroUsd: started.authority.budget.steps.find(slot => slot.id === step)!.maximumMicroUsd },
      requiredMs: 20_000, admitSaved: vi.fn(), execute: async (pending, signal, guard) => {
        await guard(); return execute(pending, signal, guard);
      } };
  };
  const settle = async (r: EngineRuntime) => { for (const step of STEPS) await r.call(plan(step)); };
  for (const _ of STEPS) await runEngineDurableInvocation(s.db, 'synthetic_order', { storage, executor: 'chunk', recipe: settle, assertAdmission: async () => {} });
  const cp = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
  const bytes: Record<string, Buffer> = {};
  const receipts: ReplayReceipt[] = [];
  for (const step of STEPS) {
    const asset = await loadEnginePrivateAsset(s.db, cp.calls[step].resultAssetId!);
    bytes[step] = await readEnginePrivateBytes(storage, asset);
    receipts.push({ step, assetId: asset.assetId, wireSha256: cp.calls[step].wireSha256, receiptSha256: (await readEngineCallResult(s.db, cp.authority, step))!.receiptSha256!,
      bytesSha256: createHash('sha256').update(bytes[step]).digest('hex'), bytes: bytes[step].length });
  }
  expect(execute).toHaveBeenCalledTimes(STEPS.length); execute.mockClear();
  const evidence: ReplayEvidence = {
    orderId: 'synthetic_order', order: (await s.db.order.findUnique({ where: { id: 'synthetic_order' }, include: { wizardSession: true } }))!,
    qa: { parentId: s.parent.id, origin: syntheticQaOrigin }, policy,
    expected: { authoritySha256: authorityDigest(cp.authority), policySha256: enginePolicyDigest(policy) },
    receipts, readObject: async receipt => Buffer.from(bytes[receipt.step]),
  };
  return { s, evidence, plan, execute, bytes };
}

describe('offline replay of an order\'s saved receipts', () => {
  it('replays the settled calls through their own admission and exposes the first exception after them, with no provider call', async () => {
    const o = await settledOrder(); const plans = STEPS.map(step => o.plan(step));
    const outcome = await replayEngineOrderReceipts(o.evidence, () => async r => engineRefusalOutsideCalls(r, ENGINE_STORYBOARD_PREPARATION_REFUSED, async stage => {
      for (const plan of plans) await stage.call(plan);
      throw Error('storyboard_claim_basis_requirement_shape');
    }));
    expect(outcome).toMatchObject({ status: 'failed', code: ENGINE_STORYBOARD_PREPARATION_REFUSED, replayedSteps: STEPS,
      diagnosis: { chain: [{ name: 'EngineSiteError', code: ENGINE_STORYBOARD_PREPARATION_REFUSED }, { name: 'Error', code: 'storyboard_claim_basis_requirement_shape' }] } });
    for (const plan of plans) expect(plan.admitSaved).toHaveBeenCalledWith({ output: { synthetic: true }, raw: { synthetic: true }, estimatedMicroUsd: 20 });
    expect(o.execute).not.toHaveBeenCalled();
  });

  it('stops at the first call without a saved receipt, also inside a driver wrapper, and when the saved wire is no longer the planned one', async () => {
    const o = await settledOrder();
    const unsettled = await replayEngineOrderReceipts(o.evidence, () => async r => {
      for (const step of STEPS) await r.call(o.plan(step));
      try { await r.call(o.plan('page_2_0')); } catch (error) { throw new SimpleStoryboardDiagnosticError('review_callback_failed', error); }
    });
    expect(unsettled).toMatchObject({ status: 'stopped', stop: { at: 'unsettled_call', step: 'page_2_0', wireBytes: expect.any(Number) }, replayedSteps: STEPS });
    expect(await replayEngineOrderReceipts(o.evidence, () => async r => { await r.call(o.plan('page_0_0', { changed: true })); }))
      .toMatchObject({ status: 'stopped', stop: { at: 'wire_changed', step: 'page_0_0' }, replayedSteps: [] });
    expect(await replayEngineOrderReceipts(o.evidence, () => async r => { await r.call(o.plan('page_0_0')); await r.save('prepared_source', {}); }))
      .toMatchObject({ status: 'stopped', stop: { at: 'save', name: 'prepared_source' }, replayedSteps: ['page_0_0'] });
    expect(o.execute).not.toHaveBeenCalled();
  });

  it('refuses evidence that is not the order\'s own: changed bytes, another authority or another policy', async () => {
    const o = await settledOrder(); const replay = async (r: EngineRuntime) => { for (const step of STEPS) await r.call(o.plan(step)); };
    const tampered = { ...o.evidence, readObject: async (receipt: ReplayReceipt) => Buffer.concat([o.bytes[receipt.step], Buffer.from(' ')]) };
    expect(await replayEngineOrderReceipts(tampered, () => replay)).toEqual({ status: 'evidence_refused', reason: 'receipt_bytes:page_0_0' });
    expect(await replayEngineOrderReceipts({ ...o.evidence, expected: { ...o.evidence.expected, authoritySha256: 'b'.repeat(64) } }, () => replay))
      .toEqual({ status: 'evidence_refused', reason: 'authority_digest' });
    expect(await replayEngineOrderReceipts({ ...o.evidence, policy: { ...policy, maximumCalls: 199 } }, () => replay))
      .toEqual({ status: 'evidence_refused', reason: 'policy_digest' });
    expect(await replayEngineOrderReceipts({ ...o.evidence, receipts: [...o.evidence.receipts, { ...o.evidence.receipts[0], step: 'not_a_slot' }] }, () => replay))
      .toEqual({ status: 'evidence_refused', reason: 'receipt_step' });
    expect(await replayEngineOrderReceipts(o.evidence, () => replay)).toEqual({ status: 'completed', replayedSteps: STEPS });
  });

  it('an already aborted storyboard stage stays a cancellation through the real stage: never a saved-input refusal or a quality hold', async () => {
    const o = await settledOrder();
    const { snapshot, checkpoint } = admitReplayEvidence(o.evidence);
    const runtime = replayRuntime(checkpoint, o.evidence, []);
    const aborted = new AbortController(); aborted.abort(); runtime.signal = aborted.signal;
    const denied = () => { throw Error('provider_denied'); };
    let caught: unknown;
    try { await prepareEngineStoryboard(runtime, snapshot, {} as never, { fetch: denied as never, openAIKey: denied, anthropicKey: denied }, 'initial'); }
    catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(SimpleStoryboardDiagnosticError);
    expect(caught).toMatchObject({ code: 'cancelled' });
    expect(caught).not.toBeInstanceOf(EngineSiteError);
    expect(engineErrorCode(caught)).toBe('engine_infrastructure_unavailable');
    expect(engineQualityHoldDomain(engineErrorCode(caught))).toBeUndefined();
    expect(o.execute).not.toHaveBeenCalled();
  });

  it('runs the engine\'s own recipe offline: with no saved story receipt it stops at the story author, with every port denied', async () => {
    const o = await settledOrder();
    expect(await replayEngineOrderReceipts({ ...o.evidence, receipts: [] }))
      .toMatchObject({ status: 'stopped', stop: { at: 'unsettled_call', step: 'story_author' }, replayedSteps: [] });
    expect(o.execute).not.toHaveBeenCalled();
  });
});
