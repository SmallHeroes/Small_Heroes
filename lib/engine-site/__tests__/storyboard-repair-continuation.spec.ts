import { afterEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { isValidElement, type ReactNode } from 'react';
import { NextRequest } from 'next/server';
import { handleEngineOperator, type EngineOperatorPorts } from '../operator-http';
import { PersonalBookReview } from '@/app/personal/review/[orderId]/review';
import { engineQualityHoldDomain } from '../contract';

const queue = vi.hoisted(() => ({ send: vi.fn(async () => {}) }));
vi.mock('../qa-queue', () => ({ enqueueEngineQaOrder: queue.send }));
vi.mock('react', async importOriginal => {
  const original = await importOriginal<typeof import('react')>();
  return { ...original, useEffect: vi.fn(), useState: vi.fn(original.useState) };
});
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
import { activateEngineStoryReviewContinuation } from '../story-review-continuation';
import { STORY_REVIEW_CONTINUATION, STORY_REVIEW_PARENT_HOLD } from '../story-review-continuation-policy';
import { activateEngineStoryboardContinuation, storyboardHoldMatches } from '../storyboard-continuation';
import { STORYBOARD_CONTINUATION, STORYBOARD_PARENT_HOLD } from '../storyboard-continuation-policy';
import { readStoryboardContinuationRecord } from '../storyboard-continuation-record';
import { prepareEngineResponse } from '../provider-plans';
import { activateEngineStoryboardRepairContinuation, storyboardRepairHoldMatches } from '../storyboard-repair-continuation';
import { STORYBOARD_REPAIR_CONTINUATION, STORYBOARD_REPAIR_PARENT_HOLD } from '../storyboard-repair-continuation-policy';
import { readStoryboardRepairContinuationRecord } from '../storyboard-repair-continuation-record';
import { STORYBOARD_REPAIR_CAPACITY } from '../local-trial-recovery-policy';

// Provider-free, real durable path (order cmx5bnkqc, 12/02), three authority generations on ONE order: the original authority settles the
// author and editor and stops before the readings; the story-review successor settles both readings and then stops at the storyboard
// preparation (the live stop: companion scale unavailable); the storyboard successor re-derives all four story calls from their receipts,
// each under the authority that bought it, and owns every later call. No provider, network or key.
const policy: EngineSpendPolicy = { version: 'engine-site-spend-policy/v1', sourceRevision: 'a'.repeat(40), maximumMicroUsd: 12_000_000,
  maximumCalls: 157, approvalReference: 'SYNTHETIC_TEST_ONLY', approvedBy: 'synthetic_test', approvedAt: '2026-11-04T00:00:00.000Z',
  paidProviderActivation: 'owner_approved_live_personal_orders', qaWorkerDispatch: 'vercel-qa-queue/v1',
  engineProfile: { version: ENGINE_CURRENT_CUSTOMER_V9, hostedResponsesWaitPolicy: ENGINE_HOSTED_RESPONSES_WAIT_POLICY,
    imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' },
    storyComparisonPolicy: STORY_COMPARISON_IMPACT_V1, storyContentRepairPolicy: STORY_CONTENT_REPAIR_POLICY } };
const middle: EngineSpendPolicy = { ...policy, sourceRevision: 'b'.repeat(40) };
const next: EngineSpendPolicy = { ...policy, sourceRevision: 'c'.repeat(40) };
const last: EngineSpendPolicy = { ...policy, sourceRevision: 'd'.repeat(40), engineProfile: { ...policy.engineProfile!, storyboardRepairCapacityPolicy: STORYBOARD_REPAIR_CAPACITY } };
const BOARD_BODY = { model: 'gpt-6.1-sol', store: false, service_tier: 'default', reasoning: { effort: 'medium' }, instructions: 'Synthetic planner', input: 'Synthetic',
  max_output_tokens: 2000, text: { format: { type: 'json_schema', strict: true, name: 'synthetic_board', schema: { type: 'object', properties: {}, additionalProperties: false, required: [] } } } };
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
const story = (stage: 'author' | 'editor') => ({ title: 'תמר ודיני משחקות', writingContractVersion: SIMPLE_CHILD_MOMENTUM_VERSION,
  pages: Array.from({ length: 8 }, () => ({ text: `תמר ודיני רצו לצייר ולשחק. ${'הציור נשאר על השולחן ליד הכיסא והן הסתכלו בו וצחקו יחד. '.repeat(5)}` })),
  childGoal: 'תמר רוצה לשחק', companionWant: 'דיני רוצה לצייר', comicPromise: 'משחק משותף', ending: 'הן ממשיכות לשחק',
  pageMap: Array.from({ length: 8 }, (_, i) => ({ location: 'חצר דמיונית', transitionReason: 'המשחק נמשך', childAction: 'תמר מציירת',
    companionAction: 'דיני משחקת', consequence: 'המשחק נמשך', continuity: 'הציור על השולחן', factIds: i ? [] : [stage === 'author' ? SLIP : FACT] })),
  resilienceMoments: [{ page: 4, childChoice: 'תמר בוחרת לשחק', whatHelps: 'הציור משותף' }],
  ...(stage === 'editor' ? { editorChanges: ['Corrected the page map fact id.'] } : {}) });

async function heldRepairParent() {
  const s = await engineTestDb(); stores.push(s);
  const objects = new Map<string, Buffer>();
  const storage: EnginePrivateStorage = { put: async (key, bytes) => { objects.set(key, bytes); }, read: async key => objects.get(key)!,
    sign: async () => { throw Error('not_used'); } };
  for (const [key, value] of Object.entries({ ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv() })) vi.stubEnv(key, value);
  vi.stubEnv('ENGINE_SITE_QA_PAYMENT', 'fake'); vi.stubEnv('GENERATION_SECRET', 'SYNTHETIC_ONLY');
  const deploy = (p: EngineSpendPolicy, deployment: string) => {
    vi.stubEnv('ENGINE_SITE_SOURCE_REVISION', p.sourceRevision); vi.stubEnv('VERCEL_GIT_COMMIT_SHA', p.sourceRevision);
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', deployment); vi.stubEnv('ENGINE_SITE_SPEND_POLICY', JSON.stringify(p));
  };
  deploy(policy, 'dpl_syntheticOld');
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
    } else { posts.editor++; if (body.text.format.name === 'synthetic_board') output = {}; }
    return json({ id: `resp_synthetic_${responses++}`, model: 'gpt-6.1-sol', service_tier: 'default', status: 'completed',
      usage: { input_tokens: 100, output_tokens: 100 }, output_text: JSON.stringify(output) });
  });
  const ports = { fetch: fetch as unknown as typeof globalThis.fetch, openAIKey: () => 'SYNTHETIC_ONLY', anthropicKey: () => 'SYNTHETIC_ONLY' };
  let admitted: Awaited<ReturnType<typeof prepareEngineStorySource>> | undefined;
  const beforeReadings = async (runtime: EngineRuntime) => {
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
  const ledger = () => s.db.atomicOperationReceipt.findMany({ where: { orderId, kind: { in: ['engine_site_call_claim_v1', 'engine_site_call_result_v1'] } } });
  const park = async (lastError: string) => {
    const parked = await checkpoint();
    parked.phase = 'operator'; parked.waiting = null; parked.recovery = undefined;
    await s.db.order.update({ where: { id: orderId }, data: { status: 'needs_human_qa', manualReviewRequired: true,
      deliveryHoldReason: 'engine_site_hold:infrastructure', lastError } });
    await s.db.generationJob.update({ where: { orderId }, data: { currentStage: 'engine_site_operator', lockedBy: null, leaseExpiresAt: null,
      pipelineCache: { engineSite: parked } } });
    return checkpoint();
  };
  const fence = async () => (await s.db.order.findUniqueOrThrow({ where: { id: orderId } })).deliveryFenceVersion;

  // Generation 1: author + editor, stop before the readings (parked as the operator infrastructure hold).
  expect((await drive(beforeReadings, () => false))?.kind).toBe('held');
  const original = await park(STORY_REVIEW_PARENT_HOLD);
  deploy(middle, 'dpl_syntheticMid');
  vi.stubEnv('ENGINE_SITE_QA_STORY_REVIEW_CONTINUATION', JSON.stringify({ version: STORY_REVIEW_CONTINUATION, orderId,
    sourceRevision: middle.sourceRevision, expectedDeliveryFence: await fence(), parentAuthoritySha256: authorityDigest(original.authority),
    parentCheckpointSha256: canonicalHash(original), parentLedgerSha256: storyContinuationLedgerPin(await ledger()),
    originalPaymentSha256: canonicalHash(payment), expiresAt: Date.now() + 120_000 }));
  const midDispatch = (await activateEngineStoryReviewContinuation(s.db, () => storage, orderId, s.parent.id, syntheticQaOrigin)).dispatch;
  // Generation 2: both readings settle; then the storyboard preparation refuses before any storyboard call (parked as the live hold).
  await drive(reading, () => !!admitted);
  expect(admitted?.readings).toHaveLength(2);
  admitted = undefined;
  const parent = await park(STORYBOARD_PARENT_HOLD);
  expect(Object.keys(parent.calls).sort()).toEqual(['story_author', 'story_comparison', 'story_editor', 'story_final_review']);
  const oldLedger = storyContinuationLedgerPin(await ledger());
  const grant = { version: STORYBOARD_CONTINUATION, orderId, sourceRevision: next.sourceRevision, expectedDeliveryFence: await fence(),
    parentAuthoritySha256: authorityDigest(parent.authority), parentCheckpointSha256: canonicalHash(parent),
    parentLedgerSha256: oldLedger, originalPaymentSha256: canonicalHash(payment), expiresAt: Date.now() + 120_000 };
  // Generation 3: the storyboard successor deployment.
  deploy(next, 'dpl_syntheticNew');
  const configure = (value: Record<string, unknown> = grant) => vi.stubEnv('ENGINE_SITE_QA_STORYBOARD_CONTINUATION', JSON.stringify(value));
  configure();
  const boardDispatch = (await activateEngineStoryboardContinuation(s.db, () => storage, orderId, s.parent.id, syntheticQaOrigin)).dispatch;
  // Generation 3: the readings are carried, then the first planner answer settles; the repair request is refused by a size fence (parked
  // as the live hold, engine_storyboard_packet_limit) before any repair claim.
  await drive(reading, () => !!admitted);
  admitted = undefined;
  let boardPosted = 0;
  const board = async (runtime: EngineRuntime, authority = runtime.checkpoint.authority) => {
    const before = posts.editor;
    await runtime.call(prepareEngineResponse(authority, 'initial_storyboard', BOARD_BODY, x => x, ports));
    boardPosted += posts.editor - before;
    throw Error('synthetic_repair_wire_limit');
  };
  await drive(board, () => false);
  const boardParent = await park(STORYBOARD_REPAIR_PARENT_HOLD);
  expect(Object.keys(boardParent.calls).sort()).toEqual(['initial_storyboard', 'story_author', 'story_comparison', 'story_editor', 'story_final_review']);
  const boardLedger = storyContinuationLedgerPin(await ledger());
  const repairGrant = { version: STORYBOARD_REPAIR_CONTINUATION, orderId, sourceRevision: last.sourceRevision, expectedDeliveryFence: await fence(),
    parentAuthoritySha256: authorityDigest(boardParent.authority), parentCheckpointSha256: canonicalHash(boardParent),
    parentLedgerSha256: boardLedger, originalPaymentSha256: canonicalHash(payment), expiresAt: Date.now() + 120_000 };
  // Generation 4: the storyboard-repair successor deployment (its profile carries the measured repair capacity).
  deploy(last, 'dpl_syntheticLast');
  const configureRepair = (value: Record<string, unknown> = repairGrant) => vi.stubEnv('ENGINE_SITE_QA_STORYBOARD_REPAIR_CONTINUATION', JSON.stringify(value));
  configureRepair();
  const activate = (actor = s.parent.id) => activateEngineStoryboardRepairContinuation(s.db, () => storage, orderId, actor, syntheticQaOrigin);
  return { ...s, storage, original, storyParent: parent, boardParent, payment, midDispatch, boardDispatch, boardLedger, ledger, repairGrant, configure: configureRepair,
    activate, checkpoint, posts, drive, reading, board, boardPosted: () => boardPosted, admitted: () => admitted };
}

