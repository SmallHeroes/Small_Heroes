import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalHash } from '@/lib/canonical-json';
import { engineTestDb } from './engine-test-db';
import { syntheticEngineOrderInput, syntheticEngineQaEnv, syntheticQaOrigin } from './synthetic-order';
import { authorityDigest } from '../contract';
import { parseEngineCheckpoint, runEngineDurableInvocation, type EngineRuntime, type PreparedEngineCall } from '../durable-worker';
import { startEnginePersonalJob } from '../personal-jobs';
import { prepareEngineOrder, resolveEngineWizardOptions } from '../personal-orders';
import { enginePolicyDigest, type EngineSpendPolicy } from '../platform-policy';
import type { EnginePrivateStorage } from '../private-storage';
import type { ReplayEvidence } from '../receipt-replay';
import { LOCATIONS_PROOF_MAX_CAP_MICRO_USD, locationsProofClaimSha256, runLocationsSheetProof, type LocationsProofInput } from '../locations-sheet-proof';
import { LOCATIONS_SHEET_DIRECTION, LOCATIONS_SHEET_DIRECTION_V2, LOCATIONS_SHEET_DIRECTION_V3, LOCATION_STATE_PLAN_STEP } from '../hosted-locations-policy';

// C10-F2 (Codex): the paid proof runner must enforce its locations-only scope, its cap and one use of each claim before any provider call.
// The order is fictional and settled by the real worker; the recipe is synthetic and every provider callback is a local fake.
const selected = vi.hoisted(() => ({ recipe: undefined as ((runtime: import('../durable-worker').EngineRuntime) => Promise<void>) | undefined }));
vi.mock('../native-recipe', () => ({ createEngineNativeRecipe: () => async (runtime: import('../durable-worker').EngineRuntime) => {
  if (!selected.recipe) throw new Error('synthetic recipe was not set');
  await selected.recipe(runtime);
} }));
// The fixed ledger root, redirected to a fresh temporary root per harness so tests never touch the machine's real ledger.
const ledger = vi.hoisted(() => ({ root: '' }));
vi.mock('../locations-proof-ledger', () => ({ locationsProofLedgerRoot: () => ledger.root }));

const policy: EngineSpendPolicy = { version: 'engine-site-spend-policy/v1', sourceRevision: 'a'.repeat(40), maximumMicroUsd: 10_000_000,
  maximumCalls: 200, approvalReference: 'SYNTHETIC_TEST_ONLY', approvedBy: 'synthetic_test', approvedAt: '2026-11-04T00:00:00.000Z',
  paidProviderActivation: 'owner_approved_live_personal_orders', qaWorkerDispatch: 'vercel-qa-queue/v1', engineProfile: { version: 'customer-current-engine/v9',
    imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' }, hostedLocationsRepairPolicy: 'hosted-locations-repair/v1' } };
const SETTLED = ['page_0_0', 'page_1_0'];
const stores: Awaited<ReturnType<typeof engineTestDb>>[] = [];
afterEach(async () => { for (const s of stores.splice(0)) await s.pg.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); selected.recipe = undefined; });

/** A fictional QA order with two worker-settled calls; its admitted evidence is what an operator would export. */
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
  const settleExecute = vi.fn<PreparedEngineCall['execute']>(async () => ({ kind: 'completed' as const, result: { output: { synthetic: true }, raw: { synthetic: true }, estimatedMicroUsd: 20 } }));
  const settle = async (r: EngineRuntime) => { for (const step of SETTLED) {
    const wire = { synthetic: true, step };
    await r.call({ wire, call: { step, wireSha256: canonicalHash(wire), maximumMicroUsd: started.authority.budget.steps.find(slot => slot.id === step)!.maximumMicroUsd },
      requiredMs: 20_000, execute: async (pending, signal, guard) => { await guard(); return settleExecute(pending, signal, guard); } });
  } };
  for (const _ of SETTLED) await runEngineDurableInvocation(s.db, 'synthetic_order', { storage, executor: 'chunk', recipe: settle, assertAdmission: async () => {} });
  const cp = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
  const evidence: ReplayEvidence = {
    orderId: 'synthetic_order', order: (await s.db.order.findUnique({ where: { id: 'synthetic_order' }, include: { wizardSession: true } }))!,
    qa: { parentId: s.parent.id, origin: syntheticQaOrigin }, policy,
    expected: { authoritySha256: authorityDigest(cp.authority), policySha256: enginePolicyDigest(policy) },
    receipts: [], readObject: async () => { throw Error('not_used'); },
  };
  return { evidence, budget: cp.authority.budget.steps };
}

