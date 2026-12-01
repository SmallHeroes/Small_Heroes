import { describe, expect, it } from 'vitest';
import { SimpleStoryboardDiagnosticError } from '@/lib/personal-wizard/simple-storyboard-diagnostic';
import { SimpleStoryError } from '@/lib/personal-wizard/simple-story-engine';
import { SimpleStorySourceError } from '@/lib/personal-wizard/simple-story-source';
import { EngineSiteError, ENGINE_STORYBOARD_PREPARATION_REFUSED, ENGINE_STORY_PREPARATION_REFUSED, engineQualityHoldDomain } from '../contract';
import { engineDeterministicFailure, engineErrorCode, engineOwnershipLost, engineRefusalOutsideCalls } from '../failure-policy';
import { engineFailureDiagnosis, engineFailureDiagnosisSchema } from '../failure-diagnosis';
import type { EngineRuntime } from '../durable-worker';

const INFRA = 'engine_infrastructure_unavailable';
const CANARY = 'SYNTHETIC_PRIVATE_VALUE_44261';
const wrapped = (stage: 'storyboard' | 'review', cause: unknown) => new SimpleStoryboardDiagnosticError(`${stage}_callback_failed`, cause);
const authorFailed = (cause: unknown) => Object.assign(Error('personal_storyboard_author_failed'), { cause });
/** A real runtime TypeError, raised by the JavaScript engine itself, whose message quotes a private ASCII value. */
function runtimeTypeError(value: string) {
  try { (value as unknown as Record<string, number>).privateField = 1; } catch (error) { return error as TypeError; }
  throw Error('expected a runtime TypeError');
}

describe('the stop code keeps the engine reason a wrapper carries', () => {
  it('reads an engine code through the storyboard driver and author wrappers', () => {
    const limit = new EngineSiteError('engine_responses_input_limit');
    expect(engineErrorCode(limit)).toBe('engine_responses_input_limit');
    expect(engineErrorCode(wrapped('review', limit))).toBe('engine_responses_input_limit');
    expect(engineErrorCode(authorFailed(wrapped('storyboard', limit)))).toBe('engine_responses_input_limit');
  });

  it('names nothing else by itself: a refusal is named only by the stage that decides it', () => {
    for (const error of [new SimpleStoryboardDiagnosticError('input_limit'), Error('storyboard_claim_basis_requirement_shape'), Error('personal_storyboard_draft_page_count'),
      new SimpleStoryError('simple_story_editor_invalid'), wrapped('review', new TypeError('x')), new SimpleStoryboardDiagnosticError('cancelled'),
      new TypeError('x is not a function'), Error('some unexpected text'), 'not an error', null, undefined])
      expect(engineErrorCode(error)).toBe(INFRA);
  });

  it('is safe on cycles and deep chains', () => {
    const a = Error('outer_wrapper_failure') as Error & { cause?: unknown }; a.cause = a;
    expect(engineErrorCode(a)).toBe(INFRA);
    let deep: unknown = new EngineSiteError('engine_worker_lease_lost');
    for (let n = 0; n < 8; n += 1) deep = Object.assign(Error('wrapper'), { cause: deep });
    expect(engineErrorCode(deep)).toBe(INFRA);
  });

  it('a wrapped lease loss is an ownership loss, but a wrapper can never authorize a refund', () => {
    expect(engineOwnershipLost(wrapped('review', new EngineSiteError('engine_worker_lease_lost')))).toBe(true);
    expect(engineDeterministicFailure(new EngineSiteError('engine_saved_response_invalid'))).toBe(true);
    expect(engineDeterministicFailure(wrapped('review', new EngineSiteError('engine_saved_response_invalid')))).toBe(false);
    expect(engineErrorCode(wrapped('review', new EngineSiteError('engine_saved_response_invalid')))).toBe('engine_saved_response_invalid');
    expect(engineDeterministicFailure(new EngineSiteError(ENGINE_STORYBOARD_PREPARATION_REFUSED))).toBe(false);
    expect(engineQualityHoldDomain(ENGINE_STORYBOARD_PREPARATION_REFUSED)).toBe('storyboard');
    expect(engineQualityHoldDomain(ENGINE_STORY_PREPARATION_REFUSED)).toBe('story');
  });
});

