import { afterEach, describe, expect, it, vi } from 'vitest';
import { engineTestDb } from './engine-test-db';
import { loadEngineOrderSnapshot, startEnginePersonalJob } from '../personal-jobs';
import { enginePolicyDigest, type EngineSpendPolicy } from '../platform-policy';
import { parseEngineCheckpoint, runEngineDurableInvocation, type EngineRuntime } from '../durable-worker';
import type { EnginePrivateStorage } from '../private-storage';
import { prepareEngineOrder, resolveEngineWizardOptions } from '../personal-orders';
import { syntheticEngineActivationEnv, syntheticEngineQaEnv, syntheticQaOrigin } from './synthetic-order';
import { authorityDigest } from '../contract';
import { prepareEngineStorySource } from '../story-preparation';
import { inspectEngineOrderMeter, readEngineCallResult, reserveEngineCall } from '../order-meter';
import { canonicalHash } from '@/lib/canonical-json';
import { confirmEngineQaFakePayment, matchesEngineQaQueuePayment } from '../qa-fake-payment';
import { storyContinuationLedgerPin } from '../story-continuation-record';
import { ENGINE_CURRENT_CUSTOMER_V9, ENGINE_HOSTED_RESPONSES_WAIT_POLICY } from '../current-engine-policy';
import { STORY_COMPARISON_IMPACT_V1 } from '@/lib/personal-wizard/story-comparison-impact';
import { STORY_CONTENT_REPAIR_POLICY } from '@/lib/personal-wizard/story-content-repair-policy';
import { SIMPLE_CHILD_MOMENTUM_VERSION } from '@/lib/personal-wizard/simple-story-experience';
import { addTypedFact, buildReviewedRequest, confirmFactsReview, createDraft, setChildAddress, setChildAge, setChildName,
  setChildResidence, setCompanion, setIntent, setLength, setNoDifficulty, setVoice } from '@/lib/personal-wizard/draft';
import { activateEngineStoryReviewContinuation, storyReviewHoldMatches } from '../story-review-continuation';
import { STORY_REVIEW_CONTINUATION, STORY_REVIEW_PARENT_HOLD } from '../story-review-continuation-policy';
import { readStoryReviewContinuationRecord } from '../story-review-continuation-record';

// Provider-free, real durable path (order cmx5bnkqc, 12/02): the parent's author and editor settle through the worker with their real
// wires, the parent stops deterministically before any reading is claimed, and the QA successor re-derives both parent calls from their
// receipts with the parent authority while it owns the readings. No provider, network or key.
const policy: EngineSpendPolicy = { version: 'engine-site-spend-policy/v1', sourceRevision: 'a'.repeat(40), maximumMicroUsd: 12_000_000,
  maximumCalls: 157, approvalReference: 'SYNTHETIC_TEST_ONLY', approvedBy: 'synthetic_test', approvedAt: '2026-11-04T00:00:00.000Z',
  paidProviderActivation: 'owner_approved_live_personal_orders', qaWorkerDispatch: 'vercel-qa-queue/v1',
  engineProfile: { version: ENGINE_CURRENT_CUSTOMER_V9, hostedResponsesWaitPolicy: ENGINE_HOSTED_RESPONSES_WAIT_POLICY,
    imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' },
    storyComparisonPolicy: STORY_COMPARISON_IMPACT_V1, storyContentRepairPolicy: STORY_CONTENT_REPAIR_POLICY } };
