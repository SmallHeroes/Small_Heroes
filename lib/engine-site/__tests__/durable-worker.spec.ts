import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalHash } from '@/lib/canonical-json';
import { engineTestDb } from './engine-test-db';
import { startEnginePersonalJob, loadEngineOrderSnapshot } from '../personal-jobs';
import { assertEnginePolicyCurrent, configuredEngineSpendPolicy, engineOrderSteps, type EngineSpendPolicy } from '../platform-policy';
import { parseEngineCheckpoint, runEngineDurableInvocation, ENGINE_CHUNK_BUDGET_MS, ENGINE_LONG_BUDGET_MS, ENGINE_QA_QUEUE_BUDGET_MS, type PreparedEngineCall } from '../durable-worker';
import { inspectEngineOrderMeter, recordEngineCallPending, reserveEngineCall } from '../order-meter';
import type { EnginePrivateStorage } from '../private-storage';
import { prepareEngineOrder, resolveEngineWizardOptions } from '../personal-orders';
import { syntheticEngineOrderInput, syntheticEngineQaEnv, syntheticQaOrigin } from './synthetic-order';
import type { EngineRuntime } from '../durable-worker';
import { ENGINE_STORYBOARD_HELD, ENGINE_STORYBOARD_PREPARATION_REFUSED, ENGINE_STORYBOARD_PACKET_LIMIT, ENGINE_STORY_READING_HELD, ENGINE_STORY_READING_INVALID, EngineSiteError, engineSiteFail } from '../contract';
import { SimpleStoryboardDiagnosticError } from '@/lib/personal-wizard/simple-storyboard-diagnostic';
import { BookProviderError } from '@/lib/personal-wizard/book-openai';
import { engineStoryboardRequest } from '../story-preparation';
import { engineRefusalOutsideCalls } from '../failure-policy';
import { decideEngineInfrastructure, readEngineInfrastructureReview } from '../infrastructure-review';
import { readQaStoryboardReviews } from '../qa-storyboard-reviews';
import { readQaStoryReadings } from '../qa-story-readings';
import { STORYBOARD_BOOK_CHECKS, STORYBOARD_FRAME_CHECKS } from '@/lib/personal-wizard/storyboard';
import { QUALITY_CATEGORIES } from '@/lib/local-preview-quality';
import { readEnginePrivateBytes, loadEnginePrivateAsset } from '../private-assets';
import { ENGINE_CURRENT_CUSTOMER_V9, ENGINE_HOSTED_RESPONSES_WAIT_POLICY } from '../current-engine-policy';
import { prepareEngineResponse } from '../provider-plans';
import { createNativeReviewCaller } from '../native-page-review';
import { ENGINE_RESPONSES_OUTPUT_LIMIT } from '../story-comparison-retry-policy';
import { readQaSavedPageHold } from '../qa-saved-page';
import { ENGINE_SAVED_PAGE_HELD } from '../contract';
import { AUDITION_PAGE_RECHECK_BUDGET_EXHAUSTED, AUDITION_PIXEL_OUTPUT_LIMIT, PAGE_DELIVERY_LADDER, PAGE_REDRAW_RECOVERY, SAVED_PAGE_HOLD_OUTPUT, SAVED_PAGE_RECOVERY } from '@/lib/personal-wizard/saved-page-recovery-policy';
const policy: EngineSpendPolicy = { version: 'engine-site-spend-policy/v1', sourceRevision: 'a'.repeat(40), maximumMicroUsd: 10_000_000,
  maximumCalls: 200, approvalReference: 'SYNTHETIC_TEST_ONLY', approvedBy: 'synthetic_test', approvedAt: '2026-11-04T00:00:00.000Z',
  paidProviderActivation: 'owner_approved_live_personal_orders' };
