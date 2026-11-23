// Codex QA F5 reproducer and acceptance, through the actual narration transport, durable worker, private receipts and SQL meter.
// A transient status without usage keeps its raw values (unknown usage). Only the explicit narration-retry/v2 opt-in carries a separate
// conservative debit (the claim's whole reservation) and admits one exact-wire repeat; without it the call stays unknown and blocks.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { narrationReserveMicroUsd, narrationVoice, prepareNarrationWire } from '@/scripts/personal-book-narration';
import { engineTestDb } from './engine-test-db';
import { syntheticEngineActivationEnv } from './synthetic-order';
import { startEnginePersonalJob } from '../personal-jobs';
import { ENGINE_CURRENT_CUSTOMER_V9 } from '../current-engine-policy';
import { ENGINE_IMAGE26_POLICY } from '../image-model-policy';
import { NARRATION_ERROR_BODY_LIMIT, NARRATION_RETRY_POLICY, NARRATION_RETRY_SLOT } from '../narration-retry-policy';
import { callEngineNarration, prepareEngineNarration, validateEngineNarrationAudio } from '../narration';
import { parseEngineCheckpoint, runEngineDurableInvocation, type EngineRuntime } from '../durable-worker';
import { inspectEngineOrderMeter, readEngineCallResult } from '../order-meter';
import { loadEnginePrivateAsset, readEnginePrivateBytes } from '../private-assets';
import type { EnginePrivateStorage } from '../private-storage';

const stores: Awaited<ReturnType<typeof engineTestDb>>[] = [];
afterEach(async () => { for (const store of stores.splice(0)) await store.pg.close(); });
const audio = Buffer.alloc(4096, 7);