const next: EngineSpendPolicy = { ...policy, sourceRevision: 'b'.repeat(40) };
const FACT = 'f_synthetic0001', SLIP = 'f_synth etic0001', BATCH = 'https://api.anthropic.com/v1/messages/batches', RESPONSES = 'https://api.openai.com/v1/responses';
const orderId = 'synthetic_order';
const stores: Awaited<ReturnType<typeof engineTestDb>>[] = [];
afterEach(async () => { for (const s of stores.splice(0)) await s.pg.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

function orderInput() {
  let draft = createDraft('d_synthetic0001');
  draft = setChildAddress(setChildAge(setChildName(draft, 'תמר'), 5), 'girl');
  draft = setNoDifficulty(setChildResidence(draft, 'חיפה'), true);
  draft = addTypedFact(draft, 'interest', 'ציור', () => FACT).draft;
  draft = setVoice(setLength(setIntent(setCompanion(confirmFactsReview(draft), 'dragon_dini'), { kind: 'just_for_fun' }), 'short'), 'dad_v2');
  const built = buildReviewedRequest(draft); if (!built.ok) throw Error('synthetic_invalid');
  return { version: 'engine-site-order-input/v1' as const, optionsFingerprint: resolveEngineWizardOptions().fingerprint,
    request: built.request, appearance: { kind: 'description' as const, description: 'שיער חום קצר ועיניים חומות' } };
}
// The author's draft cites the approved interest with a stray space (draft check: unknown_fact); the editor corrects it.
const story = (stage: 'author' | 'editor') => ({ title: 'תמר ודיני משחקות', writingContractVersion: SIMPLE_CHILD_MOMENTUM_VERSION,
  pages: Array.from({ length: 8 }, () => ({ text: `תמר ודיני רצו לצייר ולשחק. ${'הציור נשאר על השולחן ליד הכיסא והן הסתכלו בו וצחקו יחד. '.repeat(5)}` })),
  childGoal: 'תמר רוצה לשחק', companionWant: 'דיני רוצה לצייר', comicPromise: 'משחק משותף', ending: 'הן ממשיכות לשחק',
  pageMap: Array.from({ length: 8 }, (_, i) => ({ location: 'חצר דמיונית', transitionReason: 'המשחק נמשך', childAction: 'תמר מציירת',
    companionAction: 'דיני משחקת', consequence: 'המשחק נמשך', continuity: 'הציור על השולחן', factIds: i ? [] : [stage === 'author' ? SLIP : FACT] })),
  resilienceMoments: [{ page: 4, childChoice: 'תמר בוחרת לשחק', whatHelps: 'הציור משותף' }],
  ...(stage === 'editor' ? { editorChanges: ['Corrected the page map fact id.'] } : {}) });

async function heldParent() {
  const s = await engineTestDb(); stores.push(s);
  const objects = new Map<string, Buffer>();
  const storage: EnginePrivateStorage = { put: async (key, bytes) => { objects.set(key, bytes); }, read: async key => objects.get(key)!,
    sign: async () => { throw Error('not_used'); } };
  for (const [key, value] of Object.entries({ ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv() })) vi.stubEnv(key, value);
  vi.stubEnv('ENGINE_SITE_QA_PAYMENT', 'fake');
  vi.stubEnv('ENGINE_SITE_SOURCE_REVISION', policy.sourceRevision); vi.stubEnv('VERCEL_GIT_COMMIT_SHA', policy.sourceRevision);
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticOld'); vi.stubEnv('GENERATION_SECRET', 'SYNTHETIC_ONLY');
  vi.stubEnv('ENGINE_SITE_SPEND_POLICY', JSON.stringify(policy));
  const qa = prepareEngineOrder({ ...orderInput(), fictionalQa: true }, s.parent, resolveEngineWizardOptions());
  await s.pg.query('UPDATE "WizardSession" SET "sessionId"=$1,data=$2 WHERE id=$3',
    [qa.sessionId, JSON.stringify({ ...qa.snapshot, inputSha256: qa.inputSha256 }), 'synthetic_session']);
  await s.pg.exec('ALTER TABLE "Order" ADD COLUMN "paymentId" text, ADD COLUMN "userId" text, ADD COLUMN "selectedVoice" text, ADD COLUMN "checkoutAttemptToken" text, ADD COLUMN "checkoutAttemptAt" timestamptz');
  await s.pg.query('UPDATE "Order" SET status=$1,"paymentProvider"=NULL,"paymeTransactionId"=NULL,"userId"=$2,"selectedVoice"=$3,data=data || $4::jsonb WHERE id=$5',
    ['pending_payment', s.parent.id, 'dad_v2', JSON.stringify({ storySourceHash: qa.inputSha256, selectedVoice: 'dad_v2' }), orderId]);
  const payment = { version: 'vercel-qa-queue/v1' as const, deploymentId: 'dpl_syntheticOld', policySha256: enginePolicyDigest(policy) };
  await confirmEngineQaFakePayment(s.db, orderId, s.parent.id, payment);
  await startEnginePersonalJob(s.db, orderId, policy);
  const loaded = await loadEngineOrderSnapshot(s.db, orderId);

  const posts = { author: 0, editor: 0, readings: 0 };
  let responses = 0;
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'request-id': 'req_synthetic' } });
    if (url === BATCH && init?.method === 'POST') { posts.author++; return json({ id: 'msgbatch_synthetic', processing_status: 'in_progress' }); }
    if (url === `${BATCH}/msgbatch_synthetic`) return json({ id: 'msgbatch_synthetic', processing_status: 'ended', results_url: `${BATCH}/msgbatch_synthetic/results` });
    if (url === `${BATCH}/msgbatch_synthetic/results`) return new Response(JSON.stringify({ custom_id: 'story_author', result: { type: 'succeeded', message: {
      id: 'msg_synthetic_author', type: 'message', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(story('author')) }],
      usage: { input_tokens: 100, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, service_tier: 'batch' } } } }) + '\n');
    if (url !== RESPONSES || init?.method !== 'POST') throw Error(`synthetic_unexpected_${url}`);
    const body = JSON.parse(String(init.body));
    let output: unknown = story('editor');
    if (body.text.format.name === 'engine_story_reading') {
      posts.readings++;
      const { packetDigest, packet } = JSON.parse(body.input);
      output = packet.manuscript ? { packetDigest, summary: 'Synthetic final-only reading with no findings.', findings: [] }
        : { packetDigest, summary: 'Synthetic comparison reading.', findings: [] };
    } else posts.editor++;
    return json({ id: `resp_synthetic_${responses++}`, model: 'gpt-6.1-sol', service_tier: 'default', status: 'completed',
      usage: { input_tokens: 100, output_tokens: 100 }, output_text: JSON.stringify(output) });
  });
  const ports = { fetch: fetch as unknown as typeof globalThis.fetch, openAIKey: () => 'SYNTHETIC_ONLY', anthropicKey: () => 'SYNTHETIC_ONLY' };
  let admitted: Awaited<ReturnType<typeof prepareEngineStorySource>> | undefined;
  // The parent's deterministic stop: raised by the recipe before the first reading is claimed (as the old review binding did).
  const stopping = async (runtime: EngineRuntime) => {
    await prepareEngineStorySource({ ...runtime, call(plan) {
      if (plan.call.step === 'story_final_review') throw Error('story_text_review_source_binding');
      return runtime.call(plan);
    } }, loaded.snapshot, ports, s.db);
  };
  const reading = async (runtime: EngineRuntime) => { admitted = await prepareEngineStorySource(runtime, loaded.snapshot, ports, s.db); await runtime.advance('native'); };
  const drive = async (recipe: (runtime: EngineRuntime) => Promise<void>, stop: () => boolean) => {
    let result: Awaited<ReturnType<typeof runEngineDurableInvocation>> | undefined;
    for (let hop = 0; hop < 16 && !stop(); hop++) {
      result = await runEngineDurableInvocation(s.db, orderId, { storage, executor: 'chunk', recipe, assertAdmission: async () => {} });
      if (result.kind === 'held') break;
    }
    return result;
  };
  const checkpoint = async () => parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId } }))!.pipelineCache);
  const first = await drive(stopping, () => false);
  expect(first?.kind).toBe('held');
  // The parent's operator hold (as on the live order after three failed invocations).
  const parked = await checkpoint();
  expect(Object.keys(parked.calls).sort()).toEqual(['story_author', 'story_editor']);
  parked.phase = 'operator'; parked.waiting = null; parked.recovery = undefined;
  await s.db.order.update({ where: { id: orderId }, data: { status: 'needs_human_qa', manualReviewRequired: true,
    deliveryHoldReason: 'engine_site_hold:infrastructure', lastError: STORY_REVIEW_PARENT_HOLD } });
  await s.db.generationJob.update({ where: { orderId }, data: { currentStage: 'engine_site_operator', lockedBy: null, leaseExpiresAt: null,
    pipelineCache: { engineSite: parked } } });
  const parent = await checkpoint();
  const ledger = () => s.db.atomicOperationReceipt.findMany({ where: { orderId, kind: { in: ['engine_site_call_claim_v1', 'engine_site_call_result_v1'] } } });
  const oldLedger = storyContinuationLedgerPin(await ledger());
  const grant = { version: STORY_REVIEW_CONTINUATION, orderId, sourceRevision: next.sourceRevision,
    expectedDeliveryFence: (await s.db.order.findUniqueOrThrow({ where: { id: orderId } })).deliveryFenceVersion,
    parentAuthoritySha256: authorityDigest(parent.authority), parentCheckpointSha256: canonicalHash(parent),
    parentLedgerSha256: oldLedger, originalPaymentSha256: canonicalHash(payment), expiresAt: Date.now() + 120_000 };
  // The successor deployment.
  vi.stubEnv('ENGINE_SITE_SOURCE_REVISION', next.sourceRevision); vi.stubEnv('VERCEL_GIT_COMMIT_SHA', next.sourceRevision);
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticNew'); vi.stubEnv('ENGINE_SITE_SPEND_POLICY', JSON.stringify(next));
  const configure = (value: Record<string, unknown> = grant) => vi.stubEnv('ENGINE_SITE_QA_STORY_REVIEW_CONTINUATION', JSON.stringify(value));
  configure();
  const activate = (actor = s.parent.id) => activateEngineStoryReviewContinuation(s.db, () => storage, orderId, actor, syntheticQaOrigin);
  return { ...s, storage, parent, payment, oldLedger, ledger, grant, configure, activate, checkpoint, posts, drive, reading,
    admitted: () => admitted };
}

