import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/engine-site/v1/qa/readiness/route';
import { ENGINE_CURRENT_CUSTOMER_V9, ENGINE_HOSTED_RESPONSES_WAIT_POLICY } from '../current-engine-policy';
import { assertEnginePolicyCurrent, configuredEngineSpendPolicy, engineOrderSteps, enginePolicyDigest, engineProfileAuthority,
  ENGINE_QA_QUEUE_DISPATCH } from '../platform-policy';
import { ENGINE_HOSTED_LOCATIONS_REPAIR } from '../hosted-locations-policy';
import { engineOrderAuthoritySchema } from '../contract';
import { enginePreparationContracts } from '../storyboard-concurrency-policy';
import { ENTITY_MATERIAL_FUNCTION_V2 } from '@/lib/personal-wizard/engine-continuity-contracts';
import { authority } from './fixtures';
import { syntheticEngineActivationEnv, syntheticEngineQaEnv } from './synthetic-order';

const runtime = vi.hoisted(() => ({
  query: vi.fn(), slots: vi.fn(), parents: vi.fn(), bucket: vi.fn(),
}));
vi.mock('@/lib/prisma', () => ({ prisma: {
  $queryRaw: runtime.query, wizardSession: { count: runtime.slots }, userAccount: { count: runtime.parents },
} }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ storage: { getBucket: runtime.bucket } }),
}));

