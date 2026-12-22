import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// engine-inline-poll/v1: these synthetic queues answer pending one wake at a time, so the worker must not wait 15 s inside an invocation.
beforeEach(() => { vi.stubEnv('ENGINE_QA_INLINE_POLL_MS', '0'); });
import { engineTestDb } from './engine-test-db';
import { loadEngineOrderSnapshot, startEnginePersonalJob } from '../personal-jobs';
import { assertEnginePolicyCurrent, enginePolicyDigest, type EngineSpendPolicy } from '../platform-policy';
import { parseEngineCheckpoint, runEngineDurableInvocation, type EngineRuntime } from '../durable-worker';
import type { EnginePrivateStorage } from '../private-storage';
import { prepareEngineOrder, resolveEngineWizardOptions } from '../personal-orders';
import { syntheticEngineActivationEnv, syntheticEngineQaEnv, syntheticQaOrigin } from './synthetic-order';
import { ENGINE_SAVED_PAGE_HELD, ENGINE_STORY_COMPARISON_RETRY_HELD, ENGINE_STORY_CONTENT_REPAIR_REFUSED, ENGINE_STORY_READING_HELD, ENGINE_STORY_READING_INVALID, EngineSiteError } from '../contract';
import { readQaStoryReadings } from '../qa-story-readings';
import { assertEngineStoryRepairLineage, planHeldStoryContinuation, prepareEngineStorySource, verifySavedStoryContinuation } from '../story-preparation';
import { createEngineNativeRecipe } from '../native-recipe';
import { ENGINE_REPAIRED_STORY_READINGS, ENGINE_STORY_REPAIR_EDITOR } from '../story-content-repair-policy';
import { STORY_COMPARISON_OUTPUT_RETRY_POLICY, STORY_COMPARISON_RETRY_SLOT } from '../story-comparison-retry-policy';
import { inspectEngineOrderMeter, readEngineCallResult, reserveEngineCall, settleEngineCall } from '../order-meter';
import { STORY_CONTENT_REPAIR_POLICY, STORY_CONTENT_REPAIR_RANGE_POLICY, storyRepairPages,
  type StoryRepairRange } from '@/lib/personal-wizard/story-content-repair-policy';
import type { SimpleEditorGuidance } from '@/lib/personal-wizard/simple-story-engine';
import { HOSTED_REPAIRED_SIMPLE_SOURCE_VERSION, HOSTED_CONTINUED_SIMPLE_SOURCE_VERSION } from '@/lib/personal-wizard/simple-story-source';
import { canonicalHash } from '@/lib/canonical-json';
import { confirmEngineQaFakePayment, matchesEngineQaQueuePayment } from '../qa-fake-payment';
import { activateEngineStoryContinuation } from '../story-continuation';
import { readStoryContinuationRecord, storyContinuationLedgerPin } from '../story-continuation-record';
import { STORY_CONTINUATION_EDITOR, STORY_CONTINUATION_READINGS, STORY_CONTINUATION_VERSION } from '../story-continuation-policy';
import { readQaSettledResult } from '../qa-storyboard-reviews';
import { prepareCurrentPersonalStoryboard } from '@/lib/personal-wizard/storyboard';
import { ENGINE_CURRENT_CUSTOMER_V9, ENGINE_HOSTED_RESPONSES_WAIT_POLICY } from '../current-engine-policy';
import { STORY_COMPARISON_IMPACT_V1 } from '@/lib/personal-wizard/story-comparison-impact';
import { SIMPLE_CHILD_MOMENTUM_VERSION } from '@/lib/personal-wizard/simple-story-experience';
import { citationTokens } from '@/lib/personal-wizard/story-source-citations';
import { COVER_CAMERA_RECOVERY, SAVED_PAGE_HOLD_OUTPUT, SAVED_PAGE_RECOVERY } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { activateEngineCoverContinuation } from '../cover-continuation';
import { COVER_CONTINUATION, COVER_CONTINUATION_PARENT_STEPS } from '../cover-continuation-policy';
import { readCoverContinuationRecord } from '../cover-continuation-record';
import { addTypedFact, buildReviewedRequest, confirmFactsReview, createDraft, setChildAddress, setChildAge, setChildName,
  setChildResidence, setCompanion, setIntent, setLength, setNoDifficulty, setVoice } from '@/lib/personal-wizard/draft';

// Provider-free: the engine's own story path runs in the durable worker on synthetic author, editor and reviewer answers.
// No real model judgment is asserted; the operator view is checked against the engine's own compiled decision.
const legacy: EngineSpendPolicy = { version: 'engine-site-spend-policy/v1', sourceRevision: 'a'.repeat(40), maximumMicroUsd: 12_000_000,
  maximumCalls: 121, approvalReference: 'SYNTHETIC_TEST_ONLY', approvedBy: 'synthetic_test', approvedAt: '2026-11-04T00:00:00.000Z',
  paidProviderActivation: 'owner_approved_live_personal_orders',
  engineProfile: { version: ENGINE_CURRENT_CUSTOMER_V9, hostedResponsesWaitPolicy: ENGINE_HOSTED_RESPONSES_WAIT_POLICY,
    imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' } } };
const optIn: EngineSpendPolicy = { ...legacy, engineProfile: { ...legacy.engineProfile!, storyComparisonPolicy: STORY_COMPARISON_IMPACT_V1 } };
const repairEnabled: EngineSpendPolicy = { ...optIn, qaWorkerDispatch: 'vercel-qa-queue/v1',
  engineProfile: { ...optIn.engineProfile!, storyContentRepairPolicy: STORY_CONTENT_REPAIR_POLICY } };
const rangeRepairEnabled: EngineSpendPolicy = { ...repairEnabled,
  engineProfile: { ...repairEnabled.engineProfile!, storyContentRepairPolicy: STORY_CONTENT_REPAIR_RANGE_POLICY } };
const retryEnabled: EngineSpendPolicy = { ...repairEnabled,
  engineProfile: { ...repairEnabled.engineProfile!, storyComparisonOutputRetryPolicy: STORY_COMPARISON_OUTPUT_RETRY_POLICY } };
const FACT = 'f_synthetic0001', BATCH = 'https://api.anthropic.com/v1/messages/batches', RESPONSES = 'https://api.openai.com/v1/responses';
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
    companionAction: 'דיני משחקת', consequence: 'המשחק נמשך', continuity: 'הציור על השולחן', factIds: i ? [] : [FACT] })),
  resilienceMoments: [{ page: 4, childChoice: 'תמר בוחרת לשחק', whatHelps: 'הציור משותף' }],
  ...(stage === 'editor' ? { editorChanges: ['Synthetic unchanged story, not literary acceptance.'] } : {}) });