const stores: Awaited<ReturnType<typeof engineTestDb>>[] = [];
afterEach(async () => { for (const s of stores.splice(0)) await s.pg.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
async function setup(approvedPolicy = policy, fictional = false) {
  const s = await engineTestDb(); stores.push(s);
  const objects = new Map<string, Buffer>();
  const storage: EnginePrivateStorage = { put: async (key, bytes) => { objects.set(key, bytes); }, read: async key => objects.get(key)!, sign: async () => { throw Error('not_used'); } };

  if (fictional) {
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
  }
  await startEnginePersonalJob(s.db, 'synthetic_order', approvedPolicy);
  const checkpoint = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
  const execute = vi.fn<PreparedEngineCall['execute']>(async () => ({ kind: 'completed' as const, result: { output: { synthetic: true }, raw: { synthetic: true }, estimatedMicroUsd: 20 } }));
  const plan = (step = 'page_0_0', requiredMs = 60_000): PreparedEngineCall => {
    const wire = { synthetic: true, step };
    return { wire, call: { step, wireSha256: canonicalHash(wire), maximumMicroUsd: checkpoint.authority.budget.steps.find(s => s.id === step)!.maximumMicroUsd }, requiredMs,
      execute: async (pending, signal, guard) => { await guard(); return execute(pending, signal, guard); } };
  };
  const invoke = (recipe: Parameters<typeof runEngineDurableInvocation>[2]['recipe'], extra: Partial<Parameters<typeof runEngineDurableInvocation>[2]> = {}) =>
    runEngineDurableInvocation(s.db, 'synthetic_order', { storage, executor: 'chunk', recipe, assertAdmission: async () => {}, ...extra });
  return { ...s, storage, checkpoint, execute, plan, invoke };
}

const hostedPolicy: EngineSpendPolicy = {
  ...policy, maximumMicroUsd: 12_000_000, maximumCalls: 121,
  engineProfile: { version: ENGINE_CURRENT_CUSTOMER_V9, hostedResponsesWaitPolicy: ENGINE_HOSTED_RESPONSES_WAIT_POLICY,
    imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' } },
};
const responsesUrl = 'https://api.openai.com/v1/responses';
const responseId = 'resp_synthetic_hosted_wait';

async function setupResponseWait(approvedPolicy = hostedPolicy) {
  const s = await setup(approvedPolicy);
  const fetch = vi.fn<typeof globalThis.fetch>();
  const openAIKey = vi.fn(() => 'SYNTHETIC_ONLY');
  const ports = { fetch, openAIKey, anthropicKey: () => 'SYNTHETIC_ONLY' };
  const plan = () => prepareEngineResponse(s.checkpoint.authority, 'page_0_0_qa', {
    model: 'gpt-6.1-sol', service_tier: 'default', reasoning: { effort: 'medium' },
    instructions: 'Synthetic QA only', input: 'Synthetic data', max_output_tokens: 1000,
    text: { format: { type: 'json_schema', name: 'synthetic', strict: true, schema: {
      type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false,
    } } },
  }, value => value, ports);
  const pending = (status = 'queued') => new Response(JSON.stringify({ id: responseId, status }));
  const checkpoint = async () => parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
  const meter = () => inspectEngineOrderMeter(s.db, s.checkpoint.authority);
  return { ...s, fetch, openAIKey, plan, pending, checkpoint, meter };
}

describe('saved illustration recovery in the durable worker', () => {
  const recovery = { ...hostedPolicy, engineProfile: { ...hostedPolicy.engineProfile!, savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY } };
  it('keeps the saved image and exact review wire across worker invocations after a known output cutoff', async () => {
    const s = await setup(recovery, true), step = 'page_0_0_qa';
    const body = { model: 'gpt-6.1-sol', service_tier: 'default', reasoning: { effort: 'medium' },
      instructions: 'Synthetic QA only', input: 'Same exact synthetic pixels', max_output_tokens: 1000,
      text: { format: { type: 'json_schema', name: 'synthetic', strict: true, schema: {
        type: 'object', properties: { supported: { type: 'boolean' } }, required: ['supported'], additionalProperties: false,
      } } } };
    const output = { supported: true };
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'resp_synthetic_cutoff', status: 'incomplete', error: null,
        model: body.model, service_tier: 'default', incomplete_details: { reason: 'max_output_tokens' }, max_output_tokens: 1000,
        usage: { input_tokens: 500, output_tokens: 1000 } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'resp_synthetic_retry', status: 'completed', error: null,
        model: body.model, service_tier: 'default', output_text: JSON.stringify(output), usage: { input_tokens: 500, output_tokens: 300 } })));
    const ports = { fetch, openAIKey: () => 'SYNTHETIC_TEST_ONLY', anthropicKey: () => { throw Error('forbidden'); } };
    const invoked = async (runtime: EngineRuntime) => {
      await runtime.call(s.plan('page_0_0'));
      const review = createNativeReviewCaller(runtime, ports);
      let answer;
      try { answer = await review(step, body, 'page'); }
      catch (error) {
        if ((error as { code?: string }).code !== AUDITION_PIXEL_OUTPUT_LIMIT) throw error;
        answer = await review(step + '2', body, 'page');
      }
      await runtime.save('synthetic_admitted_review', answer);
      await runtime.advance('materialize');
    };
    expect(await s.invoke(invoked)).toMatchObject({ kind: 'progress', phase: 'story' });
    expect(fetch).not.toHaveBeenCalled();
    expect(await s.invoke(invoked)).toMatchObject({ kind: 'progress', phase: 'story' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await s.invoke(invoked)).toMatchObject({ kind: 'progress', phase: 'materialize' });
    expect(await s.invoke(invoked)).toMatchObject({ kind: 'progress', phase: 'materialize' });
    expect(fetch.mock.calls.map(([, init]) => init?.body)).toEqual([fetch.mock.calls[0][1]?.body, fetch.mock.calls[0][1]?.body]);
    expect(s.execute).toHaveBeenCalledTimes(1);
    const state = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
    expect(state.calls[step].wireSha256).toBe(state.calls[step + '2'].wireSha256);
    expect(state.calls[step].resultAssetId).not.toBe(state.calls[step + '2'].resultAssetId);
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({
      logicalCalls: 3, pendingCalls: 0, unknownCalls: 0, failedCalls: 1, blocked: false,
    });
  });

  it('keeps a settled optional recheck charged and replays the admitted frame before the first new drawing', async () => {
    const s = await setup({ ...recovery, maximumCalls: 157, qaWorkerDispatch: 'vercel-qa-queue/v1',
      engineProfile: { ...recovery.engineProfile!, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY, pageDeliveryPolicy: PAGE_DELIVERY_LADDER } }, true);
    const id = 'synthetic_order', frame = 'native_page_2', retry = 'page_2_0_qa2';
    const dispatches: string[] = [];
    const binding = { candidateSha: '1'.repeat(64), contextSha: '2'.repeat(64), context: {} };
    const primary = { candidateSha: binding.candidateSha, contextSha: binding.contextSha,
      landmarkInventory: { objects: [], landmarks: [] },
      checks: QUALITY_CATEGORIES.map(category => ({ category, verdict: 'pass', observation: 'Synthetic visible evidence', correction: '', issues: [] })) };
    const identity = { status: 'passed', sameChild: true, subjectVisible: true, reasonCode: 'same_child', threshold: 0.70, resemblanceScore: 0.82 };
    const plan = (step: string, output: unknown, usable = true): PreparedEngineCall => {
      const base = s.plan(step);
      const wire = { ...base.wire as object, body: { input: [{ content: [{ type: 'input_text', text: JSON.stringify(binding) }] }] } };
      return { ...base, wire, call: { ...base.call, wireSha256: canonicalHash(wire) },
        async execute(_pending, _signal, assertDispatch) {
          await assertDispatch();
          dispatches.push(step);
          return { kind: 'completed', result: { output, usable, raw: { synthetic: true }, estimatedMicroUsd: step === retry ? 177_046 : 20,
            ...(!usable ? { responsesOutputLimit: true as const } : {}) } };
        },
      };
    };
    const recipe = async (runtime: EngineRuntime) => {
      if (runtime.checkpoint.phase !== 'native') await runtime.advance('native');
      await runtime.call(plan('page_2_0', {}));
      await runtime.call(plan('page_2_0_qa', primary));
      await runtime.call(plan('page_2_0_identity', identity));
      await expect(runtime.call(plan(retry, null, false))).rejects.toMatchObject({
        cause: { code: ENGINE_RESPONSES_OUTPUT_LIMIT },
      });
      const chosen = { status: 'held', attempt: 0, candidate: { imageName: 'page_2_0.png', imageSha: primary.candidateSha },
        review: primary, identity, assessment: { safetyBlocked: false, invalidCitations: 0, findings: [] },
        reviewReask: { firstError: 'audition_review_uncertain', originalReviewSha: canonicalHash(primary), recoveryError: AUDITION_PIXEL_OUTPUT_LIMIT } };
      await runtime.save(frame, { pageNumber: 2, contextSha: primary.contextSha, status: 'held', attempts: [chosen], chosen });
      await runtime.call(plan('page_3_0', {}));
    };
    for (let invocation = 0; invocation < 4; invocation++) await s.invoke(recipe);
    const checkpoint = async () => parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: id } }))!.pipelineCache);
    const prior = await checkpoint();
    const proof = prior.settledPageRechecks?.[retry];
    expect(proof).toMatchObject({ pageAssetId: prior.outputs[frame], resultAssetId: prior.calls[retry].resultAssetId,
      wireSha256: prior.calls[retry].wireSha256, recoveryError: AUDITION_PIXEL_OUTPUT_LIMIT });
    const meter = () => inspectEngineOrderMeter(s.db, prior.authority);
    expect(await meter()).toMatchObject({ accountedMicroUsd: 177_106, knownEstimateMicroUsd: 177_106, logicalCalls: 4, failedCalls: 1, blocked: false });
    const saveFixture = (value: typeof prior) => s.pg.query('UPDATE "GenerationJob" SET "pipelineCache"=$1::jsonb WHERE "orderId"=$2',
      [JSON.stringify({ engineSite: value }), id]);
    for (const invalid of [
      { ...prior, settledPageRechecks: undefined },
      { ...prior, outputs: { ...prior.outputs, [frame]: '00000000-0000-4000-8000-000000000001' } },
      { ...prior, settledPageRechecks: { [retry]: { ...proof!, wireSha256: 'f'.repeat(64) } } },
    ]) {
      await saveFixture(invalid);
      expect(await meter()).toMatchObject({ accountedMicroUsd: 177_106, failedCalls: 1, blocked: true });
      await expect(reserveEngineCall(s.db, { authority: prior.authority, call: s.plan('page_3_0').call }))
        .rejects.toThrow('engine_previous_call_unresolved_or_failed');
    }
    await saveFixture(prior);
    await s.invoke(recipe);
    await s.invoke(recipe);
    expect(dispatches).toEqual(['page_2_0', 'page_2_0_qa', 'page_2_0_identity', retry, 'page_3_0']);
    expect((await checkpoint()).outputs[frame]).toBe(prior.outputs[frame]);
    expect(await meter()).toMatchObject({ accountedMicroUsd: 177_126, logicalCalls: 5, failedCalls: 1, blocked: false });
  });

  it('reports a budget refusal of a saved review recheck before any second provider dispatch', async () => {
    const step = 'page_0_0_qa', slots = engineOrderSteps(recovery);
    const largest = slots.reduce((a, b) => a.maximumMicroUsd > b.maximumMicroUsd ? a : b);
    const reviewReserve = slots.find(slot => slot.id === step)!.maximumMicroUsd;
    const s = await setup({ ...recovery, maximumMicroUsd: largest.maximumMicroUsd }, true);
    s.execute.mockResolvedValueOnce({ kind: 'completed', result: {
      output: { synthetic: true }, raw: { synthetic: true }, estimatedMicroUsd: largest.maximumMicroUsd - reviewReserve,
    } });
    const body = { model: 'gpt-6.1-sol', service_tier: 'default', reasoning: { effort: 'medium' },
      instructions: 'Synthetic QA only', input: 'Previously saved candidate', max_output_tokens: 1000,
      text: { format: { type: 'json_schema', name: 'synthetic', strict: true, schema: {
        type: 'object', properties: {}, required: [], additionalProperties: false,
      } } } };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(new Response(JSON.stringify({
      id: 'resp_synthetic_budget_cutoff', status: 'incomplete', error: null, model: body.model, service_tier: 'default',
      incomplete_details: { reason: 'max_output_tokens' }, max_output_tokens: 1000, usage: { input_tokens: 500, output_tokens: 1000 },
    })));
    const ports = { fetch, openAIKey: () => 'SYNTHETIC_TEST_ONLY', anthropicKey: () => { throw Error('forbidden'); } };
    const seenRefusals: unknown[] = [];
    const recipe = async (runtime: EngineRuntime) => {
      await runtime.call(s.plan(largest.id));
      const review = createNativeReviewCaller(runtime, ports);
      try { await review(step, body, 'page'); }
      catch (error) { if ((error as { code?: string }).code !== AUDITION_PIXEL_OUTPUT_LIMIT) throw error; }
      try { await review(step + '2', body, 'page'); }
      catch (error) {
        if ((error as { code?: string }).code !== AUDITION_PAGE_RECHECK_BUDGET_EXHAUSTED) throw error;
        seenRefusals.push(error);
      }
    };
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'progress' });
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'progress' });
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'progress' });
    expect(seenRefusals).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({
      logicalCalls: 2, pendingCalls: 0, failedCalls: 1, unknownCalls: 0, blocked: true,
    });
  });

  it('keeps a blocked frame with its reason in the protected operator view and never redrives it', async () => {
    const s = await setup(recovery, true);
    const hold = { version: SAVED_PAGE_RECOVERY, pageNumber: 2, attempts: 2, reason: 'edit_exhausted',
      candidateSha: 'a'.repeat(64), rechecked: true, reviewEndedAtOutputLimit: false, requirements: ['companion_scale'] };
    const recipe = async (r: EngineRuntime) => {
      await r.call(s.plan());
      await r.save(SAVED_PAGE_HOLD_OUTPUT, hold);
      engineSiteFail(ENGINE_SAVED_PAGE_HELD);
    };
    expect(await s.invoke(recipe)).toMatchObject({
      kind: 'held', code: ENGINE_SAVED_PAGE_HELD, terminalWritten: false, operatorParked: true,
    });
    const view = (await readEngineInfrastructureReview(s.db, 'synthetic_order'))!;
    expect(view).toMatchObject({ canResume: false, code: ENGINE_SAVED_PAGE_HELD, qualityHoldDomain: 'illustration' });
    await expect(decideEngineInfrastructure(s.db, 'synthetic_order', {
      action: 'resume', expectedHoldSha256: view.holdSha256, idempotencyKey: 'no-page-redrive', reason: 'Synthetic QA',
    }, s.parent.id)).rejects.toThrow(ENGINE_SAVED_PAGE_HELD);
    const storage = vi.fn(() => s.storage);
    const read = (actor = s.parent.id, origin = syntheticQaOrigin) => readQaSavedPageHold(s.db, storage, 'synthetic_order', actor, origin);
    expect(await read('wrong_account')).toBeUndefined();
    expect(await read(s.parent.id, 'https://wrong.example.invalid')).toBeUndefined();
    expect(storage).not.toHaveBeenCalled();
    expect(await read()).toEqual(hold);
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'busy' });
    expect(s.execute).toHaveBeenCalledTimes(1);
  });

  // page-delivery-ladder/v1 (Codex F8, F12): the third drawing's review has the same cutoff, successor and reserve rules.
  const ladderDraft = { ...recovery, engineProfile: { ...recovery.engineProfile, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY,
    pageDeliveryPolicy: PAGE_DELIVERY_LADDER } } as EngineSpendPolicy;
  const ladder = { ...ladderDraft, maximumCalls: engineOrderSteps(ladderDraft).length } as EngineSpendPolicy;
  const reviewBody = (input: string) => ({ model: 'gpt-6.1-sol', service_tier: 'default', reasoning: { effort: 'medium' },
    instructions: 'Synthetic QA only', input, max_output_tokens: 1000,
    text: { format: { type: 'json_schema', name: 'synthetic', strict: true, schema: {
      type: 'object', properties: { supported: { type: 'boolean' } }, required: ['supported'], additionalProperties: false } } } });
  it('a cut-off review of the third drawing replays across invocations on its one exact-wire successor; the meter stays open', async () => {
    const s = await setup(ladder, true), step = 'page_2_2_qa', body = reviewBody('Same exact third-drawing pixels');
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'resp_synthetic_ladder_cutoff', status: 'incomplete', error: null,
        model: body.model, service_tier: 'default', incomplete_details: { reason: 'max_output_tokens' }, max_output_tokens: 1000,
        usage: { input_tokens: 500, output_tokens: 1000 } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'resp_synthetic_ladder_retry', status: 'completed', error: null,
        model: body.model, service_tier: 'default', output_text: JSON.stringify({ supported: true }), usage: { input_tokens: 500, output_tokens: 300 } })));
    const ports = { fetch, openAIKey: () => 'SYNTHETIC_TEST_ONLY', anthropicKey: () => { throw Error('forbidden'); } };
    const recipe = async (runtime: EngineRuntime) => {
      await runtime.call(s.plan('page_2_2'));
      const review = createNativeReviewCaller(runtime, ports);
      let answer;
      try { answer = await review(step, body, 'page'); }
      catch (error) {
        if ((error as { code?: string }).code !== AUDITION_PIXEL_OUTPUT_LIMIT) throw error;
        answer = await review(step + '2', body, 'page');
      }
      await runtime.save('synthetic_admitted_review', answer);
      await runtime.advance('materialize');
    };
    for (let n = 0; n < 4; n++) await s.invoke(recipe);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][1]?.body).toBe(fetch.mock.calls[0][1]?.body);
    const state = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
    expect(state.phase).toBe('materialize');
    expect(state.calls[step].wireSha256).toBe(state.calls[step + '2'].wireSha256);
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({
      logicalCalls: 3, pendingCalls: 0, unknownCalls: 0, failedCalls: 1, blocked: false });
  });
  it('a reserve refusal of the third drawing\'s review is the named recheck outcome, with no dispatch', async () => {
    const step = 'page_2_2_qa', slots = engineOrderSteps(ladder);
    const largest = slots.reduce((a, b) => a.maximumMicroUsd > b.maximumMicroUsd ? a : b);
    const reviewReserve = slots.find(slot => slot.id === step)!.maximumMicroUsd;
    const s = await setup({ ...ladder, maximumMicroUsd: largest.maximumMicroUsd }, true);
    s.execute.mockResolvedValueOnce({ kind: 'completed', result: { output: { synthetic: true }, raw: { synthetic: true },
      estimatedMicroUsd: largest.maximumMicroUsd - reviewReserve + 1 } });
    const fetch = vi.fn<typeof globalThis.fetch>();
    const ports = { fetch, openAIKey: () => 'SYNTHETIC_TEST_ONLY', anthropicKey: () => { throw Error('forbidden'); } };
    const codes: string[] = [];
    const recipe = async (runtime: EngineRuntime) => {
      await runtime.call(s.plan(largest.id));
      try { await createNativeReviewCaller(runtime, ports)(step, reviewBody('Third drawing'), 'page'); }
      catch (error) { codes.push((error as { code?: string }).code ?? String(error)); }
    };
    // One fresh call per invocation: the drawing, then (replayed) the review's reserve refusal.
    for (let n = 0; n < 3; n++) await s.invoke(recipe);
    expect(codes.filter(code => code !== 'audition_cancelled')).toEqual([AUDITION_PAGE_RECHECK_BUDGET_EXHAUSTED,
      AUDITION_PAGE_RECHECK_BUDGET_EXHAUSTED]);
    expect(fetch).not.toHaveBeenCalled();
    expect((await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).logicalCalls).toBe(1);
  });
  it.each([['the policy', true], ['saved-page recovery alone', false]] as const)(
    'the protected operator view reads the ladder floor\'s three-drawing hold under %s: %s', async (_label, readable) => {
      const hold = { version: SAVED_PAGE_RECOVERY, pageNumber: 2, attempts: 3, reason: 'identity',
        candidateSha: 'b'.repeat(64), rechecked: false, reviewEndedAtOutputLimit: false, requirements: ['cast:child'] };
      const s = await setup(readable ? ladder : recovery, true);
      await s.invoke(async r => { await r.call(s.plan()); await r.save(SAVED_PAGE_HOLD_OUTPUT, hold); engineSiteFail(ENGINE_SAVED_PAGE_HELD); });
      const read = readQaSavedPageHold(s.db, () => s.storage, 'synthetic_order', s.parent.id, syntheticQaOrigin);
      if (readable) expect(await read).toEqual(hold);
      else await expect(read).rejects.toThrow();
    });
});

