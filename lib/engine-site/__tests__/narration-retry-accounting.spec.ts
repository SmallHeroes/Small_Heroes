// Codex QA F5 reproducer and acceptance, through the actual narration transport, durable worker, private receipts and SQL meter.
// A transient status without usage keeps its raw values (unknown usage). Only the explicit narration-retry/v2 opt-in carries a separate
// conservative debit (the claim's whole reservation) and admits one exact-wire repeat; without it the call stays unknown and blocks.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { narrationReserveMicroUsd, narrationVoice, prepareNarrationWire } from '@/scripts/personal-book-narration';
import { engineTestDb } from './engine-test-db';
import { syntheticEngineActivationEnv } from './synthetic-order';
import { startEnginePersonalJob } from '../personal-jobs';
import { ENGINE_CURRENT_CUSTOMER_V9 } from '../current-engine-policy';
import { ENGINE_IMAGE26_POLICY } from '../image-model-policy';
import { NARRATION_RETRY_POLICY, NARRATION_RETRY_SLOT } from '../narration-retry-policy';
import { callEngineNarration } from '../narration';
import { parseEngineCheckpoint, runEngineDurableInvocation } from '../durable-worker';
import { inspectEngineOrderMeter, readEngineCallResult } from '../order-meter';
import { loadEnginePrivateAsset, readEnginePrivateBytes } from '../private-assets';
import type { EnginePrivateStorage } from '../private-storage';

const stores: Awaited<ReturnType<typeof engineTestDb>>[] = [];
afterEach(async () => { for (const store of stores.splice(0)) await store.pg.close(); });
const audio = Buffer.alloc(4096, 7);

async function setup(answers: (number | 'transport' | 'ok')[], options: { optIn?: boolean; maximumMicroUsd?: number } = {}) {
  const dbFixture = await engineTestDb(); stores.push(dbFixture);
  const { db, prepared } = dbFixture;
  const policy = { ...JSON.parse(syntheticEngineActivationEnv().ENGINE_SITE_SPEND_POLICY), maximumCalls: 121,
    maximumMicroUsd: options.maximumMicroUsd ?? 12_000_000,
    engineProfile: { version: ENGINE_CURRENT_CUSTOMER_V9,
      imageModelPolicy: { version: ENGINE_IMAGE26_POLICY, model: 'gpt-image-2.6-sunburst', complexity: 'medium' },
      ...(options.optIn === false ? {} : { narrationRetryPolicy: NARRATION_RETRY_POLICY }) } };
  const orderId = 'synthetic_order';
  await startEnginePersonalJob(db, orderId, policy);
  const { authority } = parseEngineCheckpoint((await db.generationJob.findUnique({ where: { orderId } }))!.pipelineCache);
  const voice = narrationVoice(prepared.snapshot.request.bookOptions.voiceId, prepared.snapshot.options.voices.map(v => v.id));
  const wire = prepareNarrationWire(0, 'Spoken text. '.repeat(8).trim(), voice);
  const objects = new Map<string, Buffer>();
  const storage: EnginePrivateStorage = { put: async (key, bytes) => { objects.set(key, Buffer.from(bytes)); },
    read: async key => objects.get(key)!, sign: async () => { throw Error('unexpected_signature'); } };
  const bodies: string[] = [];
  const fetchTts = vi.fn<typeof fetch>(async (_url, init) => {
    bodies.push(String(init?.body));
    const answer = answers[bodies.length - 1] ?? 'ok';
    if (answer === 'transport') throw new Error('synthetic_transport_failure');
    if (answer === 'ok') return new Response(new Uint8Array(audio), { headers: { 'content-type': 'audio/mpeg', 'request-id': 'synthetic-' + bodies.length,
      'character-cost': String(wire.body.text.length) } });
    return new Response('{"detail":"synthetic status"}', { status: answer, headers: { 'content-type': 'application/json' } });
  });
  const invoke = () => runEngineDurableInvocation(db, orderId, { executor: 'chunk', storage, assertAdmission: async () => {},
    recipe: async runtime => { await callEngineNarration(runtime, authority, wire, { key: () => 'SYNTHETIC_ONLY', fetch: fetchTts }); } });
  const receiptOf = async (step: string) => {
    const settled = await readEngineCallResult(db, authority, step);
    return settled && JSON.parse((await readEnginePrivateBytes(storage, await loadEnginePrivateAsset(db, settled.privateResultAssetId!))).toString('utf8'));
  };
  const reserved = authority.budget.steps.find(step => step.id === 'narration_0')!.maximumMicroUsd;
  return { db, authority, wire, invoke, fetchTts, bodies, receiptOf, reserved, meter: () => inspectEngineOrderMeter(db, authority) };
}