type Unit = { id: string; text: string };
type NumberedManuscript = { pages: { units: Unit[] }[] };
type Packet = { original?: NumberedManuscript; revised?: NumberedManuscript; manuscript?: NumberedManuscript; storyRepairScope?: string };
const ref = (u: Unit) => ({ startId: u.id, endId: u.id, anchor: citationTokens(u.text).slice(0, 2).join(' ') });
const page5 = (packet: Packet) => ({ o: packet.original!.pages[4].units, r: packet.revised!.pages[4].units });
const row = (packet: Packet, extra: Record<string, unknown>) => {
  const { o, r } = page5(packet);
  return { severity: 'meaningful', kind: 'new_regression', criterion: 'Preserve reciprocal companionship in the revision.',
    explanation: 'Synthetic explanation: the companion still helps in the revised passage.', original: [ref(o[0])], revised: [ref(r[0])], ...extra };
};
type Reviewer = (packet: Packet) => Record<string, unknown>[];
const FINAL_SUMMARY = 'Synthetic final-only reading with no findings.', COMPARISON_SUMMARY = 'Synthetic comparison reading for the operator view.';

type ComparisonOutcome = 'complete' | 'max_output_tokens' | 'content_filter' | 'unknown_cost';
type RepairScenario = { finalFinding?: 'meaningful' | 'polish'; repair?: 'scoped' | 'unchanged' | 'out_of_scope';
  stayHeld?: boolean; pauseForEditor?: boolean; comparisons?: ComparisonOutcome[];
  affectedRange?: StoryRepairRange; editablePages?: number[]; repairPage?: number; continuation?: 'pass' | 'hold' | 'outside' };
const FIX = 'דיני הנהנה כשתמר החזירה לה את הציור.';
const RANGE_FIX = 'הן התחילו לרקוד סביב שולחן הציורים.';
function finalFinding(packet: Packet, severity: 'meaningful' | 'polish') {
  return { severity, kind: 'issue', criterion: 'Show the brief response that resolves the central misunderstanding.',
    explanation: 'The response that leads to the shared game belongs in this scene.', original: [],
    revised: [ref(packet.manuscript!.pages[4].units[0])] };
}
async function heldOrder(policy: EngineSpendPolicy, comparisonRows: Reviewer, correct?: (input: any) => unknown, scenario?: RepairScenario) {
  const s = await engineTestDb(); stores.push(s);
  const objects = new Map<string, Buffer>();
  const storage: EnginePrivateStorage = { put: async (key, bytes) => { objects.set(key, bytes); }, read: async key => objects.get(key)!,
    sign: async () => { throw Error('not_used'); } };
  for (const [key, value] of Object.entries(syntheticEngineQaEnv())) vi.stubEnv(key, value);
  vi.stubEnv('ENGINE_SITE_QA_PAYMENT', 'fake');
  const qa = prepareEngineOrder({ ...orderInput(), fictionalQa: true }, s.parent, resolveEngineWizardOptions());
  await s.pg.query('UPDATE "WizardSession" SET "sessionId"=$1,data=$2 WHERE id=$3',
    [qa.sessionId, JSON.stringify({ ...qa.snapshot, inputSha256: qa.inputSha256 }), 'synthetic_session']);
  await s.pg.exec('ALTER TABLE "Order" ADD COLUMN "paymentId" text, ADD COLUMN "userId" text, ADD COLUMN "selectedVoice" text');
  await s.pg.query('UPDATE "Order" SET "paymentId"=$1, "userId"=$2, "selectedVoice"=$3 WHERE id=$4',
    ['qa_fake:synthetic_order', s.parent.id, 'dad_v2', orderId]);
  await s.pg.query('UPDATE "Order" SET "paymentProvider"=$1, "paymeTransactionId"=NULL, data=data || $2::jsonb WHERE id=$3',
    ['qa_fake', JSON.stringify({ storySourceHash: qa.inputSha256, selectedVoice: 'dad_v2', paymentId: 'qa_fake:synthetic_order' }), orderId]);
  const originalDispatch = { version: 'vercel-qa-queue/v1' as const, policySha256: enginePolicyDigest(policy), deploymentId: 'dpl_syntheticOld' };
  if (scenario?.continuation) {
    await s.pg.exec('ALTER TABLE "Order" ADD COLUMN "checkoutAttemptToken" text, ADD COLUMN "checkoutAttemptAt" timestamptz');
    await s.pg.query('UPDATE "Order" SET status=$1,"paymentProvider"=NULL,"paymentId"=NULL WHERE id=$2', ['pending_payment', orderId]);
    await confirmEngineQaFakePayment(s.db, orderId, s.parent.id, originalDispatch);
  }
  await startEnginePersonalJob(s.db, orderId, policy);
  const loaded = await loadEngineOrderSnapshot(s.db, orderId);

  let responses = 0, comparisonAnswer: unknown = null, repairPosts = 0, repairPolls = 0;
  let pendingRepair: unknown;
  const snapshots: { packet: Packet; packetDigest: string }[] = [];
  const comparisonBodies: string[] = [];
  const pendingComparisons = new Map<string, unknown>();
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'request-id': 'req_synthetic' } });
    if (url === BATCH && init?.method === 'POST') return json({ id: 'msgbatch_synthetic', processing_status: 'in_progress' });
    if (url === `${BATCH}/msgbatch_synthetic`) return json({ id: 'msgbatch_synthetic', processing_status: 'ended', results_url: `${BATCH}/msgbatch_synthetic/results` });
    if (url === `${BATCH}/msgbatch_synthetic/results`) return new Response(JSON.stringify({ custom_id: 'story_author', result: { type: 'succeeded', message: {
      id: 'msg_synthetic_author', type: 'message', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(story('author')) }],
      usage: { input_tokens: 100, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, service_tier: 'batch' } } } }) + '\n');
    if (scenario?.pauseForEditor && url === `${RESPONSES}/resp_synthetic_content_repair` && init?.method === 'GET') {
      repairPolls++;
      return json(pendingRepair);
    }
    if (pendingComparisons.has(url) && init?.method === 'GET') {
      const pending = pendingComparisons.get(url);
      pendingComparisons.delete(url);
      return json(pending);
    }
    if (url !== RESPONSES || init?.method !== 'POST') throw Error(`synthetic_unexpected_${url}`);
    const body = JSON.parse(String(init.body)), name = body.text.format.name;
    let output: unknown = story('editor');
    if (name === 'engine_story_reading') {
      const inspected = JSON.parse(body.input) as { packetDigest: string; packet: Packet };
      snapshots.push(inspected);
      const { packetDigest, packet } = inspected;
      const keepHeld = scenario?.stayHeld && (!scenario.continuation || !packet.storyRepairScope || scenario.continuation === 'hold');
      const findings = scenario?.finalFinding && (!repairPosts || keepHeld) && packet.manuscript
        ? [{ ...finalFinding(packet, scenario.finalFinding),
          ...(packet.storyRepairScope ? { affectedRange: scenario.affectedRange ?? null } : {}) }] : [];
      output = packet.manuscript ? { packetDigest, summary: FINAL_SUMMARY, findings }
        : comparisonAnswer = { packetDigest, summary: COMPARISON_SUMMARY, findings: comparisonRows(packet) };
      if (!packet.manuscript && scenario?.comparisons) {
        const outcome = scenario.comparisons[comparisonBodies.length] ?? 'complete';
        comparisonBodies.push(String(init.body));
        const id = `resp_synthetic_${responses++}`;
        const common = { id, model: 'gpt-6.1-sol', service_tier: 'default', max_output_tokens: body.max_output_tokens, error: null };
        pendingComparisons.set(`${RESPONSES}/${id}`, outcome === 'complete'
          ? { ...common, status: 'completed', usage: { input_tokens: 100, output_tokens: 100 }, output_text: JSON.stringify(output) }
          : { ...common, status: 'incomplete', incomplete_details: { reason: outcome === 'content_filter' ? outcome : 'max_output_tokens' },
            ...(outcome === 'unknown_cost' ? {} : { usage: { input_tokens: 100, output_tokens: body.max_output_tokens } }),
            output_text: '{"findings":[' + ' '.repeat(12_000) });
        return json({ id, status: 'queued' });
      }
    } else if (name === 'engine_story_citation_correction') {
      if (!correct) throw Error('synthetic_correction_unexpected');
      output = correct(JSON.parse(body.input));
    } else {
      const input = JSON.parse(body.input);
      if (input.editablePages) {
        repairPosts++;
        if (repairPosts === 2 && scenario?.continuation) {
          expect(input.editablePages).toEqual([3, 4, 5, 6]);
          expect(input.draft.pages[4].text).toContain(FIX);
          const revised = { ...input.draft, pages: input.draft.pages.map((page: { text: string }) => ({ text: page.text })) };
          revised.pages[5].text += ` ${RANGE_FIX}`;
          if (scenario.continuation === 'outside') revised.pages[0].text += ' תוכן נעול השתנה.';
          revised.editorChanges = input.readerObservations.findings.map((finding: { id: string }) => `${finding.id} changed: Synthetic range edit.`);
          return json({ id: `resp_synthetic_${responses++}`, model: 'gpt-6.1-sol', service_tier: 'default', status: 'completed',
            usage: { input_tokens: 100, output_tokens: 100 }, output_text: JSON.stringify(revised) });
        }
        expect(input.editablePages).toEqual(scenario?.editablePages ?? [5]);
        expect(input.readerObservations.findings).toHaveLength(1);
        const edited = story('editor');
        if (scenario?.repair === 'scoped' || scenario?.repair === 'out_of_scope') edited.pages[(scenario.repairPage ?? 5) - 1].text += ` ${FIX}`;
        if (scenario?.repair === 'out_of_scope') edited.pages[1].text += ' שינוי מחוץ לתחום.';
        edited.editorChanges = [`${input.readerObservations.findings[0].id} changed: Fixed only the cited reaction.`];
        output = edited;
        if (scenario?.pauseForEditor) {
          pendingRepair = { id: 'resp_synthetic_content_repair', model: 'gpt-6.1-sol', service_tier: 'default', status: 'completed',
            usage: { input_tokens: 100, output_tokens: 100 }, output_text: JSON.stringify(output) };
          return json({ id: 'resp_synthetic_content_repair', status: 'queued' });
        }
      }
    }
    return json({ id: `resp_synthetic_${responses++}`, model: 'gpt-6.1-sol', service_tier: 'default', status: 'completed',
      usage: { input_tokens: 100, output_tokens: 100 }, output_text: JSON.stringify(output) });
  });
  const ports = { fetch: fetch as unknown as typeof globalThis.fetch, openAIKey: () => 'SYNTHETIC_ONLY', anthropicKey: () => 'SYNTHETIC_ONLY' };
  let admitted: Awaited<ReturnType<typeof prepareEngineStorySource>> | undefined;
  const recipe = async (runtime: EngineRuntime) => {
    const result = await prepareEngineStorySource(runtime, loaded.snapshot, ports, s.db);
    assertEngineStoryRepairLineage(runtime, result.source);
    const { request, options } = loaded.snapshot;
    prepareCurrentPersonalStoryboard(request, result.source, options);
    admitted = result;
    await runtime.advance('native');
  };
  async function drive(assertAdmission: (authority: EngineRuntime['checkpoint']['authority']) => Promise<void> = async () => {}) {
    let result: Awaited<ReturnType<typeof runEngineDurableInvocation>> | undefined;
    for (let hop = 0; hop < 16 && result?.kind !== 'held' && !admitted; hop++)
      result = await runEngineDurableInvocation(s.db, orderId, { storage, executor: 'chunk', recipe, assertAdmission });
    return { result, admitted };
  }
  const first = await drive();
  const storageSpy = vi.fn(() => storage);
  const read = (actor = s.parent.id, origin = syntheticQaOrigin) => readQaStoryReadings(s.db, storageSpy, orderId, actor, origin);
  const rowsNow = async () => ({ order: await s.db.order.findUnique({ where: { id: orderId } }),
    job: await s.db.generationJob.findUnique({ where: { orderId } }) });
  return { ...s, ...first, fetch, read, storage, storageSpy, objects, rowsNow, snapshots, repairPosts, repairPolls, comparisonBodies,
    originalDispatch, ports, loaded, drive,
    comparisonAnswer: () => comparisonAnswer,
    checkpoint: async () => parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId } }))!.pipelineCache) };
}
const admittedFinal = { step: 'story_final_review', status: 'admitted', summary: FINAL_SUMMARY, citationCorrected: false, findings: [] };
const quote = (u: Unit) => ({ pageNumber: 5, quote: u.text });