function setQaEnvironment() {
  const activation = syntheticEngineActivationEnv();
  for (const [key, value] of Object.entries({
    ...activation, ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake',
    ENGINE_SITE_QA_MAX_ORDERS: '2', ENGINE_SITE_OPERATOR_USER_IDS: '["synthetic_parent"]',
    SUPABASE_SERVICE_ROLE_KEY: 'SYNTHETIC_STORAGE_KEY', GENERATION_SECRET: 'SYNTHETIC_GENERATION_KEY',
    VERCEL_GIT_COMMIT_SHA: activation.ENGINE_SITE_SOURCE_REVISION,
    ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...JSON.parse(activation.ENGINE_SITE_SPEND_POLICY),
      maximumCalls: 121, maximumMicroUsd: 12_000_000,
      engineProfile: { version: ENGINE_CURRENT_CUSTOMER_V9, hostedResponsesWaitPolicy: ENGINE_HOSTED_RESPONSES_WAIT_POLICY,
        imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' } } }),
  })) vi.stubEnv(key, value);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe('isolated Wizard QA read-only readiness', () => {
  it('reports the actual runtime profile, cap and one unused slot without disclosing credentials', async () => {
    setQaEnvironment();
    runtime.query.mockResolvedValue([{ safe: true }]);
    runtime.slots.mockResolvedValue(1);
    runtime.parents.mockResolvedValue(1);
    runtime.bucket.mockResolvedValue({ data: { public: false } });
    const response = await GET();
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(JSON.parse(text)).toMatchObject({
      qaScope: true, payment: 'fake', maxOrders: 2, availableOrders: 1, qaParentExists: true, qaParentCanReview: true,
      workerDispatchConfigured: true, productionResourceLeak: false, flags: { checkout: true },
      database: { private: true, storagePolicy: true }, privateBucket: true,
      spendPolicy: { valid: true, maximumUsd: 12, maximumCalls: 121, profileVersion: ENGINE_CURRENT_CUSTOMER_V9,
        imageModel: { model: 'gpt-image-2.6-sunburst', complexity: 'medium' },
        hostedResponsesWaitPolicy: ENGINE_HOSTED_RESPONSES_WAIT_POLICY, hostedResponsesWaitSeconds: 3600 },
    });
    const policy = configuredEngineSpendPolicy(), steps = engineOrderSteps(policy);
    expect(steps).toHaveLength(109);
    expect(steps.filter(step => /^page_/.test(step.id))).toHaveLength(72);
    expect(steps.length).toBeLessThanOrEqual(policy.maximumCalls);
    expect(text).not.toContain('SYNTHETIC_');
    expect(text).not.toContain('synthetic_parent');
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'b'.repeat(40));
    expect(await (await GET()).json()).toMatchObject({ flags: { checkout: false }, spendPolicy: { valid: false } });
  });

  it('refuses the hosted QA wait policy outside the protected fake-payment scope', () => {
    setQaEnvironment();
    const env = { ...syntheticEngineActivationEnv(), ENGINE_SITE_SPEND_POLICY: process.env.ENGINE_SITE_SPEND_POLICY };
    expect(() => configuredEngineSpendPolicy(env)).toThrow('engine_hosted_wait_qa_scope_required');
    expect(() => configuredEngineSpendPolicy({ ...env, ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'payme_sandbox' }))
      .toThrow('engine_hosted_wait_qa_scope_required');
  });

  it('pins the material policy to one protected QA slot and preserves the old recipe and limits', async () => {
    setQaEnvironment();
    const parsed = JSON.parse(process.env.ENGINE_SITE_SPEND_POLICY!);
    const former = { ...parsed, qaWorkerDispatch: ENGINE_QA_QUEUE_DISPATCH,
      engineProfile: { ...parsed.engineProfile, hostedLocationsRepairPolicy: ENGINE_HOSTED_LOCATIONS_REPAIR } };
    const env = { ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake',
      ENGINE_SITE_QA_MAX_ORDERS: '4', GENERATION_SECRET: 'SYNTHETIC_GENERATION_KEY', VERCEL_DEPLOYMENT_ID: 'dpl_synthetic',
      ENGINE_SITE_SPEND_POLICY: JSON.stringify(former) };
    const v1 = configuredEngineSpendPolicy(env);
    const next = { ...former, engineProfile: { ...former.engineProfile, materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2 } };
    const scoped = { ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(next) };
    const v2 = configuredEngineSpendPolicy(scoped);
    expect(engineOrderSteps(v2)).toEqual(engineOrderSteps(v1));
    expect(engineOrderSteps(v2)).toHaveLength(111);
    expect(enginePolicyDigest(v1)).not.toBe(enginePolicyDigest(v2));
    const base = authority();
    const bound = engineOrderAuthoritySchema.parse({ ...base, ...engineProfileAuthority(v2), sourceRevision: v2.sourceRevision,
      policySha256: enginePolicyDigest(v2), budget: { ...base.budget, maximumMicroUsd: 12_000_000, maximumCalls: 121, steps: engineOrderSteps(v2) } });
    expect(enginePreparationContracts(bound).engineContinuity).toMatchObject({ materialFunction: true, materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2 });
    expect(enginePreparationContracts({ ...bound, materialFunctionPolicy: undefined }).engineContinuity).not.toHaveProperty('materialFunctionPolicy');
    expect(engineOrderAuthoritySchema.safeParse({ ...base, materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2 }).success).toBe(false);
    expect(() => assertEnginePolicyCurrent(bound, scoped)).not.toThrow();
    expect(() => assertEnginePolicyCurrent({ ...bound, materialFunctionPolicy: undefined }, scoped)).toThrow('engine_runtime_policy_changed');
    expect(() => assertEnginePolicyCurrent(bound, env)).toThrow('engine_runtime_policy_changed');
    expect(() => configuredEngineSpendPolicy({ ...scoped, VERCEL_ENV: 'production' })).toThrow();
    const queueOnly = { ...next, engineProfile: { ...next.engineProfile, hostedResponsesWaitPolicy: undefined } };
    expect(() => configuredEngineSpendPolicy({ ...scoped, ENGINE_SITE_SPEND_POLICY: JSON.stringify(queueOnly),
      ENGINE_SITE_QA_PAYMENT: 'payme_sandbox' })).toThrow('engine_qa_queue_scope_required');
    expect(() => configuredEngineSpendPolicy({ ...scoped, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...next, qaWorkerDispatch: undefined }) }))
      .toThrow('engine_material_function_qa_scope_required');

    for (const [key, value] of Object.entries(scoped)) vi.stubEnv(key, value);
    runtime.query.mockResolvedValue([{ safe: true }]);
    runtime.slots.mockResolvedValue(3);
    runtime.parents.mockResolvedValue(1);
    runtime.bucket.mockResolvedValue({ data: { public: false } });
    expect(await (await GET()).json()).toMatchObject({ qaScope: true, payment: 'fake', maxOrders: 4, availableOrders: 1,
      spendPolicy: { maximumUsd: 12, maximumCalls: 121, materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2 } });
  });

  it('makes no database or bucket request when a staging deployment points to the wrong project', async () => {
    setQaEnvironment();
    vi.stubEnv('DATABASE_URL', 'postgresql://wrong@db.zyxwvutsrqponmlkjihg.supabase.co/postgres');
    expect(await (await GET()).json()).toMatchObject({ qaScope: false, availableOrders: null,
      qaParentExists: false, privateBucket: false, database: { private: false, storagePolicy: false },
      flags: { checkout: false }, spendPolicy: { valid: false },
    });
    expect(runtime.query).not.toHaveBeenCalled();
    expect(runtime.slots).not.toHaveBeenCalled();
    expect(runtime.parents).not.toHaveBeenCalled();
    expect(runtime.bucket).not.toHaveBeenCalled();
  });
});