describe('a preparation stage names a compiler refusal raised outside any call, and nothing else', () => {
  const runtime = (call: EngineRuntime['call'], signal = new AbortController().signal) => ({ checkpoint: {} as EngineRuntime['checkpoint'], signal, check() {}, call,
    load: async () => null, result: async () => { throw Error('unused'); }, save: async () => {}, advance: async () => {} }) as EngineRuntime;
  const answer = { output: {}, raw: {}, estimatedMicroUsd: 1 };
  const plan = {} as Parameters<EngineRuntime['call']>[0];
  const caught = async (work: Promise<unknown>) => { try { await work; } catch (error) { return error; } throw Error('expected a rejection'); };
  const storyboard = (work: (r: EngineRuntime) => Promise<unknown>, call: EngineRuntime['call'] = async () => answer, signal?: AbortSignal) =>
    caught(engineRefusalOutsideCalls(runtime(call, signal), ENGINE_STORYBOARD_PREPARATION_REFUSED, work));

  it('names a refusal of any compiler module after a settled call, or under a failed callback before its call, keeping it as the cause', async () => {
    for (const refusal of [Error('storyboard_claim_basis_requirement_shape'), Error('storyboard_source_concurrency_frame'),
      Error('personal_storyboard_draft_page_count'), new SimpleStoryboardDiagnosticError('input_limit'), wrapped('review', Error('storyboard_moments_drawn_instant_relation'))]) {
      const error = await storyboard(async r => { await r.call(plan); throw refusal; }) as Error & { cause?: unknown };
      expect(error).toBeInstanceOf(EngineSiteError);
      expect(engineErrorCode(error)).toBe(ENGINE_STORYBOARD_PREPARATION_REFUSED);
      expect(error.cause).toBe(refusal);
      expect(engineDeterministicFailure(error)).toBe(false);
    }
    const story = await caught(engineRefusalOutsideCalls(runtime(async () => answer), ENGINE_STORY_PREPARATION_REFUSED, async () => {
      throw new SimpleStoryError('simple_story_compile_invalid', { output: CANARY }); }));
    expect(engineErrorCode(story)).toBe(ENGINE_STORY_PREPARATION_REFUSED);
    // Order cmx5bnkqc: a review-source binding refusal on saved story inputs is a fixed story code, not an infrastructure retry.
    const binding = Object.assign(new SimpleStorySourceError('review_source_binding'), { cause: Error('story_text_review_source_binding') });
    const held = await caught(engineRefusalOutsideCalls(runtime(async () => answer), ENGINE_STORY_PREPARATION_REFUSED, async () => { throw binding; }));
    expect(engineErrorCode(held)).toBe(ENGINE_STORY_PREPARATION_REFUSED);
    expect(engineFailureDiagnosis(held).chain[1]).toEqual({ name: 'Error', code: 'simple_story_source_review_source_binding' });
    // The bare legacy refusal (no trusted family) stays the existing infrastructure path.
    const bare = Error('story_text_review_source_binding');
    expect(await caught(engineRefusalOutsideCalls(runtime(async () => answer), ENGINE_STORY_PREPARATION_REFUSED, async () => { throw bare; }))).toBe(bare);
    // A family belongs to its stage: a storyboard refusal is not a story refusal, and the reverse.
    const other = Error('storyboard_claim_basis_requirement_shape');
    expect(await caught(engineRefusalOutsideCalls(runtime(async () => answer), ENGINE_STORY_PREPARATION_REFUSED, async () => { throw other; }))).toBe(other);
  });

  it('keeps cancellation, abort and pause in their control flow, before any refusal conversion', async () => {
    const aborted = new AbortController(); aborted.abort();
    const refusal = Error('storyboard_claim_basis_requirement_shape');
    expect(await storyboard(async () => { throw refusal; }, async () => answer, aborted.signal)).toBe(refusal);
    for (const control of [new SimpleStoryboardDiagnosticError('cancelled'), Error('personal_storyboard_cancelled'),
      Object.assign(Error('engine_worker_yield'), { code: 'audition_cancelled' }), Object.assign(Error('aborted'), { name: 'AbortError', code: 'ABORT_ERR' }),
      Object.assign(Error('storyboard_claim_basis_requirement_shape'), { cause: new SimpleStoryboardDiagnosticError('cancelled') })])
      expect(await storyboard(async () => { throw control; })).toBe(control);
  });

  it('passes through anything raised inside a call, an engine error, a code fault and a refusal after a caught call failure', async () => {
    const database = Object.assign(Error('Invalid prisma invocation'), { code: 'P1001' });
    const pause = Object.assign(Error('engine_worker_yield'), { code: 'audition_cancelled' });
    for (const inside of [database, pause, new EngineSiteError('engine_worker_lease_lost'), new TypeError('fetch failed'), Error('storyboard_claim_basis_staging_ref')])
      expect(await storyboard(async r => { await r.call(plan); }, async () => { throw inside; })).toBe(inside);
    expect(await storyboard(async r => { try { await r.call(plan); } catch (error) { throw wrapped('review', error); } }, async () => { throw database; }))
      .toMatchObject({ code: 'review_callback_failed', cause: database });
    for (const outside of [new EngineSiteError('engine_storyboard_held'), new TypeError("Cannot read properties of undefined (reading 'pages')"), Error('unrecognized_failure_code')])
      expect(await storyboard(async r => { await r.call(plan); throw outside; })).toBe(outside);
    const late = Error('storyboard_claim_basis_staging_ref');
    expect(await storyboard(async r => { await r.call(plan).catch(() => undefined); throw late; }, async () => { throw database; })).toBe(late);
    expect(await engineRefusalOutsideCalls(runtime(async () => answer), ENGINE_STORYBOARD_PREPARATION_REFUSED, async r => r.call(plan))).toBe(answer);
  });
});