describe('a single protected continuation on the existing held order', () => {
  async function fixture(continuation: 'pass' | 'hold' | 'outside', forCover = false) {
    const parentPolicy: EngineSpendPolicy = forCover ? { ...retryEnabled, engineProfile: { ...retryEnabled.engineProfile!,
      savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, pageRedrawRecoveryPolicy: 'page-redraw-recovery/v1',
      hostedLocationsRepairPolicy: 'hosted-locations-repair/v1', locationsSheetDirectionPolicy: 'locations-sheet-direction/v3',
      hostedSheetRepairPolicy: 'hosted-sheet-repair/v2', narrationRetryPolicy: 'narration-retry/v2',
    } } : repairEnabled;
    const run = await heldOrder(parentPolicy, () => [], undefined, { finalFinding: 'meaningful', repair: 'scoped', stayHeld: true, continuation });
    expect(run.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_READING_HELD });
    const checkpoint = await run.checkpoint(), { order } = await run.rowsNow();
    const ledger = () => run.db.atomicOperationReceipt.findMany({ where: { orderId,
      kind: { in: ['engine_site_call_claim_v1', 'engine_site_call_result_v1'] } } });
    const history = await ledger(), reject = (): never => { throw Error('no_provider_or_write_in_plan'); };
    const dry = await planHeldStoryContinuation({ checkpoint, signal: new AbortController().signal, check() {},
      async result(step) { return await readQaSettledResult(run.db, () => run.storage, orderId, checkpoint, step) ?? reject(); },
      call: reject, load: reject, save: reject, advance: reject }, run.loaded.snapshot,
    { fetch: reject, openAIKey: reject, anthropicKey: reject }, { firstPage: 3, lastPage: 6 });
    const latestPolicy: EngineSpendPolicy = { ...parentPolicy, sourceRevision: 'b'.repeat(40),
      engineProfile: { ...parentPolicy.engineProfile!, storyContentRepairPolicy: STORY_CONTENT_REPAIR_RANGE_POLICY,
        storyComparisonOutputRetryPolicy: undefined } };
    const grant = { version: STORY_CONTINUATION_VERSION, orderId, sourceRevision: latestPolicy.sourceRevision,
      parentAuthoritySha256: canonicalHash(checkpoint.authority), parentCheckpointSha256: canonicalHash(checkpoint),
      parentLedgerSha256: storyContinuationLedgerPin(history), originalPaymentSha256: canonicalHash(run.originalDispatch),
      expectedDeliveryFence: order!.deliveryFenceVersion, targetSourceSha256: dry.sourceSha256, editorInputSha256: dry.inputSha256,
      approvedReviewSha256: '1'.repeat(64), scope: { firstPage: 3, lastPage: 6 }, expiresAt: Date.now() + 60_000 };
    const configure = (value: typeof grant = grant) => vi.stubEnv('ENGINE_SITE_QA_STORY_CONTINUATION', JSON.stringify(value));
    for (const [key, value] of Object.entries(syntheticEngineActivationEnv())) vi.stubEnv(key, value);
    vi.stubEnv('ENGINE_SITE_SPEND_POLICY', JSON.stringify(latestPolicy));
    vi.stubEnv('ENGINE_SITE_SOURCE_REVISION', latestPolicy.sourceRevision);
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticNew');
    vi.stubEnv('GENERATION_SECRET', 'synthetic_queue_only');
    configure();
    const activate = (actor = run.parent.id, origin = syntheticQaOrigin) => activateEngineStoryContinuation(run.db, () => run.storage, orderId, actor, origin);
    return { ...run, ledger, history, grant, configure, activate, checkpointBefore: checkpoint, dry, latestPolicy };
  }

  it('pins old receipts and payment and runs one fresh editor and two reviews through the SQL meter', async () => {
    const run = await fixture('pass');
    await expect(run.activate('different_parent')).rejects.toMatchObject({ code: 'engine_story_continuation_unavailable' });
    await expect(run.activate(run.parent.id, 'https://different.example.invalid')).rejects.toMatchObject({ code: 'engine_story_continuation_unavailable' });
    const beforePosts = run.fetch.mock.calls.length;
    run.configure({ ...run.grant, editorInputSha256: '2'.repeat(64) });
    await expect(run.activate()).rejects.toMatchObject({ code: 'engine_story_continuation_plan_changed' });
    expect(await readStoryContinuationRecord(run.db, orderId)).toBeNull();
    expect(run.fetch.mock.calls).toHaveLength(beforePosts);
    run.configure();
    const start = await run.activate();
    expect(await run.activate()).toEqual(start);
    run.configure({ ...run.grant, scope: { firstPage: 2, lastPage: 6 } });
    await expect(run.activate()).rejects.toMatchObject({ code: 'engine_story_continuation_already_used' });
    run.configure();
    expect(await matchesEngineQaQueuePayment(run.db, orderId, start.dispatch)).toBe(true);
    expect(await run.ledger()).toEqual(run.history);
    const registered = await readStoryContinuationRecord(run.db, orderId);
    expect(registered?.parentCheckpoint).toEqual(run.checkpointBefore);
    expect((await run.checkpoint()).calls).toEqual(run.checkpointBefore.calls);
    const oldAttempt = { step: 'story_author', wireSha256: run.checkpointBefore.calls.story_author.wireSha256,
      maximumMicroUsd: run.checkpointBefore.authority.budget.steps.find(slot => slot.id === 'story_author')!.maximumMicroUsd };
    await expect(reserveEngineCall(run.db, { authority: run.checkpointBefore.authority, call: oldAttempt })).rejects.toMatchObject({ code: 'engine_story_continuation_parent_closed' });
    const result = await run.drive(async authority => assertEnginePolicyCurrent(authority));
    expect(result.result).toMatchObject({ kind: 'progress', phase: 'native' });
    expect(run.fetch.mock.calls.length - beforePosts).toBe(3);
    expect(result.admitted?.source.simpleSource.version).toBe(HOSTED_CONTINUED_SIMPLE_SOURCE_VERSION);
    expect(result.admitted?.source.manuscript.pages[4].text).toContain(FIX);
    expect(result.admitted?.source.manuscript.pages[5].text).toContain(RANGE_FIX);
    expect(result.admitted?.source.accounting.providerCalls).toBe(4);
    const cp = await run.checkpoint();
    expect(Object.keys(cp.calls).filter(step => !run.checkpointBefore.calls[step]).sort())
      .toEqual([STORY_CONTINUATION_EDITOR, ...Object.values(STORY_CONTINUATION_READINGS)].sort());
    expect(await inspectEngineOrderMeter(run.db, cp.authority)).toMatchObject({ logicalCalls: 10, pendingCalls: 0, blocked: false });
    const keys = new Set(run.history.map(row => row.operationKey));
    expect(storyContinuationLedgerPin((await run.ledger()).filter(row => keys.has(row.operationKey)))).toBe(run.grant.parentLedgerSha256);

    const saved = result.admitted!;
    const afterStory = run.fetch.mock.calls.length;
    const resumed = await runEngineDurableInvocation(run.db, orderId, { storage: run.storage, executor: 'chunk',
      assertAdmission: async authority => assertEnginePolicyCurrent(authority),
      recipe: async runtime => {
        await verifySavedStoryContinuation(runtime, run.loaded.snapshot, run.ports, saved);
        const changed = structuredClone(saved);
        changed.source.manuscript.pages[5].text += ' גרסה אחרת.';
        await runtime.save('prepared_source', changed);
        await createEngineNativeRecipe({ db: run.db, storage: run.storage, snapshot: run.loaded.snapshot, ports: run.ports })(runtime);
      },
    });
    expect(resumed).toMatchObject({ kind: 'held', code: 'engine_story_content_repair_lineage' });
    expect(run.fetch.mock.calls).toHaveLength(afterStory);
  });

  it('rechecks the same fake payment after the saved draft is opened', async () => {
    const run = await fixture('pass');
    const count = run.fetch.mock.calls.length;
    const read = run.storage.read;
    run.storage.read = async key => {
      await run.pg.query('UPDATE "Order" SET "paymentProvider"=$1, "paymeTransactionId"=$2 WHERE id=$3',
        ['payme', 'synthetic_other_payment', orderId]);
      return read(key);
    };
    await expect(run.activate()).rejects.toMatchObject({ code: 'engine_story_continuation_hold_changed' });
    expect(await readStoryContinuationRecord(run.db, orderId)).toBeNull();
    expect(await run.checkpoint()).toEqual(run.checkpointBefore);
    expect(run.fetch.mock.calls).toHaveLength(count);
  });

  it('activates one held cover on the same payment, preserves both ancestor authorities and keeps historical charges in the live meter', async () => {
    const run = await fixture('pass', true);
    const storyStart = await run.activate();
    expect((await run.drive()).result).toMatchObject({ kind: 'progress', phase: 'native' });
    const originalPrepared = { source: 'synthetic fixture only' };
    const savedHold = { version: SAVED_PAGE_RECOVERY, pageNumber: 0, attempts: 2, reason: 'edit_exhausted',
      candidateSha: '9'.repeat(64), rechecked: false, reviewEndedAtOutputLimit: false, requirements: ['scene_plan'] };
    let terminal;
    for (let i = 0; i <= COVER_CONTINUATION_PARENT_STEPS.length; i++) {
      terminal = await runEngineDurableInvocation(run.db, orderId, { executor: 'chunk', storage: run.storage,
        assertAdmission: async authority => assertEnginePolicyCurrent(authority), recipe: async runtime => {
          for (const step of COVER_CONTINUATION_PARENT_STEPS) {
            const wire = { step, source: 'synthetic' };
            const slot = runtime.checkpoint.authority.budget.steps.find(s => s.id === step)!;
            await runtime.call({ wire, call: { step, wireSha256: canonicalHash(wire), maximumMicroUsd: slot.maximumMicroUsd },
              requiredMs: 1000, execute: async (_pending, _signal, guard) => {
                await guard(); return { kind: 'completed',
                  result: { output: 'synthetic', raw: {}, estimatedMicroUsd: 10, usable: true } };
              } });
          }
          await runtime.save('prepared_source', originalPrepared);
          await runtime.save('page_retry_0', { decision: 'synthetic' });
          await runtime.save(SAVED_PAGE_HOLD_OUTPUT, savedHold);
          throw new EngineSiteError(ENGINE_SAVED_PAGE_HELD);
        } });
      if (terminal.kind === 'held') break;
    }
    expect(terminal).toMatchObject({ kind: 'held', code: ENGINE_SAVED_PAGE_HELD, operatorParked: true });
    const parent = await run.checkpoint(), originalStory = await readStoryContinuationRecord(run.db, orderId);
    const before = await inspectEngineOrderMeter(run.db, parent.authority);
    const policy: EngineSpendPolicy = { ...run.latestPolicy, sourceRevision: 'c'.repeat(40),
      engineProfile: { ...run.latestPolicy.engineProfile!, coverCameraRecoveryPolicy: COVER_CAMERA_RECOVERY } };
    const grant = { orderId, version: COVER_CONTINUATION, sourceRevision: policy.sourceRevision,
      parentCheckpointSha256: canonicalHash(parent), parentAuthoritySha256: canonicalHash(parent.authority),
      parentLedgerSha256: storyContinuationLedgerPin(await run.ledger()),
      originalPaymentSha256: canonicalHash(run.originalDispatch), parentStoryContinuationSha256: canonicalHash(originalStory),
      preparedSourceSha256: canonicalHash(originalPrepared), savedPageHoldSha256: canonicalHash(savedHold),
      approvedReviewSha256: '6'.repeat(64), historicalSteps: Object.keys(parent.calls).sort(),
      expectedDeliveryFence: (await run.rowsNow()).order!.deliveryFenceVersion, expiresAt: Date.now() + 60_000 };
    const configure = (value = grant) => vi.stubEnv('ENGINE_SITE_QA_COVER_CONTINUATION', JSON.stringify(value));
    const activate = (actor = run.parent.id, origin = syntheticQaOrigin) => activateEngineCoverContinuation(run.db, () => run.storage, orderId, actor, origin);
    vi.stubEnv('ENGINE_SITE_SPEND_POLICY', JSON.stringify(policy));
    vi.stubEnv('ENGINE_SITE_SOURCE_REVISION', policy.sourceRevision);
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticCover');
    configure();
    await expect(activate('foreign_parent')).rejects.toMatchObject({ code: 'engine_cover_continuation_unavailable' });
    await expect(activate(run.parent.id, 'https://foreign.example.invalid')).rejects.toMatchObject({ code: 'engine_cover_continuation_unavailable' });
    configure({ ...grant, preparedSourceSha256: '7'.repeat(64) });
    await expect(activate()).rejects.toMatchObject({ code: 'engine_cover_continuation_evidence_changed' });
    configure({ ...grant, parentLedgerSha256: '7'.repeat(64) });
    await expect(activate()).rejects.toMatchObject({ code: 'engine_cover_continuation_parent_ledger_changed' });
    expect(await readCoverContinuationRecord(run.db, orderId)).toBeNull();
    configure();
    const first = await activate();
    expect(await activate()).toEqual(first);
    expect(await matchesEngineQaQueuePayment(run.db, orderId, first.dispatch)).toBe(true);
    expect(await matchesEngineQaQueuePayment(run.db, orderId, storyStart.dispatch)).toBe(false);
    expect(await matchesEngineQaQueuePayment(run.db, orderId, run.originalDispatch)).toBe(false);
    const current = await run.checkpoint();
    expect(current.phase).toBe('native');
    expect(current.outputs).toEqual(parent.outputs);
    expect(current.calls).toEqual(parent.calls);
    expect(await readStoryContinuationRecord(run.db, orderId)).toEqual(originalStory);
    expect(storyContinuationLedgerPin(await run.ledger())).toBe(grant.parentLedgerSha256);
    expect(await inspectEngineOrderMeter(run.db, current.authority)).toEqual(before);
    const coverDraw = { step: 'page_0_2', wireSha256: 'a'.repeat(64),
      maximumMicroUsd: current.authority.budget.steps.find(s => s.id === 'page_0_2')!.maximumMicroUsd };
    const unspentOld = { step: 'page_1_0', wireSha256: 'b'.repeat(64),
      maximumMicroUsd: parent.authority.budget.steps.find(s => s.id === 'page_1_0')!.maximumMicroUsd };
    await expect(reserveEngineCall(run.db, { authority: parent.authority, call: unspentOld }))
      .rejects.toMatchObject({ code: 'engine_cover_continuation_parent_closed' });
    expect((await reserveEngineCall(run.db, { authority: current.authority, call: coverDraw })).dispatchGranted).toBe(true);
    expect((await reserveEngineCall(run.db, { authority: current.authority, call: coverDraw })).dispatchGranted).toBe(false);
    await settleEngineCall(run.db, { authority: current.authority, ...coverDraw, completed: false,
      estimatedMicroUsd: null, receiptSha256: 'd'.repeat(64) });
    await expect(reserveEngineCall(run.db, { authority: current.authority, call: unspentOld }))
      .rejects.toMatchObject({ code: 'engine_previous_call_unresolved_or_failed' });
    expect(await inspectEngineOrderMeter(run.db, current.authority))
      .toMatchObject({ logicalCalls: before.logicalCalls + 1, unknownCalls: 1, blocked: true });
  });

  it.each([['hold', ENGINE_STORY_READING_HELD, 3], ['outside', ENGINE_STORY_CONTENT_REPAIR_REFUSED, 1]] as const)(
    'ends a %s continuation without dispatching downstream or granting another continuation', async (caseType, code, calls) => {
      const run = await fixture(caseType);
      const before = run.fetch.mock.calls.length;
      await run.activate();
      const result = await run.drive(async authority => assertEnginePolicyCurrent(authority));
      expect(result.result).toMatchObject({ kind: 'held', code, operatorParked: true });
      expect(result.admitted).toBeUndefined();
      expect(run.fetch.mock.calls.length - before).toBe(calls);
      expect((await run.activate()).runnable).toBe(false);
      expect((await run.checkpoint()).calls.initial_storyboard).toBeUndefined();
      if (caseType === 'hold') expect(await run.read()).toContainEqual(expect.objectContaining({
        step: STORY_CONTINUATION_READINGS.final_review, status: 'admitted', findings: expect.arrayContaining([expect.objectContaining({ blocks: true })]),
      }));
    });
});