type Answer = Awaited<ReturnType<PreparedEngineCall['execute']>>;
const completed = (estimatedMicroUsd: number | null = 20): Answer => ({ kind: 'completed', result: { output: { synthetic: true }, raw: { synthetic: true }, estimatedMicroUsd } });

async function harness() {
  const o = await settledOrder();
  const execute = vi.fn<PreparedEngineCall['execute']>(async () => completed());
  const admitSaved = vi.fn<NonNullable<PreparedEngineCall['admitSaved']>>();
  const plan = (runtime: EngineRuntime, step: string, extra: Record<string, unknown>): PreparedEngineCall => {
    const wire = { synthetic: true, step, authoritySha256: authorityDigest(runtime.checkpoint.authority), ...extra };
    return { wire, call: { step, wireSha256: canonicalHash(wire),
      maximumMicroUsd: runtime.checkpoint.authority.budget.steps.find(slot => slot.id === step)!.maximumMicroUsd }, requiredMs: 20_000, execute,
      ...(step === LOCATION_STATE_PLAN_STEP.id ? { admitSaved } : {}) };
  };
  const recipeFor = (steps: readonly string[], extra: Record<string, unknown> = {}) => {
    selected.recipe = async runtime => { for (const step of steps) await runtime.call(plan(runtime, step, extra)); };
  };
  const source = Buffer.from(JSON.stringify({ synthetic: true }));
  ledger.root = mkdtempSync(join(tmpdir(), 'c12-proof-ledger-root-'));
  const ledgerDir = join(ledger.root, 'synthetic_order');
  const settings = (live: Partial<NonNullable<LocationsProofInput['live']>> & Record<string, unknown> = {}): LocationsProofInput => ({
    evidence: o.evidence, mode: 'proof', profile: { locationsSheetDirectionPolicy: LOCATIONS_SHEET_DIRECTION },
    prepared: { assetId: 'synthetic-prepared', bytesSha256: createHash('sha256').update(source).digest('hex'), bytes: source.length, read: async () => source },
    orderTotals: { logicalCalls: 2, accountedMicroUsd: 40 },
    live: { ports: { fetch: (async () => { throw Error('network_forbidden'); }) as typeof fetch, openAIKey: () => { throw Error('key_forbidden'); },
      anthropicKey: () => { throw Error('key_forbidden'); } },
      capMicroUsd: LOCATIONS_PROOF_MAX_CAP_MICRO_USD, steps: ['sheet_locations_0', 'sheet_locations_0_qa'],
      outDir: mkdtempSync(join(tmpdir(), 'c12-proof-out-')), pollMs: 1, pendingDeadlineMs: 2_000, ...live } as never,
  });
  const files = () => existsSync(ledgerDir) ? readdirSync(ledgerDir).sort() : [];
  const claims = () => files().filter(name => name.endsWith('.claim.json'));
  return { ...o, reservation: (step: string) => o.budget.find(slot => slot.id === step)!.maximumMicroUsd,
    execute, admitSaved, recipeFor, settings, ledgerDir, files, claims };
}

