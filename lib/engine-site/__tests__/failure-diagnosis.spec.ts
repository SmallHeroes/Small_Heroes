import { describe, expect, it } from 'vitest';
import { SimpleStoryboardDiagnosticError } from '@/lib/personal-wizard/simple-storyboard-diagnostic';
import { SimpleStoryError } from '@/lib/personal-wizard/simple-story-engine';
import { EngineSiteError, ENGINE_STORYBOARD_PREPARATION_REFUSED, ENGINE_STORY_PREPARATION_REFUSED, engineQualityHoldDomain } from '../contract';
import { engineDeterministicFailure, engineErrorCode, engineOwnershipLost, engineRefusalOutsideCalls } from '../failure-policy';
import type { EngineRuntime } from '../durable-worker';
import { engineFailureDiagnosis, engineFailureDiagnosisSchema } from '../failure-diagnosis';

const INFRA = 'engine_infrastructure_unavailable';
const wrapped = (stage: 'storyboard' | 'review', cause: unknown) => new SimpleStoryboardDiagnosticError(`${stage}_callback_failed`, cause);
const authorFailed = (cause: unknown) => Object.assign(Error('personal_storyboard_author_failed'), { cause });

describe('the stop code keeps the engine reason a wrapper carries', () => {
  it('reads an engine code through the storyboard driver and author wrappers', () => {
    const limit = new EngineSiteError('engine_responses_input_limit');
    expect(engineErrorCode(limit)).toBe('engine_responses_input_limit');
    expect(engineErrorCode(wrapped('review', limit))).toBe('engine_responses_input_limit');
    expect(engineErrorCode(authorFailed(wrapped('storyboard', limit)))).toBe('engine_responses_input_limit');
  });

  it('names the driver and compiler refusals of saved input, and only those', () => {
    for (const refusal of [new SimpleStoryboardDiagnosticError('input_limit'), new SimpleStoryboardDiagnosticError('source_changed'),
      Error('simple_storyboard_diagnostic_state_parity_policy'), Error('personal_storyboard_draft_page_count')])
      expect(engineErrorCode(refusal)).toBe(ENGINE_STORYBOARD_PREPARATION_REFUSED);
    expect(engineQualityHoldDomain(ENGINE_STORYBOARD_PREPARATION_REFUSED)).toBe('storyboard');
    // A failed callback decides by its cause: a database or transport fault stays infrastructure.
    for (const unknown of [wrapped('review', new TypeError("Cannot read properties of undefined (reading 'pages')")),
      wrapped('storyboard', Object.assign(Error('Invalid prisma invocation'), { code: 'P1001' })),
      authorFailed(new TypeError('fetch failed')), new SimpleStoryboardDiagnosticError('cancelled'), Error('personal_storyboard_cancelled'),
      new TypeError('x is not a function'), Error('some unexpected text'), 'not an error', null, undefined])
      expect(engineErrorCode(unknown)).toBe(INFRA);
  });

  it('a refusal wrapped by a failed callback is still that refusal', () => {
    expect(engineErrorCode(wrapped('review', Error('personal_storyboard_draft_page_count')))).toBe(ENGINE_STORYBOARD_PREPARATION_REFUSED);
  });

  it('names the story writer\'s refusal of a saved author or editor answer, without its evidence', () => {
    const refusal = new SimpleStoryError('simple_story_editor_invalid', { output: 'נועה מציירת את השקיעה' });
    expect(engineErrorCode(refusal)).toBe(ENGINE_STORY_PREPARATION_REFUSED);
    expect(engineErrorCode(Error('simple_story_compile_invalid'))).toBe(ENGINE_STORY_PREPARATION_REFUSED);
    expect(engineQualityHoldDomain(ENGINE_STORY_PREPARATION_REFUSED)).toBe('story');
    expect(engineDeterministicFailure(refusal)).toBe(false);
    expect(engineFailureDiagnosis(refusal).chain).toEqual([{ name: 'Error', code: 'simple_story_editor_invalid', message: 'simple_story_editor_invalid' }]);
    expect(JSON.stringify(engineFailureDiagnosis(refusal))).not.toContain('נועה');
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
    expect(engineDeterministicFailure(new SimpleStoryboardDiagnosticError('input_limit'))).toBe(false);
  });
});