describe('source-bound story repair ranges', () => {
  it('admits an edit on an uncited spread of a material sequence, then gates that edit with two fresh readings', async () => {
    const run = await heldOrder(rangeRepairEnabled, packet => packet.revised!.pages[5].units.map(u => u.text).join('').includes(FIX)
      ? [] : [row(packet, { kind: 'remaining_problem', finishedStoryImpact: 'not_applicable', affectedRange: { firstPage: 3, lastPage: 6 } })], undefined, {
      editablePages: [3, 4, 5, 6],
      repair: 'scoped', repairPage: 6, pauseForEditor: true,
    });
    expect(run.result).toMatchObject({ kind: 'progress', phase: 'native' });
    expect(run.repairPosts).toBe(1);
    expect(run.repairPolls).toBe(1);
    expect(run.admitted?.source.manuscript.pages[5].text).toContain(FIX);
    expect(run.admitted?.source.manuscript.pages[4].text).not.toContain(FIX);
    expect(run.snapshots.map(record => record.packet.storyRepairScope)).toEqual(Array(4).fill(STORY_CONTENT_REPAIR_RANGE_POLICY));
    expect(new Set(run.snapshots.map(record => record.packetDigest)).size).toBe(4);
    const checkpoint = await run.checkpoint();
    expect(await inspectEngineOrderMeter(run.db, checkpoint.authority)).toMatchObject({ logicalCalls: 7, blocked: false });
  });

  it('parks a result that edits beyond the admitted range before it can get fresh readings', async () => {
    const run = await heldOrder(rangeRepairEnabled, () => [], undefined, {
      finalFinding: 'meaningful', affectedRange: { firstPage: 3, lastPage: 6 }, editablePages: [3, 4, 5, 6],
      repair: 'out_of_scope', repairPage: 6,
    });
    expect(run.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_CONTENT_REPAIR_REFUSED,
      diagnosis: { chain: expect.arrayContaining([expect.objectContaining({ code: 'simple_story_source_repair_scope_changed' })]) } });
    expect(run.repairPosts).toBe(1);
    expect(run.snapshots).toHaveLength(2);
  });

  it('keeps a wide range on a polish note from triggering an edit', async () => {
    const run = await heldOrder(rangeRepairEnabled, () => [], undefined, {
      finalFinding: 'polish', affectedRange: { firstPage: 1, lastPage: 8 },
    });
    expect(run.result).toMatchObject({ kind: 'progress', phase: 'native' });
    expect(run.repairPosts).toBe(0);
  });

  it('accepts only in-manuscript ranges bound to their own citations, without filling gaps between independent findings', () => {
    const finding = (pageNumber: number, affectedRange: StoryRepairRange): SimpleEditorGuidance['findings'][number] => ({
      id: `finding-${pageNumber}`, severity: 'meaningful', criterion: 'Synthetic story criterion.', original: [],
      revised: [{ pageNumber, quote: 'Synthetic exact quote.' }], explanation: 'Synthetic explanation.', affectedRange,
    });
    const guidance: SimpleEditorGuidance = { version: 'source-bound-simple-editor-guidance/v1', requestId: 'request',
      targetDigest: 'target', readingDigests: [], findings: [finding(2, { firstPage: 1, lastPage: 3 }),
        finding(7, { firstPage: 6, lastPage: 8 })] };
    expect(storyRepairPages(guidance, 8, STORY_CONTENT_REPAIR_RANGE_POLICY)).toEqual([1, 2, 3, 6, 7, 8]);
    expect(storyRepairPages(guidance, 8, STORY_CONTENT_REPAIR_POLICY)).toEqual([2, 7]);
    for (const affectedRange of [{ firstPage: 1, lastPage: 9 }, { firstPage: 4, lastPage: 2 }, { firstPage: 3, lastPage: 8 }]) {
      expect(storyRepairPages({ ...guidance, findings: [finding(2, affectedRange)] }, 8, STORY_CONTENT_REPAIR_RANGE_POLICY)).toEqual([2]);
    }
  });
});