async function setup(answers: (number | 'transport' | 'ok' | (() => Response))[], options: { optIn?: boolean; maximumMicroUsd?: number } = {}) {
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
  const bodies: string[] = [], responses: Response[] = [];
  const fetchTts = vi.fn<typeof fetch>(async (_url, init) => {
    bodies.push(String(init?.body));
    const answer = answers[bodies.length - 1] ?? 'ok';
    if (typeof answer === 'function') { const response = answer(); responses.push(response); return response; }
    if (answer === 'transport') throw new Error('synthetic_transport_failure');
    if (answer === 'ok') return new Response(new Uint8Array(audio), { headers: { 'content-type': 'audio/mpeg', 'request-id': 'synthetic-' + bodies.length,
      'character-cost': String(wire.body.text.length) } });
    return new Response('{"detail":"synthetic status"}', { status: answer, headers: { 'content-type': 'application/json' } });
  });
  const ports = { key: () => 'SYNTHETIC_ONLY', fetch: fetchTts };
  const run = (recipe: (runtime: EngineRuntime) => Promise<void>) => runEngineDurableInvocation(db, orderId, { executor: 'chunk', storage,
    assertAdmission: async () => {}, recipe });
  const invoke = () => run(async runtime => { await callEngineNarration(runtime, authority, wire, ports); });
  const receiptOf = async (step: string) => {
    const settled = await readEngineCallResult(db, authority, step);
    return settled && JSON.parse((await readEnginePrivateBytes(storage, await loadEnginePrivateAsset(db, settled.privateResultAssetId!))).toString('utf8'));
  };
  const reserved = authority.budget.steps.find(step => step.id === 'narration_0')!.maximumMicroUsd;
  return { db, authority, wire, ports, run, invoke, fetchTts, bodies, responses, receiptOf, reserved, meter: () => inspectEngineOrderMeter(db, authority) };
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

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const errorResponse = (status: number, body: string | Buffer | null, contentType: string | null) => () =>
  new Response(body === null ? null : typeof body === 'string' ? body : new Uint8Array(body),
    { status, headers: contentType ? { 'content-type': contentType } : {} });

// Codex QA re-gate 2 F7: the transport reads the bounded error body; only positive evidence that no audio came back buys the retry.
// The same classification is re-derived at the initial settlement, at every worker replay and (readmission-raw.spec) at readmission.
describe('Codex re-gate 2 F7: a narration retry needs positive evidence that no audio came back', () => {
  it('does not spend a retry when the HTTP error actually contains decodable audio (Codex reproducer)', async () => {
    const binary = createRequire(resolve('package.json'))('@ffmpeg-installer/ffmpeg').path;
    const mp3 = execFileSync(binary, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5', '-b:a', '96k', '-f', 'mp3', 'pipe:1'],
      { encoding: 'buffer', windowsHide: true });
    expect(await validateEngineNarrationAudio(mp3)).toBeGreaterThan(0);
    const s = await setup([() => new Response(new Uint8Array(mp3), { status: 503, headers: { 'content-type': 'audio/mpeg', 'request-id': 'synthetic_audio_error' } }), 'ok']);
    expect(await s.invoke()).toMatchObject({ kind: 'held', code: 'engine_worker_provider_cost_unknown' });
    expect(s.responses[0].bodyUsed).toBe(true);
    expect((await s.receiptOf('narration_0')).result.raw.receipt).toMatchObject({ status: 503, contentType: 'audio/mpeg', bytes: mp3.length,
      audioSha256: sha(mp3), characterCost: null, estimatedMicroUsd: null });
    const first = (await readEngineCallResult(s.db, s.authority, 'narration_0'))!;
    expect(first.estimatedMicroUsd).toBeNull();
    expect(first.narrationTransientFailure).toBeUndefined();
    expect(await s.meter()).toMatchObject({ accountedMicroUsd: s.reserved, unknownCalls: 1, blocked: true });
    // A held order is parked: later invocations find it held or busy, and never dispatch again.
    for (let n = 0; n < 3; n++) expect(['held', 'busy']).toContain((await s.invoke()).kind);
    expect(s.fetchTts).toHaveBeenCalledTimes(1);
    expect(await readEngineCallResult(s.db, s.authority, NARRATION_RETRY_SLOT.id)).toBeNull();
  }, 60_000);

  const id3 = Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0, 0, 0, 0]), Buffer.alloc(600, 0xfb)]);
  const oversized = '{"detail":"' + 'x'.repeat(NARRATION_ERROR_BODY_LIMIT) + '"}', control = Buffer.from('{"detail":"\u0001"}');
  it.each([
    ['MP3 bytes under a JSON type', 503, id3, 'application/json', { bytes: id3.length, audioSha256: sha(id3) }],
    ['an octet-stream body', 502, Buffer.from('opaque bytes'), 'application/octet-stream', { bytes: 12, audioSha256: sha(Buffer.from('opaque bytes')) }],
    ['an empty body with an audio type', 503, Buffer.alloc(0), 'audio/mpeg', { bytes: 0, audioSha256: sha(Buffer.alloc(0)) }],
    ['an error document longer than the bound', 503, oversized, 'application/json', { bytes: null, audioSha256: null }],
    ['a JSON type with control characters', 504, control, 'application/json', { bytes: control.length, audioSha256: sha(control) }],
  ] as const)('keeps %s unknown with its reserve accounted and no second request', async (_label, status, body, type, receipt) => {
    const s = await setup([errorResponse(status, body, type), 'ok']);
    expect(await s.invoke()).toMatchObject({ kind: 'held', code: 'engine_worker_provider_cost_unknown' });
    for (let n = 0; n < 2; n++) expect(['held', 'busy']).toContain((await s.invoke()).kind);
    expect((await s.receiptOf('narration_0')).result.raw.receipt).toMatchObject({ status, ...receipt, characterCost: null });
    expect((await readEngineCallResult(s.db, s.authority, 'narration_0'))!.narrationTransientFailure).toBeUndefined();
    expect(await s.meter()).toMatchObject({ accountedMicroUsd: s.reserved, unknownCalls: 1, blocked: true, logicalCalls: 1 });
    expect(s.fetchTts).toHaveBeenCalledTimes(1);
  }, 60_000);

  it.each([
    ['a JSON error document', 503, '{"detail":"synthetic status"}', 'application/json'],
    ['a problem+json document with a charset', 504, '{"title":"timeout"}', 'application/problem+json; charset=utf-8'],
    ['an HTML gateway page', 502, '<html><body>Bad gateway</body></html>', 'text/html'],
    ['an empty body without a type', 429, null, null],
  ] as const)('positive control: %s buys exactly one exact-wire repeat', async (_label, status, body, type) => {
    const s = await setup([errorResponse(status, body, type), 'ok']);
    for (let n = 0; n < 4 && s.fetchTts.mock.calls.length < 2; n++) await s.invoke();
    expect(s.fetchTts).toHaveBeenCalledTimes(2);
    expect(s.bodies[1]).toBe(s.bodies[0]);
    expect((await s.receiptOf('narration_0')).result.raw.receipt).toMatchObject({ status, contentType: type, bytes: Buffer.byteLength(body ?? ''),
      audioSha256: null, characterCost: null, estimatedMicroUsd: null });
    expect((await readEngineCallResult(s.db, s.authority, 'narration_0'))!.narrationTransientFailure).toBe(true);
    expect(await readEngineCallResult(s.db, s.authority, NARRATION_RETRY_SLOT.id)).toMatchObject({ completed: true });
    const known = s.wire.body.text.length * 100;
    expect(await s.meter()).toMatchObject({ accountedMicroUsd: s.reserved + known, unknownCalls: 0, failedCalls: 1, blocked: false });
    await s.invoke();
    expect(s.fetchTts).toHaveBeenCalledTimes(2);
  }, 60_000);
});