describe('the stop diagnosis keeps error classes, trusted constant codes and a source location, never message text', () => {
  it('records the chain with the engine and compiler identifiers and the innermost source location', () => {
    const diagnosis = engineFailureDiagnosis(wrapped('review', new EngineSiteError('engine_responses_input_limit')));
    expect(engineFailureDiagnosisSchema.parse(diagnosis)).toEqual(diagnosis);
    expect(diagnosis.chain).toEqual([
      { name: 'Error', code: 'simple_storyboard_diagnostic_review_callback_failed' },
      { name: 'EngineSiteError', code: 'engine_responses_input_limit' },
    ]);
    expect(diagnosis.at).toMatch(/^lib\/engine-site\/__tests__\/failure-diagnosis\.spec\.ts:\d+:\d+$/);
    expect(engineFailureDiagnosis(Object.assign(new EngineSiteError(ENGINE_STORYBOARD_PREPARATION_REFUSED),
      { cause: Error('storyboard_claim_basis_requirement_shape') })).chain).toEqual([
      { name: 'EngineSiteError', code: ENGINE_STORYBOARD_PREPARATION_REFUSED }, { name: 'Error', code: 'storyboard_claim_basis_requirement_shape' }]);
    expect(engineFailureDiagnosis(new SimpleStoryError('simple_story_editor_invalid', { output: CANARY })).chain)
      .toEqual([{ name: 'Error', code: 'simple_story_editor_invalid' }]);
  });

  it('keeps no private value: a real runtime TypeError quoting it, built-in errors carrying it, code-shaped or code-property text', () => {
    const real = runtimeTypeError(CANARY);
    expect(real.constructor).toBe(TypeError);
    expect(real.message).toContain(CANARY);
    let json: SyntaxError;
    try { JSON.parse(`{"child": "${CANARY}" oops}`); throw Error('expected SyntaxError'); } catch (error) { json = error as SyntaxError; }
    const cases: unknown[] = [real, new RangeError(`Invalid time value ${CANARY}`), new ReferenceError(CANARY), new TypeError(`fetch ${CANARY}`), json,
      Error('synthetic_private_value_44261'), Error(`storyboard ${CANARY}`), Object.assign(Error('x'), { code: 'synthetic_private_code' }),
      Object.assign(Error('x'), { code: CANARY }), Object.assign(Error('x'), { name: CANARY }), Object.assign(Error('x'), { name: 'Synthetic Private' }),
      Object.assign(Error('wrapper_level'), { cause: real })];
    for (const error of cases) {
      const text = JSON.stringify(engineFailureDiagnosis(error));
      expect(text).not.toMatch(/SYNTHETIC|synthetic|44261|Private/);
    }
    expect(engineFailureDiagnosis(real).chain).toEqual([{ name: 'TypeError' }]);
    expect(engineFailureDiagnosis(Object.assign(Error('wrapper_level'), { cause: real })).chain).toEqual([{ name: 'Error' }, { name: 'TypeError' }]);
  });

  it('keeps library error codes from the fixed list, and is bounded', () => {
    expect(engineFailureDiagnosis(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(Error('socket'), { code: 'UND_ERR_HEADERS_TIMEOUT' }) })).chain)
      .toEqual([{ name: 'TypeError' }, { name: 'Error', code: 'UND_ERR_HEADERS_TIMEOUT' }]);
    expect(engineFailureDiagnosis(Object.assign(Error('x'), { name: 'PrismaClientKnownRequestError', code: 'P2002' })).chain)
      .toEqual([{ name: 'PrismaClientKnownRequestError', code: 'P2002' }]);
    expect(engineFailureDiagnosis(Object.assign(Error('x'), { code: 'ECONNRESET' })).chain).toEqual([{ name: 'Error', code: 'ECONNRESET' }]);
    expect(engineFailureDiagnosis(Object.assign(Error('x'), { code: 'ELI' })).chain).toEqual([{ name: 'Error' }]);
    let deep: unknown = Error('innermost');
    for (let n = 0; n < 10; n += 1) deep = Object.assign(Error('wrapper_level'), { cause: deep });
    expect(engineFailureDiagnosis(deep).chain).toHaveLength(6);
    expect(engineFailureDiagnosis('plain string').chain).toEqual([{ name: 'string' }]);
  });
});