describe('one metered retry of a truncated hosted comparison', () => {
  it('replays the original failure and the retry independently across background polls', async () => {
    const run = await heldOrder(retryEnabled, () => [], undefined, { comparisons: ['max_output_tokens', 'complete'] });
    const checkpoint = await run.checkpoint();
    const retry = STORY_COMPARISON_RETRY_SLOT.id;
    expect(run.result).toMatchObject({ kind: 'progress', phase: 'native' });
    expect(run.comparisonBodies).toEqual([run.comparisonBodies[0], run.comparisonBodies[0]]);
    expect(checkpoint.calls[retry]).toMatchObject({ wireSha256: checkpoint.calls.story_comparison.wireSha256, polls: 1, settled: true });
    expect(checkpoint.calls.story_comparison).toMatchObject({ polls: 1, settled: true });
    expect(checkpoint.calls[retry].resultAssetId).not.toBe(checkpoint.calls.story_comparison.resultAssetId);
    expect(await readEngineCallResult(run.db, checkpoint.authority, 'story_comparison')).toMatchObject({
      completed: false, comparisonOutputLimit: true, estimatedMicroUsd: 160_200,
    });
    expect(await readEngineCallResult(run.db, checkpoint.authority, retry)).toMatchObject({ completed: true, estimatedMicroUsd: 1200 });
    expect(await inspectEngineOrderMeter(run.db, checkpoint.authority)).toMatchObject({
      logicalCalls: 5, failedCalls: 1, pendingCalls: 0, unknownCalls: 0, blocked: false,
    });
    expect(run.repairPosts).toBe(0);
  }, 20_000);

  it('uses the retry on a repaired manuscript and retains the normal story hold and operator replay', async () => {
    const run = await heldOrder(retryEnabled, () => [], undefined, {
      comparisons: ['complete', 'max_output_tokens', 'complete'], finalFinding: 'meaningful', repair: 'scoped', stayHeld: true,
    });
    expect(run.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_READING_HELD });
    expect(run.repairPosts).toBe(1);
    expect(run.comparisonBodies).toHaveLength(3);
    expect(run.comparisonBodies[2]).toBe(run.comparisonBodies[1]);
    expect(run.comparisonBodies[1]).not.toBe(run.comparisonBodies[0]);
    const calls = (await run.checkpoint()).calls;
    expect(calls[STORY_COMPARISON_RETRY_SLOT.id].wireSha256).toBe(calls.story_repair_comparison.wireSha256);
    expect(await run.read()).toContainEqual(expect.objectContaining({ step: 'story_repair_comparison', status: 'admitted' }));
  }, 20_000);

  it('parks after the retry is cut short without dispatching a third comparison', async () => {
    const run = await heldOrder(retryEnabled, () => [], undefined, { comparisons: ['max_output_tokens', 'max_output_tokens'] });
    expect(run.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_COMPARISON_RETRY_HELD, operatorParked: true, terminalWritten: false });
    expect(run.comparisonBodies).toHaveLength(2);
    expect((await run.rowsNow()).job).toMatchObject({ currentStage: 'engine_site_operator', retryable: false });
    expect(await inspectEngineOrderMeter(run.db, (await run.checkpoint()).authority)).toMatchObject({ logicalCalls: 5, failedCalls: 2, blocked: true });
  });

  it('does not reuse the slot for a different comparison after the first retry recovered', async () => {
    const run = await heldOrder(retryEnabled, () => [], undefined, {
      comparisons: ['max_output_tokens', 'complete', 'max_output_tokens'], finalFinding: 'meaningful', repair: 'scoped',
    });
    expect(run.comparisonBodies).toHaveLength(3);
    expect(run.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_COMPARISON_RETRY_HELD,
      diagnosis: { chain: expect.arrayContaining([expect.objectContaining({ code: 'engine_story_comparison_retry_already_used' })]) } });
  }, 20_000);

  it.each([
    [retryEnabled, 'content_filter', 'engine_worker_provider_result_unusable'],
    [retryEnabled, 'unknown_cost', 'engine_worker_provider_cost_unknown'],
    [repairEnabled, 'max_output_tokens', 'engine_worker_provider_result_unusable'],
  ] as const)('leaves non-eligible results and legacy authorities outside retry', async (policy, outcome, code) => {
    const run = await heldOrder(policy, () => [], undefined, { comparisons: [outcome] });
    expect(run.result).toMatchObject({ kind: 'held', code });
    expect(run.comparisonBodies).toHaveLength(1);
    expect((await run.checkpoint()).calls[STORY_COMPARISON_RETRY_SLOT.id]).toBeUndefined();
  });
});