// Codex QA re-gate 2 F8: the saved worker (and readmission, readmission-raw.spec) admits a saved success only as the live transport
// emits one. Each record is written once through the real worker by a stand-in provider answer, then replayed through the real plan.
describe('Codex re-gate 2 F8: a saved narration success needs the live receipt', () => {
  it.each(['control', 'no_usage', 'fractional_usage', 'legacy_keys', 'error_status', 'bytes_mismatch', 'no_request_id', 'estimate_mismatch'] as const)(
    'the saved worker replays a %s receipt', async variant => {
      const s = await setup([]);
      const plan = prepareEngineNarration(s.authority, s.wire, s.ports), characters = s.wire.body.text.length, cost = characters * 100;
      const receipt: Record<string, unknown> = { status: 200, characterCost: characters, requestId: 'synthetic-saved', contentType: 'audio/mpeg',
        bytes: audio.length, audioSha256: sha(audio), estimatedMicroUsd: cost };
      if (variant === 'legacy_keys') { delete receipt.status; delete receipt.contentType; delete receipt.bytes; }
      Object.assign(receipt, { no_usage: { characterCost: null }, fractional_usage: { characterCost: characters + 0.5 }, error_status: { status: 503 },
        bytes_mismatch: { bytes: audio.length - 1 }, no_request_id: { requestId: null }, estimate_mismatch: { estimatedMicroUsd: cost + 100 } }[
        variant as 'no_usage'] ?? {});
      const answer = { output: { b64: audio.toString('base64'), audioSha256: sha(audio) }, raw: { receipt, wireSha256: plan.call.wireSha256 }, estimatedMicroUsd: cost };
      expect(await s.run(async runtime => { await runtime.call({ ...plan, async execute(_pending, _signal, assertDispatch) {
        await assertDispatch(); return { kind: 'completed', result: answer }; } }); })).toMatchObject({ kind: 'progress' });
      const replay = await s.invoke();
      expect(s.fetchTts).not.toHaveBeenCalled();
      if (variant === 'control') expect(replay).toMatchObject({ kind: 'progress' });
      else expect(replay).toMatchObject({ kind: 'held', code: 'engine_saved_narration_invalid' });
    }, 60_000);
});
