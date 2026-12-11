import { afterEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { isValidElement, type ReactNode } from 'react';
import { NextRequest } from 'next/server';
import { handleEngineOperator, type EngineOperatorPorts } from '../operator-http';
import { PersonalBookReview } from '@/app/personal/review/[orderId]/review';
import { engineQualityHoldDomain } from '../contract';
import { QUALITY_CATEGORIES } from '@/lib/local-preview-quality';
import { AUDITION_PIXEL_OUTPUT_LIMIT, PAGE_DELIVERY_LADDER, PAGE_REDRAW_RECOVERY, SAVED_PAGE_RECOVERY } from '@/lib/personal-wizard/saved-page-recovery-policy';

const queue = vi.hoisted(() => ({ send: vi.fn(async () => {}) }));
vi.mock('../qa-queue', () => ({ enqueueEngineQaOrder: queue.send }));
vi.mock('react', async importOriginal => {
  const original = await importOriginal<typeof import('react')>();
  return { ...original, useEffect: vi.fn(), useState: vi.fn(original.useState) };
});
import { engineTestDb } from './engine-test-db';
import { loadEngineOrderSnapshot, startEnginePersonalJob } from '../personal-jobs';
import { enginePolicyDigest, type EngineSpendPolicy } from '../platform-policy';
import { parseEngineCheckpoint, runEngineDurableInvocation, type EngineRuntime, type PreparedEngineCall } from '../durable-worker';
import type { EnginePrivateStorage } from '../private-storage';
import { prepareEngineOrder, resolveEngineWizardOptions } from '../personal-orders';
import { syntheticEngineActivationEnv, syntheticEngineQaEnv, syntheticQaOrigin } from './synthetic-order';
import { authorityDigest } from '../contract';
import { prepareEngineStorySource } from '../story-preparation';
import { engineCallAuthorityDigest as engineCallAuthorityDigestOf, inspectEngineOrderMeter, readEngineCallResult, recordEngineCallPending, reserveEngineCall } from '../order-meter';
import { canonicalHash } from '@/lib/canonical-json';
import { persistEnginePrivateAsset } from '../private-assets';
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
import { engineErrorChain } from '../failure-diagnosis';
import { ENGINE_RESPONSES_OUTPUT_LIMIT } from '../story-comparison-retry-policy';
import { activateEngineStoryboardRepairContinuation, storyboardRepairHoldMatches } from '../storyboard-repair-continuation';
import { STORYBOARD_REPAIR_CONTINUATION, STORYBOARD_REPAIR_PARENT_HOLD } from '../storyboard-repair-continuation-policy';
import { readStoryboardRepairContinuationRecord } from '../storyboard-repair-continuation-record';
import { STORYBOARD_REPAIR_CAPACITY, STORYBOARD_SPAN_CAPACITY } from '../local-trial-recovery-policy';
import { activateEngineSameOrderContinuation, sameOrderHoldMatches } from '../same-order-continuation';
import { SAME_ORDER_CONTINUATION, sameOrderContinuationGrantSchema } from '../same-order-continuation-policy';
import { STORYBOARD_POPULATION_SUPPLEMENT } from '@/lib/personal-wizard/storyboard-population-supplement-policy';
import { MATERIAL_EVIDENCE_SPAN_RANGE } from '@/lib/personal-wizard/storyboard-material-function';
import { latestSameOrderGeneration, readSameOrderContinuationRecord } from '../same-order-continuation-record';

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

async function startPaidQaOrder(initialPolicy = policy) {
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
  deploy(initialPolicy, 'dpl_syntheticOld');
  const qa = prepareEngineOrder({ ...orderInput(), fictionalQa: true }, s.parent, resolveEngineWizardOptions());
  await s.pg.query('UPDATE "WizardSession" SET "sessionId"=$1,data=$2 WHERE id=$3',
    [qa.sessionId, JSON.stringify({ ...qa.snapshot, inputSha256: qa.inputSha256 }), 'synthetic_session']);
  await s.pg.exec('ALTER TABLE "Order" ADD COLUMN "paymentId" text, ADD COLUMN "userId" text, ADD COLUMN "selectedVoice" text, ADD COLUMN "checkoutAttemptToken" text, ADD COLUMN "checkoutAttemptAt" timestamptz');
  await s.pg.query('UPDATE "Order" SET status=$1,"paymentProvider"=NULL,"paymeTransactionId"=NULL,"userId"=$2,"selectedVoice"=$3,data=data || $4::jsonb WHERE id=$5',
    ['pending_payment', s.parent.id, 'dad_v2', JSON.stringify({ storySourceHash: qa.inputSha256, selectedVoice: 'dad_v2' }), orderId]);
  const payment = { version: 'vercel-qa-queue/v1' as const, deploymentId: 'dpl_syntheticOld', policySha256: enginePolicyDigest(initialPolicy) };
  await confirmEngineQaFakePayment(s.db, orderId, s.parent.id, payment);
  await startEnginePersonalJob(s.db, orderId, initialPolicy);
  return { ...s, storage, objects, deploy, payment };
}

async function heldRepairParent() {
  const s = await startPaidQaOrder();
  const { storage, deploy, payment } = s;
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
    // A known output cut (charged, incomplete): the shape the live bound repair returned.
    if (body.text.format.name === 'synthetic_cutoff') return json({ id: `resp_synthetic_${responses++}`, status: 'incomplete', error: null, model: 'gpt-6.1-sol',
      service_tier: 'default', incomplete_details: { reason: 'max_output_tokens' }, max_output_tokens: body.max_output_tokens, usage: { input_tokens: 100, output_tokens: 2000 } });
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
    activate, checkpoint, posts, drive, reading, board, boardPosted: () => boardPosted, admitted: () => admitted, ports, park, fence, deploy };
}


const REPAIR_TAIL = ['initial_storyboard_repair_1', 'initial_storyboard_repair_1_review'] as const;
// Generation 4 (the storyboard-repair successor) settles repair 1 and its review on the real durable path, then its second repair request is
// refused before any claim (parked as the live hold, engine_storyboard_packet_limit). Generation 5 is the generic chain's first entry.
async function heldChainParent() {
  const s = await heldRepairParent();
  const repairDispatch = (await s.activate()).dispatch;
  const tail = async (runtime: EngineRuntime) => {
    await runtime.call(prepareEngineResponse(runtime.checkpoint.storyboardRepairParentAuthority!, 'initial_storyboard', BOARD_BODY, x => x, s.ports));
    for (const step of REPAIR_TAIL) await runtime.call(prepareEngineResponse(runtime.checkpoint.authority, step, BOARD_BODY, x => x, s.ports));
    throw Error('synthetic_second_repair_body_limit');
  };
  await s.drive(tail, () => false);
  const gen4 = await s.park('engine_storyboard_packet_limit');
  const parentSteps = Object.keys(gen4.calls).sort();
  expect(parentSteps).toEqual(['initial_storyboard', ...REPAIR_TAIL, 'story_author', 'story_comparison', 'story_editor', 'story_final_review'].sort());
  const chainLedger = storyContinuationLedgerPin(await s.ledger());
  const grant = { version: SAME_ORDER_CONTINUATION, generation: 1, orderId, sourceRevision: 'e'.repeat(40), expectedDeliveryFence: await s.fence(),
    parentHold: 'engine_storyboard_packet_limit' as const, parentSteps, ownedSteps: [...REPAIR_TAIL] as string[],
    parentAuthoritySha256: authorityDigest(gen4.authority), parentCheckpointSha256: canonicalHash(gen4), parentLedgerSha256: chainLedger,
    originalPaymentSha256: canonicalHash(s.payment), expiresAt: Date.now() + 120_000 };
  // Generation 5's deployment: its profile adds the storyboard span capacity.
  const spanPolicy = { ...last, sourceRevision: 'e'.repeat(40), engineProfile: { ...last.engineProfile!, storyboardSpanCapacityPolicy: STORYBOARD_SPAN_CAPACITY } };
  s.deploy(spanPolicy, 'dpl_syntheticSpan');
  const configureChain = (value: Record<string, unknown> = grant) => vi.stubEnv('ENGINE_SITE_QA_SAME_ORDER_CONTINUATION', JSON.stringify(value));
  configureChain();
  const activateChain = (actor = s.parent.id) => activateEngineSameOrderContinuation(s.db, () => s.storage, orderId, actor, syntheticQaOrigin);
  return { ...s, gen4, parentSteps, chainLedger, grant, repairDispatch, spanPolicy, tail, configureChain, activateChain };
}

