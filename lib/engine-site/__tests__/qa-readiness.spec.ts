import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/engine-site/v1/qa/readiness/route';
import { SAVED_PAGE_RECOVERY } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { BOOK_RECORD_CONTINUE_V1 } from '@/lib/personal-wizard/book-continue-policy';
import { SINGLE_INSTANCE_REVIEW } from '@/lib/personal-wizard/single-instance-policy';
import { PAGE_DELIVERY_LADDER, PAGE_REDRAW_RECOVERY } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { ENGINE_CURRENT_CUSTOMER_V9, ENGINE_HOSTED_RESPONSES_WAIT_POLICY } from '../current-engine-policy';
import { assertEnginePolicyCurrent, configuredEngineSpendPolicy, engineOrderSteps, enginePolicyDigest, engineProfileAuthority,
  ENGINE_QA_QUEUE_DISPATCH } from '../platform-policy';
import { ENGINE_HOSTED_LOCATIONS_REPAIR } from '../hosted-locations-policy';
import { engineOrderAuthoritySchema } from '../contract';
import { enginePreparationContracts } from '../storyboard-concurrency-policy';
import { ENTITY_MATERIAL_FUNCTION_V2, STORYBOARD_LOCALIZED_FINDING_V1, STORYBOARD_REFUSAL_RECOVERY_V1, STORYBOARD_REQUIREMENT_SHAPE_V1 } from '@/lib/personal-wizard/engine-continuity-contracts';
import { STORY_COMPARISON_IMPACT_V1 } from '@/lib/personal-wizard/story-comparison-impact';
import { STORYBOARD_REFUSAL_REPAIR_VERSION } from '@/lib/personal-wizard/storyboard-repair';
import { engineRefusalRepairAvailable } from '../storyboard-refusal-repair-policy';
import { STORY_CONTENT_REPAIR_POLICY } from '@/lib/personal-wizard/story-content-repair-policy';
import { ENGINE_STORY_REPAIR_SLOTS } from '../story-content-repair-policy';
import { STORY_COMPARISON_OUTPUT_RETRY_POLICY, STORY_COMPARISON_RETRY_SLOT } from '../story-comparison-retry-policy';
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

  it('pins the story comparison policy to the queue-scoped QA profile without changing the recipe or limits', async () => {
    setQaEnvironment();
    const parsed = JSON.parse(process.env.ENGINE_SITE_SPEND_POLICY!);
    const former = { ...parsed, qaWorkerDispatch: ENGINE_QA_QUEUE_DISPATCH, engineProfile: { ...parsed.engineProfile,
      hostedLocationsRepairPolicy: ENGINE_HOSTED_LOCATIONS_REPAIR, materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2 } };
    const env = { ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake',
      ENGINE_SITE_QA_MAX_ORDERS: '5', GENERATION_SECRET: 'SYNTHETIC_GENERATION_KEY', VERCEL_DEPLOYMENT_ID: 'dpl_synthetic',
      ENGINE_SITE_SPEND_POLICY: JSON.stringify(former) };
    const before = configuredEngineSpendPolicy(env);
    const next = { ...former, engineProfile: { ...former.engineProfile, storyComparisonPolicy: STORY_COMPARISON_IMPACT_V1 } };
    const scoped = { ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(next) };
    const after = configuredEngineSpendPolicy(scoped);
    expect(engineOrderSteps(after)).toEqual(engineOrderSteps(before));
    expect(engineOrderSteps(after)).toHaveLength(111);
    expect(enginePolicyDigest(after)).not.toBe(enginePolicyDigest(before));
    expect(engineProfileAuthority(after)).toMatchObject({ storyComparisonPolicy: STORY_COMPARISON_IMPACT_V1 });
    expect(engineProfileAuthority(before)).not.toHaveProperty('storyComparisonPolicy');
    const base = authority();
    const bound = engineOrderAuthoritySchema.parse({ ...base, ...engineProfileAuthority(after), sourceRevision: after.sourceRevision,
      policySha256: enginePolicyDigest(after), budget: { ...base.budget, maximumMicroUsd: 12_000_000, maximumCalls: 121, steps: engineOrderSteps(after) } });
    expect(bound.storyComparisonPolicy).toBe(STORY_COMPARISON_IMPACT_V1);
    expect(engineOrderAuthoritySchema.safeParse({ ...base, storyComparisonPolicy: STORY_COMPARISON_IMPACT_V1 }).success).toBe(false);
    expect(engineOrderAuthoritySchema.safeParse({ ...bound, storyComparisonPolicy: 'story-comparison-impact/v0' }).success).toBe(false);
    expect(() => assertEnginePolicyCurrent(bound, scoped)).not.toThrow();
    expect(() => assertEnginePolicyCurrent({ ...bound, storyComparisonPolicy: undefined }, scoped)).toThrow('engine_runtime_policy_changed');
    expect(() => assertEnginePolicyCurrent(bound, env)).toThrow('engine_runtime_policy_changed');
    expect(() => configuredEngineSpendPolicy({ ...scoped, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...next, qaWorkerDispatch: undefined,
      engineProfile: { ...next.engineProfile, hostedLocationsRepairPolicy: undefined, materialFunctionPolicy: undefined } }) }))
      .toThrow('engine_story_comparison_qa_scope_required');

    for (const [key, value] of Object.entries(scoped)) vi.stubEnv(key, value);
    runtime.query.mockResolvedValue([{ safe: true }]);
    runtime.slots.mockResolvedValue(4);
    runtime.parents.mockResolvedValue(1);
    runtime.bucket.mockResolvedValue({ data: { public: false } });
    expect(await (await GET()).json()).toMatchObject({ qaScope: true, payment: 'fake', maxOrders: 5, availableOrders: 1,
      spendPolicy: { maximumUsd: 12, maximumCalls: 121, storyComparisonPolicy: STORY_COMPARISON_IMPACT_V1,
        materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2 } });
  });

  it('pins the requirement shape to the queue-scoped QA profile: same recipe and limits, a new digest, and only new orders get the contract', async () => {
    setQaEnvironment();
    const parsed = JSON.parse(process.env.ENGINE_SITE_SPEND_POLICY!);
    const former = { ...parsed, qaWorkerDispatch: ENGINE_QA_QUEUE_DISPATCH, engineProfile: { ...parsed.engineProfile,
      hostedLocationsRepairPolicy: ENGINE_HOSTED_LOCATIONS_REPAIR, materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2, storyComparisonPolicy: STORY_COMPARISON_IMPACT_V1 } };
    const env = { ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake',
      ENGINE_SITE_QA_MAX_ORDERS: '6', GENERATION_SECRET: 'SYNTHETIC_GENERATION_KEY', VERCEL_DEPLOYMENT_ID: 'dpl_synthetic',
      ENGINE_SITE_SPEND_POLICY: JSON.stringify(former) };
    const before = configuredEngineSpendPolicy(env);
    const next = { ...former, engineProfile: { ...former.engineProfile, storyboardRequirementShapePolicy: STORYBOARD_REQUIREMENT_SHAPE_V1 } };
    const scoped = { ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(next) };
    const after = configuredEngineSpendPolicy(scoped);
    expect(engineOrderSteps(after)).toEqual(engineOrderSteps(before));
    expect(enginePolicyDigest(after)).not.toBe(enginePolicyDigest(before));
    expect(engineProfileAuthority(after)).toMatchObject({ storyboardRequirementShapePolicy: STORYBOARD_REQUIREMENT_SHAPE_V1 });
    expect(engineProfileAuthority(before)).not.toHaveProperty('storyboardRequirementShapePolicy');
    const base = authority();
    const order = (policy: typeof after) => engineOrderAuthoritySchema.parse({ ...base, ...engineProfileAuthority(policy), sourceRevision: policy.sourceRevision,
      policySha256: enginePolicyDigest(policy), budget: { ...base.budget, maximumMicroUsd: 12_000_000, maximumCalls: 121, steps: engineOrderSteps(policy) } });
    const bound = order(after), old = order(before);
    // The planner contract travels only with the new order's authority; an older order's preparation contracts are byte-identical.
    expect(enginePreparationContracts(bound).engineContinuity).toMatchObject({ requirementShape: STORYBOARD_REQUIREMENT_SHAPE_V1,
      materialFunction: true, materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2 });
    expect(enginePreparationContracts(old)).toEqual(enginePreparationContracts({ ...bound, storyboardRequirementShapePolicy: undefined }));
    expect(enginePreparationContracts(old).engineContinuity).not.toHaveProperty('requirementShape');
    expect(() => enginePreparationContracts({ ...old, currentEngine: undefined, materialFunctionPolicy: undefined,
      storyboardRequirementShapePolicy: STORYBOARD_REQUIREMENT_SHAPE_V1 }))
      .toThrow('engine_requirement_shape_policy');
    expect(engineOrderAuthoritySchema.safeParse({ ...base, storyboardRequirementShapePolicy: STORYBOARD_REQUIREMENT_SHAPE_V1 }).success).toBe(false);
    expect(engineOrderAuthoritySchema.safeParse({ ...bound, storyboardRequirementShapePolicy: 'storyboard-requirement-shape/v0' }).success).toBe(false);
    expect(() => assertEnginePolicyCurrent(bound, scoped)).not.toThrow();
    expect(() => assertEnginePolicyCurrent({ ...bound, storyboardRequirementShapePolicy: undefined }, scoped)).toThrow('engine_runtime_policy_changed');
    expect(() => assertEnginePolicyCurrent(old, scoped)).toThrow('engine_runtime_policy_changed');
    expect(() => assertEnginePolicyCurrent(bound, env)).toThrow('engine_runtime_policy_changed');
    expect(() => configuredEngineSpendPolicy({ ...scoped, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...next, qaWorkerDispatch: undefined,
      engineProfile: { ...next.engineProfile, hostedLocationsRepairPolicy: undefined, materialFunctionPolicy: undefined, storyComparisonPolicy: undefined } }) }))
      .toThrow('engine_requirement_shape_qa_scope_required');

    for (const [key, value] of Object.entries(scoped)) vi.stubEnv(key, value);
    runtime.query.mockResolvedValue([{ safe: true }]);
    runtime.slots.mockResolvedValue(5);
    runtime.parents.mockResolvedValue(1);
    runtime.bucket.mockResolvedValue({ data: { public: false } });
    expect(await (await GET()).json()).toMatchObject({ qaScope: true, payment: 'fake', maxOrders: 6, availableOrders: 1,
      spendPolicy: { storyboardRequirementShapePolicy: STORYBOARD_REQUIREMENT_SHAPE_V1, storyComparisonPolicy: STORY_COMPARISON_IMPACT_V1 } });
  });

  it('pins the compile-refusal repair to the queue-scoped QA profile: same slots and limits, a new digest, only new orders get it', async () => {
    setQaEnvironment();
    const parsed = JSON.parse(process.env.ENGINE_SITE_SPEND_POLICY!);
    const former = { ...parsed, qaWorkerDispatch: ENGINE_QA_QUEUE_DISPATCH, engineProfile: { ...parsed.engineProfile,
      hostedLocationsRepairPolicy: ENGINE_HOSTED_LOCATIONS_REPAIR, materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2, storyComparisonPolicy: STORY_COMPARISON_IMPACT_V1,
      storyboardRequirementShapePolicy: STORYBOARD_REQUIREMENT_SHAPE_V1 } };
    const env = { ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake',
      ENGINE_SITE_QA_MAX_ORDERS: '7', GENERATION_SECRET: 'SYNTHETIC_GENERATION_KEY', VERCEL_DEPLOYMENT_ID: 'dpl_synthetic',
      ENGINE_SITE_SPEND_POLICY: JSON.stringify(former) };
    const before = configuredEngineSpendPolicy(env);
    const next = { ...former, engineProfile: { ...former.engineProfile, storyboardRefusalRepairPolicy: STORYBOARD_REFUSAL_REPAIR_VERSION } };
    const scoped = { ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(next) };
    const after = configuredEngineSpendPolicy(scoped);
    // No new slot, cap or call: the repair uses the order's reserved first base repair slot and its review.
    expect(engineOrderSteps(after)).toEqual(engineOrderSteps(before));
    expect(enginePolicyDigest(after)).not.toBe(enginePolicyDigest(before));
    const base = authority();
    const order = (policy: typeof after) => engineOrderAuthoritySchema.parse({ ...base, ...engineProfileAuthority(policy), sourceRevision: policy.sourceRevision,
      policySha256: enginePolicyDigest(policy), budget: { ...base.budget, maximumMicroUsd: 12_000_000, maximumCalls: 121, steps: engineOrderSteps(policy) } });
    const bound = order(after), old = order(before);
    expect(bound.storyboardRefusalRepairPolicy).toBe(STORYBOARD_REFUSAL_REPAIR_VERSION);
    expect([engineRefusalRepairAvailable(bound), engineRefusalRepairAvailable(old)]).toEqual([true, false]);
    // A planner-side contract it is not: the preparation contracts (and so every planner and review wire input) are the same.
    expect(enginePreparationContracts(bound)).toEqual(enginePreparationContracts(old));
    expect(engineOrderAuthoritySchema.safeParse({ ...base, storyboardRefusalRepairPolicy: STORYBOARD_REFUSAL_REPAIR_VERSION }).success).toBe(false);
    expect(engineOrderAuthoritySchema.safeParse({ ...bound, storyboardRefusalRepairPolicy: 'storyboard-compile-refusal-repair/v0' }).success).toBe(false);
    expect(() => assertEnginePolicyCurrent(bound, scoped)).not.toThrow();
    expect(() => assertEnginePolicyCurrent({ ...bound, storyboardRefusalRepairPolicy: undefined }, scoped)).toThrow('engine_runtime_policy_changed');
    expect(() => assertEnginePolicyCurrent(old, scoped)).toThrow('engine_runtime_policy_changed');
    expect(() => configuredEngineSpendPolicy({ ...scoped, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...next, qaWorkerDispatch: undefined,
      engineProfile: { ...next.engineProfile, hostedLocationsRepairPolicy: undefined, materialFunctionPolicy: undefined, storyComparisonPolicy: undefined,
        storyboardRequirementShapePolicy: undefined } }) })).toThrow('engine_refusal_repair_qa_scope_required');

    for (const [key, value] of Object.entries(scoped)) vi.stubEnv(key, value);
    runtime.query.mockResolvedValue([{ safe: true }]);
    runtime.slots.mockResolvedValue(6);
    runtime.parents.mockResolvedValue(1);
    runtime.bucket.mockResolvedValue({ data: { public: false } });
    expect(await (await GET()).json()).toMatchObject({ qaScope: true, payment: 'fake', maxOrders: 7, availableOrders: 1,
      spendPolicy: { storyboardRefusalRepairPolicy: STORYBOARD_REFUSAL_REPAIR_VERSION, storyboardRequirementShapePolicy: STORYBOARD_REQUIREMENT_SHAPE_V1 } });
  });

  it('pins storyboard-refusal-recovery/v1 to the queue-scoped QA profile: same slots and limits, a new digest and source contract, new orders only', async () => {
    setQaEnvironment();
    const parsed = JSON.parse(process.env.ENGINE_SITE_SPEND_POLICY!);
    const former = { ...parsed, qaWorkerDispatch: ENGINE_QA_QUEUE_DISPATCH, engineProfile: { ...parsed.engineProfile,
      hostedLocationsRepairPolicy: ENGINE_HOSTED_LOCATIONS_REPAIR, materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2, storyComparisonPolicy: STORY_COMPARISON_IMPACT_V1,
      storyboardRequirementShapePolicy: STORYBOARD_REQUIREMENT_SHAPE_V1, storyboardRefusalRepairPolicy: STORYBOARD_REFUSAL_REPAIR_VERSION } };
    const env = { ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake',
      ENGINE_SITE_QA_MAX_ORDERS: '7', GENERATION_SECRET: 'SYNTHETIC_GENERATION_KEY', VERCEL_DEPLOYMENT_ID: 'dpl_synthetic',
      ENGINE_SITE_SPEND_POLICY: JSON.stringify(former) };
    const before = configuredEngineSpendPolicy(env);
    const next = { ...former, engineProfile: { ...former.engineProfile, storyboardRefusalRecoveryPolicy: STORYBOARD_REFUSAL_RECOVERY_V1 } };
    const scoped = { ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(next) };
    const after = configuredEngineSpendPolicy(scoped);
    // No new slot, cap or call: the step is a compile normalization.
    expect(engineOrderSteps(after)).toEqual(engineOrderSteps(before));
    expect(enginePolicyDigest(after)).not.toBe(enginePolicyDigest(before));
    const base = authority();
    const order = (policy: typeof after) => engineOrderAuthoritySchema.parse({ ...base, ...engineProfileAuthority(policy), sourceRevision: policy.sourceRevision,
      policySha256: enginePolicyDigest(policy), budget: { ...base.budget, maximumMicroUsd: 12_000_000, maximumCalls: 121, steps: engineOrderSteps(policy) } });
    const bound = order(after), old = order(before);
    expect([bound.storyboardRefusalRecoveryPolicy, old.storyboardRefusalRecoveryPolicy]).toEqual([STORYBOARD_REFUSAL_RECOVERY_V1, undefined]);
    // It is a source contract: only the bound order's preparation contracts (and so its storyboard source) carry it; the old order's are unchanged.
    const { engineContinuity: on, ...restOn } = enginePreparationContracts(bound), { engineContinuity: off, ...restOff } = enginePreparationContracts(old);
    expect(restOn).toEqual(restOff);
    expect(on).toEqual({ ...off, refusalRecovery: STORYBOARD_REFUSAL_RECOVERY_V1 });
    expect(off).not.toHaveProperty('refusalRecovery');
    expect(() => enginePreparationContracts({ ...base, storyboardRefusalRecoveryPolicy: STORYBOARD_REFUSAL_RECOVERY_V1 })).toThrow('engine_refusal_recovery_policy');
    expect(engineOrderAuthoritySchema.safeParse({ ...base, storyboardRefusalRecoveryPolicy: STORYBOARD_REFUSAL_RECOVERY_V1 }).success).toBe(false);
    expect(engineOrderAuthoritySchema.safeParse({ ...bound, storyboardRefusalRecoveryPolicy: 'storyboard-refusal-recovery/v0' }).success).toBe(false);
    expect(() => assertEnginePolicyCurrent(bound, scoped)).not.toThrow();
    expect(() => assertEnginePolicyCurrent({ ...bound, storyboardRefusalRecoveryPolicy: undefined }, scoped)).toThrow('engine_runtime_policy_changed');
    expect(() => assertEnginePolicyCurrent(old, scoped)).toThrow('engine_runtime_policy_changed');
    expect(() => configuredEngineSpendPolicy({ ...scoped, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...next, qaWorkerDispatch: undefined,
      engineProfile: { ...next.engineProfile, hostedLocationsRepairPolicy: undefined, materialFunctionPolicy: undefined, storyComparisonPolicy: undefined,
        storyboardRequirementShapePolicy: undefined, storyboardRefusalRepairPolicy: undefined } }) })).toThrow('engine_refusal_recovery_qa_scope_required');

    for (const [key, value] of Object.entries(scoped)) vi.stubEnv(key, value);
    runtime.query.mockResolvedValue([{ safe: true }]);
    runtime.slots.mockResolvedValue(6);
    runtime.parents.mockResolvedValue(1);
    runtime.bucket.mockResolvedValue({ data: { public: false } });
    expect(await (await GET()).json()).toMatchObject({ qaScope: true, maxOrders: 7, availableOrders: 1,
      spendPolicy: { storyboardRefusalRecoveryPolicy: STORYBOARD_REFUSAL_RECOVERY_V1, storyboardRefusalRepairPolicy: STORYBOARD_REFUSAL_REPAIR_VERSION } });
  });

  it('pins storyboard-localized-finding/v1 to the queue-scoped QA profile: same slots and limits, a new digest and source contract, new orders only', async () => {
    setQaEnvironment();
    const parsed = JSON.parse(process.env.ENGINE_SITE_SPEND_POLICY!);
    const former = { ...parsed, qaWorkerDispatch: ENGINE_QA_QUEUE_DISPATCH, engineProfile: { ...parsed.engineProfile,
      hostedLocationsRepairPolicy: ENGINE_HOSTED_LOCATIONS_REPAIR, materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2, storyComparisonPolicy: STORY_COMPARISON_IMPACT_V1,
      storyboardRequirementShapePolicy: STORYBOARD_REQUIREMENT_SHAPE_V1, storyboardRefusalRepairPolicy: STORYBOARD_REFUSAL_REPAIR_VERSION,
      storyboardRefusalRecoveryPolicy: STORYBOARD_REFUSAL_RECOVERY_V1 } };
    const env = { ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake',
      ENGINE_SITE_QA_MAX_ORDERS: '7', GENERATION_SECRET: 'SYNTHETIC_GENERATION_KEY', VERCEL_DEPLOYMENT_ID: 'dpl_synthetic',
      ENGINE_SITE_SPEND_POLICY: JSON.stringify(former) };
    const before = configuredEngineSpendPolicy(env);
    const next = { ...former, engineProfile: { ...former.engineProfile, storyboardLocalizedFindingPolicy: STORYBOARD_LOCALIZED_FINDING_V1 } };
    const scoped = { ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(next) };
    const after = configuredEngineSpendPolicy(scoped);
    // No new slot, cap or call: a localized finding becomes a note, and the bound repair (an existing slot) may restate its frame's prop states.
    expect(engineOrderSteps(after)).toEqual(engineOrderSteps(before));
    expect(enginePolicyDigest(after)).not.toBe(enginePolicyDigest(before));
    const base = authority();
    const order = (policy: typeof after) => engineOrderAuthoritySchema.parse({ ...base, ...engineProfileAuthority(policy), sourceRevision: policy.sourceRevision,
      policySha256: enginePolicyDigest(policy), budget: { ...base.budget, maximumMicroUsd: 12_000_000, maximumCalls: 121, steps: engineOrderSteps(policy) } });
    const bound = order(after), old = order(before);
    expect([bound.storyboardLocalizedFindingPolicy, old.storyboardLocalizedFindingPolicy]).toEqual([STORYBOARD_LOCALIZED_FINDING_V1, undefined]);
    // A source contract: only the bound order's preparation contracts (and so its storyboard source) carry it; the old order's are unchanged.
    const { engineContinuity: on, ...restOn } = enginePreparationContracts(bound), { engineContinuity: off, ...restOff } = enginePreparationContracts(old);
    expect(restOn).toEqual(restOff);
    expect(on).toEqual({ ...off, localizedFinding: STORYBOARD_LOCALIZED_FINDING_V1 });
    expect(off).not.toHaveProperty('localizedFinding');
    expect(() => enginePreparationContracts({ ...base, storyboardLocalizedFindingPolicy: STORYBOARD_LOCALIZED_FINDING_V1 })).toThrow('engine_localized_finding_policy');
    expect(() => enginePreparationContracts({ ...bound, storyboardLocalizedFindingPolicy: 'storyboard-localized-finding/v0' as never })).toThrow('engine_localized_finding_policy');
    expect(engineOrderAuthoritySchema.safeParse({ ...base, storyboardLocalizedFindingPolicy: STORYBOARD_LOCALIZED_FINDING_V1 }).success).toBe(false);
    expect(engineOrderAuthoritySchema.safeParse({ ...bound, storyboardLocalizedFindingPolicy: 'storyboard-localized-finding/v0' }).success).toBe(false);
    expect(engineOrderAuthoritySchema.safeParse({ ...bound, storyboardBindingPolicy: undefined }).success).toBe(false);
    expect(() => assertEnginePolicyCurrent(bound, scoped)).not.toThrow();
    expect(() => assertEnginePolicyCurrent({ ...bound, storyboardLocalizedFindingPolicy: undefined }, scoped)).toThrow('engine_runtime_policy_changed');
    expect(() => assertEnginePolicyCurrent(old, scoped)).toThrow('engine_runtime_policy_changed');
    expect(() => configuredEngineSpendPolicy({ ...scoped, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...next, qaWorkerDispatch: undefined,
      engineProfile: { ...next.engineProfile, hostedLocationsRepairPolicy: undefined, materialFunctionPolicy: undefined, storyComparisonPolicy: undefined,
        storyboardRequirementShapePolicy: undefined, storyboardRefusalRepairPolicy: undefined, storyboardRefusalRecoveryPolicy: undefined } }) }))
      .toThrow('engine_localized_finding_qa_scope_required');

    for (const [key, value] of Object.entries(scoped)) vi.stubEnv(key, value);
    runtime.query.mockResolvedValue([{ safe: true }]);
    runtime.slots.mockResolvedValue(6);
    runtime.parents.mockResolvedValue(1);
    runtime.bucket.mockResolvedValue({ data: { public: false } });
    expect(await (await GET()).json()).toMatchObject({ qaScope: true, maxOrders: 7, availableOrders: 1,
      spendPolicy: { storyboardLocalizedFindingPolicy: STORYBOARD_LOCALIZED_FINDING_V1, storyboardRefusalRecoveryPolicy: STORYBOARD_REFUSAL_RECOVERY_V1 } });
  });

  it('pins book-record-continue/v1 to the queue-scoped QA profile: same slots and limits, a new digest, new orders only', async () => {
    setQaEnvironment();
    const parsed = JSON.parse(process.env.ENGINE_SITE_SPEND_POLICY!);
    // The continuation policy lives on the page delivery ladder (review P2-2), so the former profile already carries the ladder.
    const former = { ...parsed, maximumCalls: 157, qaWorkerDispatch: ENGINE_QA_QUEUE_DISPATCH, engineProfile: { ...parsed.engineProfile,
      savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY, pageDeliveryPolicy: PAGE_DELIVERY_LADDER } };
    const env = { ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake',
      ENGINE_SITE_QA_MAX_ORDERS: '7', GENERATION_SECRET: 'SYNTHETIC_GENERATION_KEY', VERCEL_DEPLOYMENT_ID: 'dpl_synthetic',
      ENGINE_SITE_SPEND_POLICY: JSON.stringify(former) };
    const before = configuredEngineSpendPolicy(env);
    const next = { ...former, engineProfile: { ...former.engineProfile, bookContinuationPolicy: BOOK_RECORD_CONTINUE_V1 } };
    const scoped = { ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(next) };
    const after = configuredEngineSpendPolicy(scoped);
    // No new slot, cap or call: a blocker is recorded and the book continues with what it already bought.
    expect(engineOrderSteps(after)).toEqual(engineOrderSteps(before));
    expect(enginePolicyDigest(after)).not.toBe(enginePolicyDigest(before));
    const base = authority();
    const order = (policy: typeof after) => engineOrderAuthoritySchema.parse({ ...base, ...engineProfileAuthority(policy), sourceRevision: policy.sourceRevision,
      policySha256: enginePolicyDigest(policy), budget: { ...base.budget, maximumMicroUsd: 12_000_000, maximumCalls: 157, steps: engineOrderSteps(policy) } });
    const bound = order(after), old = order(before);
    expect([bound.bookContinuationPolicy, old.bookContinuationPolicy]).toEqual([BOOK_RECORD_CONTINUE_V1, undefined]);
    expect(engineOrderAuthoritySchema.safeParse({ ...bound, bookContinuationPolicy: 'book-record-continue/v0' }).success).toBe(false);
    expect(engineOrderAuthoritySchema.safeParse({ ...bound, currentEngine: undefined }).success).toBe(false);
    expect(() => assertEnginePolicyCurrent(bound, scoped)).not.toThrow();
    expect(() => assertEnginePolicyCurrent({ ...bound, bookContinuationPolicy: undefined }, scoped)).toThrow('engine_runtime_policy_changed');
    expect(() => assertEnginePolicyCurrent(old, scoped)).toThrow('engine_runtime_policy_changed');
    expect(() => configuredEngineSpendPolicy({ ...scoped, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...parsed, qaWorkerDispatch: undefined,
      engineProfile: { ...parsed.engineProfile, bookContinuationPolicy: BOOK_RECORD_CONTINUE_V1 } }) }))
      .toThrow('engine_book_continuation_qa_scope_required');
    expect(() => configuredEngineSpendPolicy({ ...scoped, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...next,
      engineProfile: { ...next.engineProfile, pageDeliveryPolicy: undefined } }) })).toThrow('engine_book_continuation_delivery_ladder_required');
    expect(engineOrderAuthoritySchema.safeParse({ ...bound, pageDeliveryPolicy: undefined }).success).toBe(false);
    for (const [key, value] of Object.entries(scoped)) vi.stubEnv(key, value);
    runtime.query.mockResolvedValue([{ safe: true }]);
    runtime.slots.mockResolvedValue(6);
    runtime.parents.mockResolvedValue(1);
    runtime.bucket.mockResolvedValue({ data: { public: false } });
    expect(await (await GET()).json()).toMatchObject({ qaScope: true, spendPolicy: { bookContinuationPolicy: BOOK_RECORD_CONTINUE_V1 } });
  });

  it('pins single-instance-review/v1 to the queue-scoped QA profile: same slots and limits, a new digest, new orders only, exposed in readiness', async () => {
    setQaEnvironment();
    const parsed = JSON.parse(process.env.ENGINE_SITE_SPEND_POLICY!);
    const former = { ...parsed, maximumCalls: 157, qaWorkerDispatch: ENGINE_QA_QUEUE_DISPATCH, engineProfile: { ...parsed.engineProfile,
      savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY, pageDeliveryPolicy: PAGE_DELIVERY_LADDER } };
    const env = { ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake',
      ENGINE_SITE_QA_MAX_ORDERS: '7', GENERATION_SECRET: 'SYNTHETIC_GENERATION_KEY', VERCEL_DEPLOYMENT_ID: 'dpl_synthetic',
      ENGINE_SITE_SPEND_POLICY: JSON.stringify(former) };
    const before = configuredEngineSpendPolicy(env);
    const next = { ...former, engineProfile: { ...former.engineProfile, singleInstanceReviewPolicy: SINGLE_INSTANCE_REVIEW } };
    const scoped = { ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(next) };
    const after = configuredEngineSpendPolicy(scoped);
    // No new slot, cap or call: the duplicate is corrected inside the page's existing edit and ladder redraw.
    expect(engineOrderSteps(after)).toEqual(engineOrderSteps(before));
    expect(enginePolicyDigest(after)).not.toBe(enginePolicyDigest(before));
    const base = authority();
    const order = (policy: typeof after) => engineOrderAuthoritySchema.parse({ ...base, ...engineProfileAuthority(policy), sourceRevision: policy.sourceRevision,
      policySha256: enginePolicyDigest(policy), budget: { ...base.budget, maximumMicroUsd: 12_000_000, maximumCalls: 157, steps: engineOrderSteps(policy) } });
    const bound = order(after), old = order(before);
    expect([bound.singleInstanceReviewPolicy, old.singleInstanceReviewPolicy]).toEqual([SINGLE_INSTANCE_REVIEW, undefined]);
    expect(() => assertEnginePolicyCurrent(bound, scoped)).not.toThrow();
    expect(() => assertEnginePolicyCurrent(old, scoped)).toThrow('engine_runtime_policy_changed');
    for (const [key, value] of Object.entries(scoped)) vi.stubEnv(key, value);
    runtime.query.mockResolvedValue([{ safe: true }]);
    runtime.slots.mockResolvedValue(6);
    runtime.parents.mockResolvedValue(1);
    runtime.bucket.mockResolvedValue({ data: { public: false } });
    expect(await (await GET()).json()).toMatchObject({ qaScope: true, spendPolicy: { singleInstanceReviewPolicy: SINGLE_INSTANCE_REVIEW } });
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    expect((await (await GET()).json()).spendPolicy).not.toHaveProperty('singleInstanceReviewPolicy');
  });

  it('pins saved illustration recovery to protected Preview and adds no new budget slots', async () => {
    setQaEnvironment();
    const parsed = JSON.parse(process.env.ENGINE_SITE_SPEND_POLICY!);
    const prior = { ...parsed, qaWorkerDispatch: ENGINE_QA_QUEUE_DISPATCH };
    const next = { ...prior, engineProfile: { ...prior.engineProfile, savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY } };
    const scoped = { ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake',
      GENERATION_SECRET: 'SYNTHETIC_GENERATION_KEY', VERCEL_DEPLOYMENT_ID: 'dpl_synthetic',
      ENGINE_SITE_QA_MAX_ORDERS: '9', ENGINE_SITE_SPEND_POLICY: JSON.stringify(next) };
    const after = configuredEngineSpendPolicy(scoped);
    const before = configuredEngineSpendPolicy({ ...scoped, ENGINE_SITE_SPEND_POLICY: JSON.stringify(prior) });
    const slots = engineOrderSteps(after);
    expect(slots).toEqual(engineOrderSteps(before));
    expect(enginePolicyDigest(after)).not.toBe(enginePolicyDigest(before));
    expect(engineProfileAuthority(before)).not.toHaveProperty('savedPageRecoveryPolicy');
    const base = authority(), bound = engineOrderAuthoritySchema.parse({ ...base, ...engineProfileAuthority(after),
      sourceRevision: after.sourceRevision, policySha256: enginePolicyDigest(after),
      budget: { ...base.budget, maximumMicroUsd: 12_000_000, maximumCalls: 121, steps: slots } });
    expect(bound.savedPageRecoveryPolicy).toBe(SAVED_PAGE_RECOVERY);
    expect(() => assertEnginePolicyCurrent(bound, scoped)).not.toThrow();
    expect(() => assertEnginePolicyCurrent({ ...bound, savedPageRecoveryPolicy: undefined }, scoped)).toThrow('engine_runtime_policy_changed');
    expect(engineOrderAuthoritySchema.safeParse({ ...base, savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY }).success).toBe(false);
    expect(() => configuredEngineSpendPolicy({ ...scoped, VERCEL_ENV: 'production' })).toThrow('engine_qa_order_scope_required');
    expect(() => configuredEngineSpendPolicy({ ...scoped, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...next, qaWorkerDispatch: undefined }) }))
      .toThrow('engine_saved_page_recovery_scope_required');
    for (const [key, value] of Object.entries(scoped)) vi.stubEnv(key, value);
    runtime.query.mockResolvedValue([{ safe: true }]);
    runtime.slots.mockResolvedValue(8);
    runtime.parents.mockResolvedValue(1);
    runtime.bucket.mockResolvedValue({ data: { public: false } });
    expect(await (await GET()).json()).toMatchObject({ qaScope: true, availableOrders: 1,
      spendPolicy: { savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, maximumUsd: 12, maximumCalls: 121 } });
  });

  it('binds the story repair slots to a future QA order inside the current cap', async () => {
    setQaEnvironment();
    const parsed = JSON.parse(process.env.ENGINE_SITE_SPEND_POLICY!);
    const prior = { ...parsed, qaWorkerDispatch: ENGINE_QA_QUEUE_DISPATCH, engineProfile: { ...parsed.engineProfile,
      hostedLocationsRepairPolicy: ENGINE_HOSTED_LOCATIONS_REPAIR, materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2,
      storyComparisonPolicy: STORY_COMPARISON_IMPACT_V1, storyboardRequirementShapePolicy: STORYBOARD_REQUIREMENT_SHAPE_V1,
      storyboardRefusalRepairPolicy: STORYBOARD_REFUSAL_REPAIR_VERSION } };
    const next = { ...prior, engineProfile: { ...prior.engineProfile, storyContentRepairPolicy: STORY_CONTENT_REPAIR_POLICY } };
    const env = { ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake',
      GENERATION_SECRET: 'SYNTHETIC_GENERATION_KEY', VERCEL_DEPLOYMENT_ID: 'dpl_synthetic',
      ENGINE_SITE_QA_MAX_ORDERS: '8', ENGINE_SITE_SPEND_POLICY: JSON.stringify(next) };
    const before = configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(prior) });
    const after = configuredEngineSpendPolicy(env);
    const slots = engineOrderSteps(after);
    expect(engineOrderSteps(before)).toHaveLength(111);
    expect(slots).toHaveLength(116);
    expect(slots.filter(step => !ENGINE_STORY_REPAIR_SLOTS.some(repair => repair.id === step.id))).toEqual(engineOrderSteps(before));
    expect(slots.filter(step => ENGINE_STORY_REPAIR_SLOTS.some(repair => repair.id === step.id))).toEqual(ENGINE_STORY_REPAIR_SLOTS);
    expect(new Set(slots.map(slot => slot.id)).size).toBe(slots.length);
    const base = authority();
    const order = { ...base, ...engineProfileAuthority(after), sourceRevision: after.sourceRevision,
      policySha256: enginePolicyDigest(after), budget: { ...base.budget, maximumMicroUsd: 12_000_000, maximumCalls: 121, steps: slots } };
    expect(() => assertEnginePolicyCurrent(engineOrderAuthoritySchema.parse(order), env)).not.toThrow();
    expect(() => assertEnginePolicyCurrent(order, { ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(prior) })).toThrow('engine_runtime_policy_changed');
    expect(engineOrderAuthoritySchema.safeParse({ ...order, storyComparisonPolicy: undefined }).success).toBe(false);
    expect(engineOrderAuthoritySchema.safeParse({ ...order, budget: { ...order.budget, steps: engineOrderSteps(before) } }).success).toBe(false);
    expect(() => configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...next, maximumCalls: 115 }) }))
      .toThrow('engine_story_content_repair_scope_required');
    expect(() => configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...next,
      engineProfile: { ...next.engineProfile, storyComparisonPolicy: undefined } }) })).toThrow('engine_story_content_repair_scope_required');
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    runtime.query.mockResolvedValue([{ safe: true }]);
    runtime.slots.mockResolvedValue(7);
    runtime.parents.mockResolvedValue(1);
    runtime.bucket.mockResolvedValue({ data: { public: false } });
    expect(await (await GET()).json()).toMatchObject({ qaScope: true, maxOrders: 8, availableOrders: 1,
      spendPolicy: { storyContentRepairPolicy: STORY_CONTENT_REPAIR_POLICY, maximumUsd: 12, maximumCalls: 121 } });

    const withRetry = { ...next, engineProfile: { ...next.engineProfile, storyComparisonOutputRetryPolicy: STORY_COMPARISON_OUTPUT_RETRY_POLICY } };
    const retryEnv = { ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(withRetry) };
    const retryPolicy = configuredEngineSpendPolicy(retryEnv);
    const retrySlots = engineOrderSteps(retryPolicy);
    expect(retrySlots).toHaveLength(117);
    expect(retrySlots.filter(slot => slot.id === STORY_COMPARISON_RETRY_SLOT.id)).toEqual([STORY_COMPARISON_RETRY_SLOT]);
    expect(retrySlots.filter(slot => slot.id !== STORY_COMPARISON_RETRY_SLOT.id)).toEqual(slots);
    const retryOrder = { ...order, ...engineProfileAuthority(retryPolicy), policySha256: enginePolicyDigest(retryPolicy),
      budget: { ...order.budget, steps: retrySlots } };
    expect(() => assertEnginePolicyCurrent(engineOrderAuthoritySchema.parse(retryOrder), retryEnv)).not.toThrow();
    expect(() => assertEnginePolicyCurrent(order, retryEnv)).toThrow('engine_runtime_policy_changed');
    expect(engineOrderAuthoritySchema.safeParse({ ...retryOrder, budget: order.budget }).success).toBe(false);
    expect(engineOrderAuthoritySchema.safeParse({ ...retryOrder, storyComparisonOutputRetryPolicy: undefined }).success).toBe(false);
    expect(() => configuredEngineSpendPolicy({ ...retryEnv, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...withRetry, maximumCalls: 116 }) }))
      .toThrow('engine_story_comparison_retry_scope_required');
    vi.stubEnv('ENGINE_SITE_SPEND_POLICY', retryEnv.ENGINE_SITE_SPEND_POLICY);
    expect(await (await GET()).json()).toMatchObject({ qaScope: true, maxOrders: 8, availableOrders: 1,
      spendPolicy: { storyComparisonOutputRetryPolicy: STORY_COMPARISON_OUTPUT_RETRY_POLICY, maximumUsd: 12, maximumCalls: 121 } });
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