describe('a preparation stage names a refusal raised outside any call, whatever module raised it', () => {
  const runtime = (call: EngineRuntime['call']) => ({ checkpoint: {} as EngineRuntime['checkpoint'], signal: new AbortController().signal, check() {}, call,
    load: async () => null, result: async () => { throw Error('unused'); }, save: async () => {}, advance: async () => {} }) as EngineRuntime;
  const answer = { output: {}, raw: {}, estimatedMicroUsd: 1 };
  const plan = {} as Parameters<EngineRuntime['call']>[0];
  const caught = async (work: Promise<unknown>) => { try { await work; } catch (error) { return error; } throw Error('expected a rejection'); };

  it('wraps a compiler refusal of any module after a settled call, keeping it as the cause', async () => {
    for (const refusal of [Error('storyboard_claim_basis_requirement_shape'), Error('storyboard_source_concurrency_frame'), new TypeError('x.map is not a function')]) {
      const error = await caught(engineRefusalOutsideCalls(runtime(async () => answer), ENGINE_STORYBOARD_PREPARATION_REFUSED,
        async r => { await r.call(plan); throw refusal; })) as Error & { cause?: unknown };
      expect(error).toBeInstanceOf(EngineSiteError);
      expect(engineErrorCode(error)).toBe(ENGINE_STORYBOARD_PREPARATION_REFUSED);
      expect(error.cause).toBe(refusal);
      expect(engineDeterministicFailure(error)).toBe(false);
    }
    const story = await caught(engineRefusalOutsideCalls(runtime(async () => answer), ENGINE_STORY_PREPARATION_REFUSED, async () => { throw Error('simple_story_compile_invalid'); }));
    expect(engineErrorCode(story)).toBe(ENGINE_STORY_PREPARATION_REFUSED);
  });

  it('passes through anything raised inside a call, an engine code raised outside one, and a refusal after a caught call failure', async () => {
    const database = Object.assign(Error('Invalid prisma invocation'), { code: 'P1001' });
    const pause = Object.assign(Error('engine_worker_yield'), { code: 'audition_cancelled' });
    for (const inside of [database, pause, new EngineSiteError('engine_worker_lease_lost'), new TypeError('fetch failed')])
      expect(await caught(engineRefusalOutsideCalls(runtime(async () => { throw inside; }), ENGINE_STORYBOARD_PREPARATION_REFUSED,
        async r => { await r.call(plan); }))).toBe(inside);
    // A driver wrapper around a failed call is still inside the call's failure.
    expect(await caught(engineRefusalOutsideCalls(runtime(async () => { throw database; }), ENGINE_STORYBOARD_PREPARATION_REFUSED,
      async r => { try { await r.call(plan); } catch (error) { throw wrapped('review', error); } }))).toMatchObject({ code: 'review_callback_failed', cause: database });
    const held = new EngineSiteError('engine_storyboard_held');
    expect(await caught(engineRefusalOutsideCalls(runtime(async () => answer), ENGINE_STORYBOARD_PREPARATION_REFUSED, async r => { await r.call(plan); throw held; }))).toBe(held);
    const late = Error('storyboard_claim_basis_staging_ref');
    expect(await caught(engineRefusalOutsideCalls(runtime(async () => { throw database; }), ENGINE_STORYBOARD_PREPARATION_REFUSED,
      async r => { await r.call(plan).catch(() => undefined); throw late; }))).toBe(late);
    expect(await engineRefusalOutsideCalls(runtime(async () => answer), ENGINE_STORYBOARD_PREPARATION_REFUSED, async r => r.call(plan))).toBe(answer);
  });
});

describe('the stop diagnosis keeps the original exception without its content', () => {
  it('records the chain of names, constant codes and code-shaped messages, innermost frame relative to the app', () => {
    const diagnosis = engineFailureDiagnosis(wrapped('review', new EngineSiteError('engine_responses_input_limit')));
    expect(engineFailureDiagnosisSchema.parse(diagnosis)).toEqual(diagnosis);
    expect(diagnosis.chain).toEqual([
      { name: 'Error', code: 'review_callback_failed', message: 'simple_storyboard_diagnostic_review_callback_failed' },
      { name: 'EngineSiteError', code: 'engine_responses_input_limit', message: 'engine_responses_input_limit' },
    ]);
    expect(diagnosis.at).toMatch(/^(?:\S+ )?lib\/engine-site\/__tests__\/failure-diagnosis\.spec\.ts:\d+:\d+$/);
    expect(diagnosis.at).not.toMatch(/[A-Za-z]:[\\/]|\/Users\/|\\/);
  });

  it('drops story text, names, URLs and any message that is not code-shaped', () => {
    const child = Object.assign(Error('נועה מציירת את השקיעה'), { code: 'Noa Levi' });
    const json = new SyntaxError('Unexpected token \'ש\', "שלום" is not valid JSON');
    const runtime = new TypeError('Failed to parse URL from https://example.invalid/private?token=abc — נועה');
    const chain = engineFailureDiagnosis(Object.assign(Error('private-sentinel'), { cause: Object.assign(Error('noa'),
      { cause: Object.assign(json, { cause: Object.assign(runtime, { cause: child }) }) }) })).chain;
    expect(chain).toEqual([{ name: 'Error' }, { name: 'Error' }, { name: 'SyntaxError' },
      { name: 'TypeError', message: 'Failed to parse URL from [url] ? ????' }, { name: 'Error' }]);
    expect(JSON.stringify(chain)).not.toMatch(/נועה|שלום|example\.invalid|token|Noa|noa|private-sentinel/);
  });

  it('keeps transport and Prisma error codes, and is bounded', () => {
    expect(engineFailureDiagnosis(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(Error('socket'), { code: 'UND_ERR_HEADERS_TIMEOUT' }) })).chain)
      .toEqual([{ name: 'TypeError', message: 'fetch failed' }, { name: 'Error', code: 'UND_ERR_HEADERS_TIMEOUT' }]);
    expect(engineFailureDiagnosis(Object.assign(Error('x'), { name: 'PrismaClientKnownRequestError', code: 'P2002' })).chain)
      .toEqual([{ name: 'PrismaClientKnownRequestError', code: 'P2002' }]);
    let deep: unknown = Error('innermost');
    for (let n = 0; n < 10; n += 1) deep = Object.assign(Error('wrapper_level'), { cause: deep });
    expect(engineFailureDiagnosis(deep).chain).toHaveLength(6);
    expect(engineFailureDiagnosis('plain string').chain).toEqual([{ name: 'string' }]);
  });
});
