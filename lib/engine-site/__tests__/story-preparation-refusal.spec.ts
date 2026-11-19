import { afterEach, describe, expect, it, vi } from 'vitest';
import { STORYBOARD_REFUSAL_REPAIR_VERSION } from '@/lib/personal-wizard/storyboard-repair';

const driver = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('@/lib/personal-wizard/simple-storyboard-diagnostic', () => ({ runSimpleStoryboardDiagnostic: driver.run }));
vi.mock('@/scripts/personal-sol-writing-transport', () => ({ prepareSolWritingWire: () => ({ payload: { synthetic: 'planner' } }) }));
vi.mock('@/lib/personal-wizard/book-openai', () => ({ personalBookProviderPayload: () => ({ synthetic: 'review' }), decodePersonalBookProviderOutput: (_c: unknown, x: unknown) => x }));
vi.mock('../storyboard-concurrency-policy', () => ({ enginePreparationContracts: () => ({}) }));
vi.mock('../provider-plans', async original => ({ ...(await original<typeof import('../provider-plans')>()),
  prepareEngineResponse: (_a: unknown, step: string, body: unknown) => ({ step, body }) }));
import { EngineSiteError, ENGINE_STORYBOARD_PREPARATION_REFUSED } from '../contract';
import { engineStoryboardRefusal, prepareEngineStoryboard } from '../story-preparation';

afterEach(() => { vi.resetAllMocks(); });
const DRAFT = { planned: 'answer' }, SOURCE = 'a'.repeat(64), REFUSAL = 'storyboard_claim_basis_requirement_shape';
function runtime(signal = new AbortController().signal) {
  const steps: string[] = [];
  return { steps, value: { checkpoint: { authority: { budget: { steps: [] } } }, signal,
    call: vi.fn(async (plan: { step: string }) => { steps.push(plan.step); return { output: plan.step.endsWith('_review') ? { reviewed: true } : DRAFT }; }) } as never };
}
const plan = (args: any) => args.generate({ stage: 'storyboard', context: { sourceDigest: SOURCE } });
const review = (args: any) => args.generate({ stage: 'review', context: { sourceDigest: SOURCE } });
async function stopOf(work: (args: any) => Promise<unknown>, prefix: 'initial' | 'prep' = 'initial', signal?: AbortSignal) {
  driver.run.mockImplementationOnce(work);
  const r = runtime(signal);
  try { await prepareEngineStoryboard(r.value, { request: {}, options: {} } as never, {} as never, {} as never, prefix); }
  catch (error) { return { error, steps: r.steps }; }
  throw Error('expected a stop');
}

describe('a refused first planner answer is kept with its refusal (story-preparation), and only that', () => {
  it('a compile refusal after the planner call settled and before any review: the saved answer, its source and the compiler code', async () => {
    const { error, steps } = await stopOf(async args => { await plan(args); throw Error(REFUSAL); });
    expect(steps).toEqual(['initial_storyboard']);
    expect(error).toBeInstanceOf(EngineSiteError);
    expect((error as EngineSiteError).code).toBe(ENGINE_STORYBOARD_PREPARATION_REFUSED);
    const refused = engineStoryboardRefusal(error)!;
    expect(refused).toEqual({ draft: DRAFT, sourceDigest: SOURCE, code: REFUSAL });
    expect(refused.draft).not.toBe(DRAFT);
    // Identity, never bytes: a copy of the same stop carries nothing.
    expect(engineStoryboardRefusal(Object.assign(new EngineSiteError(ENGINE_STORYBOARD_PREPARATION_REFUSED), { cause: Error(REFUSAL) }))).toBeUndefined();
  });

  it('nothing for a refusal after a review call, before the planner answer, by the driver itself, in another stage, or a cancellation', async () => {
    const after = await stopOf(async args => { await plan(args); await review(args); throw Error(REFUSAL); });
    expect(after.steps).toEqual(['initial_storyboard', 'initial_storyboard_review']);
    expect((after.error as EngineSiteError).code).toBe(ENGINE_STORYBOARD_PREPARATION_REFUSED);
    expect(engineStoryboardRefusal(after.error)).toBeUndefined();
    const preflight = await stopOf(async () => { throw Error('simple_storyboard_diagnostic_input_limit'); });
    expect([(preflight.error as EngineSiteError).code, engineStoryboardRefusal(preflight.error), preflight.steps]).toEqual([ENGINE_STORYBOARD_PREPARATION_REFUSED, undefined, []]);
    const driverCode = await stopOf(async args => { await plan(args); throw Error('simple_storyboard_diagnostic_source_changed'); });
    expect([(driverCode.error as EngineSiteError).code, engineStoryboardRefusal(driverCode.error)]).toEqual([ENGINE_STORYBOARD_PREPARATION_REFUSED, undefined]);
    const prep = await stopOf(async args => { await plan(args); throw Error(REFUSAL); }, 'prep');
    expect([prep.steps, engineStoryboardRefusal(prep.error)]).toEqual([['prep_storyboard_0'], undefined]);
    const aborted = new AbortController(); aborted.abort();
    const cancelled = await stopOf(async args => { await plan(args); throw Error(REFUSAL); }, 'initial', aborted.signal);
    expect(cancelled.error).not.toBeInstanceOf(EngineSiteError);
    expect(engineStoryboardRefusal(cancelled.error)).toBeUndefined();
  });

  it('a compile-refusal repair input is admitted only in the first repair slot, for the first plan, under the order policy', async () => {
    const input = { refusal: STORYBOARD_REFUSAL_REPAIR_VERSION, parentSourceDigest: SOURCE, draft: DRAFT, code: REFUSAL };
    for (const [prefix, existing] of [['initial', undefined], ['initial_repair_2', undefined], ['initial_repair_1', undefined], ['initial_repair_1', {}]] as const)
      await expect(prepareEngineStoryboard(runtime().value, { request: {}, options: {} } as never, {} as never, {} as never, prefix, existing as never, input))
        .rejects.toThrow('engine_refusal_repair_authority');
    // An ordinary repair that names one is gated the same way (no policy on this order).
    await expect(prepareEngineStoryboard(runtime().value, { request: {}, options: {} } as never, {} as never, {} as never, 'initial_repair_2', undefined,
      { parentStoryboardDigest: SOURCE, draft: DRAFT, review: {}, parentRepair: input })).rejects.toThrow('engine_refusal_repair_authority');
    expect(driver.run).not.toHaveBeenCalled();
  });
});