describe('locations-sheet proof boundary (C10-F2)', () => {
  it('plans and claims a v2 locations proof under its own authority', async () => {
    const h = await harness(); h.recipeFor(['sheet_locations_0', 'sheet_locations_0_qa', 'page_0_0']);
    const version1 = h.settings();
    const version2 = { ...version1, profile: { locationsSheetDirectionPolicy: LOCATIONS_SHEET_DIRECTION_V2 } };
    const priorPlan = await runLocationsSheetProof({ ...version1, mode: 'plan', live: undefined });
    const newPlan = await runLocationsSheetProof({ ...version2, mode: 'plan', live: undefined });
    expect(newPlan).toMatchObject({ stop: { at: 'unsettled_call', step: 'sheet_locations_0' }, spentMicroUsd: 0, liveSteps: [] });
    expect(newPlan.authoritySha256).not.toBe(priorPlan.authoritySha256);
    expect(h.execute).not.toHaveBeenCalled();
    const result = await runLocationsSheetProof(version2);
    expect(result).toMatchObject({ authoritySha256: newPlan.authoritySha256, liveSteps: ['sheet_locations_0', 'sheet_locations_0_qa'],
      stop: { at: 'unsettled_call', step: 'page_0_0' } });
    expect(result.attempts?.[0].wireSha256).toBe(newPlan.stop?.wireSha256);
    expect(h.claims()).toHaveLength(2);
  });

  it('claims the v3 projection once and counts earlier calls and costs before dispatch', async () => {
    const h = await harness();
    const step = LOCATION_STATE_PLAN_STEP.id;
    h.recipeFor([step, 'sheet_locations_0', 'page_0_0']);
    const v3 = () => ({ ...h.settings({ steps: [step, 'sheet_locations_0'] }),
      profile: { locationsSheetDirectionPolicy: LOCATIONS_SHEET_DIRECTION_V3 } });
    const input = v3();
    const dry = await runLocationsSheetProof({ ...input, mode: 'plan', live: undefined });
    expect(dry).toMatchObject({ stop: { at: 'unsettled_call', step }, liveSteps: [] });
    const count = await runLocationsSheetProof({ ...v3(), orderTotals: { logicalCalls: policy.maximumCalls, accountedMicroUsd: 40 } });
    const budget = await runLocationsSheetProof({ ...v3(), orderTotals: { logicalCalls: 2,
      accountedMicroUsd: policy.maximumMicroUsd - LOCATION_STATE_PLAN_STEP.maximumMicroUsd + 1 } });
    for (const stopped of [count, budget]) expect(stopped).toMatchObject({ stop: { at: 'cap', step }, liveSteps: [], attempts: [] });
    expect(h.execute).not.toHaveBeenCalled();
    const paid = await runLocationsSheetProof(input);
    expect(paid).toMatchObject({ authoritySha256: dry.authoritySha256, stop: { at: 'unsettled_call', step: 'page_0_0' },
      liveSteps: [step, 'sheet_locations_0'] });
    expect(paid.attempts?.[0].wireSha256).toBe(dry.stop?.wireSha256);
    await runLocationsSheetProof(v3());
    expect(h.execute).toHaveBeenCalledTimes(2);
  }, 60_000);

  it('revalidates the sole unusable v3 projection from its exact claim, wire and immutable artifacts', async () => {
    const h = await harness();
    const step = LOCATION_STATE_PLAN_STEP.id, draw = 'sheet_locations_0';
    h.recipeFor([step, draw, 'page_0_0']);
    h.execute.mockResolvedValueOnce({ kind: 'completed', result: { output: null,
      raw: { output_text: '{"syntheticProjection":true}' }, estimatedMicroUsd: 20, usable: false } });
    h.admitSaved.mockImplementation(result => expect(result).toMatchObject({ output: { syntheticProjection: true }, usable: true, estimatedMicroUsd: 20 }));
    const profile = { locationsSheetDirectionPolicy: LOCATIONS_SHEET_DIRECTION_V3 };
    const first = { ...h.settings({ steps: [step, draw] }), profile };
    const failed = await runLocationsSheetProof(first);
    expect(failed).toMatchObject({ status: 'failed', code: 'engine_worker_provider_result_unusable', spentMicroUsd: 20, liveSteps: [step] });
    const oldOutcome = join(first.live!.outDir, 'OUTCOME.json'), oldReceipt = join(first.live!.outDir, step + '.result.json');
    writeFileSync(oldOutcome, JSON.stringify({ ...failed, orderId: first.evidence.orderId }), { flag: 'wx' });
    const sha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
    const pins = { receiptSha256: sha(oldReceipt), outcomeSha256: sha(oldOutcome) };
    const next = (capMicroUsd?: number) => ({ ...h.settings({ steps: [draw], ...(capMicroUsd ? { capMicroUsd } : {}) }), profile, settledProjection: pins });
    expect(await runLocationsSheetProof({ ...next(), settledProjection: { ...pins, receiptSha256: '0'.repeat(64) } })).toMatchObject({
      status: 'evidence_refused', code: 'projection_replay_bytes', liveSteps: [] });
    const dry = await runLocationsSheetProof({ ...next(), mode: 'plan', live: undefined });
    expect(dry).toMatchObject({ status: 'stopped', stop: { at: 'unsettled_call', step: draw }, spentMicroUsd: 20,
      settledProjection: { claimSha256: failed.attempts![0].claimSha256, estimatedMicroUsd: 20 }, liveSteps: [] });
    expect(await runLocationsSheetProof(next(h.reservation(draw) + 19))).toMatchObject({ stop: { at: 'cap', step: draw }, liveSteps: [] });
    const resumed = await runLocationsSheetProof(next());
    expect(resumed).toMatchObject({ status: 'stopped', stop: { at: 'unsettled_call', step: 'page_0_0' },
      replayedSteps: [step], liveSteps: [draw], spentMicroUsd: 40, settledProjection: dry.settledProjection });
    expect(h.execute).toHaveBeenCalledTimes(2);
    expect(h.claims()).toHaveLength(2);
    expect(sha(oldReceipt)).toBe(pins.receiptSha256);
    expect(sha(oldOutcome)).toBe(pins.outcomeSha256);
  }, 60_000);

  it('dispatches at a cap equal to the full reservation and refuses one microUSD less before any provider call', async () => {
    const h = await harness(); h.recipeFor(['sheet_locations_0']);
    const r0 = h.reservation('sheet_locations_0');
    const exact = h.settings({ capMicroUsd: r0 });
    const outcome = await runLocationsSheetProof(exact);
    expect(outcome).toMatchObject({ status: 'stopped', stop: { at: 'completed' }, spentMicroUsd: 20,
      liveSteps: ['sheet_locations_0'], attempts: [{ step: 'sheet_locations_0', status: 'settled', reservedMicroUsd: r0, estimatedMicroUsd: 20, polls: 0 }] });
    expect(existsSync(join(exact.live!.outDir, 'sheet_locations_0.result.json'))).toBe(true);
    // The ledger names the claim by the exported canonical identity under the proof authority the outcome reports.
    const claim = locationsProofClaimSha256({ orderId: 'synthetic_order', authoritySha256: outcome.authoritySha256!, step: 'sheet_locations_0',
      wireSha256: outcome.attempts![0].wireSha256 });
    expect(outcome.attempts![0].claimSha256).toBe(claim);
    // The ledger is the order's directory under the fixed root, never an input path.
    expect(outcome.ledgerDir).toBe(h.ledgerDir);
    expect(h.files()).toEqual([`${claim}.claim.json`, `${claim}.settled.json`]);
    // A different wire is a new claim; one microUSD under its reservation is refused before the claim is written.
    h.recipeFor(['sheet_locations_0'], { variant: 2 });
    expect(await runLocationsSheetProof(h.settings({ capMicroUsd: r0 - 1 }))).toMatchObject({ status: 'stopped',
      stop: { at: 'cap', step: 'sheet_locations_0' }, spentMicroUsd: 0, liveSteps: [], attempts: [] });
    expect(h.execute).toHaveBeenCalledTimes(1); expect(h.files()).toEqual([`${claim}.claim.json`, `${claim}.settled.json`]);
  }, 60_000);

  it('counts known costs against the cap before the next step', async () => {
    const h = await harness(); h.recipeFor(['sheet_locations_0', 'sheet_locations_0_qa']);
    const outcome = await runLocationsSheetProof(h.settings({ capMicroUsd: 20 + h.reservation('sheet_locations_0_qa') - 1 }));
    expect(outcome).toMatchObject({ stop: { at: 'cap', step: 'sheet_locations_0_qa' }, spentMicroUsd: 20, liveSteps: ['sheet_locations_0'] });
    expect(h.execute).toHaveBeenCalledTimes(1);
  }, 60_000);

  it.each([
    ['the cover listed as a proof step', { steps: ['page_0_0'] }, 'proof_input:live.steps.0'],
    ['a missing cap', { capMicroUsd: undefined }, 'proof_input:live.capMicroUsd'],
    ['a cap given as text', { capMicroUsd: '1500000' }, 'proof_input:live.capMicroUsd'],
    ['a cap above the runner maximum', { capMicroUsd: LOCATIONS_PROOF_MAX_CAP_MICRO_USD + 1 }, 'proof_input:live.capMicroUsd'],
    ['a repeated step', { steps: ['sheet_locations_0', 'sheet_locations_0'] }, 'proof_input:live.steps'],
    ['a claim ledger chosen by the input', { ledgerDir: join(tmpdir(), 'c12-chosen-ledger') }, 'proof_input:live'],
    ['an unknown live field', { record: () => {} }, 'proof_input:'],
  ])('refuses %s at the entry point, before evidence, recipe or provider', async (_name, live, code) => {
    const h = await harness(); h.recipeFor(['sheet_locations_0', 'page_0_0']);
    const input = h.settings(live as never);
    if ('capMicroUsd' in live && live.capMicroUsd === undefined) Reflect.deleteProperty(input.live!, 'capMicroUsd');
    const outcome = await runLocationsSheetProof(input);
    expect(outcome).toMatchObject({ status: 'evidence_refused', spentMicroUsd: 0, liveSteps: [] });
    expect(outcome.code!.startsWith(code)).toBe(true);
    expect(h.execute).not.toHaveBeenCalled(); expect(h.claims()).toEqual([]);
  }, 60_000);

  it('stops at the cover the real recipe reaches after an accepted sheet, without dispatch', async () => {
    const h = await harness(); h.recipeFor(['sheet_locations_0', 'sheet_locations_0_qa', 'page_0_0']);
    const outcome = await runLocationsSheetProof(h.settings());
    expect(outcome).toMatchObject({ stop: { at: 'unsettled_call', step: 'page_0_0' }, liveSteps: ['sheet_locations_0', 'sheet_locations_0_qa'], spentMicroUsd: 40 });
    expect(outcome.stop!.wireSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(h.execute).toHaveBeenCalledTimes(2);
  }, 60_000);

  it('refuses a repeat of the same claim and a used output slot before dispatch', async () => {
    const h = await harness(); h.recipeFor(['sheet_locations_0']);
    const first = h.settings();
    expect(await runLocationsSheetProof(first)).toMatchObject({ spentMicroUsd: 20, liveSteps: ['sheet_locations_0'] });
    // A new output directory: the canonical claim is already used.
    expect(await runLocationsSheetProof(h.settings())).toMatchObject({ status: 'stopped', stop: { at: 'claim_used', step: 'sheet_locations_0' }, spentMicroUsd: 0, liveSteps: [] });
    // A new claim (a different wire) into the same output directory: the result slot is already used.
    h.recipeFor(['sheet_locations_0'], { variant: 2 });
    expect(await runLocationsSheetProof(first)).toMatchObject({ status: 'stopped', stop: { at: 'output_slot_used', step: 'sheet_locations_0' }, spentMicroUsd: 0 });
    // An output directory that already holds an outcome is refused at the entry point, and so is one inside the ledger root.
    writeFileSync(join(first.live!.outDir, 'OUTCOME.json'), '{}');
    expect(await runLocationsSheetProof(first)).toMatchObject({ status: 'evidence_refused', code: 'output_slot_used' });
    expect(await runLocationsSheetProof(h.settings({ outDir: join(h.ledgerDir, 'run') }))).toMatchObject({ status: 'evidence_refused', code: 'output_in_ledger' });
    expect(h.execute).toHaveBeenCalledTimes(1); expect(h.claims()).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(first.live!.outDir, 'sheet_locations_0.result.json'), 'utf8')).result.estimatedMicroUsd).toBe(20);
  }, 60_000);

  it.each([
    ['a failed result write', (outDir: string) => async () => { writeFileSync(join(outDir, 'sheet_locations_0.result.json'), 'race'); return completed(); }, 'record_failed', 'record_failed'],
    ['a provider error after dispatch', () => async () => { throw Error('socket hang up'); }, 'dispatch_outcome_unknown', 'ambiguous'],
    ['an unknown cost', () => async () => completed(null), 'cost_unknown', 'cost_unknown'],
  ])('keeps the reservation, the claim and the attempt after %s, and refuses a repeat before dispatch', async (_name, answer, at, status) => {
    const h = await harness(); h.recipeFor(['sheet_locations_0']);
    const input = h.settings();
    h.execute.mockImplementation(answer(input.live!.outDir) as never);
    const r0 = h.reservation('sheet_locations_0');
    expect(await runLocationsSheetProof(input)).toMatchObject({ status: 'stopped', stop: { at, step: 'sheet_locations_0' }, spentMicroUsd: r0,
      liveSteps: ['sheet_locations_0'], attempts: [{ step: 'sheet_locations_0', status, reservedMicroUsd: r0 }] });
    expect(h.claims()).toHaveLength(1);
    expect(await runLocationsSheetProof(h.settings())).toMatchObject({ stop: { at: 'claim_used' }, spentMicroUsd: 0 });
    expect(h.execute).toHaveBeenCalledTimes(1);
  }, 60_000);

  it('polls a pending answer under one stable claim and holds its reservation until the known cost', async () => {
    const h = await harness(); h.recipeFor(['sheet_locations_0']);
    const seen: (string | undefined)[] = [];
    h.execute.mockImplementation(async pendingId => { seen.push(pendingId);
      return seen.length < 3 ? { kind: 'pending', id: 'resp_1', raw: {} } : completed(30); });
    expect(await runLocationsSheetProof(h.settings())).toMatchObject({ stop: { at: 'completed' }, spentMicroUsd: 30,
      attempts: [{ step: 'sheet_locations_0', status: 'settled', polls: 2, pendingId: 'resp_1', estimatedMicroUsd: 30 }] });
    expect(seen).toEqual([undefined, 'resp_1', 'resp_1']);
    expect(h.claims()).toHaveLength(1);
  }, 60_000);

  it('stops at the pending deadline with the reservation held, and refuses a repeat of that claim', async () => {
    const h = await harness(); h.recipeFor(['sheet_locations_0']);
    h.execute.mockImplementation(async () => ({ kind: 'pending', id: 'resp_slow', raw: {} }));
    const r0 = h.reservation('sheet_locations_0');
    const outcome = await runLocationsSheetProof(h.settings({ pollMs: 5, pendingDeadlineMs: 40 }));
    expect(outcome).toMatchObject({ stop: { at: 'pending_deadline', step: 'sheet_locations_0' }, spentMicroUsd: r0,
      attempts: [{ status: 'pending', pendingId: 'resp_slow', reservedMicroUsd: r0 }] });
    expect(outcome.attempts![0].polls).toBeGreaterThan(0);
    const calls = h.execute.mock.calls.length;
    expect(await runLocationsSheetProof(h.settings())).toMatchObject({ stop: { at: 'claim_used' } });
    expect(h.execute).toHaveBeenCalledTimes(calls);
  }, 60_000);

  it('stops when a pending answer changes its id, with the reservation held', async () => {
    const h = await harness(); h.recipeFor(['sheet_locations_0']);
    let n = 0;
    h.execute.mockImplementation(async () => ({ kind: 'pending', id: `resp_${n++}`, raw: {} }));
    expect(await runLocationsSheetProof(h.settings())).toMatchObject({ stop: { at: 'pending_id_changed' }, spentMicroUsd: h.reservation('sheet_locations_0'),
      attempts: [{ status: 'ambiguous', code: 'pending_id_changed' }] });
  }, 60_000);

  it('keeps fidelity and plan provider-free', async () => {
    const h = await harness(); h.recipeFor(['sheet_locations_0']);
    const proof = h.settings();
    expect(await runLocationsSheetProof({ ...proof, mode: 'fidelity', profile: undefined })).toMatchObject({ status: 'evidence_refused', code: 'fidelity_scope' });
    expect(await runLocationsSheetProof({ ...proof, mode: 'plan' })).toMatchObject({ status: 'evidence_refused', code: 'plan_scope' });
    expect(await runLocationsSheetProof({ ...proof, mode: 'proof', live: undefined })).toMatchObject({ status: 'evidence_refused', code: 'proof_scope' });
    const planned = await runLocationsSheetProof({ ...proof, mode: 'plan', live: undefined });
    expect(planned).toMatchObject({ status: 'stopped', stop: { at: 'unsettled_call', step: 'sheet_locations_0' }, spentMicroUsd: 0, liveSteps: [] });
    expect(planned).not.toHaveProperty('attempts');
    expect(planned.stop!.wireSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(planned.authoritySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(planned.authoritySha256).not.toBe(h.evidence.expected.authoritySha256);
    expect(h.execute).not.toHaveBeenCalled(); expect(h.claims()).toEqual([]);
  }, 60_000);
});

