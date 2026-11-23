// The actual native review caller with a synthetic runtime: only the meter's budget refusal of a page review under saved-page
// recovery becomes the named review-budget outcome. No fetch is ever made (runtime.call is a stub; the ports' fetch throws).
import { describe, expect, it, vi } from 'vitest';
import { createNativeReviewCaller } from '../native-page-review';
import type { EngineRuntime } from '../durable-worker';
import { EngineSiteError } from '../contract';
import { authority as baseAuthority } from './fixtures';
import { ENGINE_CURRENT_CUSTOMER_V9 } from '../current-engine-policy';
import { engineProfileAuthority } from '../platform-policy';
import { AUDITION_PAGE_RECHECK_BUDGET_EXHAUSTED, SAVED_PAGE_RECOVERY } from '@/lib/personal-wizard/saved-page-recovery-policy';

const ids = ['page_2_0_qa', 'page_2_0_qa2', 'page_2_1_qa', 'page_2_1_qa2', 'page_2_2_qa', 'sheet_entities_0_qa'];
function authority(policy: boolean) {
  const profile = engineProfileAuthority({ version: 'engine-site-spend-policy/v1', sourceRevision: 'a'.repeat(40), maximumMicroUsd: 12_000_000,
    maximumCalls: 121, approvalReference: 'SYNTHETIC_TEST_ONLY', approvedBy: 'synthetic_test', approvedAt: '2026-11-04T00:00:00.000Z',
    paidProviderActivation: 'owner_approved_live_personal_orders', qaWorkerDispatch: 'vercel-qa-queue/v1',
    engineProfile: { version: ENGINE_CURRENT_CUSTOMER_V9, ...(policy ? { savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY } : {}),
      imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' } } } as never);
  const base = baseAuthority();
  return { ...base, ...profile, budget: { ...base.budget, maximumMicroUsd: 12_000_000, maximumCalls: 121,
    steps: ids.map(id => ({ id, maximumMicroUsd: 600_000 })) } };
}
const body = () => ({ model: 'gpt-6.1-sol', store: false, service_tier: 'default', reasoning: { effort: 'medium' }, instructions: 'Synthetic page review.',
  input: '{"candidateSha":"synthetic"}', max_output_tokens: 16_000,
  text: { format: { type: 'json_schema', name: 'synthetic_page', strict: true,
    schema: { type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false } } } });
const ports = { fetch: (() => { throw Error('network_forbidden'); }) as unknown as typeof globalThis.fetch, openAIKey: () => 'SYNTHETIC_ONLY', anthropicKey: () => 'SYNTHETIC_ONLY' };
function caller(error: unknown, policy = true, aborted = false) {
  const controller = new AbortController(); if (aborted) controller.abort();
  const rt = { checkpoint: { authority: authority(policy) }, signal: controller.signal,
    call: vi.fn(async () => { throw error; }) } as unknown as EngineRuntime;
  return createNativeReviewCaller(rt, ports);
}
const outcome = (p: Promise<unknown>) => p.then(() => ({ error: undefined as unknown, code: undefined as string | undefined }),
  (e: Error & { code?: string }) => ({ error: e as unknown, code: e.code }));

describe('native page review: budget refusal of a page review keeps the paid frame', () => {
  it.each(['page_2_0_qa', 'page_2_0_qa2', 'page_2_1_qa', 'page_2_1_qa2'])('%s refused for budget becomes the named review-budget outcome', async step => {
    const r = await outcome(caller(new EngineSiteError('engine_budget_exhausted'))(step, body(), 'page'));
    expect(r.code).toBe(AUDITION_PAGE_RECHECK_BUDGET_EXHAUSTED);
  });
  it.each([
    ['attempt 2 (no such frame slot)', 'page_2_2_qa', 'page', true, false],
    ['a sheet review', 'sheet_entities_0_qa', 'sheet', true, false],
    ['the legacy authority', 'page_2_0_qa', 'page', false, false],
    ['a cancelled run', 'page_2_1_qa', 'page', true, true],
  ] as const)('a budget refusal of %s is rethrown unchanged', async (_label, step, kind, policy, aborted) => {
    const error = new EngineSiteError('engine_budget_exhausted');
    expect((await outcome(caller(error, policy, aborted)(step, body(), kind))).error).toBe(error);
  });
  it('another refusal or a look-alike is rethrown unchanged', async () => {
    for (const error of [new EngineSiteError('engine_previous_call_unresolved_or_failed'),
      Object.assign(Error('engine_budget_exhausted'), { code: 'engine_budget_exhausted' })])
      expect((await outcome(caller(error)('page_2_1_qa', body(), 'page'))).error).toBe(error);
  });
});
