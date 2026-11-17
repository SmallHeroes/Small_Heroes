import { afterEach, describe, expect, it, vi } from 'vitest';
import { engineTestDb } from './engine-test-db';
import { loadEngineOrderSnapshot, startEnginePersonalJob } from '../personal-jobs';
import type { EngineSpendPolicy } from '../platform-policy';
import { parseEngineCheckpoint, runEngineDurableInvocation, type EngineRuntime } from '../durable-worker';
import type { EnginePrivateStorage } from '../private-storage';
import { prepareEngineOrder, resolveEngineWizardOptions } from '../personal-orders';
import { syntheticEngineQaEnv, syntheticQaOrigin } from './synthetic-order';
import { ENGINE_STORY_READING_HELD, ENGINE_STORY_READING_INVALID } from '../contract';
import { readQaStoryReadings } from '../qa-story-readings';
import { prepareEngineStorySource } from '../story-preparation';
import { ENGINE_CURRENT_CUSTOMER_V9, ENGINE_HOSTED_RESPONSES_WAIT_POLICY } from '../current-engine-policy';
import { STORY_COMPARISON_IMPACT_V1 } from '@/lib/personal-wizard/story-comparison-impact';
import { SIMPLE_CHILD_MOMENTUM_VERSION } from '@/lib/personal-wizard/simple-story-experience';
import { citationTokens } from '@/lib/personal-wizard/story-source-citations';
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
type Packet = { original?: { pages: { units: Unit[] }[] }; revised?: { pages: { units: Unit[] }[] }; manuscript?: unknown };
const ref = (u: Unit) => ({ startId: u.id, endId: u.id, anchor: citationTokens(u.text).slice(0, 2).join(' ') });
const page5 = (packet: Packet) => ({ o: packet.original!.pages[4].units, r: packet.revised!.pages[4].units });
const row = (packet: Packet, extra: Record<string, unknown>) => {
  const { o, r } = page5(packet);
  return { severity: 'meaningful', kind: 'new_regression', criterion: 'Preserve reciprocal companionship in the revision.',
    explanation: 'Synthetic explanation: the companion still helps in the revised passage.', original: [ref(o[0])], revised: [ref(r[0])], ...extra };
};
type Reviewer = (packet: Packet) => Record<string, unknown>[];
const FINAL_SUMMARY = 'Synthetic final-only reading with no findings.', COMPARISON_SUMMARY = 'Synthetic comparison reading for the operator view.';

async function heldOrder(policy: EngineSpendPolicy, comparisonRows: Reviewer, correct?: (input: any) => unknown) {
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
  await startEnginePersonalJob(s.db, orderId, policy);
  const loaded = await loadEngineOrderSnapshot(s.db, orderId);

  let responses = 0, comparisonAnswer: unknown = null;
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input), json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'request-id': 'req_synthetic' } });
    if (url === BATCH && init?.method === 'POST') return json({ id: 'msgbatch_synthetic', processing_status: 'in_progress' });
    if (url === `${BATCH}/msgbatch_synthetic`) return json({ id: 'msgbatch_synthetic', processing_status: 'ended', results_url: `${BATCH}/msgbatch_synthetic/results` });
    if (url === `${BATCH}/msgbatch_synthetic/results`) return new Response(JSON.stringify({ custom_id: 'story_author', result: { type: 'succeeded', message: {
      id: 'msg_synthetic_author', type: 'message', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(story('author')) }],
      usage: { input_tokens: 100, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, service_tier: 'batch' } } } }) + '\n');
    if (url !== RESPONSES || init?.method !== 'POST') throw Error(`synthetic_unexpected_${url}`);
    const body = JSON.parse(String(init.body)), name = body.text.format.name;
    let output: unknown = story('editor');
    if (name === 'engine_story_reading') {
      const { packetDigest, packet } = JSON.parse(body.input) as { packetDigest: string; packet: Packet };
      output = packet.manuscript ? { packetDigest, summary: FINAL_SUMMARY, findings: [] }
        : comparisonAnswer = { packetDigest, summary: COMPARISON_SUMMARY, findings: comparisonRows(packet) };
    } else if (name === 'engine_story_citation_correction') {
      if (!correct) throw Error('synthetic_correction_unexpected');
      output = correct(JSON.parse(body.input));
    }
    return json({ id: `resp_synthetic_${responses++}`, model: 'gpt-6.1-sol', service_tier: 'default', status: 'completed',
      usage: { input_tokens: 100, output_tokens: 100 }, output_text: JSON.stringify(output) });
  });
  const ports = { fetch: fetch as unknown as typeof globalThis.fetch, openAIKey: () => 'SYNTHETIC_ONLY', anthropicKey: () => 'SYNTHETIC_ONLY' };
  const recipe = async (r: EngineRuntime) => { await prepareEngineStorySource(r, loaded.snapshot, ports); };
  let result: Awaited<ReturnType<typeof runEngineDurableInvocation>> | undefined;
  for (let hop = 0; hop < 12 && result?.kind !== 'held'; hop++)
    result = await runEngineDurableInvocation(s.db, orderId, { storage, executor: 'chunk', recipe, assertAdmission: async () => {} });
  const storageSpy = vi.fn(() => storage);
  const read = (actor = s.parent.id, origin = syntheticQaOrigin) => readQaStoryReadings(s.db, storageSpy, orderId, actor, origin);
  const rowsNow = async () => ({ order: await s.db.order.findUnique({ where: { id: orderId } }),
    job: await s.db.generationJob.findUnique({ where: { orderId } }) });
  return { ...s, result, fetch, read, storage, storageSpy, objects, rowsNow, comparisonAnswer: () => comparisonAnswer,
    checkpoint: async () => parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId } }))!.pipelineCache) };
}
const admittedFinal = { step: 'story_final_review', status: 'admitted', summary: FINAL_SUMMARY, citationCorrected: false, findings: [] };
const quote = (u: Unit) => ({ pageNumber: 5, quote: u.text });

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
