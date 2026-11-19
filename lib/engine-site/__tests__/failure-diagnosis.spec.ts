import { describe, expect, it } from 'vitest';
import { SimpleStoryboardDiagnosticError } from '@/lib/personal-wizard/simple-storyboard-diagnostic';
import { SimpleStoryError } from '@/lib/personal-wizard/simple-story-engine';
import { EngineSiteError, ENGINE_STORYBOARD_PREPARATION_REFUSED, ENGINE_STORY_PREPARATION_REFUSED, engineQualityHoldDomain } from '../contract';
import { engineDeterministicFailure, engineErrorCode, engineOwnershipLost } from '../failure-policy';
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