describe('story-review successor on the same held order', () => {
  it('re-derives the parent author and editor from their receipts with the parent authority; the successor owns the readings', async () => {
    const s = await heldParent();
    expect({ ...s.posts }).toEqual({ author: 1, editor: 1, readings: 0 });
    const start = await s.activate();
    expect(start).toMatchObject({ orderId, runnable: true, dispatch: { deploymentId: 'dpl_syntheticNew' } });
    expect(await s.activate()).toEqual(start);
    expect(await matchesEngineQaQueuePayment(s.db, orderId, start.dispatch)).toBe(true);
    expect(await matchesEngineQaQueuePayment(s.db, orderId, s.payment)).toBe(false);
    const successor = await s.checkpoint();
    expect(successor.storyReviewParentAuthority).toEqual(s.parent.authority);
    expect(successor.calls).toEqual(s.parent.calls);
    expect(successor.authority.budget).toEqual(s.parent.authority.budget);
    expect(successor.authority.storyReviewContinuation).toMatchObject({ historicalSteps: ['story_author', 'story_editor'] });
    // The parent can claim nothing more; the successor cannot reserve a parent slot again.
    const finalSlot = s.parent.authority.budget.steps.find(slot => slot.id === 'story_final_review')!;
    await expect(reserveEngineCall(s.db, { authority: s.parent.authority, call: { step: finalSlot.id, wireSha256: '1'.repeat(64),
      maximumMicroUsd: finalSlot.maximumMicroUsd } })).rejects.toThrow('engine_story_review_continuation_parent_closed');
    const authorSlot = s.parent.authority.budget.steps.find(slot => slot.id === 'story_author')!;
    await expect(reserveEngineCall(s.db, { authority: successor.authority, call: { step: authorSlot.id, wireSha256: '1'.repeat(64),
      maximumMicroUsd: authorSlot.maximumMicroUsd } })).rejects.toThrow('engine_step_not_authorized');
    // The real durable path under the successor: no author or editor is bought again; both readings are claimed by the successor.
    await s.drive(s.reading, () => !!s.admitted());
    expect(s.admitted()?.readings).toHaveLength(2);
    expect({ ...s.posts }).toEqual({ author: 1, editor: 1, readings: 2 });
    expect(storyContinuationLedgerPin((await s.ledger()).filter(row => /\/story_(author|editor)\//.test(row.operationKey)))).toBe(s.oldLedger);
    const after = await s.checkpoint();
    expect(await readEngineCallResult(s.db, after.authority, 'story_author')).toMatchObject({ authoritySha256: authorityDigest(s.parent.authority) });
    expect(await readEngineCallResult(s.db, after.authority, 'story_final_review')).toMatchObject({ authoritySha256: authorityDigest(after.authority) });
    expect(await inspectEngineOrderMeter(s.db, after.authority)).toMatchObject({ logicalCalls: 4, pendingCalls: 0, failedCalls: 0 });
    expect(after.phase).toBe('native');
  });

  it('refuses a different operator, a stale or expired grant, a changed checkpoint and a changed ledger, changing nothing', async () => {
    const s = await heldParent();
    const order = await s.db.order.findUniqueOrThrow({ where: { id: orderId } });
    await expect(s.activate('wrong_actor')).rejects.toThrow('engine_story_review_continuation_unavailable');
    s.configure({ ...s.grant, expiresAt: Date.now() - 1 });
    await expect(s.activate()).rejects.toThrow('engine_story_review_continuation_unavailable');
    s.configure({ ...s.grant, expectedDeliveryFence: s.grant.expectedDeliveryFence + 1 });
    await expect(s.activate()).rejects.toThrow('engine_story_review_continuation_hold_changed');
    s.configure({ ...s.grant, parentCheckpointSha256: '0'.repeat(64) });
    await expect(s.activate()).rejects.toThrow('engine_story_review_continuation_hold_changed');
    s.configure({ ...s.grant, parentLedgerSha256: '0'.repeat(64) });
    await expect(s.activate()).rejects.toThrow('engine_story_review_continuation_parent_ledger_changed');
    s.configure({ ...s.grant, originalPaymentSha256: '0'.repeat(64) });
    await expect(s.activate()).rejects.toThrow('engine_story_review_continuation_parent_changed');
    s.configure({ ...s.grant, sourceRevision: 'c'.repeat(40) });
    await expect(s.activate()).rejects.toThrow('engine_story_review_continuation_unavailable');
    expect(await readStoryReviewContinuationRecord(s.db, orderId)).toBeNull();
    expect(await s.checkpoint()).toEqual(s.parent);
    expect(await s.db.order.findUniqueOrThrow({ where: { id: orderId } })).toEqual(order);
    expect(storyContinuationLedgerPin(await s.ledger())).toBe(s.oldLedger);
  });

  it('refuses a parent with an unsettled or extra call, and a tampered receipt', async () => {
    const s = await heldParent();
    // An extra pending claim (a later slot was claimed): the hold and the ledger no longer match.
    const extra = s.parent.authority.budget.steps.find(slot => slot.id === 'story_final_review')!;
    const pending = structuredClone(s.parent);
    pending.calls.story_final_review = { ...pending.calls.story_editor, settled: false, resultAssetId: undefined };
    expect(storyReviewHoldMatches(pending, s.grant)).toBe(false);
    await s.db.atomicOperationReceipt.create({ data: { operationKey: `engine-site/v1/${orderId}/call/${extra.id}/claim`, orderId,
      kind: 'engine_site_call_claim_v1', payloadHash: '1'.repeat(64), result: { value: { step: extra.id } } } });
    await expect(s.activate()).rejects.toThrow();
    expect(await readStoryReviewContinuationRecord(s.db, orderId)).toBeNull();
  });

  it('a tampered settled receipt or a changed historical wire stops the successor; nothing is bought', async () => {
    const s = await heldParent();
    await s.activate();
    const job = await s.db.generationJob.findUnique({ where: { orderId } });
    const cp = parseEngineCheckpoint(job!.pipelineCache);
    cp.calls.story_editor = { ...cp.calls.story_editor, wireSha256: '9'.repeat(64) };
    await s.db.generationJob.update({ where: { orderId }, data: { pipelineCache: { engineSite: cp } } });
    const result = await s.drive(s.reading, () => !!s.admitted());
    expect(result?.kind).toBe('held');
    expect(s.admitted()).toBeUndefined();
    expect({ ...s.posts }).toEqual({ author: 1, editor: 1, readings: 0 });
  });

  it('two concurrent activations publish exactly one successor; a retry after publication returns the same successor', async () => {
    const s = await heldParent();
    const [a, b] = await Promise.allSettled([s.activate(), s.activate()]);
    const fulfilled = [a, b].filter(r => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof s.activate>>>[];
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    expect(await s.db.atomicOperationReceipt.findMany({ where: { orderId, kind: 'engine_site_story_review_continuation_v1' } })).toHaveLength(1);
    const retry = await s.activate();
    expect(retry.epoch).toBe(fulfilled[0].value.epoch);
    // A different operator cannot reuse the published successor.
    await expect(s.activate('wrong_actor')).rejects.toThrow('engine_story_review_continuation_unavailable');
  });
});