describe('hosted story content recovery through the durable worker', () => {
  it('keeps the pre-policy stop for an admitted content finding', async () => {
    const run = await heldOrder(optIn, () => [], undefined, { finalFinding: 'meaningful' });
    expect(run.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_READING_HELD });
    expect(run.repairPosts).toBe(0);
    expect(Object.keys((await run.checkpoint()).calls)).toHaveLength(4);
  });

  it('continues with one scoped edit and a fresh pair of readings, including a worker pause', async () => {
    const run = await heldOrder(repairEnabled, () => [], undefined, { finalFinding: 'meaningful', repair: 'scoped', pauseForEditor: true });
    expect(run.result).toMatchObject({ kind: 'progress', phase: 'native' });
    expect(run.repairPosts).toBe(1);
    expect(run.repairPolls).toBe(1);
    const checkpoint = await run.checkpoint();
    expect(Object.keys(checkpoint.calls).sort()).toEqual([
      'story_author', 'story_editor', 'story_final_review', 'story_comparison', ENGINE_STORY_REPAIR_EDITOR,
      ...Object.values(ENGINE_REPAIRED_STORY_READINGS),
    ].sort());
    const admitted = run.admitted!;
    expect(admitted.readings.every(reading => reading.findings.length === 0)).toBe(true);
    expect(admitted.source.simpleSource.version).toBe(HOSTED_REPAIRED_SIMPLE_SOURCE_VERSION);
    expect(admitted.source.manuscript.pages[4].text).toContain(FIX);
    expect(admitted.source.accounting).toMatchObject({ providerCalls: 3, reservedUsd: 12, estimatedUsd: null });
    expect(run.snapshots.map(record => record.packetDigest)).toHaveLength(4);
    expect(new Set(run.snapshots.map(record => record.packetDigest)).size).toBe(4);
    const pageText = (manuscript: NumberedManuscript) =>
      manuscript.pages[4].units.map(unit => unit.text).join(' ').replace(/\s+/gu, ' ');
    expect(pageText(run.snapshots[2].packet.manuscript!)).toContain(FIX);
    expect(pageText(run.snapshots[3].packet.original!)).not.toContain(FIX);
    expect(pageText(run.snapshots[3].packet.revised!)).toContain(FIX);
  });

  it('saves both rounds for the operator when the fresh review still holds', async () => {
    const run = await heldOrder(repairEnabled, () => [], undefined, { finalFinding: 'meaningful', repair: 'scoped', stayHeld: true });
    expect(run.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_READING_HELD, operatorParked: true });
    expect(run.repairPosts).toBe(1);
    const before = await run.rowsNow(), calls = run.fetch.mock.calls.length;
    const readings = await run.read();
    expect(readings?.map(reading => [reading.step, reading.status])).toEqual([
      ['story_final_review', 'admitted'], ['story_comparison', 'admitted'],
      [ENGINE_REPAIRED_STORY_READINGS.final_review, 'admitted'], [ENGINE_REPAIRED_STORY_READINGS.comparison, 'admitted'],
    ]);
    expect(await run.rowsNow()).toEqual(before);
    expect(run.fetch.mock.calls.length).toBe(calls);
  });

  it.each([['unchanged', 'repair_no_text_change'], ['out_of_scope', 'repair_scope_changed']] as const)(
    'records the %s repair and stops before buying another review', async (repair, cause) => {
      const run = await heldOrder(repairEnabled, () => [], undefined, { finalFinding: 'meaningful', repair });
      expect(run.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_CONTENT_REPAIR_REFUSED, operatorParked: true,
        diagnosis: { chain: expect.arrayContaining([expect.objectContaining({ code: `simple_story_source_${cause}` })]) } });
      expect(Object.keys((await run.checkpoint()).calls)).toHaveLength(5);
      expect(run.repairPosts).toBe(1);
      expect((await run.read())?.map(reading => reading.status)).toEqual(['admitted', 'admitted']);
    });

  it('stops with the saved finding before claiming the editor when the repair sequence does not fit the budget', async () => {
    const run = await heldOrder({ ...repairEnabled, maximumMicroUsd: 2_000_000 }, () => [], undefined, { finalFinding: 'meaningful' });
    expect(run.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_CONTENT_REPAIR_REFUSED, operatorParked: true,
      diagnosis: { chain: expect.arrayContaining([expect.objectContaining({ code: 'engine_story_content_repair_budget' })]) } });
    expect(run.repairPosts).toBe(0);
    expect(Object.keys((await run.checkpoint()).calls)).toHaveLength(4);
    expect((await run.read())?.[0]).toMatchObject({ status: 'admitted', findings: [expect.objectContaining({ blocks: true })] });
  });

  it('continues with the original source when there is only polish', async () => {
    const run = await heldOrder(repairEnabled, () => [], undefined, { finalFinding: 'polish' });
    expect(run.result).toMatchObject({ kind: 'progress', phase: 'native' });
    expect(run.repairPosts).toBe(0);
    expect(Object.keys((await run.checkpoint()).calls)).toHaveLength(4);
  });
});