describe('storyboard-repair successor on the same held order (four authority generations, inherits the storyboard successor)', () => {
  it('re-derives all five settled calls under the authorities that bought them; the successor owns the repair slot on', async () => {
    const s = await heldRepairParent();
    expect({ ...s.posts }).toEqual({ author: 1, editor: 2, readings: 2 });
    const start = await s.activate();
    expect(start).toMatchObject({ orderId, runnable: true, dispatch: { deploymentId: 'dpl_syntheticLast' } });
    expect(await s.activate()).toEqual(start);
    // Only the newest dispatch runs the order; every older deployment is closed. The storyboard successor's record is kept, not replaced.
    expect(await matchesEngineQaQueuePayment(s.db, orderId, start.dispatch)).toBe(true);
    for (const old of [s.boardDispatch, s.midDispatch, s.payment]) expect(await matchesEngineQaQueuePayment(s.db, orderId, old)).toBe(false);
    expect(await readStoryboardContinuationRecord(s.db, orderId)).toMatchObject({ authority: { storyboardContinuation: s.boardParent.authority.storyboardContinuation } });
    const successor = await s.checkpoint();
    expect(successor.storyboardRepairParentAuthority).toEqual(s.boardParent.authority);
    expect(successor.storyboardParentAuthority).toEqual(s.storyParent.authority);
    expect(successor.storyReviewParentAuthority).toEqual(s.original.authority);
    expect(successor.calls).toEqual(s.boardParent.calls);
    expect(successor.authority.budget).toEqual(s.boardParent.authority.budget);
    expect(successor.authority.storyboardContinuation).toEqual(s.boardParent.authority.storyboardContinuation);
    expect(successor.authority.storyReviewContinuation).toEqual(s.boardParent.authority.storyReviewContinuation);
    expect(successor.authority.storyboardRepairCapacityPolicy).toBe(STORYBOARD_REPAIR_CAPACITY);
    // The held generation can claim nothing more; the successor cannot reserve any carried slot again.
    const repair = s.boardParent.authority.budget.steps.find(slot => slot.id === 'initial_storyboard_repair_1')!;
    await expect(reserveEngineCall(s.db, { authority: s.boardParent.authority, call: { step: repair.id, wireSha256: '1'.repeat(64),
      maximumMicroUsd: repair.maximumMicroUsd } })).rejects.toThrow('engine_storyboard_repair_continuation_parent_closed');
    for (const step of ['story_author', 'story_final_review', 'initial_storyboard']) {
      const slot = s.boardParent.authority.budget.steps.find(candidate => candidate.id === step)!;
      await expect(reserveEngineCall(s.db, { authority: successor.authority, call: { step, wireSha256: '1'.repeat(64),
        maximumMicroUsd: slot.maximumMicroUsd } })).rejects.toThrow();
    }
    // The durable story path and the first planner call (rebuilt with the held authority) buy nothing.
    await s.drive(s.reading, () => !!s.admitted());
    expect(s.admitted()?.readings).toHaveLength(2);
    const before = { ...s.posts };
    await s.drive(runtime => s.board(runtime, runtime.checkpoint.storyboardRepairParentAuthority!), () => false);
    expect({ ...s.posts }).toEqual(before);
    expect(storyContinuationLedgerPin(await s.ledger())).toBe(s.boardLedger);
    const after = await s.checkpoint();
    const digests = Object.fromEntries(await Promise.all(['story_author', 'story_editor', 'story_final_review', 'story_comparison', 'initial_storyboard']
      .map(async step => [step, (await readEngineCallResult(s.db, after.authority, step))?.authoritySha256])));
    expect(digests).toEqual({ story_author: authorityDigest(s.original.authority), story_editor: authorityDigest(s.original.authority),
      story_final_review: authorityDigest(s.storyParent.authority), story_comparison: authorityDigest(s.storyParent.authority),
      initial_storyboard: authorityDigest(s.boardParent.authority) });
    expect(await inspectEngineOrderMeter(s.db, after.authority)).toMatchObject({ logicalCalls: 5, pendingCalls: 0, failedCalls: 0 });
    // The repair slot is the successor's own claim.
    await reserveEngineCall(s.db, { authority: after.authority, call: { step: repair.id, wireSha256: '2'.repeat(64), maximumMicroUsd: repair.maximumMicroUsd } });
    const claim = await s.db.atomicOperationReceipt.findUnique({ where: { operationKey: `engine-site/v1/${orderId}/call/initial_storyboard_repair_1/claim` } });
    expect((claim!.result as { value: { authoritySha256: string } }).value.authoritySha256).toBe(authorityDigest(after.authority));
  });

  it('a first planner call rebuilt under the SUCCESSOR authority (not its buyer) is refused; nothing is bought', async () => {
    const s = await heldRepairParent();
    await s.activate();
    await s.drive(s.reading, () => !!s.admitted());
    const before = { ...s.posts };
    const result = await s.drive(runtime => s.board(runtime), () => false);
    expect(result?.kind).toBe('held');
    expect({ ...s.posts }).toEqual(before);
  });

  it('refuses a different operator, a stale or expired grant, a changed checkpoint, ledger or payment, changing nothing', async () => {
    const s = await heldRepairParent();
    const order = await s.db.order.findUniqueOrThrow({ where: { id: orderId } });
    await expect(s.activate('wrong_actor')).rejects.toThrow('engine_storyboard_repair_continuation_unavailable');
    s.configure({ ...s.repairGrant, expiresAt: Date.now() - 1 });
    await expect(s.activate()).rejects.toThrow('engine_storyboard_repair_continuation_unavailable');
    s.configure({ ...s.repairGrant, expectedDeliveryFence: s.repairGrant.expectedDeliveryFence + 1 });
    await expect(s.activate()).rejects.toThrow('engine_storyboard_repair_continuation_hold_changed');
    s.configure({ ...s.repairGrant, parentCheckpointSha256: '0'.repeat(64) });
    await expect(s.activate()).rejects.toThrow('engine_storyboard_repair_continuation_hold_changed');
    s.configure({ ...s.repairGrant, parentLedgerSha256: '0'.repeat(64) });
    await expect(s.activate()).rejects.toThrow('engine_storyboard_repair_continuation_parent_ledger_changed');
    s.configure({ ...s.repairGrant, originalPaymentSha256: '0'.repeat(64) });
    await expect(s.activate()).rejects.toThrow('engine_storyboard_repair_continuation_parent_changed');
    s.configure({ ...s.repairGrant, parentAuthoritySha256: authorityDigest(s.storyParent.authority) });
    await expect(s.activate()).rejects.toThrow('engine_storyboard_repair_continuation_parent_changed');
    expect(await readStoryboardRepairContinuationRecord(s.db, orderId)).toBeNull();
    expect(await s.checkpoint()).toEqual(s.boardParent);
    expect(await s.db.order.findUniqueOrThrow({ where: { id: orderId } })).toEqual(order);
    expect(storyboardRepairHoldMatches({ ...s.boardParent, calls: { ...s.boardParent.calls,
      initial_storyboard: { ...s.boardParent.calls.initial_storyboard, settled: false } } }, s.repairGrant)).toBe(false);
  });

  it('two concurrent activations publish exactly one successor; a retry after publication returns the same successor', async () => {
    const s = await heldRepairParent();
    const [a, b] = await Promise.allSettled([s.activate(), s.activate()]);
    const fulfilled = [a, b].filter(r => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof s.activate>>>[];
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    expect(await s.db.atomicOperationReceipt.findMany({ where: { orderId, kind: 'engine_site_storyboard_repair_continuation_v1' } })).toHaveLength(1);
    expect((await s.activate()).epoch).toBe(fulfilled[0].value.epoch);
  });
});
describe('the classified storyboard view, from the server flag to the same-order activation', () => {
  type Button = { children: ReactNode; onClick?: () => void; disabled?: boolean };
  const label = (c: ReactNode): string => typeof c === 'string' || typeof c === 'number' ? String(c) : Array.isArray(c) ? c.map(label).join('')
    : isValidElement<{ children?: ReactNode }>(c) ? label(c.props.children) : '';
  const buttons = (node: ReactNode): Button[] => Array.isArray(node) ? node.flatMap(buttons) : !isValidElement<{ children?: ReactNode }>(node) ? []
    : node.type === 'button' ? [node.props as Button] : buttons(node.props.children);
  const target = 'להמשיך את אותה הזמנה לתיקון לוח האיורים';

  it('the real operator view flags the held order, the storyboard view renders the one button, and its click activates the successor', async () => {
    const s = await heldRepairParent();
    const ports: EngineOperatorPorts = { db: s.db, enabled: true, parent: async () => s.parent, operatorIds: [s.parent.id], fulfillmentEnabled: true,
      storage: () => s.storage, fulfillment: () => { throw Error('unexpected_fulfillment'); } } as EngineOperatorPorts;
    const url = `${syntheticQaOrigin}/api/engine-site/v1/review/${orderId}`;
    const view = await (await handleEngineOperator(new NextRequest(url), orderId, ports)).json();
    expect(view).toMatchObject({ kind: 'infrastructure', code: STORYBOARD_REPAIR_PARENT_HOLD, qualityHoldDomain: 'storyboard', storyboardRepairContinuationAvailable: true });
    expect(engineQualityHoldDomain(view.code)).toBe('storyboard');
    expect(view.storyboardContinuationAvailable).toBeUndefined();
    // The actual component with that exact server view: one enabled button, no generic resume, no other continuation.
    const render = (busy = false) => {
      vi.stubGlobal('React', React);
      vi.mocked(React.useState).mockReset().mockReturnValueOnce([view, vi.fn()]).mockReturnValueOnce(['', vi.fn()])
        .mockReturnValueOnce(['', vi.fn()]).mockReturnValueOnce([busy, vi.fn()]);
      return buttons(PersonalBookReview({ orderId }));
    };
    const shown = render(), matched = shown.filter(b => label(b.children).trim() === target);
    expect(matched).toHaveLength(1);
    expect(matched[0].disabled).toBe(false);
    expect(shown.map(b => label(b.children).trim())).not.toContain('להמשיך את אותה הזמנה לתכנון האיורים');
    expect(shown.map(b => label(b.children).trim())).not.toContain('המשך במסלול הרגיל');
    // The click posts exactly the named action to the real handler, which publishes the one successor for this order.
    const posted: unknown[] = [], assign = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
      posted.push(JSON.parse(String(init.body)));
      // As a browser sends it: a same-origin POST carries its Origin.
      const response = await handleEngineOperator(new NextRequest(`${syntheticQaOrigin}${path}`, { ...init,
        headers: { ...(init.headers as Record<string, string>), origin: syntheticQaOrigin } } as ConstructorParameters<typeof NextRequest>[1]), orderId, ports);
      if (!response.ok) posted.push({ status: response.status, body: await response.clone().text() });
      return response;
    }));
    vi.stubGlobal('window', { location: { assign } });
    matched[0].onClick?.();
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(`/personal/orders/${orderId}`));
    expect(posted).toEqual([{ action: 'continue_storyboard_repair' }]);
    expect(queue.send).toHaveBeenCalledTimes(1);
    const [queued, dispatch] = queue.send.mock.calls[0] as unknown as [string, { deploymentId: string }];
    expect(queued).toBe(orderId);
    expect(dispatch).toMatchObject({ deploymentId: 'dpl_syntheticLast' });
    const successor = await s.checkpoint();
    expect(successor.authority.storyboardRepairContinuation).toMatchObject({ parentAuthoritySha256: authorityDigest(s.boardParent.authority) });
    expect(await s.db.order.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ status: 'generating', deliveryHoldReason: null });
    // While busy the button is disabled and posts nothing; once published the server no longer offers it.
    const before = posted.length;
    render(true).find(b => label(b.children).trim() === target)?.onClick?.();
    expect(posted).toHaveLength(before);
  });
});