// C11-F2 (Codex): the claim namespace is bound to the order, not to any run path. A copied input with fresh folders finds the original
// claim before any provider or credential port, both after a known cost and with an unknown cost's reservation still held.
describe('locations-proof claim ledger bound to the order (C11-F2)', () => {
  it.each([[20], [null]])('refuses a copied run input with fresh folders before dispatch (first estimate %s)', async estimate => {
    const h = await harness(); h.recipeFor(['sheet_locations_0']);
    h.execute.mockImplementation(async () => completed(estimate));
    const first = await runLocationsSheetProof(h.settings());
    expect(first).toMatchObject({ liveSteps: ['sheet_locations_0'], attempts: [{ status: estimate === null ? 'cost_unknown' : 'settled' }] });
    const before = h.files().map(name => [name, readFileSync(join(h.ledgerDir, name), 'utf8')]);
    // The copy keeps the admitted order, authority, step, wire and cap; only its output folder is new.
    const touched: string[] = [];
    const copied = h.settings({ outDir: mkdtempSync(join(tmpdir(), 'c12-copied-out-')), ports: {
      fetch: (async () => { touched.push('fetch'); throw Error('network_forbidden'); }) as typeof fetch,
      openAIKey: () => { touched.push('openAIKey'); throw Error('key_forbidden'); }, anthropicKey: () => { touched.push('anthropicKey'); throw Error('key_forbidden'); } } });
    expect(await runLocationsSheetProof(copied)).toMatchObject({ status: 'stopped', stop: { at: 'claim_used', step: 'sheet_locations_0' },
      liveSteps: [], attempts: [], spentMicroUsd: 0, ledgerDir: h.ledgerDir });
    // A copy that names its own fresh ledger is refused at the entry point.
    const chosen = mkdtempSync(join(tmpdir(), 'c12-chosen-ledger-'));
    expect(await runLocationsSheetProof(h.settings({ outDir: mkdtempSync(join(tmpdir(), 'c12-copied-out-')), ledgerDir: chosen })))
      .toMatchObject({ status: 'evidence_refused', code: 'proof_input:live', liveSteps: [] });
    expect(h.execute).toHaveBeenCalledTimes(1); expect(touched).toEqual([]); expect(readdirSync(chosen)).toEqual([]);
    expect(readdirSync(copied.live!.outDir)).toEqual([]);
    expect(h.files().map(name => [name, readFileSync(join(h.ledgerDir, name), 'utf8')])).toEqual(before);
  }, 60_000);

  it('claims once under concurrent invocations of the same order', async () => {
    const h = await harness(); h.recipeFor(['sheet_locations_0']);
    const results = await Promise.all([runLocationsSheetProof(h.settings()), runLocationsSheetProof(h.settings())]);
    expect(results.filter(result => result.stop?.at === 'claim_used')).toHaveLength(1);
    expect(results.flatMap(result => result.liveSteps)).toEqual(['sheet_locations_0']);
    expect(h.execute).toHaveBeenCalledTimes(1); expect(h.claims()).toHaveLength(1);
  }, 60_000);
});
