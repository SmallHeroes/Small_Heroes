import { describe, expect, it } from 'vitest';
import { BOOK_RECORD_CONTINUE_V1 } from '@/lib/personal-wizard/book-continue-policy';
import { EngineSiteError, ENGINE_STORYBOARD_PREPARATION_REFUSED, type EngineOrderAuthority } from '../contract';
import { boundRepairRefusalCodes, boundRepairRefusalContinues } from '../native-recipe';

const withPolicy = { bookContinuationPolicy: BOOK_RECORD_CONTINUE_V1 } as unknown as EngineOrderAuthority;
const withoutPolicy = {} as unknown as EngineOrderAuthority;
/** The 12/09 order cmxgm2hpd chain: the storyboard engine refused the bound repair's answer for touching what its findings did not name. */
const refused = () => {
  const cause = new Error('personal_storyboard_bound_repair_scope');
  return Object.assign(new EngineSiteError(ENGINE_STORYBOARD_PREPARATION_REFUSED), { cause });
};

describe('book-record-continue/v1: a refused bound repair continues with the held bound board', () => {
  it('continues the observed refusal only under the policy', () => {
    expect(boundRepairRefusalContinues(withPolicy, refused())).toBe(true);
    expect(boundRepairRefusalContinues(withoutPolicy, refused())).toBe(false);
  });

  it('never continues past a worker, infrastructure, abort or unknown failure', () => {
    for (const error of [new EngineSiteError('engine_worker_saved_result_unusable'), new EngineSiteError('engine_infrastructure_unavailable'),
      new EngineSiteError('engine_binding_parent_changed'), Object.assign(new Error('aborted'), { name: 'AbortError' }), new Error('boom'), undefined])
      expect(boundRepairRefusalContinues(withPolicy, error)).toBe(false);
  });

  it('records the refusal as codes only, outermost first', () => {
    expect(boundRepairRefusalCodes(refused())).toEqual([ENGINE_STORYBOARD_PREPARATION_REFUSED, 'personal_storyboard_bound_repair_scope']);
    expect(boundRepairRefusalCodes(Object.assign(new EngineSiteError(ENGINE_STORYBOARD_PREPARATION_REFUSED), { cause: new Error('free text with spaces') })))
      .toEqual([ENGINE_STORYBOARD_PREPARATION_REFUSED]);
  });
});