describe('generic same-order chain, generation 5 (seven immutable calls, the observed packet-limit hold)', () => {
  it('appends one binding; seven receipts stay under their buyers with zero re-posts; the successor owns the second repair slot on', async () => {
    const s = await heldChainParent();
    const posted = { ...s.posts };
    const start = await s.activateChain();
    expect(start).toMatchObject({ orderId, runnable: true, dispatch: { deploymentId: 'dpl_syntheticSpan' } });
    expect(await s.activateChain()).toEqual(start);
    expect(await latestSameOrderGeneration(s.db, orderId)).toBe(1);
    // Only the newest dispatch runs the order; every earlier one is closed. Every earlier record is kept, never replaced.
    expect(await matchesEngineQaQueuePayment(s.db, orderId, start.dispatch)).toBe(true);
    for (const old of [s.repairDispatch, s.boardDispatch, s.midDispatch, s.payment]) expect(await matchesEngineQaQueuePayment(s.db, orderId, old)).toBe(false);
    expect(await readStoryboardRepairContinuationRecord(s.db, orderId)).not.toBeNull();
    expect(await readStoryboardContinuationRecord(s.db, orderId)).not.toBeNull();
    const successor = await s.checkpoint();
    expect(successor.sameOrderParentAuthorities).toEqual([s.gen4.authority]);
    expect(successor.storyboardRepairParentAuthority).toEqual(s.gen4.storyboardRepairParentAuthority);
    expect(successor.storyboardParentAuthority).toEqual(s.gen4.storyboardParentAuthority);
    expect(successor.storyReviewParentAuthority).toEqual(s.gen4.storyReviewParentAuthority);
    expect(successor.calls).toEqual(s.gen4.calls);
    expect(successor.authority.budget).toEqual(s.gen4.authority.budget);
    expect(successor.authority.storyboardRepairContinuation).toEqual(s.gen4.authority.storyboardRepairContinuation);
    expect(successor.authority.storyboardSpanCapacityPolicy).toBe(STORYBOARD_SPAN_CAPACITY);
    expect(successor.authority.sameOrderContinuations).toMatchObject([{ generation: 1, ownedSteps: [...REPAIR_TAIL],
      parentHold: 'engine_storyboard_packet_limit', parentAuthoritySha256: authorityDigest(s.gen4.authority) }]);
    // Generation 4 can claim nothing more; the successor can never reserve any of the seven again.
    const repair2 = s.gen4.authority.budget.steps.find(slot => slot.id === 'initial_storyboard_repair_2')!;
    await expect(reserveEngineCall(s.db, { authority: s.gen4.authority, call: { step: repair2.id, wireSha256: '1'.repeat(64),
      maximumMicroUsd: repair2.maximumMicroUsd } })).rejects.toThrow('engine_same_order_continuation_parent_closed');
    for (const step of s.parentSteps) {
      const slot = s.gen4.authority.budget.steps.find(candidate => candidate.id === step)!;
      await expect(reserveEngineCall(s.db, { authority: successor.authority, call: { step, wireSha256: '1'.repeat(64),
        maximumMicroUsd: slot.maximumMicroUsd } })).rejects.toThrow();
    }
    // The real durable path rebuilds every carried call with its buyer and buys nothing.
    await s.drive(s.reading, () => !!s.admitted());
    const rebuild = async (runtime: EngineRuntime) => {
      await runtime.call(prepareEngineResponse(runtime.checkpoint.storyboardRepairParentAuthority!, 'initial_storyboard', BOARD_BODY, x => x, s.ports));
      for (const step of REPAIR_TAIL) await runtime.call(prepareEngineResponse(runtime.checkpoint.sameOrderParentAuthorities![0], step, BOARD_BODY, x => x, s.ports));
      throw Error('synthetic_stop_after_carried');
    };
    await s.drive(rebuild, () => false);
    expect({ ...s.posts }).toEqual(posted);
    expect(storyContinuationLedgerPin(await s.ledger())).toBe(s.chainLedger);
    const after = await s.checkpoint();
    const digests = Object.fromEntries(await Promise.all(s.parentSteps.map(async step => [step, (await readEngineCallResult(s.db, after.authority, step))?.authoritySha256])));
    expect(digests).toEqual({ story_author: authorityDigest(s.original.authority), story_editor: authorityDigest(s.original.authority),
      story_final_review: authorityDigest(s.storyParent.authority), story_comparison: authorityDigest(s.storyParent.authority),
      initial_storyboard: authorityDigest(s.boardParent.authority),
      initial_storyboard_repair_1: authorityDigest(s.gen4.authority), initial_storyboard_repair_1_review: authorityDigest(s.gen4.authority) });
    expect(await inspectEngineOrderMeter(s.db, after.authority)).toMatchObject({ logicalCalls: 7, pendingCalls: 0, failedCalls: 0 });
    await reserveEngineCall(s.db, { authority: after.authority, call: { step: repair2.id, wireSha256: '2'.repeat(64), maximumMicroUsd: repair2.maximumMicroUsd } });
    const claim = await s.db.atomicOperationReceipt.findUnique({ where: { operationKey: `engine-site/v1/${orderId}/call/initial_storyboard_repair_2/claim` } });
    expect((claim!.result as { value: { authoritySha256: string } }).value.authoritySha256).toBe(authorityDigest(after.authority));
  });

  it('a carried repair call rebuilt under the SUCCESSOR authority (not its buyer) is refused; nothing is bought', async () => {
    const s = await heldChainParent();
    await s.activateChain();
    const posted = { ...s.posts };
    const result = await s.drive(async runtime => {
      await runtime.call(prepareEngineResponse(runtime.checkpoint.authority, 'initial_storyboard_repair_1', BOARD_BODY, x => x, s.ports));
    }, () => false);
    expect(result?.kind).toBe('held');
    expect({ ...s.posts }).toEqual(posted);
  });

  it('the grant is one-use and specific: actor, expiry, fence, checkpoint, ledger, payment, call set, owned set, hold and generation', async () => {
    const s = await heldChainParent();
    const order = await s.db.order.findUniqueOrThrow({ where: { id: orderId } });
    await expect(s.activateChain('wrong_actor')).rejects.toThrow('engine_same_order_continuation_unavailable');
    const refusals: [Record<string, unknown>, string][] = [
      [{ expiresAt: Date.now() - 1 }, 'engine_same_order_continuation_unavailable'],
      [{ sourceRevision: 'f'.repeat(40) }, 'engine_same_order_continuation_unavailable'],
      [{ expectedDeliveryFence: s.grant.expectedDeliveryFence + 1 }, 'engine_same_order_continuation_hold_changed'],
      [{ parentCheckpointSha256: '0'.repeat(64) }, 'engine_same_order_continuation_hold_changed'],
      [{ parentSteps: s.parentSteps.filter(step => step !== 'initial_storyboard_repair_1_review') }, 'engine_same_order_continuation_hold_changed'],
      [{ parentHold: 'engine_storyboard_preparation_refused' }, 'engine_same_order_continuation_hold_changed'],
      [{ generation: 2 }, 'engine_same_order_continuation_hold_changed'],
      [{ ownedSteps: ['initial_storyboard_repair_1'] }, 'engine_same_order_continuation_parent_changed'],
      [{ parentLedgerSha256: '0'.repeat(64) }, 'engine_same_order_continuation_parent_ledger_changed'],
      [{ originalPaymentSha256: '0'.repeat(64) }, 'engine_same_order_continuation_parent_changed'],
      [{ parentAuthoritySha256: authorityDigest(s.boardParent.authority) }, 'engine_same_order_continuation_parent_changed'],
    ];
    for (const [change, code] of refusals) {
      s.configureChain({ ...s.grant, ...change });
      await expect(s.activateChain(), JSON.stringify(change)).rejects.toThrow(code);
    }
    expect(await readSameOrderContinuationRecord(s.db, orderId, 1)).toBeNull();
    expect(await s.checkpoint()).toEqual(s.gen4);
    expect(await s.db.order.findUniqueOrThrow({ where: { id: orderId } })).toEqual(order);
    expect(storyContinuationLedgerPin(await s.ledger())).toBe(s.chainLedger);
    expect(sameOrderHoldMatches(s.gen4, s.grant)).toBe(true);
  });

  it('a later generation that owns ZERO new calls (another deterministic pre-claim hold) keeps every paid call and the exact same ledger', async () => {
    const s = await heldChainParent();
    await s.activateChain();
    // Generation 5's deployment stops before any claim of its own: parked on the same named hold, nothing bought.
    const gen5 = await s.park('engine_storyboard_packet_limit');
    expect(Object.keys(gen5.calls).sort()).toEqual(s.parentSteps);
    const grant6 = { ...s.grant, generation: 2, sourceRevision: '9'.repeat(40), expectedDeliveryFence: await s.fence(), ownedSteps: [],
      parentAuthoritySha256: authorityDigest(gen5.authority), parentCheckpointSha256: canonicalHash(gen5),
      parentLedgerSha256: storyContinuationLedgerPin(await s.ledger()) };
    expect(grant6.parentLedgerSha256).toBe(s.chainLedger);
    s.deploy({ ...s.spanPolicy, sourceRevision: '9'.repeat(40) }, 'dpl_syntheticZero');
    s.configureChain(grant6);
    const start = await s.activateChain();
    expect(start.dispatch.deploymentId).toBe('dpl_syntheticZero');
    const gen6 = await s.checkpoint();
    expect(gen6.authority.sameOrderContinuations?.map(b => [b.generation, b.ownedSteps])).toEqual([[1, [...REPAIR_TAIL]], [2, []]]);
    expect(gen6.sameOrderParentAuthorities).toEqual([s.gen4.authority, gen5.authority]);
    expect(storyContinuationLedgerPin(await s.ledger())).toBe(s.chainLedger);
    for (const step of s.parentSteps)
      expect(engineCallAuthorityDigestOf(gen6.authority, step)).toBe(engineCallAuthorityDigestOf(gen5.authority, step));
    const repair2 = gen6.authority.budget.steps.find(slot => slot.id === 'initial_storyboard_repair_2')!;
    await expect(reserveEngineCall(s.db, { authority: gen5.authority, call: { step: repair2.id, wireSha256: '1'.repeat(64),
      maximumMicroUsd: repair2.maximumMicroUsd } })).rejects.toThrow('engine_same_order_continuation_parent_closed');
    expect(await matchesEngineQaQueuePayment(s.db, orderId, start.dispatch)).toBe(true);
  });

  it('generation 2 continues the observed compiler stop after repair 2 (stop #4): it owns ONLY repair 2; the review is its own claim', async () => {
    const s = await heldChainParent();
    await s.activateChain();
    // Generation 5 rebuilds the seven carried calls under their buyers, buys repair 2 itself, then the compiler refuses its answer before any
    // review claim (parked as the live hold, engine_storyboard_preparation_refused).
    const tail = async (runtime: EngineRuntime) => {
      await runtime.call(prepareEngineResponse(runtime.checkpoint.storyboardRepairParentAuthority!, 'initial_storyboard', BOARD_BODY, x => x, s.ports));
      for (const step of REPAIR_TAIL) await runtime.call(prepareEngineResponse(runtime.checkpoint.sameOrderParentAuthorities![0], step, BOARD_BODY, x => x, s.ports));
      await runtime.call(prepareEngineResponse(runtime.checkpoint.authority, 'initial_storyboard_repair_2', BOARD_BODY, x => x, s.ports));
      throw Error('synthetic_material_function');
    };
    await s.drive(tail, () => false);
    const gen5 = await s.park('engine_storyboard_preparation_refused');
    const steps = Object.keys(gen5.calls).sort();
    expect(steps).toEqual([...s.parentSteps, 'initial_storyboard_repair_2'].sort());
    const ledger5 = storyContinuationLedgerPin(await s.ledger());
    expect(ledger5).not.toBe(s.chainLedger);
    const grant2 = { ...s.grant, generation: 2, sourceRevision: '8'.repeat(40), expectedDeliveryFence: await s.fence(), parentSteps: steps,
      parentHold: 'engine_storyboard_preparation_refused' as const, ownedSteps: ['initial_storyboard_repair_2'],
      parentAuthoritySha256: authorityDigest(gen5.authority), parentCheckpointSha256: canonicalHash(gen5), parentLedgerSha256: ledger5 };
    s.deploy({ ...s.spanPolicy, sourceRevision: '8'.repeat(40) }, 'dpl_syntheticGen2');
    // The grant is specific to this hold: the earlier hold name, a wider owned set or the earlier generation number refuse.
    for (const change of [{ parentHold: 'engine_storyboard_packet_limit' }, { ownedSteps: [...REPAIR_TAIL, 'initial_storyboard_repair_2'] }, { generation: 1 }]) {
      s.configureChain({ ...grant2, ...change });
      await expect(s.activateChain(), JSON.stringify(change)).rejects.toThrow();
    }
    // A profile with the range policy for an order whose authority has no material-function policy is out of scope: refused, nothing written.
    s.deploy({ ...s.spanPolicy, sourceRevision: '8'.repeat(40), engineProfile: { ...s.spanPolicy.engineProfile!, materialEvidenceSpanPolicy: MATERIAL_EVIDENCE_SPAN_RANGE } }, 'dpl_syntheticGen2');
    s.configureChain(grant2);
    await expect(s.activateChain()).rejects.toThrow();
    expect(await readSameOrderContinuationRecord(s.db, orderId, 2)).toBeNull();
    s.deploy({ ...s.spanPolicy, sourceRevision: '8'.repeat(40) }, 'dpl_syntheticGen2');
    const posted = { ...s.posts };
    const start = await s.activateChain();
    expect(start.dispatch.deploymentId).toBe('dpl_syntheticGen2');
    const gen6 = await s.checkpoint();
    expect(gen6.authority.sameOrderContinuations?.map(b => [b.generation, b.parentHold, b.ownedSteps])).toEqual([
      [1, 'engine_storyboard_packet_limit', [...REPAIR_TAIL]], [2, 'engine_storyboard_preparation_refused', ['initial_storyboard_repair_2']]]);
    expect(gen6.sameOrderParentAuthorities).toEqual([s.gen4.authority, gen5.authority]);
    for (const step of steps) expect(engineCallAuthorityDigestOf(gen6.authority, step)).toBe(engineCallAuthorityDigestOf(gen5.authority, step));
    expect(engineCallAuthorityDigestOf(gen6.authority, 'initial_storyboard_repair_2')).toBe(authorityDigest(gen5.authority));
    // The real durable path rebuilds all eight under their buyers and buys nothing; then the unused review slot is the successor's own claim.
    await s.drive(s.reading, () => !!s.admitted());
    await s.drive(async runtime => {
      await runtime.call(prepareEngineResponse(runtime.checkpoint.storyboardRepairParentAuthority!, 'initial_storyboard', BOARD_BODY, x => x, s.ports));
      for (const step of REPAIR_TAIL) await runtime.call(prepareEngineResponse(runtime.checkpoint.sameOrderParentAuthorities![0], step, BOARD_BODY, x => x, s.ports));
      await runtime.call(prepareEngineResponse(runtime.checkpoint.sameOrderParentAuthorities![1], 'initial_storyboard_repair_2', BOARD_BODY, x => x, s.ports));
      throw Error('synthetic_stop_after_carried');
    }, () => false);
    expect({ ...s.posts }).toEqual(posted);
    expect(storyContinuationLedgerPin(await s.ledger())).toBe(ledger5);
    const after = await s.checkpoint();
    expect(await inspectEngineOrderMeter(s.db, after.authority)).toMatchObject({ logicalCalls: 8, pendingCalls: 0, failedCalls: 0 });
    const review = after.authority.budget.steps.find(slot => slot.id === 'initial_storyboard_repair_2_review')!;
    await expect(reserveEngineCall(s.db, { authority: gen5.authority, call: { step: review.id, wireSha256: '3'.repeat(64),
      maximumMicroUsd: review.maximumMicroUsd } })).rejects.toThrow('engine_same_order_continuation_parent_closed');
    await reserveEngineCall(s.db, { authority: after.authority, call: { step: review.id, wireSha256: '3'.repeat(64), maximumMicroUsd: review.maximumMicroUsd } });
    const claim = await s.db.atomicOperationReceipt.findUnique({ where: { operationKey: `engine-site/v1/${orderId}/call/initial_storyboard_repair_2_review/claim` } });
    expect((claim!.result as { value: { authoritySha256: string } }).value.authoritySha256).toBe(authorityDigest(after.authority));
  });
  it('storyboard-terminal-departure/v1 on the durable path: the spent output-cut bound repair is covered only by its record, replays as its own cut and is never re-bought', async () => {
    const s = await heldChainParent();
    await s.activateChain();
    const CUTOFF = { ...BOARD_BODY, text: { format: { ...BOARD_BODY.text.format, name: 'synthetic_cutoff' } } };
    const carried = async (runtime: EngineRuntime) => {
      await runtime.call(prepareEngineResponse(runtime.checkpoint.storyboardRepairParentAuthority!, 'initial_storyboard', BOARD_BODY, x => x, s.ports));
      for (const step of REPAIR_TAIL) await runtime.call(prepareEngineResponse(runtime.checkpoint.sameOrderParentAuthorities![0], step, BOARD_BODY, x => x, s.ports));
    };
    // Generation 5 buys the bound repair; the provider cuts it at its output limit (charged, unusable); the worker parks it.
    await s.drive(async runtime => { await carried(runtime);
      await runtime.call(prepareEngineResponse(runtime.checkpoint.authority, 'prep_child_bound_repair', CUTOFF, x => x, s.ports)); }, () => false);
    const gen5 = await s.park('engine_worker_saved_result_unusable');
    const steps = Object.keys(gen5.calls).sort(), failedWire = gen5.calls.prep_child_bound_repair.wireSha256;
    expect(gen5.calls.prep_child_bound_repair).toMatchObject({ settled: true });
    expect(await inspectEngineOrderMeter(s.db, gen5.authority)).toMatchObject({ failedCalls: 1, blocked: true });
    const record = { version: 'storyboard-terminal-departure/v1', boundStoryboardDigest: 'a'.repeat(64), boundReviewDigest: 'b'.repeat(64),
      failedRepairWireSha256: failedWire, ref: 'p8:transition:gull', entityId: 'gull', pageNumber: 8, quote: 'A synthetic departure sentence.' };
    const grant2 = { ...s.grant, generation: 2, sourceRevision: '7'.repeat(40), expectedDeliveryFence: await s.fence(), parentSteps: steps,
      parentHold: 'engine_worker_saved_result_unusable' as const, ownedSteps: ['prep_child_bound_repair'], boundDeparture: record,
      parentAuthoritySha256: authorityDigest(gen5.authority), parentCheckpointSha256: canonicalHash(gen5), parentLedgerSha256: storyContinuationLedgerPin(await s.ledger()) };
    s.deploy({ ...s.spanPolicy, sourceRevision: '7'.repeat(40) }, 'dpl_syntheticDeparture');
    // Without the record the hold is not continuable; a record naming another wire does not cover the failure (activation refuses).
    s.configureChain({ ...grant2, boundDeparture: undefined });
    await expect(s.activateChain()).rejects.toThrow();
    s.configureChain({ ...grant2, boundDeparture: { ...record, failedRepairWireSha256: '9'.repeat(64) } });
    await expect(s.activateChain()).rejects.toThrow('engine_same_order_continuation_budget');
    expect(await readSameOrderContinuationRecord(s.db, orderId, 2)).toBeNull();
    s.configureChain(grant2);
    const posted = { ...s.posts };
    await s.activateChain();
    const gen6 = await s.checkpoint();
    expect(gen6.authority.sameOrderContinuations?.[1]).toMatchObject({ parentHold: 'engine_worker_saved_result_unusable', boundDeparture: record });
    expect(await inspectEngineOrderMeter(s.db, gen6.authority)).toMatchObject({ failedCalls: 1, blocked: false, pendingCalls: 0 });
    // The spent repair is never reserved again; the unused review slot is the successor's own; the parent is closed.
    const slot = (id: string) => gen6.authority.budget.steps.find(x => x.id === id)!;
    await expect(reserveEngineCall(s.db, { authority: gen6.authority, call: { step: 'prep_child_bound_repair', wireSha256: failedWire,
      maximumMicroUsd: slot('prep_child_bound_repair').maximumMicroUsd } })).rejects.toThrow();
    await expect(reserveEngineCall(s.db, { authority: gen5.authority, call: { step: 'prep_child_bound_repair_review', wireSha256: '4'.repeat(64),
      maximumMicroUsd: slot('prep_child_bound_repair_review').maximumMicroUsd } })).rejects.toThrow('engine_same_order_continuation_parent_closed');
    // On the real durable path the carried cut replays as its own saved output cut (no post); any other carried failure keeps its stop.
    let codes: unknown[] = [];
    await s.drive(s.reading, () => !!s.admitted());
    await s.drive(async runtime => { await carried(runtime);
      try { await runtime.call(prepareEngineResponse(runtime.checkpoint.sameOrderParentAuthorities![1], 'prep_child_bound_repair', CUTOFF, x => x, s.ports)); }
      catch (error) { codes = engineErrorChain(error).map(e => (e as { code?: unknown }).code); }
      throw Error('synthetic_stop_after_carried');
    }, () => false);
    expect(codes).toEqual(['engine_worker_saved_result_unusable', 'engine_responses_output_limit']);
    expect({ ...s.posts }).toEqual(posted);
    await reserveEngineCall(s.db, { authority: gen6.authority, call: { step: 'prep_child_bound_repair_review', wireSha256: '4'.repeat(64),
      maximumMicroUsd: slot('prep_child_bound_repair_review').maximumMicroUsd } });
  }, 120_000);
  it.each([
    'exact_retry', 'transient_archive_read', 'archive_read_with_late_pending', 'archive_read_with_late_result',
    'archive_read_with_changed_claim', 'persistent_archive_read', 'late_pending_before_reserve',
    'late_pending_before_dispatch', 'late_result_before_dispatch', 'ineligible_before_final_fence',
  ] as const)('dispatch-unknown-spent/v1 on the durable path: a page review cut between its claim and its provider id carries its reserve once and is repeated once, exactly, under its _qa2 (%s)', async mode => {
    const s = await heldChainParent();
    await s.activateChain();
    const carried = async (runtime: EngineRuntime) => {
      await runtime.call(prepareEngineResponse(runtime.checkpoint.storyboardRepairParentAuthority!, 'initial_storyboard', BOARD_BODY, x => x, s.ports));
      for (const step of REPAIR_TAIL) await runtime.call(prepareEngineResponse(runtime.checkpoint.sameOrderParentAuthorities![0], step, BOARD_BODY, x => x, s.ports));
    };
    const REVIEW = 'page_1_0_qa', RETRY = 'page_1_0_qa2';
    // Generation 5 settles one native call, then claims the page review and loses its invocation between the claim and any provider I/O
    // (the live cmx64vmh shape): the next invocation can only park it as engine_worker_dispatch_outcome_unknown.
    const controller = new AbortController();
    const cutReview = (runtime: EngineRuntime) => {
      const plan = prepareEngineResponse(runtime.checkpoint.authority, REVIEW, BOARD_BODY, x => x, s.ports);
      return { ...plan, async execute(pending: string | undefined, signal: AbortSignal, assertDispatch: () => Promise<void>) {
        const transact = s.db.$transaction;
        // Lose the invocation right after the claim commits (before the post-claim fence and any provider I/O).
        const claimed = async () => !!await s.db.atomicOperationReceipt.findUnique({ where: { operationKey: `engine-site/v1/${orderId}/call/${REVIEW}/claim` } });
        s.db.$transaction = ((...args: unknown[]) => Promise.resolve(Reflect.apply(transact, s.db, args))
          .then(async value => { if (await claimed()) controller.abort(); return value; })) as typeof transact;
        try { await assertDispatch(); } finally { s.db.$transaction = transact; }
        return plan.execute(pending, signal, async () => {});
      } };
    };
    const gen5Recipe = (cut: boolean) => async (runtime: EngineRuntime) => {
      await carried(runtime); await runtime.advance('native');
      await runtime.call(prepareEngineResponse(runtime.checkpoint.authority, 'prep_child_bound_review', BOARD_BODY, x => x, s.ports));
      await runtime.call(cut ? cutReview(runtime) : prepareEngineResponse(runtime.checkpoint.authority, REVIEW, BOARD_BODY, x => x, s.ports));
    };
    await s.drive(s.reading, () => !!s.admitted());
    const postedBefore = s.posts.editor;
    const untilHeld = async (recipe: (runtime: EngineRuntime) => Promise<void>, signal?: AbortSignal) => {
      let result: Awaited<ReturnType<typeof runEngineDurableInvocation>> | undefined;
      for (let hop = 0; hop < 16; hop++) {
        result = await runEngineDurableInvocation(s.db, orderId, { storage: s.storage, executor: 'chunk', recipe, assertAdmission: async () => {}, signal });
        if (result.kind === 'held') break;
      }
      return result;
    };
    expect(await untilHeld(gen5Recipe(true), controller.signal)).toMatchObject({ kind: 'held', code: 'engine_worker_cancelled', operatorParked: false });
    expect(await untilHeld(gen5Recipe(false))).toMatchObject({ kind: 'held', code: 'engine_worker_dispatch_outcome_unknown', operatorParked: true });
    const gen5 = await s.checkpoint(), call = gen5.calls[REVIEW];
    expect(call).toMatchObject({ preparedBeforeClaim: true, settled: false });
    expect(call.pendingId).toBeUndefined();
    expect(gen5.recovery?.resumePhase).toBe('native');
    expect(s.posts.editor - postedBefore).toBe(1); // only prep_child_bound_review reached the provider; the review never did
    expect(await inspectEngineOrderMeter(s.db, gen5.authority)).toMatchObject({ pendingCalls: 1, blocked: true });

    const rows = await s.ledger(), claimRow = rows.find(r => r.operationKey.endsWith(`/call/${REVIEW}/claim`))!;
    const claim = (claimRow.result as { value: { wireSha256: string; maximumMicroUsd: number } }).value;
    const record = { version: 'dispatch-unknown-spent/v1', step: REVIEW, wireSha256: claim.wireSha256, claimPayloadHash: claimRow.payloadHash,
      reserveMicroUsd: claim.maximumMicroUsd, requestAssetId: call.requestAssetId };
    const parentSteps = Object.keys(gen5.calls).filter(step => step !== REVIEW).sort();
    const grant2 = { ...s.grant, generation: 2, sourceRevision: '8'.repeat(40), expectedDeliveryFence: await s.fence(), parentSteps,
      parentHold: 'engine_worker_dispatch_outcome_unknown' as const, ownedSteps: [REVIEW, 'prep_child_bound_review'], dispatchUnknown: record,
      parentAuthoritySha256: authorityDigest(gen5.authority), parentCheckpointSha256: canonicalHash(gen5), parentLedgerSha256: storyContinuationLedgerPin(rows) };
    s.deploy({ ...s.spanPolicy, sourceRevision: '8'.repeat(40) }, 'dpl_syntheticUnknown');
    // Refusals before any record: no typed record; a record naming another claim payload, reserve or request; a pending provider id.
    for (const bad of [{ dispatchUnknown: undefined }, { dispatchUnknown: { ...record, claimPayloadHash: '1'.repeat(64) } },
      { dispatchUnknown: { ...record, reserveMicroUsd: record.reserveMicroUsd + 1 } },
      { dispatchUnknown: { ...record, requestAssetId: '00000000-0000-4000-8000-000000000000' } }]) {
      s.configureChain({ ...grant2, ...bad });
      await expect(s.activateChain()).rejects.toThrow();
    }
    expect(await readSameOrderContinuationRecord(s.db, orderId, 2)).toBeNull();
    s.configureChain(grant2);
    // A late provider id (pending row) or a late result for the unknown review stops activation: polling/settlement must decide instead.
    for (const part of ['pending', 'result']) {
      const late = await s.db.atomicOperationReceipt.create({ data: { operationKey: `engine-site/v1/${orderId}/call/${REVIEW}/${part}`, orderId,
        kind: `engine_site_call_${part}_v1`, payloadHash: '6'.repeat(64), result: { value: { step: REVIEW } } } });
      await expect(s.activateChain()).rejects.toThrow();
      await s.pg.query('DELETE FROM "AtomicOperationReceipt" WHERE "operationKey"=$1', [late.operationKey]);
    }
    expect(await readSameOrderContinuationRecord(s.db, orderId, 2)).toBeNull();
    await s.activateChain();
    const gen6 = await s.checkpoint(), slot = (id: string) => gen6.authority.budget.steps.find(x => x.id === id)!;
    expect(gen6.authority.sameOrderContinuations?.[1]).toMatchObject({ parentHold: 'engine_worker_dispatch_outcome_unknown', dispatchUnknown: record });
    const meter = await inspectEngineOrderMeter(s.db, gen6.authority);
    // The unknown review carries its whole reserve exactly once (never a known estimate), it is neither pending nor blocking.
    expect(meter).toMatchObject({ pendingCalls: 0, unknownCalls: 0, blocked: false, logicalCalls: parentSteps.length + 1 });
    expect(meter.accountedMicroUsd - meter.knownEstimateMicroUsd).toBe(record.reserveMicroUsd);
    // The original step is never reserved again; a _qa2 on any other wire is refused by the meter.
    await expect(reserveEngineCall(s.db, { authority: gen6.authority, call: { step: REVIEW, wireSha256: record.wireSha256,
      maximumMicroUsd: record.reserveMicroUsd } })).rejects.toThrow();
    await expect(reserveEngineCall(s.db, { authority: gen6.authority, call: { step: RETRY, wireSha256: '5'.repeat(64),
      maximumMicroUsd: slot(RETRY).maximumMicroUsd } })).rejects.toThrow('engine_dispatch_unknown_retry_unbound');

    // The successor replays every carried call with zero posts; the recorded review raises the typed unknown outcome; its _qa2 repeats the
    // exact wire once (one POST), and nothing else is re-sent.
    await s.drive(s.reading, () => !!s.admitted());
    const posted = s.posts.editor;
    const runAt = (recipe: (runtime: EngineRuntime) => Promise<void>, now: number) =>
      runEngineDurableInvocation(s.db, orderId, { storage: s.storage, executor: 'chunk', recipe, assertAdmission: async () => {}, now: () => now });
    const late = () => recordEngineCallPending(s.db, gen5.authority, REVIEW, record.wireSha256, 'resp_late_dispatch_review', Date.now() + 60_000);
    const lateResult = () => s.db.atomicOperationReceipt.create({ data: { operationKey: `engine-site/v1/${orderId}/call/${REVIEW}/result`,
      orderId, kind: 'engine_site_call_result_v1', payloadHash: '6'.repeat(64), result: { value: { step: REVIEW } } } });
    let resumeAt: number | undefined;
    if (mode.includes('archive_read')) {
      if (mode === 'archive_read_with_late_pending') await late();
      if (mode === 'archive_read_with_late_result') await lateResult();
      if (mode === 'archive_read_with_changed_claim') {
        await s.pg.query('UPDATE "AtomicOperationReceipt" SET "payloadHash"=$1 WHERE "operationKey"=$2',
          ['1'.repeat(64), claimRow.operationKey]);
      }
      const expectedHold = mode === 'archive_read_with_changed_claim' ? 'engine_same_order_dispatch_unknown_changed'
        : mode.startsWith('archive_read_with_late_') ? 'engine_same_order_dispatch_unknown_late_evidence' : undefined;
      const beforeFailure = await s.ledger();
      const storageRead = s.storage.read;
      s.storage.read = async () => { throw Error('engine_private_read_failed'); };
      try {
        const tick = await runAt(carried, Date.now());
        expect(tick).toMatchObject({ kind: 'held', code: expectedHold ?? 'engine_private_read_failed',
          terminalWritten: false, operatorParked: expectedHold !== undefined });
        const during = await s.checkpoint();
        expect(during.phase).toBe(expectedHold ? 'operator' : 'native');
        expect(during.recovery).toMatchObject({ failures: 1, resumePhase: 'native' });
        if (mode === 'persistent_archive_read') {
          expect(await runAt(carried, during.recovery!.nextAt - 1)).toEqual({ kind: 'busy' });
          expect(await runAt(carried, during.recovery!.nextAt + 1)).toMatchObject({ kind: 'held', operatorParked: false });
          const second = await s.checkpoint();
          expect(second.recovery).toMatchObject({ failures: 2, resumePhase: 'native' });
          expect(await runAt(carried, second.recovery!.nextAt + 1)).toMatchObject({ kind: 'held',
            code: 'engine_private_read_failed', terminalWritten: false, operatorParked: true });
          expect((await s.checkpoint()).recovery).toMatchObject({ failures: 3 });
        }
        resumeAt = during.recovery!.nextAt + 1;
      } finally { s.storage.read = storageRead; }
      expect(s.posts.editor).toBe(posted);
      expect(await s.ledger()).toEqual(beforeFailure);
      if (expectedHold || mode === 'persistent_archive_read') {
        expect(await s.db.order.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ status: 'needs_human_qa',
          lastError: expectedHold ?? 'engine_private_read_failed', deliveryHoldReason: 'engine_site_hold:infrastructure' });
        return;
      }
      expect((await s.db.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('generating');
    }
    let codes: unknown[] = [];
    const recipe = async (runtime: EngineRuntime) => {
      await carried(runtime); await runtime.advance('native');
      const parent = runtime.checkpoint.sameOrderParentAuthorities![1];
      await runtime.call(prepareEngineResponse(parent, 'prep_child_bound_review', BOARD_BODY, x => x, s.ports));
      const review = prepareEngineResponse(parent, REVIEW, BOARD_BODY, x => x, s.ports);
      try { await runtime.call(review); } catch (error) { codes = engineErrorChain(error).map(e => (e as { code?: unknown }).code); }
      // Codex HOLD on 06f7128c: the old authority records a late provider id after the recheck, before the replacement reserve.
      if (mode === 'late_pending_before_reserve') await late();
      const retry = { ...review, call: { ...review.call, step: RETRY, maximumMicroUsd: slot(RETRY).maximumMicroUsd } };
      if (mode === 'exact_retry' || mode === 'transient_archive_read' || mode === 'late_pending_before_reserve') return void await runtime.call(retry);
      // ... or after the replacement reserve commits, before the final fenced lease write (which now also holds the late-evidence check):
      // a late provider id, a late result, or a concurrent hold that makes the order ineligible (Codex R2 P1).
      const inject = mode === 'late_pending_before_dispatch' ? late
        : mode === 'late_result_before_dispatch' ? lateResult
        : () => s.db.order.update({ where: { id: orderId }, data: { status: 'needs_human_qa', manualReviewRequired: true,
          deliveryHoldReason: 'engine_site_hold:infrastructure' } });
      await runtime.call({ ...retry, async execute(pending: string | undefined, signal: AbortSignal, assertDispatch: () => Promise<void>) {
        const transact = s.db.$transaction;
        let injected = false;
        const retried = async () => !!await s.db.atomicOperationReceipt.findUnique({ where: { operationKey: `engine-site/v1/${orderId}/call/${RETRY}/claim` } });
        s.db.$transaction = ((...args: unknown[]) => Promise.resolve(Reflect.apply(transact, s.db, args))
          .then(async value => { if (!injected && await retried()) { injected = true; s.db.$transaction = transact; await inject(); } return value; })) as typeof transact;
        try { await assertDispatch(); } finally { s.db.$transaction = transact; }
        return retry.execute(pending, signal, async () => {});
      } });
    };
    if (resumeAt !== undefined) await runAt(recipe, resumeAt);
    else await s.drive(recipe, () => false);
    expect(codes).toEqual(['engine_worker_saved_result_unusable', 'engine_dispatch_outcome_unknown_spent']);
    if (mode !== 'exact_retry' && mode !== 'transient_archive_read') {
      // No replacement POST; the late evidence is preserved; the order stops instead of guessing.
      expect(s.posts.editor - posted).toBe(0);
      const row = (key: string) => s.db.atomicOperationReceipt.findUnique({ where: { operationKey: `engine-site/v1/${orderId}/call/${key}` } });
      if (mode.startsWith('late_pending')) expect(await row(`${REVIEW}/pending`)).not.toBeNull();
      if (mode === 'late_result_before_dispatch') expect(await row(`${REVIEW}/result`)).not.toBeNull();
      expect(await row(`${RETRY}/claim`) !== null).toBe(mode !== 'late_pending_before_reserve');
      expect(await row(`${RETRY}/result`)).toBeNull();
      const order = await s.db.order.findUniqueOrThrow({ where: { id: orderId } });
      if (mode === 'ineligible_before_final_fence') expect(order.status).toBe('needs_human_qa');
      else {
        // Late evidence: typed, parked at once for operator reconciliation (never left generating, never auto-spent or refunded).
        expect(order).toMatchObject({ status: 'needs_human_qa', lastError: 'engine_same_order_dispatch_unknown_late_evidence',
          deliveryHoldReason: 'engine_site_hold:infrastructure' });
      }
      return;
    }
    expect(s.posts.editor - posted).toBe(1);
    const after = await inspectEngineOrderMeter(s.db, gen6.authority);
    expect(after).toMatchObject({ pendingCalls: 0, blocked: false, logicalCalls: parentSteps.length + 2 });
    expect(after.accountedMicroUsd - after.knownEstimateMicroUsd).toBe(record.reserveMicroUsd);
    expect((await readEngineCallResult(s.db, gen6.authority, RETRY))?.completed).toBe(true);
  }, 180_000);
  it('two concurrent activations publish exactly one generation; a retry returns the same successor', async () => {
    const s = await heldChainParent();
    const [a, b] = await Promise.allSettled([s.activateChain(), s.activateChain()]);
    const fulfilled = [a, b].filter(r => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof s.activateChain>>>[];
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    expect(await s.db.atomicOperationReceipt.findMany({ where: { orderId, kind: 'engine_site_same_order_continuation_v1' } })).toHaveLength(1);
    expect((await s.activateChain()).epoch).toBe(fulfilled[0].value.epoch);
  });
});

it('activates only the exact settled recheck, replays the existing pages, and starts page 3 once', async () => {
  const originalPolicy = { ...policy, engineProfile: { ...policy.engineProfile!, savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY,
    pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY, pageDeliveryPolicy: PAGE_DELIVERY_LADDER } };
  const s = await startPaidQaOrder(originalPolicy);
  const retry = 'page_2_0_qa2', hold = 'engine_previous_call_unresolved_or_failed';
  const priorPages = { native_page_0: { synthetic: 'cover' }, native_page_1: { synthetic: 'one' } };
  const reviewWire = { candidateSha: '1'.repeat(64), contextSha: '2'.repeat(64) };
  const originalReview = { ...reviewWire, landmarkInventory: { objects: [], landmarks: [] },
    checks: QUALITY_CATEGORIES.map(category => ({ category, verdict: 'pass', observation: 'Synthetic visible evidence', correction: '', issues: [] })) };
  const identity = { status: 'passed', sameChild: true, subjectVisible: true, reasonCode: 'same_child', threshold: 0.70, resemblanceScore: 0.82 };
  const input = [{ content: [{ type: 'input_text', text: JSON.stringify({ ...reviewWire, context: {} }) }] }];
  const reviewed = { status: 'held', attempt: 0, candidate: { imageName: 'page_2_0.png', imageSha: reviewWire.candidateSha },
    review: originalReview, identity, assessment: { safetyBlocked: false, invalidCitations: 0, findings: [] },
    reviewReask: { firstError: 'audition_review_uncertain', originalReviewSha: canonicalHash(originalReview),
      recoveryError: AUDITION_PIXEL_OUTPUT_LIMIT } };
  const page = { pageNumber: 2, contextSha: reviewWire.contextSha, status: 'held', attempts: [reviewed], chosen: reviewed };
  const outputs = { story_author: {}, page_2_0: {}, page_2_0_qa: originalReview, page_2_0_identity: identity, [retry]: null };
  const dispatches: string[] = [];
  const plan = (runtime: EngineRuntime, step: string): PreparedEngineCall => {
    const a = runtime.checkpoint.sameOrderParentAuthorities?.[0] && step in outputs
      ? runtime.checkpoint.sameOrderParentAuthorities[0] : runtime.checkpoint.authority;
    const wire = { step, authority: authorityDigest(a), body: { input } };
    return { call: { step, wireSha256: canonicalHash(wire), maximumMicroUsd: a.budget.steps.find(slot => slot.id === step)!.maximumMicroUsd },
      wire, requiredMs: 100, admitSaved: () => {},
      async execute(_pending, _signal, assertDispatch) {
        await assertDispatch();
        dispatches.push(step);
        return { kind: 'completed', result: { raw: { synthetic: true }, output: step in outputs ? outputs[step as keyof typeof outputs] : {},
          usable: step !== retry, estimatedMicroUsd: step === retry ? 177_046 : 20,
          ...(step === retry ? { responsesOutputLimit: true as const } : {}) } };
      } };
  };
  const replay = async (runtime: EngineRuntime, head: boolean) => {
    for (const step of Object.keys(outputs)) {
      if (step !== retry) await runtime.call(plan(runtime, step));
      else await expect(runtime.call(plan(runtime, step))).rejects.toMatchObject({ cause: { code: ENGINE_RESPONSES_OUTPUT_LIMIT } });
    }
    for (const [name, value] of Object.entries(priorPages)) await runtime.save(name, value);
    await runtime.save('native_page_2', page);
    if (!head) delete runtime.checkpoint.settledPageRechecks; // Reproduce the old checkpoint, which never carried the proof.
  };
  const invoke = (recipe: (runtime: EngineRuntime) => Promise<void>, now = Date.now()) =>
    runEngineDurableInvocation(s.db, orderId, { storage: s.storage, executor: 'chunk', assertAdmission: async () => {}, recipe, now: () => now });
  const checkpoint = async () => parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId } }))!.pipelineCache);
  const ledger = () => s.db.atomicOperationReceipt.findMany({ where: { orderId, kind: { in: ['engine_site_call_claim_v1', 'engine_site_call_result_v1'] } } });
  for (let hop = 0; hop < Object.keys(outputs).length; hop++) {
    const result = await invoke(async runtime => {
      if (runtime.checkpoint.phase !== 'native') await runtime.advance('native');
      await replay(runtime, false);
      // Persist the pre-fix shape in this fixture before yielding.
      await runtime.advance('native');
    });
    expect(result.kind).toBe('progress');
  }
  const started = Date.now();
  for (let hop = 0; hop < 3; hop++) {
    const result = await invoke(async runtime => { await runtime.call(plan(runtime, 'page_3_0')); }, started + hop * 130_000);
    expect(result).toMatchObject({ kind: 'held', code: hold, operatorParked: hop === 2 });
  }
  const held = await checkpoint(), before = await ledger(), parentSteps = Object.keys(outputs).sort();
  expect(held.calls.page_3_0).toMatchObject({ settled: false, preparedBeforeClaim: true, polls: 0 });
  expect(dispatches).toEqual(Object.keys(outputs));
  expect(await inspectEngineOrderMeter(s.db, held.authority)).toMatchObject({ blocked: true, failedCalls: 1, logicalCalls: 5, accountedMicroUsd: 177_126 });
  const successorPolicy = { ...originalPolicy, sourceRevision: 'b'.repeat(40) };
  s.deploy(successorPolicy, 'dpl_syntheticRetry');
  const grant = { version: SAME_ORDER_CONTINUATION, orderId, sourceRevision: successorPolicy.sourceRevision, generation: 1, parentHold: hold,
    parentAuthoritySha256: authorityDigest(held.authority), parentCheckpointSha256: canonicalHash(held), parentLedgerSha256: storyContinuationLedgerPin(before),
    originalPaymentSha256: canonicalHash(s.payment), parentSteps, ownedSteps: parentSteps, expiresAt: Date.now() + 600_000,
    expectedDeliveryFence: (await s.db.order.findUniqueOrThrow({ where: { id: orderId } })).deliveryFenceVersion,
    settledPageRecheck: { step: retry, wireSha256: held.calls[retry].wireSha256, resultAssetId: held.calls[retry].resultAssetId!,
      pageAssetId: held.outputs.native_page_2 } };
  const configure = (value: typeof grant) => vi.stubEnv('ENGINE_SITE_QA_SAME_ORDER_CONTINUATION', JSON.stringify(value));
  const activate = () => activateEngineSameOrderContinuation(s.db, () => s.storage, orderId, s.parent.id, syntheticQaOrigin);
  configure({ ...grant, settledPageRecheck: { ...grant.settledPageRecheck, wireSha256: 'f'.repeat(64) } });
  await expect(activate()).rejects.toThrow('engine_same_order_continuation_hold_changed');
  configure(grant);
  const data = await activate();
  expect(data.runnable).toBe(true);
  expect(await activate()).toEqual(data);
  const active = await checkpoint();
  expect(active.calls.page_3_0).toBeUndefined();
  expect(active.outputs).toEqual(held.outputs);
  expect(active.authority.budget).toEqual(held.authority.budget);
  const updateFixture = (cp: typeof active) => s.pg.query('UPDATE "GenerationJob" SET "pipelineCache"=$1::jsonb WHERE "orderId"=$2',
    [JSON.stringify({ engineSite: cp }), orderId]);
  await updateFixture({ ...active, settledPageRechecks: undefined });
  await expect(inspectEngineOrderMeter(s.db, active.authority, {
    departureChain: structuredClone(active.authority.sameOrderContinuations),
    activationRecheck: active.settledPageRechecks?.[retry],
  })).rejects.toThrow('engine_same_order_continuation_parent_ledger_changed');
  await updateFixture(active);
  expect(storyContinuationLedgerPin(await ledger())).toBe(grant.parentLedgerSha256);
  expect(await inspectEngineOrderMeter(s.db, active.authority)).toMatchObject({ blocked: false, failedCalls: 1, logicalCalls: 5, accountedMicroUsd: 177_126 });

  const progress = await invoke(async runtime => {
    await expect(runtime.call(plan(runtime, 'page_3_0'))).rejects.toMatchObject({ code: 'engine_settled_page_recheck_prefix_changed' });
    await replay(runtime, true);
    await runtime.call(plan(runtime, 'page_3_0'));
  });
  expect(progress).toMatchObject({ kind: 'progress', phase: 'native' });
  expect(dispatches).toEqual([...Object.keys(outputs), 'page_3_0']);
  expect((await checkpoint()).outputs).toEqual(held.outputs);
  expect(await inspectEngineOrderMeter(s.db, active.authority)).toMatchObject({ blocked: false, failedCalls: 1,
    settledPageRecheckFailures: 1, logicalCalls: 6, accountedMicroUsd: 177_146 });

  // A later independently parked review can still carry the first settled failed recheck and its debit.
  const unknown = 'page_3_0_qa', cp = await checkpoint();
  const sampleRuntime: EngineRuntime = { checkpoint: cp, check() {}, signal: new AbortController().signal,
    call: async () => { throw Error('fixture_only'); }, result: async () => { throw Error('fixture_only'); },
    save: async () => {}, load: async () => null, advance: async () => {} };
  const unknownPlan = plan(sampleRuntime, unknown);
  const prepared = await persistEnginePrivateAsset(s.db, s.storage, { ownerId: cp.ownerId, draftId: cp.draftId,
    orderId, kind: 'receipt', contentType: 'application/json' }, Buffer.from(JSON.stringify({
    authoritySha256: authorityDigest(cp.authority), call: unknownPlan.call, wire: unknownPlan.wire,
  })));
  expect((await reserveEngineCall(s.db, { authority: cp.authority, call: unknownPlan.call })).dispatchGranted).toBe(true);
  cp.calls[unknown] = { requestAssetId: prepared.assetId, wireSha256: unknownPlan.call.wireSha256, preparedBeforeClaim: true,
    settled: false, polls: 0, deadlineAt: Date.now() + 60_000 };
  await updateFixture(cp);
  expect(await invoke(async runtime => {
    await replay(runtime, true);
    await runtime.call(plan(runtime, unknown));
  })).toMatchObject({ kind: 'held', code: 'engine_worker_dispatch_outcome_unknown', operatorParked: true });
  const again = await checkpoint(), rows = await ledger();
  const unknownRow = rows.find(r => r.operationKey.endsWith(`/call/${unknown}/claim`))!;
  const nextPolicy = { ...originalPolicy, sourceRevision: 'c'.repeat(40) };
  s.deploy(nextPolicy, 'dpl_syntheticNext');
  vi.stubEnv('ENGINE_SITE_QA_SAME_ORDER_CONTINUATION', JSON.stringify({ ...grant, sourceRevision: nextPolicy.sourceRevision, generation: 2,
    parentHold: 'engine_worker_dispatch_outcome_unknown', settledPageRecheck: undefined, parentAuthoritySha256: authorityDigest(again.authority),
    parentCheckpointSha256: canonicalHash(again), parentLedgerSha256: storyContinuationLedgerPin(rows),
    parentSteps: Object.keys(again.calls).filter(step => step !== unknown).sort(), ownedSteps: ['page_3_0', unknown].sort(),
    expectedDeliveryFence: (await s.db.order.findUniqueOrThrow({ where: { id: orderId } })).deliveryFenceVersion,
    dispatchUnknown: { version: 'dispatch-unknown-spent/v1', step: unknown, wireSha256: unknownPlan.call.wireSha256,
      claimPayloadHash: unknownRow.payloadHash, reserveMicroUsd: unknownPlan.call.maximumMicroUsd, requestAssetId: prepared.assetId },
  }));
  expect(await activate()).toMatchObject({ runnable: true });
  const successor = await checkpoint();
  expect(await inspectEngineOrderMeter(s.db, successor.authority)).toMatchObject({ blocked: false, failedCalls: 1,
    settledPageRecheckFailures: 1, logicalCalls: 7, accountedMicroUsd: 177_146 + unknownPlan.call.maximumMicroUsd });
  expect(dispatches).toEqual([...Object.keys(outputs), 'page_3_0']);
}, 20_000);