describe('narration retry accounting through the actual worker and SQL meter', () => {
  it('without the opt-in a 503 keeps its raw values, stays unknown, holds the reservation and makes no second call', async () => {
    const s = await setup([503, 'ok'], { optIn: false });
    expect(await s.invoke()).toMatchObject({ kind: 'held', code: 'engine_worker_provider_cost_unknown' });
    const first = (await readEngineCallResult(s.db, s.authority, 'narration_0'))!;
    expect(first).toMatchObject({ completed: false, estimatedMicroUsd: null });
    expect(first.narrationTransientFailure).toBeUndefined();
    expect((await s.receiptOf('narration_0')).result.raw.receipt).toMatchObject({ status: 503, characterCost: null, estimatedMicroUsd: null });
    expect(await s.meter()).toMatchObject({ accountedMicroUsd: s.reserved, unknownCalls: 1, blocked: true, logicalCalls: 1 });
    await s.invoke();
    expect(s.fetchTts).toHaveBeenCalledTimes(1);
  }, 60_000);

  it('with the opt-in a 503 keeps unknown usage, debits the whole reservation and admits one exact-wire repeat', async () => {
    const s = await setup([503, 'ok']);
    await s.invoke();
    const first = (await readEngineCallResult(s.db, s.authority, 'narration_0'))!;
    // The raw receipt and the settlement both keep usage unknown; the debit is the meter's, never an estimate from the text.
    expect(first).toMatchObject({ completed: false, estimatedMicroUsd: null, narrationTransientFailure: true });
    const saved = await s.receiptOf('narration_0');
    expect(saved.result).toMatchObject({ estimatedMicroUsd: null, usable: false, raw: { receipt: { status: 503, characterCost: null,
      estimatedMicroUsd: null, audioSha256: null } } });
    expect(s.reserved).toBeGreaterThanOrEqual(narrationReserveMicroUsd(s.wire));
    expect(await s.meter()).toMatchObject({ accountedMicroUsd: s.reserved, knownEstimateMicroUsd: 0, unknownCalls: 0, failedCalls: 1, blocked: true });
    for (let n = 0; n < 3 && s.fetchTts.mock.calls.length < 2; n++) await s.invoke();
    expect(s.fetchTts).toHaveBeenCalledTimes(2);
    expect(s.bodies[1]).toBe(s.bodies[0]);
    const retry = (await readEngineCallResult(s.db, s.authority, NARRATION_RETRY_SLOT.id))!;
    expect(retry).toMatchObject({ completed: true, wireSha256: first.wireSha256 });
    const known = s.wire.body.text.length * 100;
    expect(await s.meter()).toMatchObject({ accountedMicroUsd: s.reserved + known, knownEstimateMicroUsd: known, unknownCalls: 0, failedCalls: 1,
      blocked: false, logicalCalls: 2 });
    // Replays settle both from receipts and never call the provider again.
    await s.invoke();
    expect(s.fetchTts).toHaveBeenCalledTimes(2);
  }, 60_000);

  it.each([401, 403, 422, 'transport'] as const)('with the opt-in, %s keeps the unresolved unknown-cost path and no repeat', async status => {
    const s = await setup([status, 'ok']);
    expect(await s.invoke()).toMatchObject({ kind: 'held', code: 'engine_worker_provider_cost_unknown' });
    const first = await readEngineCallResult(s.db, s.authority, 'narration_0');
    if (first) { expect(first.estimatedMicroUsd).toBeNull(); expect(first.narrationTransientFailure).toBeUndefined(); }
    expect(await s.meter()).toMatchObject({ accountedMicroUsd: s.reserved, blocked: true, unknownCalls: 1, logicalCalls: 1 });
    expect(s.fetchTts).toHaveBeenCalledTimes(1);
    expect(await readEngineCallResult(s.db, s.authority, NARRATION_RETRY_SLOT.id)).toBeNull();
  }, 60_000);

  it('a repeat the remaining budget cannot reserve is refused before dispatch, with the debit retained', async () => {
    const s = await setup([503, 'ok'], { maximumMicroUsd: 1_500_000 });
    for (let n = 0; n < 3; n++) await s.invoke();
    expect(s.fetchTts).toHaveBeenCalledTimes(1);
    expect(await readEngineCallResult(s.db, s.authority, NARRATION_RETRY_SLOT.id)).toBeNull();
    expect(await s.meter()).toMatchObject({ accountedMicroUsd: s.reserved, failedCalls: 1, blocked: true, logicalCalls: 1 });
  }, 60_000);

  it('a second transient failure of the repeat holds with both debits and no third call', async () => {
    const s = await setup([503, 503, 'ok']);
    for (let n = 0; n < 4; n++) await s.invoke();
    expect(s.fetchTts).toHaveBeenCalledTimes(2);
    expect(await readEngineCallResult(s.db, s.authority, NARRATION_RETRY_SLOT.id)).toMatchObject({ completed: false, estimatedMicroUsd: null });
    expect(await s.meter()).toMatchObject({ accountedMicroUsd: s.reserved + NARRATION_RETRY_SLOT.maximumMicroUsd, failedCalls: 2, blocked: true });
  }, 60_000);
});