describe('the QA operator view of a text hold is the engine\'s own compiled decision, under the order\'s authority', () => {
  it('shows a historical comparison answer carrying an impact as refused under an authority without the policy', async () => {
    const h = await heldOrder(legacy, packet => [row(packet, { finishedStoryImpact: 'requirement_still_met' })]);
    expect(h.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_READING_INVALID, operatorParked: true });
    const before = await h.rowsNow(), calls = h.fetch.mock.calls.length;
    const view = await h.read();
    expect(view).toEqual([admittedFinal, { step: 'story_comparison', status: 'refused', refusal: 'critic_binding', raw: h.comparisonAnswer() }]);
    expect(JSON.stringify(view![1])).not.toContain('"blocks"');
    // Read only: no provider call, no row change.
    expect(h.fetch.mock.calls.length).toBe(calls);
    expect(await h.rowsNow()).toEqual(before);
  });

  it('shows an opt-in comparison answer without the impact as refused', async () => {
    const h = await heldOrder(optIn, packet => [row(packet, {})]);
    expect(h.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_READING_INVALID });
    expect(await h.read()).toEqual([admittedFinal, { step: 'story_comparison', status: 'refused', refusal: 'critic_binding', raw: h.comparisonAnswer() }]);
  });

  it('shows a wrong kind and impact pairing as refused by the row-shape rule, never as a nonblocking finding', async () => {
    const h = await heldOrder(optIn, packet => [row(packet, { kind: 'improvement', severity: 'polish', finishedStoryImpact: 'breaks_requirement' })]);
    expect(h.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_READING_INVALID });
    const view = await h.read();
    expect(view![1]).toEqual({ step: 'story_comparison', status: 'refused', refusal: 'critic_finished_impact', raw: h.comparisonAnswer() });
  });

  it('shows admitted opt-in findings with the engine predicate and the resolved source text', async () => {
    let units: { o: Unit[]; r: Unit[] } | undefined;
    const h = await heldOrder(optIn, packet => { units = page5(packet); return [
      row(packet, { finishedStoryImpact: 'requirement_still_met' }),
      row(packet, { criterion: 'Keep the companion’s substantial role.', explanation: 'The revision removes the companion from the rescue.',
        finishedStoryImpact: 'breaks_requirement' }),
      row(packet, { severity: 'polish', kind: 'improvement', criterion: 'Clearer staging for the listener.',
        explanation: 'The reunion is easier to follow.', finishedStoryImpact: 'not_applicable' }),
    ]; });
    expect(h.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_READING_HELD, operatorParked: true });
    const view = await h.read(), answer = h.comparisonAnswer() as { findings: Record<string, unknown>[] };
    const shown = (n: number, blocks: boolean) => {
      const { original: _o, revised: _r, ...rest } = answer.findings[n];
      return { ...rest, blocks, original: [quote(units!.o[0])], revised: [quote(units!.r[0])] };
    };
    expect(view).toEqual([admittedFinal, { step: 'story_comparison', status: 'admitted', summary: COMPARISON_SUMMARY, citationCorrected: false,
      findings: [shown(0, false), shown(1, true), shown(2, false)] }]);
  });

  it('keeps the historical rule for an authority without the policy', async () => {
    const h = await heldOrder(legacy, packet => [row(packet, {}),
      row(packet, { severity: 'polish', kind: 'improvement', criterion: 'Clearer staging for the listener.', explanation: 'The reunion is easier to follow.' })]);
    expect(h.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_READING_HELD });
    const view = await h.read();
    expect(view![1]).toMatchObject({ status: 'admitted', citationCorrected: false });
    expect((view![1] as { findings: { blocks: boolean; finishedStoryImpact?: string }[] }).findings.map(f => [f.blocks, f.finishedStoryImpact]))
      .toEqual([[true, undefined], [false, undefined]]);
  });

  it('shows the corrected references the decision used after the one citation correction', async () => {
    let units: { o: Unit[]; r: Unit[] } | undefined;
    const h = await heldOrder(optIn, packet => {
      units = page5(packet);
      const wrong = { ...ref(units.r[0]), startId: units.r[1].id, endId: units.r[1].id };
      return [row(packet, { finishedStoryImpact: 'requirement_still_met', revised: [wrong] }),
        row(packet, { criterion: 'Keep the companion’s substantial role.', explanation: 'The revision removes the companion from the rescue.',
          finishedStoryImpact: 'breaks_requirement' })];
    }, input => ({ correctionDigest: input.correctionDigest,
      corrections: input.correction.invalid.map((invalid: { path: unknown }) => ({ path: invalid.path, ...ref(units!.r[0]) })) }));
    expect(h.result).toMatchObject({ kind: 'held', code: ENGINE_STORY_READING_HELD });
    expect(units!.r[1].text).not.toBe(units!.r[0].text);
    expect(Object.keys((await h.checkpoint()).calls)).toContain('story_comparison_citation');
    const view = await h.read(), comparison = view![1] as { status: string; citationCorrected: boolean; findings: { blocks: boolean; revised: unknown[] }[] };
    expect(comparison).toMatchObject({ status: 'admitted', citationCorrected: true });
    expect(comparison.findings.map(f => f.blocks)).toEqual([false, true]);
    expect(comparison.findings[0].revised).toEqual([quote(units!.r[0])]);
  });

  it('keeps the operator gates and shows nothing from receipts that do not replay', async () => {
    const h = await heldOrder(optIn, packet => [row(packet, { finishedStoryImpact: 'breaks_requirement' })]);
    expect(await h.read('different_operator')).toBeUndefined();
    expect(await h.read(h.parent.id, 'https://other.example.invalid')).toBeUndefined();
    expect(h.storageSpy).not.toHaveBeenCalled();
    const calls = h.fetch.mock.calls.length;
    h.storageSpy.mockReturnValue({ ...h.storage, read: async () => Buffer.from('{}') });
    expect(await h.read()).toEqual([{ step: 'story_final_review', status: 'unavailable' }, { step: 'story_comparison', status: 'unavailable' }]);
    expect(h.fetch.mock.calls.length).toBe(calls);
  });
});