describe('the classified storyboard view for the generic chain, from the server flag to the activation', () => {
  type Button = { children: ReactNode; onClick?: () => void; disabled?: boolean };
  const label = (c: ReactNode): string => typeof c === 'string' || typeof c === 'number' ? String(c) : Array.isArray(c) ? c.map(label).join('')
    : isValidElement<{ children?: ReactNode }>(c) ? label(c.props.children) : '';
  const buttons = (node: ReactNode): Button[] => Array.isArray(node) ? node.flatMap(buttons) : !isValidElement<{ children?: ReactNode }>(node) ? []
    : node.type === 'button' ? [node.props as Button] : buttons(node.props.children);
  const target = 'להמשיך את אותה הזמנה מהקבלות השמורות';

  it('the real operator view flags only this grant\'s hold; one button renders; its click activates generation 5 and enqueues once', async () => {
    const s = await heldChainParent();
    queue.send.mockClear();
    const ports: EngineOperatorPorts = { db: s.db, enabled: true, parent: async () => s.parent, operatorIds: [s.parent.id], fulfillmentEnabled: true,
      storage: () => s.storage, fulfillment: () => { throw Error('unexpected_fulfillment'); } } as EngineOperatorPorts;
    const url = `${syntheticQaOrigin}/api/engine-site/v1/review/${orderId}`;
    const view = await (await handleEngineOperator(new NextRequest(url), orderId, ports)).json();
    expect(view).toMatchObject({ kind: 'infrastructure', code: 'engine_storyboard_packet_limit', qualityHoldDomain: 'storyboard', sameOrderContinuationAvailable: true });
    expect(view.storyboardRepairContinuationAvailable).toBeUndefined();
    vi.stubGlobal('React', React);
    vi.mocked(React.useState).mockReset().mockReturnValueOnce([view, vi.fn()]).mockReturnValueOnce(['', vi.fn()])
      .mockReturnValueOnce(['', vi.fn()]).mockReturnValueOnce([false, vi.fn()]);
    const shown = buttons(PersonalBookReview({ orderId })), matched = shown.filter(b => label(b.children).trim() === target);
    expect(matched).toHaveLength(1);
    expect(matched[0].disabled).toBe(false);
    const posted: unknown[] = [], assign = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
      posted.push(JSON.parse(String(init.body)));
      return handleEngineOperator(new NextRequest(`${syntheticQaOrigin}${path}`, { ...init,
        headers: { ...(init.headers as Record<string, string>), origin: syntheticQaOrigin } } as ConstructorParameters<typeof NextRequest>[1]), orderId, ports);
    }));
    vi.stubGlobal('window', { location: { assign } });
    matched[0].onClick?.();
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith(`/personal/orders/${orderId}`));
    expect(posted).toEqual([{ action: 'continue_same_order' }]);
    expect(queue.send).toHaveBeenCalledTimes(1);
    expect((await s.checkpoint()).authority.sameOrderContinuations).toHaveLength(1);
    // Once published the server no longer offers it.
    const again = await (await handleEngineOperator(new NextRequest(url), orderId, ports)).json();
    expect(again.sameOrderContinuationAvailable).toBeUndefined();
  });

  it('renders the one button on the generic infrastructure view too (a non-storyboard parent hold such as engine_worker_saved_result_unusable)', () => {
    const base = { kind: 'infrastructure', code: 'engine_worker_saved_result_unusable', canResume: false, actions: [], paymentCases: [] };
    const render = (view: Record<string, unknown>) => {
      vi.stubGlobal('React', React);
      vi.mocked(React.useState).mockReset().mockReturnValueOnce([view, vi.fn()]).mockReturnValueOnce(['', vi.fn()])
        .mockReturnValueOnce(['', vi.fn()]).mockReturnValueOnce([false, vi.fn()]);
      return buttons(PersonalBookReview({ orderId })).filter(b => label(b.children).trim() === target);
    };
    const offered = render({ ...base, sameOrderContinuationAvailable: true });
    expect(offered).toHaveLength(1);
    expect(offered[0].disabled).toBe(false);
    expect(render(base)).toHaveLength(0);
  });

  it('the terminal stop asks once and sends nothing when declined', async () => {
    const view = { kind: 'infrastructure', code: 'engine_worker_saved_result_unusable', canResume: false, actions: [], paymentCases: [], holdSha256: 'a'.repeat(64) };
    const stop = (confirm: () => boolean) => {
      vi.stubGlobal('React', React);
      vi.mocked(React.useState).mockReset().mockReturnValueOnce([view, vi.fn()]).mockReturnValueOnce(['pasted text', vi.fn()])
        .mockReturnValueOnce(['', vi.fn()]).mockReturnValueOnce([false, vi.fn()]);
      const sent = vi.fn(async () => new Response('{}', { status: 409 }));
      vi.stubGlobal('fetch', sent); vi.stubGlobal('window', { confirm: vi.fn(confirm), location: { assign: vi.fn() } });
      const button = buttons(PersonalBookReview({ orderId })).find(b => label(b.children).trim() === 'עצירה והעברה להחזר')!;
      expect(button.disabled).toBe(false);
      button.onClick?.();
      return sent;
    };
    const declined = stop(() => false);
    await new Promise(r => setTimeout(r, 0));
    expect((window.confirm as ReturnType<typeof vi.fn>)).toHaveBeenCalledTimes(1);
    expect(declined).not.toHaveBeenCalled();
    const accepted = stop(() => true);
    await vi.waitFor(() => expect(accepted).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String((accepted.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toMatchObject({ action: 'fail' });
  });

  it.each([
    ['infrastructure hold, no confirm function', { code: 'engine_worker_saved_result_unusable' }, {}],
    ['story hold, non-callable confirm', { code: 'engine_story_reading_held', qualityHoldDomain: 'story' }, { confirm: null }],
    ['infrastructure hold, a non-true answer', { code: 'engine_worker_saved_result_unusable' }, { confirm: () => 'yes' }],
  ])('the terminal stop fails closed without an explicit true (%s)', async (_label, hold, dialog) => {
    const view = { kind: 'infrastructure', canResume: false, actions: [], paymentCases: [], holdSha256: 'a'.repeat(64), ...hold };
    vi.stubGlobal('React', React);
    vi.mocked(React.useState).mockReset().mockReturnValueOnce([view, vi.fn()]).mockReturnValueOnce(['pasted text', vi.fn()])
      .mockReturnValueOnce(['', vi.fn()]).mockReturnValueOnce([false, vi.fn()]);
    const sent = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', sent); vi.stubGlobal('window', { ...dialog, location: { assign: vi.fn() } });
    const button = buttons(PersonalBookReview({ orderId })).find(b => label(b.children).trim() === 'עצירה והעברה להחזר')!;
    button.onClick?.();
    await new Promise(r => setTimeout(r, 0));
    expect(sent).not.toHaveBeenCalled();
  });
});

describe('storyboard-population-supplement/v1 on the generic chain (shape only; admission is storyboard-binding\'s)', () => {
  const supplement = { version: STORYBOARD_POPULATION_SUPPLEMENT, storyboardDigest: 'a'.repeat(64), reviewDigest: 'b'.repeat(64), draftSha256: 'c'.repeat(64),
    locationId: 'city_air', addKinds: ['sock'], evidence: { citation: 'p5:s2', quote: 'A fictional sentence.' } };
  const grant = { version: SAME_ORDER_CONTINUATION, generation: 3, orderId, sourceRevision: 'e'.repeat(40), expectedDeliveryFence: 5,
    parentHold: 'engine_storyboard_held', parentSteps: ['initial_storyboard'], ownedSteps: [], parentAuthoritySha256: 'd'.repeat(64),
    parentCheckpointSha256: 'd'.repeat(64), parentLedgerSha256: 'd'.repeat(64), originalPaymentSha256: 'd'.repeat(64), expiresAt: Date.now() + 1000 };
  it('engine_storyboard_held is continuable ONLY with a supplement, and a supplement only on that hold', () => {
    expect(sameOrderContinuationGrantSchema.safeParse({ ...grant, populationSupplement: supplement }).success).toBe(true);
    expect(sameOrderContinuationGrantSchema.safeParse(grant).success).toBe(false);
    expect(sameOrderContinuationGrantSchema.safeParse({ ...grant, parentHold: 'engine_storyboard_preparation_refused', populationSupplement: supplement }).success).toBe(false);
    for (const change of [{ addKinds: [] }, { addKinds: ['Sock'] }, { addKinds: ['a', 'b', 'c', 'd'] }, { evidence: { citation: 'p05:s2', quote: 'x' } },
      { evidence: { citation: 'p0:s1', quote: 'x' } }, { draftSha256: 'x' }, { extra: true }])
      expect(sameOrderContinuationGrantSchema.safeParse({ ...grant, populationSupplement: { ...supplement, ...change } }).success, JSON.stringify(change)).toBe(false);
  });
});
