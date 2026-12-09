// Codex QA G1 reproducer: readiness reports the protected proof's one new slot beside the ten retained QA orders.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/engine-site/v1/qa/readiness/route';
import { ENGINE_CURRENT_CUSTOMER_V9, ENGINE_HOSTED_RESPONSES_WAIT_POLICY } from '../current-engine-policy';
import { syntheticEngineActivationEnv, syntheticEngineQaEnv } from './synthetic-order';

const runtime = vi.hoisted(() => ({ query: vi.fn(), slots: vi.fn(), parents: vi.fn(), bucket: vi.fn() }));
vi.mock('@/lib/prisma', () => ({ prisma: {
  $queryRaw: runtime.query, wizardSession: { count: runtime.slots }, userAccount: { count: runtime.parents },
} }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ storage: { getBucket: runtime.bucket } }) }));

function setQaEnvironment(maxOrders: string) {
  const activation = syntheticEngineActivationEnv();
  for (const [key, value] of Object.entries({
    ...activation, ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake',
    ENGINE_SITE_QA_MAX_ORDERS: maxOrders, ENGINE_SITE_OPERATOR_USER_IDS: '["synthetic_parent"]',
    SUPABASE_SERVICE_ROLE_KEY: 'SYNTHETIC_STORAGE_KEY', GENERATION_SECRET: 'SYNTHETIC_GENERATION_KEY',
    VERCEL_GIT_COMMIT_SHA: activation.ENGINE_SITE_SOURCE_REVISION,
    ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...JSON.parse(activation.ENGINE_SITE_SPEND_POLICY), maximumCalls: 121, maximumMicroUsd: 12_000_000,
      engineProfile: { version: ENGINE_CURRENT_CUSTOMER_V9, hostedResponsesWaitPolicy: ENGINE_HOSTED_RESPONSES_WAIT_POLICY,
        imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' } } }),
  })) vi.stubEnv(key, value);
}

afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe('QA readiness with ten retained orders', () => {
  // 44bf9b77 raised the QA bound to 40: 21 and 40 are valid; above it the configuration falls back to one order.
  it.each([[10, 10, 0], [11, 11, 1], [21, 21, 11], [40, 40, 30], [41, 1, 0]] as const)('config %d reads as max=%d, available=%d', async (configured, maximum, free) => {
    setQaEnvironment(String(configured));
    runtime.query.mockResolvedValue([{ safe: true }]);
    runtime.slots.mockResolvedValue(10);
    runtime.parents.mockResolvedValue(1);
    runtime.bucket.mockResolvedValue({ data: { public: false } });
    const response = await GET();
    const body = await response.json();
    expect({ httpStatus: response.status, qaScope: body.qaScope, maxOrders: body.maxOrders, availableOrders: body.availableOrders })
      .toEqual({ httpStatus: 200, qaScope: true, maxOrders: maximum, availableOrders: free });
  });
});