describe('hosted QA Responses wait', () => {
  function responseCompleted() {
    return Response.json({ id: responseId, status: 'completed', model: 'gpt-6.1-sol', service_tier: 'default',
      usage: { input_tokens: 100, output_tokens: 100 }, output_text: '{"answer":"synthetic"}' });
  }
  const poolerFailure = () => Object.assign(Error('synthetic pooler failure'), { code: 'P2028' });

  it.each(['lease transfer', 'operator hold'])('fences a %s between claim commit and transport', async change => {
    const s = await setupResponseWait(), orderId = 'synthetic_order', transact = s.db.$transaction;
    const run = () => s.invoke(async r => { await r.call(s.plan()); });
    let changed = false;
    s.db.$transaction = (async (...args: unknown[]) => {
      const result = await Reflect.apply(transact, s.db, args);
      if (!changed && await s.db.atomicOperationReceipt.findFirst({ where: { orderId, kind: 'engine_site_call_claim_v1' } })) {
        changed = true;
        await transact.call(s.db, async tx => {
          await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${orderId} FOR UPDATE`;
          if (change === 'lease transfer')
            await tx.generationJob.update({ where: { orderId }, data: { lockedBy: 'synthetic_successor', leaseExpiresAt: new Date(Date.now() + 60_000) } });
          else await tx.order.update({ where: { id: orderId }, data: { manualReviewRequired: true } });
        });
      }
      return result;
    }) as typeof transact;
    try {
      expect(await run()).toMatchObject({ kind: 'held', code: change === 'lease transfer' ? 'engine_worker_lease_lost' : 'engine_worker_order_ineligible',
        terminalWritten: false, operatorParked: false });
    } finally { s.db.$transaction = transact; }
    expect(changed).toBe(true);
    expect(s.openAIKey).not.toHaveBeenCalled();
    expect(s.fetch).not.toHaveBeenCalled();
    expect(await s.meter()).toMatchObject({ logicalCalls: 1, pendingCalls: 1, accountedMicroUsd: s.plan().call.maximumMicroUsd });
  });

  it('rechecks the committed claim once after a transient final lease read', async () => {
    const s = await setupResponseWait(), transact = s.db.$transaction;
    s.fetch.mockImplementationOnce(async () => responseCompleted());
    let afterClaim = false, fault = false;
    s.db.$transaction = (async (...args: unknown[]) => {
      if (afterClaim && !fault) { fault = true; throw poolerFailure(); }
      const result = await Reflect.apply(transact, s.db, args);
      afterClaim ||= !!await s.db.atomicOperationReceipt.findFirst({ where: { kind: 'engine_site_call_claim_v1' } });
      return result;
    }) as typeof transact;
    try {
      expect(await s.invoke(async r => { await r.call(s.plan()); })).toMatchObject({ kind: 'progress' });
    } finally { s.db.$transaction = transact; }
    expect(fault).toBe(true);
    expect(s.fetch.mock.calls.map(([, options]) => options?.method)).toEqual(['POST']);
    expect(await s.meter()).toMatchObject({ logicalCalls: 1, pendingCalls: 0, knownEstimateMicroUsd: 1200 });
  });

  it.each([
    ['pending', 'fence'], ['result', 'fence'], ['pending', 'acknowledgement'], ['result', 'acknowledgement'],
  ] as const)('redelivers from a durable %s after losing its %s', async (receipt, failure) => {
    const s = await setupResponseWait(), start = Date.now(), transact = s.db.$transaction;
    const pending = receipt === 'pending';
    s.fetch.mockImplementationOnce(async () => pending ? s.pending() : responseCompleted());
    if (pending) s.fetch.mockImplementationOnce(async () => responseCompleted());
    const run = (time: number) => s.invoke(async r => { await r.save('checked', (await r.call(s.plan())).output); }, { now: () => time });
    let recorded = false, faults = 0;
    const kind = pending ? 'engine_site_call_pending_v1' : 'engine_site_call_result_v1';
    s.db.$transaction = (async (...args: unknown[]) => {
      if (recorded && failure === 'fence' && faults++ === 0) throw poolerFailure();
      const result = await Reflect.apply(transact, s.db, args);
      recorded ||= !!await s.db.atomicOperationReceipt.findFirst({ where: { kind } });
      if (recorded && failure === 'acknowledgement' && faults++ < 3) throw poolerFailure();
      return result;
    }) as typeof transact;
    try {
      expect(await run(start)).toMatchObject({ kind: 'held', terminalWritten: false, operatorParked: false });
    } finally { s.db.$transaction = transact; }
    expect(faults).toBeGreaterThan(0);
    expect(await run(start + 60_000)).toMatchObject({ kind: 'progress' });
    expect(s.fetch.mock.calls.map(([url, options]) => [String(url), options?.method])).toEqual([
      [responsesUrl, 'POST'], ...(pending ? [[responsesUrl + '/' + responseId, 'GET']] : []),
    ]);
    expect(await s.meter()).toMatchObject({ logicalCalls: 1, pendingCalls: 0, knownEstimateMicroUsd: 1200 });
  });

  it('restores an accepted response ID after worker cancellation and polls it without a new POST', async () => {
    const s = await setupResponseWait(), interrupted = new AbortController();
    const start = Date.now(), plan = s.plan(), step = plan.call.step;
    s.fetch.mockImplementationOnce(async () => { interrupted.abort(); return s.pending(); })
      .mockResolvedValueOnce(Response.json({ id: responseId, status: 'completed', model: 'gpt-6.1-sol', service_tier: 'default',
        usage: { input_tokens: 100, output_tokens: 100 }, output_text: '{"answer":"synthetic"}' }));
    const invoke = (signal?: AbortSignal) => s.invoke(async r => { await r.save('checked', (await r.call(s.plan())).output); },
      { signal, now: () => start });
    expect(await invoke(interrupted.signal)).toMatchObject({ kind: 'held', code: 'engine_worker_cancelled', operatorParked: false });
    const before = (await s.checkpoint()).calls[step];
    expect(before.pendingId).toBeUndefined();
    expect(await s.meter()).toMatchObject({ logicalCalls: 1, pendingCalls: 1, knownEstimateMicroUsd: 0, accountedMicroUsd: plan.call.maximumMicroUsd });
    const receipts = await s.db.atomicOperationReceipt.findMany({ where: { orderId: 'synthetic_order', kind: 'engine_site_call_pending_v1' } });
    expect(receipts).toHaveLength(1);
    expect(receipts[0].result).toMatchObject({ value: { providerId: responseId, step, wireSha256: plan.call.wireSha256, deadlineAt: before.deadlineAt } });
    await expect(recordEngineCallPending(s.db, (await s.checkpoint()).authority,
      step, plan.call.wireSha256, 'resp_different', before.deadlineAt)).rejects.toThrow('payloadHash mismatch');
    expect(await invoke()).toMatchObject({ kind: 'progress' });
    expect(s.fetch.mock.calls.map(([url, options]) => [String(url), options?.method])).toEqual([
      [responsesUrl, 'POST'], [responsesUrl + '/' + responseId, 'GET'],
    ]);
    expect((await s.checkpoint()).calls[step]).toMatchObject({ pendingId: responseId, deadlineAt: before.deadlineAt, settled: true });
    expect(await s.meter()).toMatchObject({ logicalCalls: 1, pendingCalls: 0, knownEstimateMicroUsd: 1200 });
  });

  it('collects one reserved background response after the old deadline across fresh worker invocations', async () => {
    const s = await setupResponseWait(), start = Date.now();
    let time = start;
    s.fetch.mockImplementationOnce(async () => s.pending())
      .mockImplementationOnce(async () => s.pending())
      .mockImplementationOnce(async () => s.pending('in_progress'))
      .mockImplementationOnce(async () => Response.json({
        id: responseId, status: 'completed', model: 'gpt-6.1-sol', service_tier: 'default',
        usage: { input_tokens: 100, output_tokens: 100 }, output_text: '{"answer":"synthetic"}',
      }));
    const plan = s.plan(), slot = plan.call.step;
    const run = () => s.invoke(async r => { await r.save('checked', (await r.call(s.plan())).output); }, { now: () => time });
    expect(plan.completionDeadlineMs! + 45_000).toBeLessThan(5 * 60_000);
    expect(await run()).toMatchObject({ kind: 'pending' });
    expect((await s.checkpoint()).calls[slot]).toMatchObject({
      deadlineAt: start + 3_600_000, pendingId: responseId, wireSha256: plan.call.wireSha256, polls: 1,
    });
    time += 5 * 60_000;
    expect(await run()).toMatchObject({ kind: 'pending' });
    time += 15 * 60_000;
    expect(await run()).toMatchObject({ kind: 'pending' });
    expect((await s.checkpoint()).calls[slot]).toMatchObject({
      deadlineAt: start + 3_600_000, pendingId: responseId, wireSha256: plan.call.wireSha256, polls: 3,
    });
    expect(await s.meter()).toMatchObject({ logicalCalls: 1, pendingCalls: 1, accountedMicroUsd: plan.call.maximumMicroUsd });
    time += 5 * 60_000;
    expect(await run()).toMatchObject({ kind: 'progress' });
    expect(await run()).toMatchObject({ kind: 'progress' });
    expect(s.fetch.mock.calls.map(([url, options]) => [String(url), options?.method])).toEqual([
      [responsesUrl, 'POST'], ...Array.from({ length: 3 }, () => [responsesUrl + '/' + responseId, 'GET']),
    ]);
    expect(JSON.parse(String(s.fetch.mock.calls[0][1]?.body))).toMatchObject({ background: true, store: false });
    expect(JSON.parse(String(s.fetch.mock.calls[0][1]?.body))).not.toHaveProperty('hostedResponsesWaitPolicy');
    expect(await s.meter()).toMatchObject({ logicalCalls: 1, pendingCalls: 0, knownEstimateMicroUsd: 1200 });
  });

  it.each([true, false])('parks a changed accepted response ID (prepared marker: %s)', async prepared => {
    const s = await setupResponseWait(), plan = s.plan();
    const run = () => s.invoke(async r => { await r.call(plan); });
    s.fetch.mockImplementationOnce(async () => s.pending());
    expect(await run()).toMatchObject({ kind: 'pending' });
    const checkpoint = await s.checkpoint();
    checkpoint.calls[plan.call.step].pendingId = 'resp_synthetic_other';
    if (!prepared) delete checkpoint.calls[plan.call.step].preparedBeforeClaim;
    await s.db.generationJob.update({ where: { orderId: 'synthetic_order' }, data: { pipelineCache: { engineSite: checkpoint } } });
    expect(await run()).toMatchObject({ kind: 'held', code: 'engine_worker_pending_id_changed', operatorParked: true });
    expect(s.fetch.mock.calls.map(([, options]) => options?.method)).toEqual(['POST']);
    expect(s.openAIKey).toHaveBeenCalledTimes(1);
    expect(await s.meter()).toMatchObject({ logicalCalls: 1, pendingCalls: 1, blocked: true, accountedMicroUsd: plan.call.maximumMicroUsd });
  });

  it.each([true, false])('reads a historical cache-only handle only with the matching claim (claim: %s)', async claimed => {
    const s = await setupResponseWait(), interrupted = new AbortController(), plan = s.plan();
    const prepare = { ...plan, async execute(_id: string | undefined, _signal: AbortSignal, guard: () => Promise<void>) {
      interrupted.abort();
      await guard();
      throw Error('synthetic dispatch should be fenced');
    } };
    expect(await s.invoke(async r => { await r.call(prepare); }, { signal: interrupted.signal }))
      .toMatchObject({ kind: 'held', code: 'engine_worker_cancelled' });
    const state = await s.checkpoint(), call = state.calls[plan.call.step];
    if (claimed) await reserveEngineCall(s.db, { authority: state.authority, call: plan.call });
    call.pendingId = responseId;
    delete call.preparedBeforeClaim;
    await s.db.generationJob.update({ where: { orderId: 'synthetic_order' }, data: { pipelineCache: { engineSite: state } } });
    if (claimed) s.fetch.mockImplementationOnce(async () => responseCompleted());
    expect(await s.invoke(async r => { await r.call(plan); })).toMatchObject(claimed
      ? { kind: 'progress' } : { kind: 'held', code: 'engine_result_without_claim' });
    expect(s.fetch.mock.calls.map(([url, options]) => [String(url), options?.method]))
      .toEqual(claimed ? [[responsesUrl + '/' + responseId, 'GET']] : []);
    expect(s.openAIKey).toHaveBeenCalledTimes(claimed ? 1 : 0);
    expect(await s.meter()).toMatchObject({ logicalCalls: claimed ? 1 : 0, pendingCalls: 0 });
  });

  it('stops exactly at the original one-hour boundary and leaves the full paid reserve counted', async () => {
    const s = await setupResponseWait(), start = Date.now();
    let time = start;
    s.fetch.mockImplementation(async () => s.pending());
    const plan = s.plan();
    const run = () => s.invoke(async r => { await r.call(s.plan()); }, { now: () => time });
    expect(await run()).toMatchObject({ kind: 'pending' });
    time += 3_599_000;
    expect(await run()).toMatchObject({ kind: 'pending' });
    const state = await s.checkpoint();
    state.calls[plan.call.step].deadlineAt += 90_000;
    await s.db.generationJob.update({ where: { orderId: 'synthetic_order' }, data: { pipelineCache: { engineSite: state } } });
    time += 1000;
    expect(await run()).toMatchObject({ kind: 'held', code: 'engine_worker_pending_deadline' });
    expect(await run()).toMatchObject({ kind: 'busy' });
    expect(s.fetch.mock.calls.map(([, options]) => options?.method)).toEqual(['POST', 'GET']);
    expect(s.openAIKey).toHaveBeenCalledTimes(2);
    expect(await s.meter()).toMatchObject({ logicalCalls: 1, pendingCalls: 1, blocked: true,
      accountedMicroUsd: plan.call.maximumMicroUsd, knownEstimateMicroUsd: 0 });
    const checkpoint = await s.checkpoint();
    expect(checkpoint.phase).toBe('operator');
    expect(checkpoint.calls[plan.call.step]).toMatchObject({ deadlineAt: start + 3_600_000, pendingId: responseId, settled: false });
  });

  it('retains the earlier Responses timer for a v9 authority without the opt-in', async () => {
    const { hostedResponsesWaitPolicy: _wait, ...engineProfile } = hostedPolicy.engineProfile!;
    const s = await setupResponseWait({ ...hostedPolicy, engineProfile }), start = Date.now();
    let time = start;
    s.fetch.mockImplementation(async () => s.pending());
    const plan = s.plan();
    const run = () => s.invoke(async r => { await r.call(s.plan()); }, { now: () => time });
    expect(await run()).toMatchObject({ kind: 'pending' });
    const deadlineAt = start + plan.completionDeadlineMs! + 45_000;
    expect((await s.checkpoint()).calls[plan.call.step].deadlineAt).toBe(deadlineAt);
    expect(plan.wire).not.toHaveProperty('hostedResponsesWaitPolicy');
    time = deadlineAt;
    expect(await run()).toMatchObject({ kind: 'held', code: 'engine_worker_pending_deadline' });
    expect(s.fetch).toHaveBeenCalledTimes(1);
  });

  it('leaves the deadline for another provider on the selected QA profile', async () => {
    const s = await setup(hostedPolicy), start = Date.now();
    const wire = { endpoint: 'https://api.anthropic.com/v1/messages/batches', version: 'engine-site-anthropic-batch/v1' };
    const base = s.plan('story_author');
    const plan: PreparedEngineCall = { ...base, wire, call: { ...base.call, wireSha256: canonicalHash(wire) },
      completionDeadlineMs: 600_000, async execute(_pending, _signal, guard) {
        await guard(); return { kind: 'pending', id: 'msgbatch_synthetic', raw: { id: 'msgbatch_synthetic' } };
      } };
    expect(await s.invoke(async r => { await r.call(plan); }, { now: () => start })).toMatchObject({ kind: 'pending' });
    const state = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
    expect(state.calls.story_author.deadlineAt).toBe(start + 645_000);
  });
});

describe('same GenerationJob + actual meter/SQL fences, synthetic providers only', () => {
  it('resumes the exact stored request after cancellation before the transport gate', async () => {
    const s = await setup(), interrupted = new AbortController(), original = s.plan();
    const dispatch = vi.fn<PreparedEngineCall['execute']>(async (pending, signal, gate) => {
      await gate();
      return s.execute(pending, signal, gate);
    });
    const flaky: PreparedEngineCall = { ...original, async execute(pending, signal, gate) {
      interrupted.abort();
      return dispatch(pending, signal, gate);
    } };
    const state = async () => parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
    const meter = () => inspectEngineOrderMeter(s.db, s.checkpoint.authority);
    expect(await s.invoke(async r => { await r.call(flaky); }, { signal: interrupted.signal }))
      .toMatchObject({ kind: 'held', code: 'engine_worker_cancelled', operatorParked: false });
    const prepared = (await state()).calls[original.call.step];
    expect(prepared).toMatchObject({ preparedBeforeClaim: true, settled: false, wireSha256: original.call.wireSha256 });
    expect(await meter()).toMatchObject({ logicalCalls: 0, pendingCalls: 0, accountedMicroUsd: 0 });
    expect(s.execute).not.toHaveBeenCalled();
    expect(await s.invoke(async r => { await r.call(original); })).toMatchObject({ kind: 'progress' });
    expect(await s.invoke(async r => { await r.call(original); })).toMatchObject({ kind: 'progress' });
    expect((await state()).calls[original.call.step]).toMatchObject({ requestAssetId: prepared.requestAssetId, settled: true });
    expect(s.execute).toHaveBeenCalledTimes(1);
    expect(await meter()).toMatchObject({ logicalCalls: 1, pendingCalls: 0, knownEstimateMicroUsd: 20 });
  });

  it.each([1, 2, 4])('a transient heartbeat failure never aborts the invocation (%i pooler failures; heartbeat-transient-tolerance/v1)', async failures => {
    const s = await setup(), original = s.plan();
    let heartbeat: (() => void) | undefined;
    const setTimer = globalThis.setInterval;
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((callback: () => void, delay: number) => {
      if (delay === 20_000) heartbeat = callback;
      return setTimer(callback, delay);
    }) as typeof setInterval);
    const prepared: PreparedEngineCall = { ...original, async execute(pending, signal, guard) {
      const transact = s.db.$transaction;
      let remaining = failures;
      let beats: ReturnType<typeof setInterval> | undefined;
      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(Error('heartbeat control did not complete')), 2500);
          const done = () => { clearTimeout(timeout); resolve(); };
          signal.addEventListener('abort', () => reject(Error('a transient heartbeat failure aborted the invocation')), { once: true });
          s.db.$transaction = ((...args: unknown[]) => {
            if (remaining-- > 0) return Promise.reject(Object.assign(Error('synthetic pooler failure'), { code: 'P2028' }));
            return Promise.resolve(Reflect.apply(transact, s.db, args)).then(result => { done(); return result; });
          }) as typeof transact;
          // Each beat retries once inside; a swallowed transient failure is retried by the next beat.
          beats = setTimer(() => heartbeat!(), 10);
        });
      } finally { clearInterval(beats); s.db.$transaction = transact; }
      expect(signal.aborted).toBe(false);
      return original.execute(pending, signal, guard);
    } };
    const result = await s.invoke(async r => { await r.call(prepared); });
    expect(result).toMatchObject({ kind: 'progress' });
    expect(s.execute).toHaveBeenCalledTimes(1);
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({ logicalCalls: 1, knownEstimateMicroUsd: 20 });
  });

  it('a non-transient heartbeat failure still aborts before dispatch (no claim, no call)', async () => {
    const s = await setup(), original = s.plan();
    let heartbeat: (() => void) | undefined;
    const setTimer = globalThis.setInterval;
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((callback: () => void, delay: number) => {
      if (delay === 20_000) heartbeat = callback;
      return setTimer(callback, delay);
    }) as typeof setInterval);
    const prepared: PreparedEngineCall = { ...original, async execute(pending, signal, guard) {
      const transact = s.db.$transaction;
      try {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(Error('heartbeat control did not complete')), 2500);
          signal.addEventListener('abort', () => { clearTimeout(timeout); resolve(); }, { once: true });
          s.db.$transaction = (() => Promise.reject(Object.assign(Error('synthetic definitive failure'), { code: 'P2002' }))) as unknown as typeof transact;
          heartbeat!();
        });
      } finally { s.db.$transaction = transact; }
      return original.execute(pending, signal, guard);
    } };
    expect(await s.invoke(async r => { await r.call(prepared); })).toMatchObject({ kind: 'held', code: 'engine_worker_cancelled', operatorParked: false });
    expect(s.execute).not.toHaveBeenCalled();
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({ logicalCalls: 0 });
  });

  it('never submits an older orphaned claim with a missing job checkpoint call', async () => {
    const s = await setup(), plan = s.plan();
    await reserveEngineCall(s.db, { authority: s.checkpoint.authority, call: plan.call });
    expect(await s.invoke(async r => { await r.call(plan); }))
      .toMatchObject({ kind: 'held', code: 'engine_worker_dispatch_outcome_unknown', operatorParked: true });
    expect(s.execute).not.toHaveBeenCalled();
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority))
      .toMatchObject({ logicalCalls: 1, pendingCalls: 1, accountedMicroUsd: plan.call.maximumMicroUsd, blocked: true });
  });

  it('detects a changed wire during transport preparation before charging the meter', async () => {
    const s = await setup(), plan = s.plan();
    const altered: PreparedEngineCall = { ...plan, async execute(pending, signal, gate) {
      altered.wire = { ...altered.wire as object, changedAfterPreparation: true };
      await gate();
      return s.execute(pending, signal, gate);
    } };
    expect(await s.invoke(async r => { await r.call(altered); }))
      .toMatchObject({ kind: 'held', code: 'engine_worker_wire_changed', terminalWritten: true });
    expect(s.execute).not.toHaveBeenCalled();
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({ logicalCalls: 0 });
  });

  it('refuses an invalid QA database binding before reading the database', async () => {
    const qa = { ...syntheticEngineQaEnv(), DATABASE_URL: 'postgresql://synthetic@other.example.invalid/postgres' };
    for (const [key, value] of Object.entries(qa)) vi.stubEnv(key, value);
    expect(() => configuredEngineSpendPolicy(qa)).toThrow('engine_qa_order_scope_required');
    const db = { $queryRaw: vi.fn() } as unknown as Parameters<typeof loadEngineOrderSnapshot>[0];
    await expect(loadEngineOrderSnapshot(db, 'synthetic_order')).rejects.toThrow('engine_qa_order_scope_required');
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
  it('starts and replays only the bound fictional QA order on the existing durable worker', async () => {
    const s = await engineTestDb();
    stores.push(s);
    for (const [key, value] of Object.entries(syntheticEngineQaEnv())) vi.stubEnv(key, value);
    await expect(startEnginePersonalJob(s.db, 'synthetic_order', policy)).rejects.toThrow('engine_qa_order_scope_required');
    const qa = prepareEngineOrder({ ...syntheticEngineOrderInput('dad_v2'), fictionalQa: true }, s.parent, resolveEngineWizardOptions());
    await s.pg.query('UPDATE "WizardSession" SET "sessionId"=$1,data=$2 WHERE id=$3',
      [qa.sessionId, JSON.stringify({ ...qa.snapshot, inputSha256: qa.inputSha256 }), 'synthetic_session']);
    await s.pg.query('UPDATE "Order" SET data=data || $1::jsonb WHERE id=$2',
      [JSON.stringify({ storySourceHash: qa.inputSha256, selectedVoice: 'dad_v2' }), 'synthetic_order']);
    expect(await startEnginePersonalJob(s.db, 'synthetic_order', policy)).toMatchObject({ started: true, created: true });
    expect(await startEnginePersonalJob(s.db, 'synthetic_order', policy)).toMatchObject({ started: true, created: false });
    vi.unstubAllEnvs();
    await expect(loadEngineOrderSnapshot(s.db, 'synthetic_order')).rejects.toThrow('engine_qa_order_scope_required');
    expect((await s.pg.query('SELECT id FROM "GenerationJob"')).rows).toHaveLength(1);
  });
  it('starts once and preserves the job/authority on payment replay without resetting progress or claims', async () => {
    const s = await setup();
    expect(await startEnginePersonalJob(s.db, 'synthetic_order', policy)).toMatchObject({ started: true, created: false });
    await expect(startEnginePersonalJob(s.db, 'synthetic_order', { ...policy, maximumMicroUsd: 11_000_000 })).rejects.toThrow();
    expect((await s.pg.query('SELECT * FROM "GenerationJob"')).rows).toHaveLength(1);
    const loaded = await loadEngineOrderSnapshot(s.db, 'synthetic_order'); expect(loaded.inputSha256).toBe(s.prepared.inputSha256);
  });
  it('runs one new operation per chunk and replays saved raw bytes without another provider call', async () => {
    const s = await setup();
    const recipe = async (r: any) => { await r.call(s.plan()); await r.call(s.plan('page_1_0')); await r.save('finished', { ok: true }); await r.advance('materialize'); };
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'progress' }); expect(s.execute).toHaveBeenCalledTimes(1);
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'progress', phase: 'materialize' }); expect(s.execute).toHaveBeenCalledTimes(2);
    const state = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
    const resultAsset = await loadEnginePrivateAsset(s.db, state.calls.page_0_0.resultAssetId!);
    expect(JSON.parse((await readEnginePrivateBytes(s.storage, resultAsset)).toString()).result.raw).toEqual({ synthetic: true });
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({ logicalCalls: 2, knownEstimateMicroUsd: 40, blocked: false });
  });
  it('defers780/380/860 second calls before claim and executes under the same authority in the long host', async () => {
    const s = await setup();
    for (const requiredMs of [780_000, 380_000, 860_000]) {
      expect(requiredMs + 45_000).toBeGreaterThan(ENGINE_CHUNK_BUDGET_MS);
      expect(requiredMs + 45_000).toBeLessThan(ENGINE_LONG_BUDGET_MS);
    }
    const recipe = async (r: any) => { await r.call(s.plan('page_0_0', 860_000)); };
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'long_step_required' }); expect(s.execute).not.toHaveBeenCalled();
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({ logicalCalls: 0 });
    expect(await s.invoke(recipe, { executor: 'long' })).toMatchObject({ kind: 'progress' }); expect(s.execute).toHaveBeenCalledTimes(1);
  });
  it('persists a background id and polls the same claim instead of dispatching another POST', async () => {
    const s = await setup(); const calls: (string | undefined)[] = [];
    const plan = s.plan(); plan.execute = vi.fn<PreparedEngineCall['execute']>(async (pending, _signal, guard) => {
      await guard(); calls.push(pending); return pending
      ? { kind: 'completed' as const, result: { raw: { id: pending }, output: 'finished', estimatedMicroUsd: 30 } }
      : { kind: 'pending' as const, id: 'resp_synthetic', raw: { id: 'resp_synthetic', status: 'in_progress' } }; });
    expect(await s.invoke(async r => { await r.call(plan); })).toMatchObject({ kind: 'pending' });
    expect(await s.invoke(async r => { expect((await r.call(plan)).output).toBe('finished'); })).toMatchObject({ kind: 'progress' });
    expect(calls).toEqual([undefined, 'resp_synthetic']);
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({ logicalCalls: 1, knownEstimateMicroUsd: 30, blocked: false });
  });

  it.each(['legacy', 'typed'] as const)(
    'parks an exhausted storyboard on its first quality hold, with no redrive, and shows only its bound %s QA review',
    async format => {
      const s = await setup(hostedPolicy, true);
      const isTyped = format === 'typed';
      const reviewIssues = [
        { impact: 'evidence', basis: 'unsupported', ref: 'p4:object', note: 'The stated position lacks support.', whyNotMaterial: '', citation: '' },
        { impact: 'detail', basis: 'setting', ref: 'p4:light', note: 'The daylight comes from the left.', whyNotMaterial: 'The event is unchanged.', citation: 'p4:s2' },
      ];
      const emptyIssues = isTyped ? { issues: [] } : {};
      const checks = STORYBOARD_FRAME_CHECKS.map(category => ({ category, verdict: 'supported', observation: 'Supported', ...emptyIssues }));
      const output = {
        sourceDigest: 'a'.repeat(64), storyboardDigest: 'b'.repeat(64),
        bookChecks: STORYBOARD_BOOK_CHECKS.map(category => ({ category, verdict: 'supported', observation: 'Supported', ...emptyIssues })),
        frames: Array.from({ length: 9 }, (_, pageNumber) => ({ pageNumber,
          checks: pageNumber !== 4 ? checks : checks.map(c => c.category === 'physical_state'
            ? { ...c, verdict: 'uncertain', observation: 'The chosen moment does not establish the object’s position.',
              ...(isTyped ? { issues: reviewIssues } : {}) } : c),
        })),
      };
      s.execute.mockResolvedValueOnce({ kind: 'completed', result: { output, raw: { synthetic: true }, estimatedMicroUsd: 20 } });
      const run = async (r: EngineRuntime) => {
        await r.call(s.plan('initial_storyboard_review'));
        engineSiteFail(ENGINE_STORYBOARD_HELD);
      };
      expect(await s.invoke(run)).toMatchObject({ kind: 'held', code: ENGINE_STORYBOARD_HELD, terminalWritten: false, operatorParked: true });
      const job = await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } });
      const checkpoint = parseEngineCheckpoint(job!.pipelineCache);
      expect(checkpoint.phase).toBe('operator');
      expect(checkpoint.recovery).toBeUndefined();
      const view = (await readEngineInfrastructureReview(s.db, 'synthetic_order'))!;
      expect(view).toMatchObject({ canResume: false, code: ENGINE_STORYBOARD_HELD, resumeBlockedReason: ENGINE_STORYBOARD_HELD });
      await expect(decideEngineInfrastructure(s.db, 'synthetic_order', {
        action: 'resume', expectedHoldSha256: view.holdSha256, idempotencyKey: 'no-storyboard-replay', reason: 'Synthetic QA',
      }, s.parent.id)).rejects.toThrow(ENGINE_STORYBOARD_HELD);

      const storage = vi.fn(() => s.storage);
      const read = (actor = s.parent.id, origin = syntheticQaOrigin) =>
        readQaStoryboardReviews(s.db, storage, 'synthetic_order', actor, origin);
      expect(await read('different_operator')).toBeUndefined();
      expect(await read(s.parent.id, 'https://other.example.invalid')).toBeUndefined();
      expect(storage).not.toHaveBeenCalled();
      expect(await read()).toEqual([{ step: 'initial_storyboard_review', findings: [{
        scope: 'page', pageNumber: 4, category: 'physical_state', verdict: 'uncertain',
        observation: 'The chosen moment does not establish the object’s position.',
        ...(isTyped ? { issues: reviewIssues } : {}),
      }] }]);

      storage.mockReturnValueOnce({ ...s.storage, read: async () => Buffer.from('{}') });
      expect(await read()).toEqual([{ step: 'initial_storyboard_review', findings: null }]);
      expect(await s.invoke(run)).toMatchObject({ kind: 'busy' });
      expect(s.execute).toHaveBeenCalledTimes(1);
      expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({
        logicalCalls: 1, knownEstimateMicroUsd: 20, pendingCalls: 0,
      });
    },
  );

  it.each([[ENGINE_STORY_READING_HELD, 'historical'], [ENGINE_STORY_READING_INVALID, 'impact']] as const)(
    'parks a %s text hold at the operator on its first occurrence, with its %s readings and no replay',
    async (held, shape) => {
      const s = await setup(hostedPolicy, true);
      const references = { original: [{ startId: 'o-p5-u2', endId: 'o-p5-u2', anchor: 'synthetic anchor' }],
        revised: [{ startId: 'r-p5-u1', endId: 'r-p5-u2', anchor: 'synthetic anchor' }] };
      const impact = (value: string) => shape === 'impact' ? { finishedStoryImpact: value } : {};
      const final = { packetDigest: 'a'.repeat(64), summary: 'Synthetic final-only reading with no findings.', findings: [] };
      const comparison = { packetDigest: 'b'.repeat(64), summary: 'Synthetic comparison reading for routing only.', findings: [
        { severity: 'meaningful', kind: 'new_regression', criterion: 'Preserve reciprocal companionship.',
          explanation: 'The companion still helps in the revised passage.', ...references, ...impact('requirement_still_met') },
        { severity: 'meaningful', kind: 'new_regression', criterion: 'Keep the companion’s substantial role.',
          explanation: 'The revision removes the companion from the rescue.', ...references, ...impact('breaks_requirement') },
        { severity: 'polish', kind: 'improvement', criterion: 'Clearer staging for the listener.',
          explanation: 'The reunion is easier to follow.', ...references, ...impact('not_applicable') },
      ] };
      s.execute.mockResolvedValueOnce({ kind: 'completed', result: { output: final, raw: { synthetic: true }, estimatedMicroUsd: 15 } })
        .mockResolvedValueOnce({ kind: 'completed', result: { output: comparison, raw: { synthetic: true }, estimatedMicroUsd: 25 } });
      const run = async (r: EngineRuntime) => {
        await r.call(s.plan('story_final_review'));
        await r.call(s.plan('story_comparison'));
        engineSiteFail(held);
      };
      // The hosted worker yields between paid calls; the saved readings then decide on the invocation that has both.
      let result = await s.invoke(run);
      for (let hop = 0; result.kind === 'progress' && hop < 3; hop++) result = await s.invoke(run);
      expect(result).toMatchObject({ kind: 'held', code: held, terminalWritten: false, operatorParked: true });
      const checkpoint = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
      expect(checkpoint.phase).toBe('operator');
      expect(checkpoint.recovery).toBeUndefined();
      expect(await s.db.order.findUnique({ where: { id: 'synthetic_order' } })).toMatchObject({
        status: 'needs_human_qa', deliveryHoldReason: 'engine_site_hold:infrastructure', lastError: held });
      expect((await s.db.exceptionCase.findFirst({ where: { orderId: 'synthetic_order' } }))?.resolution)
        .toMatchObject({ operatorRequired: true, domain: 'story', code: held });
      const view = (await readEngineInfrastructureReview(s.db, 'synthetic_order'))!;
      expect(view).toMatchObject({ canResume: false, code: held, resumeBlockedReason: held });
      await expect(decideEngineInfrastructure(s.db, 'synthetic_order', {
        action: 'resume', expectedHoldSha256: view.holdSha256, idempotencyKey: 'no-story-replay', reason: 'Synthetic QA',
      }, s.parent.id)).rejects.toThrow(held);

      const storage = vi.fn(() => s.storage);
      const read = (actor = s.parent.id, origin = syntheticQaOrigin) =>
        readQaStoryReadings(s.db, storage, 'synthetic_order', actor, origin);
      expect(await read('different_operator')).toBeUndefined();
      expect(await read(s.parent.id, 'https://other.example.invalid')).toBeUndefined();
      expect(await readQaStoryboardReviews(s.db, storage, 'synthetic_order', s.parent.id, syntheticQaOrigin)).toBeUndefined();
      expect(storage).not.toHaveBeenCalled();
      // These synthetic receipts are not the engine's story wires, so the engine's own replay admits nothing: no reading,
      // no decision. The engine-path projection (admitted, refused, corrected) is covered in qa-story-readings.spec.ts.
      expect(await read()).toEqual([
        { step: 'story_final_review', status: 'unavailable' },
        { step: 'story_comparison', status: 'unavailable' },
      ]);
      expect(JSON.stringify(await read())).not.toContain(comparison.summary);

      expect(await s.invoke(run)).toMatchObject({ kind: 'busy' });
      expect(s.execute).toHaveBeenCalledTimes(2);
      expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({
        logicalCalls: 2, knownEstimateMicroUsd: 40, pendingCalls: 0,
      });
    },
  );

  it.each(['transport', 'cost'] as const)('UNKNOWN %s goes directly to the operator without a paid retry', async kind => {
    const s = await setup();
    if (kind === 'transport') s.execute.mockRejectedValueOnce(Error('synthetic_timeout'));
    else s.execute.mockResolvedValueOnce({ kind: 'completed', result: { output: null, raw: {}, estimatedMicroUsd: null, usable: false } });
    const recipe = async (r: EngineRuntime) => { await r.call(s.plan()); };
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'held', operatorParked: true, terminalWritten: false,
      code: kind === 'transport' ? 'engine_worker_provider_outcome_unknown' : 'engine_worker_provider_cost_unknown' });
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'busy' });
    expect(s.execute).toHaveBeenCalledTimes(1);
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({
      logicalCalls: 1, pendingCalls: kind === 'transport' ? 1 : 0, unknownCalls: kind === 'cost' ? 1 : 0,
      accountedMicroUsd: s.plan().call.maximumMicroUsd, blocked: true,
    });
  });
  it('stops before a new call when its full reserve would exceed the approved order cap', async () => {
    const s = await setup({ ...policy, maximumMicroUsd: 2_100_000 });
    s.execute.mockResolvedValue({ kind: 'completed', result: { output: { synthetic: true }, raw: { synthetic: true }, estimatedMicroUsd: 1_000_000 } });
    const recipe = async (r: any) => { await r.call(s.plan()); await r.call(s.plan('page_1_0')); };
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'progress' });
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'held' });
    expect(s.execute).toHaveBeenCalledTimes(1);
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({ logicalCalls: 1, knownEstimateMicroUsd: 1_000_000 });
  });
  it('recovers settled raw output after a crash before the checkpoint pointer without another dispatch', async () => {
    const s = await setup(); await s.invoke(async r => { await r.call(s.plan()); });
    const job = await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } });
    const state = parseEngineCheckpoint(job!.pipelineCache); delete state.calls.page_0_0.resultAssetId; state.calls.page_0_0.settled = false;
    await s.db.generationJob.update({ where: { orderId: 'synthetic_order' }, data: { pipelineCache: { engineSite: state } as any } });
    expect(await s.invoke(async r => { expect((await r.call(s.plan())).output).toEqual({ synthetic: true }); })).toMatchObject({ kind: 'progress' });
    expect(s.execute).toHaveBeenCalledTimes(1);
  });
  it('does not commit through a stolen lease and does not repeat a changed saved request', async () => {
    const s = await setup(); await s.invoke(async r => { await r.call(s.plan()); });
    const changed = s.plan(); changed.wire = { changed: true }; changed.call = { ...changed.call, wireSha256: canonicalHash(changed.wire) };
    expect(await s.invoke(async r => { await r.call(changed); })).toMatchObject({ kind: 'held', code: 'engine_worker_call_changed' });
    expect(s.execute).toHaveBeenCalledTimes(1);
    const other = await setup(); let dispatched = 0; const stolen = other.plan();
    stolen.execute = async (_pending, _signal, guard) => {
      await other.pg.query('UPDATE "GenerationJob" SET "lockedBy"=$1', ['another_worker']);
      await guard(); dispatched += 1;
      return { kind: 'completed', result: { output: null, raw: null, estimatedMicroUsd: 0 } };
    };
    expect(await other.invoke(async r => { await r.call(stolen); })).toMatchObject({ kind: 'held' });
    expect(dispatched).toBe(0);
    expect((await other.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.lockedBy).toBe('another_worker');
  });
  it('a background poll cannot reset the durable operation deadline', async () => {
    const s = await setup(); let time = Date.now(); const plan = s.plan();
    const poll = vi.fn<PreparedEngineCall['execute']>(async (_pending, _signal, guard) => {
      await guard(); return { kind: 'pending', id: 'resp_synthetic', raw: { id: 'resp_synthetic', status: 'in_progress' } };
    }); plan.execute = poll;
    expect(await s.invoke(async r => { await r.call(plan); }, { now: () => time })).toMatchObject({ kind: 'pending' });
    time += 106_000;
    expect(await s.invoke(async r => { await r.call(plan); }, { now: () => time })).toMatchObject({ kind: 'held', code: 'engine_worker_pending_deadline' });
    expect(poll).toHaveBeenCalledTimes(1);
  });
  it('records a late known billed answer after the order was held, without advancing the job', async () => {
    const s = await setup();
    s.execute.mockImplementationOnce(async () => {
      await s.pg.query('UPDATE "Order" SET status=$1,"deliveryHoldReason"=$2 WHERE id=$3', ['needs_human_qa', 'synthetic_hold', 'synthetic_order']);
      return { kind: 'completed', result: { output: { synthetic: true }, raw: { synthetic: true }, estimatedMicroUsd: 20 } };
    });
    expect(await s.invoke(async r => { await r.call(s.plan()); })).toMatchObject({ kind: 'held' });
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({ logicalCalls: 1, knownEstimateMicroUsd: 20, pendingCalls: 0 });
    const job = await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } });
    expect(parseEngineCheckpoint(job!.pipelineCache).calls.page_0_0.resultAssetId).toBeUndefined();
  });
  it('has no default spend policy and binds activation to exact source revision and policy', async () => {
    expect(() => configuredEngineSpendPolicy({})).toThrow('disabled');
    expect(() => configuredEngineSpendPolicy({ ENGINE_SITE_WORKER_ENABLED: 'true', ENGINE_SITE_PROVIDERS_ENABLED: 'true' })).toThrow('policy_required');
    const env = { ENGINE_SITE_WORKER_ENABLED: 'true', ENGINE_SITE_PROVIDERS_ENABLED: 'true', ENGINE_SITE_SPEND_POLICY: JSON.stringify(policy), ENGINE_SITE_SOURCE_REVISION: policy.sourceRevision };
    expect(configuredEngineSpendPolicy(env)).toEqual(policy);
    const s = await setup(); expect(() => assertEnginePolicyCurrent(s.checkpoint.authority, env)).not.toThrow();
    expect(() => assertEnginePolicyCurrent(s.checkpoint.authority, { ...env, ENGINE_SITE_SOURCE_REVISION: 'b'.repeat(40) })).toThrow('revision_mismatch');
  });
});

describe('a stop keeps its original exception beside its stop code', () => {
  const INFRA = 'engine_infrastructure_unavailable';
  const state = async (s: Awaited<ReturnType<typeof setup>>) =>
    parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
  const order = (s: Awaited<ReturnType<typeof setup>>) => s.db.order.findUnique({ where: { id: 'synthetic_order' } });

  it('a refusal of the saved storyboard parks at the operator on its first occurrence, with the exact refusal and no resume', async () => {
    const s = await setup();
    const recipe = async (r: EngineRuntime) => engineRefusalOutsideCalls(r, ENGINE_STORYBOARD_PREPARATION_REFUSED, async stage => {
      await stage.call(s.plan()); throw Error('storyboard_claim_basis_requirement_shape'); });
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'held', code: ENGINE_STORYBOARD_PREPARATION_REFUSED, terminalWritten: false, operatorParked: true });
    const saved = await state(s);
    expect(saved).toMatchObject({ phase: 'operator', failure: { version: 'engine-failure-diagnosis/v1',
      chain: [{ name: 'EngineSiteError', code: ENGINE_STORYBOARD_PREPARATION_REFUSED }, { name: 'Error', code: 'storyboard_claim_basis_requirement_shape' }] } });
    expect(saved.recovery).toBeUndefined();
    expect(await order(s)).toMatchObject({ status: 'needs_human_qa', deliveryHoldReason: 'engine_site_hold:infrastructure',
      lastError: ENGINE_STORYBOARD_PREPARATION_REFUSED });
    expect(await readEngineInfrastructureReview(s.db, 'synthetic_order')).toMatchObject({ code: ENGINE_STORYBOARD_PREPARATION_REFUSED,
      canResume: false, resumeBlockedReason: ENGINE_STORYBOARD_PREPARATION_REFUSED, diagnosis: saved.failure });
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'busy' });
    expect(s.execute).toHaveBeenCalledTimes(1);
  });

  it('a storyboard request over a size fence parks at the operator once, named, with no reservation of its step and no rerun', async () => {
    const s = await setup();
    // The storyboard driver's own shape: the request is built in its callback (before runtime.call) and the driver wraps the callback's error.
    const recipe = async (r: EngineRuntime) => engineRefusalOutsideCalls(r, ENGINE_STORYBOARD_PREPARATION_REFUSED, async stage => {
      await stage.call(s.plan());
      try { await stage.call(engineStoryboardRequest(() => { throw new BookProviderError('book_provider_input_limit'); })); }
      catch (error) { throw new SimpleStoryboardDiagnosticError('storyboard_callback_failed', error); }
    });
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'held', code: ENGINE_STORYBOARD_PACKET_LIMIT, terminalWritten: false, operatorParked: true });
    const saved = await state(s);
    expect(saved).toMatchObject({ phase: 'operator', failure: { chain: [{ name: 'Error', code: 'storyboard_callback_failed' },
      { name: 'EngineSiteError', code: ENGINE_STORYBOARD_PACKET_LIMIT }, { name: 'EngineSiteError', code: 'engine_storyboard_provider_body_limit' }, { name: 'Error' }] } });
    // No infrastructure retry counter, no reservation beyond the one settled call, and an operator resume cannot replay the same request.
    expect(saved.recovery).toBeUndefined();
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({ logicalCalls: 1, pendingCalls: 0 });
    expect(await order(s)).toMatchObject({ status: 'needs_human_qa', lastError: ENGINE_STORYBOARD_PACKET_LIMIT });
    expect(await readEngineInfrastructureReview(s.db, 'synthetic_order')).toMatchObject({ code: ENGINE_STORYBOARD_PACKET_LIMIT, canResume: false,
      resumeBlockedReason: ENGINE_STORYBOARD_PACKET_LIMIT });
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'busy' });
    expect(s.execute).toHaveBeenCalledTimes(1);
  });

  it('an unknown fault keeps its cause through the driver wrapper, takes the bounded retries, and progress clears the record', async () => {
    const s = await setup(); let time = Date.now(), broken = true;
    const recipe = async (r: EngineRuntime) => {
      await r.call(s.plan());
      if (broken) throw new SimpleStoryboardDiagnosticError('review_callback_failed', new TypeError("Cannot read properties of undefined (reading 'pages')"));
      await r.advance('materialize');
    };
    expect(await s.invoke(recipe, { now: () => time })).toMatchObject({ kind: 'held', code: INFRA, operatorParked: false });
    const held = await state(s);
    expect(held).toMatchObject({ phase: 'story', recovery: { failures: 1 }, failure: { chain: [
      { name: 'Error', code: 'simple_storyboard_diagnostic_review_callback_failed' }, { name: 'TypeError' }] } });
    expect(await order(s)).toMatchObject({ deliveryHoldReason: null, lastError: null });
    time = held.recovery!.nextAt; broken = false;
    expect(await s.invoke(recipe, { now: () => time })).toMatchObject({ kind: 'progress', phase: 'materialize' });
    const recovered = await state(s);
    expect(recovered.failure).toBeUndefined(); expect(recovered.recovery).toBeUndefined();
    expect(s.execute).toHaveBeenCalledTimes(1);
  });

  it('a wrapped engine code is recorded as itself, and a wrapped saved-result refusal never becomes a refund', async () => {
    const s = await setup();
    const recipe = async (r: EngineRuntime) => { await r.call(s.plan());
      throw new SimpleStoryboardDiagnosticError('review_callback_failed', new EngineSiteError('engine_saved_response_invalid')); };
    expect(await s.invoke(recipe)).toMatchObject({ kind: 'held', code: 'engine_saved_response_invalid', terminalWritten: false, operatorParked: false });
    expect(await state(s)).toMatchObject({ phase: 'story', recovery: { failures: 1 }, failure: { chain: [
      { name: 'Error', code: 'simple_storyboard_diagnostic_review_callback_failed' }, { name: 'EngineSiteError', code: 'engine_saved_response_invalid' }] } });
    expect(await order(s)).toMatchObject({ status: 'generating', deliveryHoldReason: null });
  });

  it('neither the saved diagnosis nor the worker logs carry a private value a runtime error quoted', async () => {
    const s = await setup(); const canary = 'SYNTHETIC_PRIVATE_VALUE_44261';
    const logged: string[] = [];
    for (const method of ['log', 'warn', 'error'] as const)
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); });
    const recipe = async (r: EngineRuntime) => { await r.call(s.plan()); (canary as unknown as Record<string, number>).privateField = 1; };
    let time = Date.now();
    for (let n = 0; n < 3; n += 1) {
      expect(await s.invoke(recipe, { now: () => time })).toMatchObject({ kind: 'held', code: INFRA });
      time = (await state(s)).recovery?.nextAt ?? time;
    }
    const saved = await state(s);
    expect(saved).toMatchObject({ phase: 'operator', failure: { chain: [{ name: 'TypeError' }] } });
    expect(JSON.stringify(saved)).not.toContain(canary);
    expect(logged.some(line => line.includes('Engine worker hold'))).toBe(true);
    expect(logged.some(line => line.includes('Engine operator case opened'))).toBe(true);
    expect(logged.join('\n')).not.toContain(canary);
  });
});

describe('the invocation budget left after replaying the settled calls', () => {
  const IMAGE_MS = 180_000; // An image reserve: 180 s + the 45 s persist margin, inside a 270 s chunk.
  const REPLAY_MS = 60_000; // What replaying the order's settled calls costs before the first new call.
  const state = async (s: Awaited<ReturnType<typeof setup>>) =>
    parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);

  it('a first call the replay leaves no room for takes the bounded infrastructure retries, then the operator, instead of deferring forever', async () => {
    const s = await setup(); let time = Date.now();
    expect(REPLAY_MS + IMAGE_MS + 45_000).toBeGreaterThan(ENGINE_CHUNK_BUDGET_MS);
    expect(IMAGE_MS + 45_000).toBeLessThanOrEqual(ENGINE_CHUNK_BUDGET_MS);
    const run = () => s.invoke(async r => { time += REPLAY_MS; await r.call(s.plan('page_0_0', IMAGE_MS)); }, { now: () => time });
    for (const failures of [1, 2]) {
      expect(await run()).toMatchObject({ kind: 'held', code: 'engine_worker_replay_exceeds_budget', terminalWritten: false, operatorParked: false });
      const saved = await state(s);
      expect(saved).toMatchObject({ phase: 'story', waiting: null, recovery: { failures } });
      expect(saved.calls).toEqual({});
      expect(await s.db.order.findUnique({ where: { id: 'synthetic_order' } })).toMatchObject({ deliveryHoldReason: null, manualReviewRequired: false });
      time = saved.recovery!.nextAt;
    }
    expect(await run()).toMatchObject({ kind: 'held', code: 'engine_worker_replay_exceeds_budget', terminalWritten: false, operatorParked: true });
    expect(await state(s)).toMatchObject({ phase: 'operator', recovery: { failures: 3 } });
    expect(await s.db.order.findUnique({ where: { id: 'synthetic_order' } })).toMatchObject({ status: 'needs_human_qa', manualReviewRequired: true,
      deliveryHoldReason: 'engine_site_hold:infrastructure', lastError: 'engine_worker_replay_exceeds_budget' });
    expect(await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } })).toMatchObject({ currentStage: 'engine_site_operator', lockedBy: null });
    expect(await run()).toMatchObject({ kind: 'busy' });
    expect(s.execute).not.toHaveBeenCalled();
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({ logicalCalls: 0, pendingCalls: 0, blocked: false });
  });

  it('progress clears the retry count, and a call deferred after this invocation already made one still waits for the next invocation', async () => {
    const s = await setup(); let time = Date.now(), slow = true;
    const recipe = async (r: EngineRuntime) => { if (slow) time += REPLAY_MS; await r.call(s.plan('page_0_0', IMAGE_MS)); await r.call(s.plan('page_1_0', IMAGE_MS)); await r.advance('materialize'); };
    expect(await s.invoke(recipe, { now: () => time })).toMatchObject({ kind: 'held', code: 'engine_worker_replay_exceeds_budget' });
    time = (await state(s)).recovery!.nextAt; slow = false;
    expect(await s.invoke(recipe, { now: () => time })).toMatchObject({ kind: 'progress', phase: 'story' });
    expect(await state(s)).not.toHaveProperty('recovery');
    expect(s.execute).toHaveBeenCalledTimes(1);
    expect(await s.invoke(recipe, { now: () => time })).toMatchObject({ kind: 'progress', phase: 'materialize' });
    expect(s.execute).toHaveBeenCalledTimes(2);
  });

  it('the hosted QA queue budget runs the same first call behind the same replay, under a lease that covers its invocation', async () => {
    const s = await setup(); let time = Date.now(); const starts: number[] = [], leases: (number | undefined)[] = [];
    const recipe = async (r: EngineRuntime) => {
      starts.push(time);
      leases.push((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.leaseExpiresAt?.getTime());
      time += REPLAY_MS;
      await r.call(s.plan('page_0_0', IMAGE_MS)); await r.call(s.plan('page_1_0', IMAGE_MS)); await r.advance('materialize');
    };
    const run = () => s.invoke(recipe, { now: () => time, invocationBudgetMs: ENGINE_QA_QUEUE_BUDGET_MS });
    expect(await run()).toMatchObject({ kind: 'progress', phase: 'story' });
    expect(s.execute).toHaveBeenCalledTimes(1);
    expect(await run()).toMatchObject({ kind: 'progress', phase: 'materialize' });
    expect(s.execute).toHaveBeenCalledTimes(2);
    expect(leases).toEqual(starts.map(start => start + ENGINE_QA_QUEUE_BUDGET_MS + 120_000));
    expect(await state(s)).not.toHaveProperty('recovery');
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({ logicalCalls: 2, pendingCalls: 0, blocked: false });
  });

  it('engine-multi-call/v1: an opted-in invocation replays once and keeps dispatching while its budget fits the next call', async () => {
    const s = await setup(); let time = Date.now(); let replays = 0;
    const recipe = async (r: EngineRuntime) => {
      replays += 1; time += REPLAY_MS;
      await r.call(s.plan('page_0_0', IMAGE_MS)); await r.call(s.plan('page_1_0', IMAGE_MS)); await r.advance('materialize');
    };
    expect(await s.invoke(recipe, { now: () => time, invocationBudgetMs: ENGINE_QA_QUEUE_BUDGET_MS, multiCall: true }))
      .toMatchObject({ kind: 'progress', phase: 'materialize' });
    expect(replays).toBe(1);
    expect(s.execute).toHaveBeenCalledTimes(2);
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({ logicalCalls: 2, pendingCalls: 0, blocked: false });
  });

  it('engine-multi-call/v1: a next call the remaining budget cannot fit still waits for the next invocation', async () => {
    const s = await setup(); let time = Date.now();
    const recipe = async (r: EngineRuntime) => {
      await r.call(s.plan('page_0_0', IMAGE_MS)); time += ENGINE_QA_QUEUE_BUDGET_MS - IMAGE_MS;
      await r.call(s.plan('page_1_0', IMAGE_MS)); await r.advance('materialize');
    };
    expect(await s.invoke(recipe, { now: () => time, invocationBudgetMs: ENGINE_QA_QUEUE_BUDGET_MS, multiCall: true }))
      .toMatchObject({ kind: 'progress', phase: 'story' });
    expect(s.execute).toHaveBeenCalledTimes(1);
    expect(await state(s)).not.toHaveProperty('recovery');
  });

  it('engine-inline-poll/v1: a pending answer is polled with the same id inside the invocation, and reserved once', async () => {
    const s = await setup(), start = Date.now();
    const wire = { endpoint: 'https://api.anthropic.com/v1/messages/batches', version: 'engine-site-anthropic-batch/v1' };
    const base = s.plan('story_author'), seen: (string | undefined)[] = [];
    const plan: PreparedEngineCall = { ...base, wire, call: { ...base.call, wireSha256: canonicalHash(wire) }, completionDeadlineMs: 600_000,
      async execute(pending, _signal, guard) {
        await guard(); seen.push(pending);
        return seen.length < 3 ? { kind: 'pending', id: 'msgbatch_synthetic', raw: { id: 'msgbatch_synthetic' } }
          : { kind: 'completed', result: { output: { synthetic: true }, raw: { synthetic: true }, estimatedMicroUsd: 20 } };
      } };
    expect(await s.invoke(async r => { await r.call(plan); },
      { now: () => start, invocationBudgetMs: ENGINE_QA_QUEUE_BUDGET_MS, inlinePollMs: 5 })).toMatchObject({ kind: 'progress' });
    expect(seen).toEqual([undefined, 'msgbatch_synthetic', 'msgbatch_synthetic']);
    expect((await state(s)).calls.story_author).toMatchObject({ settled: true, polls: 2, pendingId: 'msgbatch_synthetic' });
    expect(await inspectEngineOrderMeter(s.db, s.checkpoint.authority)).toMatchObject({ logicalCalls: 1, pendingCalls: 0 });
  });

  it('engine-inline-poll/v1 (QA P2-1): near the end of the budget it yields cleanly instead of starting a poll the signal would cut', async () => {
    const s = await setup(), start = Date.now(); let time = start, calls = 0;
    const wire = { endpoint: 'https://api.anthropic.com/v1/messages/batches', version: 'engine-site-anthropic-batch/v1' };
    const base = s.plan('story_author');
    const plan: PreparedEngineCall = { ...base, wire, call: { ...base.call, wireSha256: canonicalHash(wire) }, completionDeadlineMs: 600_000,
      async execute(_pending, _signal, guard) {
        await guard(); calls += 1;
        // The first answer arrives when only budget - margin - 30 s remains for this call: a 15 s wait plus a 20 s request does not fit.
        time = start + ENGINE_QA_QUEUE_BUDGET_MS - 45_000 - 30_000;
        return { kind: 'pending', id: 'msgbatch_synthetic', raw: { id: 'msgbatch_synthetic' } };
      } };
    expect(await s.invoke(async r => { await r.call(plan); },
      { now: () => time, invocationBudgetMs: ENGINE_QA_QUEUE_BUDGET_MS, inlinePollMs: 15_000 })).toMatchObject({ kind: 'pending' });
    expect(calls).toBe(1);
    const saved = await state(s);
    expect(saved.calls.story_author).toMatchObject({ settled: false, polls: 1, pendingId: 'msgbatch_synthetic' });
    expect(saved).not.toHaveProperty('recovery');
  });

  it('engine-inline-poll/v1 (QA P3-1): an id that went pending in this invocation is held to its response deadline', async () => {
    const s = await setup(), start = Date.now(); let time = start;
    const wire = { endpoint: 'https://api.anthropic.com/v1/messages/batches', version: 'engine-site-anthropic-batch/v1' };
    const base = s.plan('story_author');
    const plan: PreparedEngineCall = { ...base, wire, call: { ...base.call, wireSha256: canonicalHash(wire) }, completionDeadlineMs: 60_000,
      async execute(pending, _signal, guard) {
        await guard();
        // The deadline is start + 60 s + 45 s margin. The second poll happens after it.
        if (pending) time = start + 200_000;
        return { kind: 'pending', id: 'msgbatch_synthetic', raw: { id: 'msgbatch_synthetic' } };
      } };
    expect(await s.invoke(async r => { await r.call(plan); },
      { now: () => time, invocationBudgetMs: ENGINE_QA_QUEUE_BUDGET_MS, inlinePollMs: 5 })).toMatchObject({ kind: 'held', code: 'engine_worker_pending_deadline' });
  });

  it('engine-inline-poll/v1: without room for another poll, the invocation yields the pending call as before', async () => {
    const s = await setup(), start = Date.now();
    const wire = { endpoint: 'https://api.anthropic.com/v1/messages/batches', version: 'engine-site-anthropic-batch/v1' };
    const base = s.plan('story_author');
    const plan: PreparedEngineCall = { ...base, wire, call: { ...base.call, wireSha256: canonicalHash(wire) }, completionDeadlineMs: 600_000,
      async execute(_pending, _signal, guard) { await guard(); return { kind: 'pending', id: 'msgbatch_synthetic', raw: { id: 'msgbatch_synthetic' } }; } };
    expect(await s.invoke(async r => { await r.call(plan); },
      { now: () => start, invocationBudgetMs: ENGINE_QA_QUEUE_BUDGET_MS, inlinePollMs: ENGINE_QA_QUEUE_BUDGET_MS })).toMatchObject({ kind: 'pending' });
    expect((await state(s)).calls.story_author).toMatchObject({ settled: false, polls: 1, pendingId: 'msgbatch_synthetic' });
  });

  it('the long executor gets the same guard, and only a chunk invocation may take a longer budget', async () => {
    const s = await setup(); let time = Date.now();
    expect(await s.invoke(async r => { time += ENGINE_LONG_BUDGET_MS - 60_000; await r.call(s.plan()); }, { executor: 'long', now: () => time }))
      .toMatchObject({ kind: 'held', code: 'engine_worker_replay_exceeds_budget' });
    time = (await state(s)).recovery!.nextAt;
    for (const extra of [{ executor: 'long' as const, invocationBudgetMs: ENGINE_QA_QUEUE_BUDGET_MS }, { invocationBudgetMs: ENGINE_CHUNK_BUDGET_MS - 1 },
      { invocationBudgetMs: ENGINE_LONG_BUDGET_MS }, { invocationBudgetMs: 700_000.5 }])
      await expect(s.invoke(async r => { await r.call(s.plan()); }, { ...extra, now: () => time })).rejects.toThrow('engine_worker_budget_invalid');
    expect(await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } })).toMatchObject({ lockedBy: null });
    expect(s.execute).not.toHaveBeenCalled();
  });
});
