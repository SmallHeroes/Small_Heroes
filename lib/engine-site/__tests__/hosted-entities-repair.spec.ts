import type { PrismaClient } from '@prisma/client';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalHash } from '@/lib/canonical-json';
import { QUALITY_CATEGORIES } from '@/lib/local-preview-quality';
import { assessAuditionReview, attemptStatus, type AuditionAttempt, type SavedSheet } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { createEngineNativeRecipe, selectSupportedNativePages } from '../native-recipe';
import type { EngineCheckpoint, EngineProviderResult, EngineRuntime, PreparedEngineCall } from '../durable-worker';
import { ENGINE_CURRENT_CUSTOMER_V9, ENGINE_HOSTED_RESPONSES_WAIT_POLICY } from '../current-engine-policy';
import { configuredEngineSpendPolicy, ENGINE_QA_QUEUE_DISPATCH, engineOrderSteps, engineSpendPolicySchema } from '../platform-policy';
import { engineOrderAuthoritySchema } from '../contract';
import { engineCustomerAuthority } from '../personal-jobs';
import { engineDeterministicFailure } from '../failure-policy';
import { ENGINE_SITE_LAUNCH_OFFER } from '../offer-definition';
import { assetBytesSha256 } from '../private-assets';
import { ENGINE_HOSTED_LOCATIONS_REPAIR } from '../hosted-locations-policy';
import { ENGINE_HOSTED_SHEET_REPAIR, HOSTED_ENTITIES_EDIT, HOSTED_ENTITIES_HELD, HOSTED_ENTITIES_REPAIR_PARENT,
  HOSTED_ENTITIES_REVIEW, HOSTED_ENTITIES_REPAIR_STEPS } from '../hosted-entities-policy';
import { hostedEntitiesCorrection } from '../hosted-entities-repair';
import { hostedSheetHoldReason } from '../hosted-sheet-repair';
import { AUDITION_PAGE_CORRECTION_BUDGET_EXHAUSTED, PAGE_DELIVERY_LADDER, PAGE_REDRAW_RECOVERY, SAVED_PAGE_RECOVERY } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { ReviewedAuditionError } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { EngineSiteError } from '../contract';
import { NARRATION_RETRY_POLICY } from '../narration-retry-policy';
import { FRAME_CONTINUITY_DRAW, FRAME_ROUTE_DRAW, type FrameContinuityDrawPolicy } from '@/lib/personal-wizard/frame-continuity-draw-policy';
import { REVIEW_CALIBRATION } from '@/lib/personal-wizard/review-calibration-policy';
import { PAGE_EVIDENCE_RECOVERY } from '@/lib/personal-wizard/page-evidence-recovery-policy';
import { REVIEW_ERROR_RECOVERY } from '@/lib/personal-wizard/review-error-recovery-policy';
import { SINGLE_INSTANCE_REVIEW } from '@/lib/personal-wizard/single-instance-policy';
import { syntheticEngineActivationEnv, syntheticEngineOrderInput, syntheticEngineQaEnv } from './synthetic-order';
import { hash } from './fixtures';

const stages = vi.hoisted(() => ({
  meter: vi.fn(), pages: vi.fn(),
  plan: {
    actorAppearance: { child: { clothing: ['synthetic coat'] } },
    recurringProps: [{ id: 'bell', design: 'A round brass bell. Later it hangs from the goat\'s collar.' }],
    locations: [{ id: 'yard', design: 'A bridge next to a recessed path.' }],
    continuity: {
      entities: [
        { id: 'bell', kind: 'prop', invariants: [{ attribute: 'material', value: 'brass' }] },
        { id: 'goats', kind: 'supporting_character', invariants: [{ attribute: 'count', value: 'three' }] },
        { id: 'bridge', kind: 'landmark', invariants: [{ attribute: 'material', value: 'wood' }] },
      ],
      pages: [],
    },
  },
}));
// The story/child is already admitted at this stage. Keep actual sheet design, prompt, provider-plan,
// raw review and attempt selection code in the fixture. Observe the handoff to the real frame producer.
vi.mock('@/lib/personal-wizard/storyboard', async load => ({
  ...await load<typeof import('@/lib/personal-wizard/storyboard')>(),
  prepareCurrentPersonalStoryboard: () => ({ companionDescription: 'synthetic' }),
  compilePersonalStoryboard: () => ({ plan: stages.plan, sequence: { mutableAttributes: [], pages: [] },
    sourceDigest: 'a'.repeat(64), storyboardDigest: 'b'.repeat(64) }),
  storyboardReviewDisposition: () => ({ disposition: 'review_supported' }),
}));
vi.mock('@/lib/personal-wizard/existing-child-appearance', async load => ({
  ...await load<typeof import('@/lib/personal-wizard/existing-child-appearance')>(),
  admitExistingChildAppearance: () => ({ originalSourceDigest: 'a'.repeat(64), originalStoryboardDigest: 'b'.repeat(64),
    child: { clothing: ['synthetic coat'] } }),
}));
vi.mock('../storyboard-binding', async load => ({
  ...await load<typeof import('../storyboard-binding')>(),
  admitEngineBindingParent: (_r: unknown, _snapshot: unknown, _source: unknown, origin: { draft: unknown }) =>
    ({ draftSha256: canonicalHash(origin.draft) }),
  engineBindingOrigin: () => ({ synthetic: true }),
  assertEngineBoundWorld: () => {},
  assertEngineRestoredBinding: (_r: unknown, _snapshot: unknown, prepared: { draft: unknown; initialDraft: unknown; bindingParent: unknown }) => {
    if (canonicalHash(prepared.bindingParent) !== canonicalHash({ synthetic: true }) || canonicalHash(prepared.draft) !== canonicalHash(prepared.initialDraft))
      throw Error('engine_binding_cached_origin_changed');
  },
}));
vi.mock('@/lib/personal-wizard/location-spatial-direction', async load => ({
  ...await load<typeof import('@/lib/personal-wizard/location-spatial-direction')>(),
  locationSpatialDirection: () => ({ routes: [], placements: [{ entityId: 'bridge', targetId: 'yard', relation: 'at' }] }),
}));
vi.mock('@/lib/personal-wizard/native-page-proof-frames', () => ({ runNativeBookFrames: stages.pages }));
vi.mock('../order-meter', async load => ({
  ...await load<typeof import('../order-meter')>(), inspectEngineOrderMeter: stages.meter,
}));

type ReviewCase = 'pass' | 'detail' | 'material' | 'uncertain' | 'unbound' | 'safety' | 'wrong_candidate' | 'unparseable';
const denied = () => { throw Error('provider_or_database_forbidden'); };
const handoffBoundary = Error('synthetic_pages_boundary');
const invocationBoundary = Error('synthetic_invocation_boundary');
const NOTE = 'In the bell tile the bell already hangs from a goat collar, a later state.';
const opts = { imageQuality: 'low' as const, optionsSha256: hash('c'), offerSha256: canonicalHash(ENGINE_SITE_LAUNCH_OFFER) };
const activate = syntheticEngineActivationEnv();
const basePolicy = engineSpendPolicySchema.parse({
  ...JSON.parse(activate.ENGINE_SITE_SPEND_POLICY), maximumMicroUsd: 12_000_000, maximumCalls: 121, qaWorkerDispatch: ENGINE_QA_QUEUE_DISPATCH,
  engineProfile: { version: ENGINE_CURRENT_CUSTOMER_V9, hostedResponsesWaitPolicy: ENGINE_HOSTED_RESPONSES_WAIT_POLICY,
    hostedLocationsRepairPolicy: ENGINE_HOSTED_LOCATIONS_REPAIR,
    imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' } },
});
const newPolicy = engineSpendPolicySchema.parse({ ...basePolicy, engineProfile: {
  ...basePolicy.engineProfile, hostedSheetRepairPolicy: ENGINE_HOSTED_SHEET_REPAIR,
} });

async function fixture(first: ReviewCase, second: ReviewCase = 'pass',
  options: { legacy?: boolean; unchanged?: boolean; interruptBeforeRepairReview?: boolean; policy?: typeof newPolicy; refuse?: string[];
    loads?: Record<string, unknown> } = {}) {
  const authority = engineCustomerAuthority('synthetic_order', opts, hash('d'), options.policy ?? (options.legacy ? basePolicy : newPolicy));
  const [entities, locations, correction, child, companion] = await Promise.all(['green', 'red', 'yellow', 'blue', 'purple'].map(background =>
    sharp({ create: { width: 1024, height: 1024, channels: 3, background } }).png().toBuffer()));
  const image = (bytes: Buffer, step: string) => ({ imageName: step + '.png', imageSha: assetBytesSha256(bytes) });
  const prepared = { child: image(child, 'reference_child'), childB64: child.toString('base64'),
    companion: image(companion, 'reference_companion'), companionB64: companion.toString('base64'),
    source: { manuscript: { pages: [{ text: 'synthetic page' }] } }, sourceDigest: hash(), storyboardDigest: hash('b'),
    draft: {}, initialDraft: {}, bindingParent: { synthetic: true } };
  const snapshot = { ownerId: 'synthetic_parent', ...syntheticEngineOrderInput('dad_v2'), options: {} as never };
  const checkpoint: EngineCheckpoint = { authority, version: 'engine-site-job/v1', ownerId: snapshot.ownerId,
    snapshotSha256: hash('d'), draftId: snapshot.request.draftId, phase: 'native', calls: {}, outputs: {}, waiting: null };
  const receipts = new Map<string, EngineProviderResult>(), records = new Map<string, unknown>();
  const fresh: PreparedEngineCall[] = [];
  let interrupt = options.interruptBeforeRepairReview === true;
  stages.meter.mockResolvedValue({ blocked: false, logicalCalls: 16, accountedMicroUsd: 2_000_000 });
  stages.pages.mockRejectedValue(handoffBoundary);
  const runtime: EngineRuntime = {
    checkpoint, check() {}, signal: new AbortController().signal,
    load: async name => name === 'prepared_source' ? prepared : options.loads?.[name] ?? null, result: denied, advance: async () => denied(),
    save: async (name, value) => {
      if (records.has(name)) expect(records.get(name)).toEqual(value);
      else records.set(name, structuredClone(value));
    },
    async call(plan) {
      plan.revalidate?.();
      const { step, wireSha256 } = plan.call;
      const prior = receipts.get(step);
      if (prior) { expect(checkpoint.calls[step].wireSha256).toBe(wireSha256); return prior; }
      if (interrupt && step === HOSTED_ENTITIES_REVIEW) { interrupt = false; throw invocationBoundary; }
      // The meter's reservation refusal precedes dispatch.
      if (options.refuse?.includes(step)) throw new EngineSiteError('engine_budget_exhausted');
      fresh.push(plan);
      let output: unknown;
      if (step.endsWith('_qa')) {
        const wire = plan.wire as { body: { input: Array<{ content: Array<{ text: string }> }> } };
        const { contextSha, candidateSha } = JSON.parse(wire.body.input[0].content[0].text);
        const verdict = step === 'sheet_entities_0_qa' ? first : step === HOSTED_ENTITIES_REVIEW ? second : 'pass';
        output = verdict === 'unparseable' ? { candidateSha, contextSha, checks: [] } : {
          candidateSha: verdict === 'wrong_candidate' ? hash('e') : candidateSha, contextSha,
          checks: QUALITY_CATEGORIES.map(category => {
            const applies = verdict !== 'pass' && verdict !== 'wrong_candidate' && category === (verdict === 'safety' ? 'safety' : 'scene');
            return { category, observation: 'synthetic observation', correction: applies ? 'UNTRUSTED_DIRECTION_SENTINEL' : '',
              verdict: applies ? verdict === 'uncertain' ? 'uncertain' : 'defect' : 'pass',
              issues: applies ? [{ impact: verdict === 'detail' ? 'detail' : verdict === 'safety' ? 'safety' : 'story',
                requirement: verdict === 'unbound' ? 'design:other_bell' : verdict === 'safety' ? 'safety' : 'sheet_scope',
                note: NOTE }] : [] };
          }),
        };
      } else {
        const bytes = step === 'sheet_entities_0' || (step === HOSTED_ENTITIES_EDIT && options.unchanged) ? entities :
          step === 'sheet_locations_0' ? locations : correction;
        output = { b64: bytes.toString('base64'), ...image(bytes, step) };
      }
      const result = { output, raw: output, estimatedMicroUsd: 100, usable: true };
      receipts.set(step, result);
      checkpoint.calls[step] = { wireSha256, requestAssetId: '00000000-0000-4000-8000-000000000000', deadlineAt: 1,
        polls: 0, settled: true };
      return result;
    },
  };
  const recipe = createEngineNativeRecipe({ snapshot, db: {} as PrismaClient, storage: { put: denied, read: denied, sign: denied },
    ports: { fetch: denied, openAIKey: denied, anthropicKey: denied, image: denied } });
  return { run: () => recipe(runtime), checkpoint, fresh, records, entities, correction, child, companion, image };
}
const initialEntities = ['sheet_entities_0', 'sheet_entities_0_qa'];
const locationsSteps = ['sheet_locations_0', 'sheet_locations_0_qa'];
const steps = (plans: PreparedEngineCall[]) => plans.map(plan => plan.call.step);
const lastSheets = () => stages.pages.mock.calls.slice(-1)[0]?.[0].reuseSheets as Record<'entities' | 'locations', SavedSheet>;

afterEach(() => { vi.clearAllMocks(); });

describe('hosted entities sheet correction in the actual native recipe', () => {
  it.each(['pass', 'detail'] as const)('uses the first sheet after %s without an edit and continues to locations and pages', async result => {
    const f = await fixture(result);
    await expect(f.run()).rejects.toBe(handoffBoundary);
    expect(steps(f.fresh)).toEqual([...initialEntities, ...locationsSteps]);
    expect(lastSheets().entities.chosen.attempt).toBe(0);
    expect(f.records.has(HOSTED_ENTITIES_REPAIR_PARENT)).toBe(false);
    expect(stages.meter).not.toHaveBeenCalled();
  });

  it.each(['material', 'uncertain'] as const)(
    'a %s bound finding gets one focused edit of the exact saved sheet and a fresh review; success releases locations and pages', async kind => {
      const f = await fixture(kind);
      await expect(f.run()).rejects.toBe(handoffBoundary);
      expect(steps(f.fresh)).toEqual([...initialEntities, HOSTED_ENTITIES_EDIT, HOSTED_ENTITIES_REVIEW, ...locationsSteps]);
      const edit = f.fresh[2].wire as { mode: string; references: string[]; referenceRoles?: string[]; body: { prompt: string; quality: string; size: string } };
      expect(edit.mode).toBe('images.edit');
      expect(edit.references).toEqual([f.entities, f.child, f.companion].map(assetBytesSha256));
      expect(edit.body).toMatchObject({ quality: 'low', size: '1024x1024' });
      expect(edit.body.prompt).toContain('FOCUSED SHEET EDIT');
      expect(edit.body.prompt).toContain('- sheet_scope: draw every tile in its INITIAL story form only.');
      expect(edit.body.prompt).toContain(NOTE);
      expect(edit.body.prompt).toContain('Canonical PROP AND SUPPORTING CAST design sheet');
      expect(edit.body.prompt).not.toContain('UNTRUSTED_DIRECTION_SENTINEL');
      const entities = lastSheets().entities;
      expect(entities.attempts.map(a => a.status)).toEqual(['held', 'qa_supported']);
      expect(entities.chosen.candidate.imageSha).toBe(assetBytesSha256(f.correction));
      expect(entities.chosen.review).toMatchObject({ candidateSha: assetBytesSha256(f.correction), contextSha: entities.contextSha });
      expect(f.records.get(HOSTED_ENTITIES_REPAIR_PARENT)).toMatchObject({ version: ENGINE_HOSTED_SHEET_REPAIR,
        rejectedSha: assetBytesSha256(f.entities), childSha: assetBytesSha256(f.child), companionSha: assetBytesSha256(f.companion),
        requirements: ['sheet_scope'], contextSha: entities.contextSha });
      // The locations sheet is drawn from the approved (edited) entities sheet, never the rejected first attempt.
      expect(lastSheets().locations.chosen.attempt).toBe(0);
      expect(stages.meter).toHaveBeenCalledOnce();
    });

  it.each([['unbound', 'invalid_review'], ['wrong_candidate', 'invalid_review'], ['safety', 'safety'], ['unparseable', 'invalid_review']] as const)(
    'holds for %s without dispatching an edit', async (review, reason) => {
      const f = await fixture(review);
      await expect(f.run()).rejects.toThrow(HOSTED_ENTITIES_HELD);
      expect(steps(f.fresh)).toEqual(initialEntities);
      expect(stages.pages).not.toHaveBeenCalled();
      expect(f.checkpoint.entitiesSheetHold).toMatchObject({ attempt: 0, reason });
    });

  it.each([{ logicalCalls: 120, accountedMicroUsd: 2_000_000 }, { logicalCalls: 16, accountedMicroUsd: 10_600_001 }])(
    'requires enough capacity for both the edit and its review before editing (%o)', async meter => {
      const f = await fixture('material');
      stages.meter.mockResolvedValue({ ...meter, blocked: false });
      await expect(f.run()).rejects.toThrow(HOSTED_ENTITIES_HELD);
      expect(steps(f.fresh)).toEqual(initialEntities);
      expect(f.checkpoint.entitiesSheetHold?.reason).toBe('budget');
    });

  it('stops on an unresolved earlier call instead of buying the edit', async () => {
    const f = await fixture('material');
    stages.meter.mockResolvedValue({ blocked: true, logicalCalls: 16, accountedMicroUsd: 2_000_000 });
    await expect(f.run()).rejects.toThrow('engine_previous_call_unresolved_or_failed');
    expect(steps(f.fresh)).toEqual(initialEntities);
  });

  it('holds with the new finding after the single corrected attempt, before locations or pages', async () => {
    const f = await fixture('material', 'material');
    await expect(f.run()).rejects.toThrow(HOSTED_ENTITIES_HELD);
    expect(f.checkpoint.entitiesSheetHold).toEqual({ attempt: 1, reason: 'material', findings: [{ requirement: 'sheet_scope', note: NOTE }] });
    expect(steps(f.fresh)).toEqual([...initialEntities, HOSTED_ENTITIES_EDIT, HOSTED_ENTITIES_REVIEW]);
    expect(stages.pages).not.toHaveBeenCalled();
  });

  it('does not buy a review of identical pixels', async () => {
    const f = await fixture('material', 'pass', { unchanged: true });
    await expect(f.run()).rejects.toThrow(HOSTED_ENTITIES_HELD);
    expect(f.checkpoint.entitiesSheetHold).toMatchObject({ attempt: 1, reason: 'unchanged_image' });
    expect(steps(f.fresh)).toEqual([...initialEntities, HOSTED_ENTITIES_EDIT]);
  });

  it('an invalid review of the edited sheet holds with attempt 1', async () => {
    const f = await fixture('material', 'unparseable');
    await expect(f.run()).rejects.toThrow(HOSTED_ENTITIES_HELD);
    expect(f.checkpoint.entitiesSheetHold).toMatchObject({ attempt: 1, reason: 'invalid_review' });
  });

  it('continues from the recorded edit after a crash without a fresh edit or a second reservation check', async () => {
    const f = await fixture('material', 'pass', { interruptBeforeRepairReview: true });
    await expect(f.run()).rejects.toBe(invocationBoundary);
    await expect(f.run()).rejects.toBe(handoffBoundary);
    expect(steps(f.fresh)).toEqual([...initialEntities, HOSTED_ENTITIES_EDIT, HOSTED_ENTITIES_REVIEW, ...locationsSteps]);
    expect(stages.meter).toHaveBeenCalledOnce();
  });

  it('keeps the pre-opt-in behavior on an older authority', async () => {
    const f = await fixture('material', 'pass', { legacy: true });
    await expect(f.run()).rejects.toThrow('engine_reference_sheet_held');
    expect(steps(f.fresh)).toEqual(initialEntities);
    expect(f.checkpoint.entitiesSheetHold).toBeUndefined();
  });

  it('the remaining hold is a recorded final quality stop, like the locations hold', () => {
    expect(engineDeterministicFailure(Object.assign(Error(HOSTED_ENTITIES_HELD), { code: HOSTED_ENTITIES_HELD }))).toBe(true);
  });

  it('adds exactly the two declared slots and requires the QA queue scope', () => {
    expect(engineOrderSteps(newPolicy)).toHaveLength(engineOrderSteps(basePolicy).length + 2);
    expect(engineOrderSteps(newPolicy).filter(s => !engineOrderSteps(basePolicy).some(p => p.id === s.id))).toEqual(HOSTED_ENTITIES_REPAIR_STEPS);
    expect(engineOrderSteps(newPolicy).length).toBeLessThanOrEqual(newPolicy.maximumCalls);
    const a = engineCustomerAuthority('synthetic_order', opts, hash('d'), newPolicy);
    expect(a.hostedSheetRepairPolicy).toBe(ENGINE_HOSTED_SHEET_REPAIR);
    expect(engineOrderAuthoritySchema.safeParse({ ...a,
      budget: { ...a.budget, steps: a.budget.steps.filter(step => step.id !== HOSTED_ENTITIES_REVIEW) } }).success).toBe(false);
    const env = { ...activate, ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake', GENERATION_SECRET: 'synthetic-only',
      VERCEL_DEPLOYMENT_ID: 'dpl_synthetic', ENGINE_SITE_SPEND_POLICY: JSON.stringify(newPolicy) };
    expect(configuredEngineSpendPolicy(env)).toEqual(newPolicy);
    expect(() => configuredEngineSpendPolicy({ ...env,
      ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...newPolicy, qaWorkerDispatch: undefined }) })).toThrow();
  });
});

describe('page redraw opt-in reaches the native page runner', () => {
  it('carries page-redraw-recovery/v1 only with saved-page recovery, under the QA queue scope', async () => {
    const withRecovery = engineSpendPolicySchema.parse({ ...newPolicy, engineProfile: { ...newPolicy.engineProfile,
      savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY } });
    const a = engineCustomerAuthority('synthetic_order', opts, hash('d'), withRecovery);
    expect(a).toMatchObject({ savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY });
    expect(engineOrderSteps(withRecovery)).toEqual(engineOrderSteps(newPolicy));
    expect(engineOrderAuthoritySchema.safeParse({ ...a, savedPageRecoveryPolicy: undefined }).success).toBe(false);
    const env = { ...activate, ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake', GENERATION_SECRET: 'synthetic-only',
      VERCEL_DEPLOYMENT_ID: 'dpl_synthetic' };
    expect(configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(withRecovery) })).toEqual(withRecovery);
    expect(() => configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...withRecovery,
      engineProfile: { ...withRecovery.engineProfile, savedPageRecoveryPolicy: undefined } }) })).toThrow('engine_page_redraw_scope_required');
    // The actual recipe hands the opt-in to the page runner with saved-page recovery; without it, nothing is passed.
    for (const [policy, expected] of [[withRecovery, PAGE_REDRAW_RECOVERY], [newPolicy, undefined]] as const) {
      const f = await fixture('pass', 'pass', { policy });
      await expect(f.run()).rejects.toBe(handoffBoundary);
      expect(stages.pages.mock.calls.slice(-1)[0][0].pageRedraw).toBe(expected);
    }
  });
});

describe('frame continuity draw opt-in reaches the native page runner', () => {
  const withContinuity = (version: FrameContinuityDrawPolicy = FRAME_CONTINUITY_DRAW) => engineSpendPolicySchema.parse({ ...newPolicy, engineProfile: { ...newPolicy.engineProfile,
    savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, frameContinuityDrawPolicy: version } });
  it('carries frame-continuity-draw/v1 only with saved-page recovery, under the QA queue scope, with no new slots', async () => {
    const policy = withContinuity();
    const a = engineCustomerAuthority('synthetic_order', opts, hash('d'), policy);
    expect(a).toMatchObject({ savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, frameContinuityDrawPolicy: FRAME_CONTINUITY_DRAW });
    expect(engineOrderSteps(policy)).toEqual(engineOrderSteps(newPolicy));
    expect(engineOrderAuthoritySchema.safeParse({ ...a, savedPageRecoveryPolicy: undefined }).success).toBe(false);
    const env = { ...activate, ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake', GENERATION_SECRET: 'synthetic-only',
      VERCEL_DEPLOYMENT_ID: 'dpl_synthetic' };
    expect(configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(policy) })).toEqual(policy);
    expect(() => configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...policy,
      engineProfile: { ...policy.engineProfile, savedPageRecoveryPolicy: undefined } }) })).toThrow('engine_frame_continuity_draw_scope_required');
    expect(() => configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...policy, qaWorkerDispatch: undefined }) })).toThrow();
    for (const [chosen, expected] of [[policy, FRAME_CONTINUITY_DRAW], [withContinuity(FRAME_ROUTE_DRAW), FRAME_ROUTE_DRAW], [newPolicy, undefined]] as const) {
      const f = await fixture('pass', 'pass', { policy: chosen });
      await expect(f.run()).rejects.toBe(handoffBoundary);
      expect(stages.pages.mock.calls.slice(-1)[0][0].frameContinuityDraw).toBe(expected);
    }
  });
  it('lets the continuity draw mode reach the image call only under the policy', async () => {
    for (const [chosen, allowed] of [[withContinuity(), true], [newPolicy, false]] as const) {
      const f = await fixture('pass', 'pass', { policy: chosen });
      await expect(f.run()).rejects.toBe(handoffBoundary);
      const render = stages.pages.mock.calls.slice(-1)[0][0].render as (step: string, prompt: string, refs: unknown[], mode: string) => Promise<unknown>;
      const refs = [f.image(f.child, 'reference_child'), f.image(f.companion, 'reference_companion')];
      // The recipe's mode guard throws synchronously; a promise wrapper reads both outcomes alike.
      const code = await Promise.resolve().then(() => render('page_2_0', 'Synthetic continuity prompt.', refs, 'book_identity_continuity')).then(() => null,
        (e: Error & { code?: string }) => e.code ?? e.message);
      if (allowed) expect(code).not.toBe('engine_native_v2_not_enabled');
      else expect(code).toBe('engine_native_v2_not_enabled');
    }
  });
});

describe('review calibration opt-in reaches the native page runner', () => {
  it('carries review-calibration/v1 only with saved-page recovery, under the QA queue scope, with no new slots', async () => {
    const policy = engineSpendPolicySchema.parse({ ...newPolicy, engineProfile: { ...newPolicy.engineProfile,
      savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, reviewCalibrationPolicy: REVIEW_CALIBRATION } });
    const a = engineCustomerAuthority('synthetic_order', opts, hash('d'), policy);
    expect(a).toMatchObject({ savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, reviewCalibrationPolicy: REVIEW_CALIBRATION });
    expect(engineOrderSteps(policy)).toEqual(engineOrderSteps(newPolicy));
    expect(engineOrderAuthoritySchema.safeParse({ ...a, savedPageRecoveryPolicy: undefined }).success).toBe(false);
    const env = { ...activate, ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake', GENERATION_SECRET: 'synthetic-only',
      VERCEL_DEPLOYMENT_ID: 'dpl_synthetic' };
    expect(configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(policy) })).toEqual(policy);
    expect(() => configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...policy,
      engineProfile: { ...policy.engineProfile, savedPageRecoveryPolicy: undefined } }) })).toThrow('engine_review_calibration_scope_required');
    for (const [chosen, expected] of [[policy, REVIEW_CALIBRATION], [newPolicy, undefined]] as const) {
      const f = await fixture('pass', 'pass', { policy: chosen });
      await expect(f.run()).rejects.toBe(handoffBoundary);
      expect(stages.pages.mock.calls.slice(-1)[0][0].reviewCalibration).toBe(expected);
    }
  });
});

describe('page delivery ladder opt-in reaches the native page runner', () => {
  const ladderSteps = [0, 1, 2, 3, 4, 5, 6, 7, 8].flatMap(page => ['', '_qa', '_qa2', '_identity'].map(suffix => `page_${page}_2${suffix}`));
  const withLadder = (maximumCalls?: number) => {
    const recovery = { ...newPolicy.engineProfile, savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY };
    const draft = engineSpendPolicySchema.parse({ ...newPolicy, engineProfile: { ...recovery, pageDeliveryPolicy: PAGE_DELIVERY_LADDER } });
    return engineSpendPolicySchema.parse({ ...draft, maximumCalls: maximumCalls ?? engineOrderSteps(draft).length });
  };
  const env = { ...activate, ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake', GENERATION_SECRET: 'synthetic-only', VERCEL_DEPLOYMENT_ID: 'dpl_synthetic' };
  it('carries page-delivery-ladder/v1 with its third-drawing slots, only on page redraw, under the QA queue scope', async () => {
    const policy = withLadder(), redraw = engineSpendPolicySchema.parse({ ...policy, engineProfile: { ...policy.engineProfile, pageDeliveryPolicy: undefined } });
    const steps = engineOrderSteps(policy).map(s => s.id);
    expect(steps.filter(id => !engineOrderSteps(redraw).some(s => s.id === id))).toEqual(ladderSteps);
    expect(engineOrderSteps(redraw)).toEqual(engineOrderSteps(newPolicy));
    const a = engineCustomerAuthority('synthetic_order', opts, hash('d'), policy);
    expect(a).toMatchObject({ pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY, pageDeliveryPolicy: PAGE_DELIVERY_LADDER });
    expect(engineOrderAuthoritySchema.safeParse(a).success).toBe(true);
    for (const broken of [{ ...a, pageRedrawRecoveryPolicy: undefined },
      { ...a, budget: { ...a.budget, steps: a.budget.steps.filter(step => step.id !== 'page_5_2_identity') } }])
      expect(engineOrderAuthoritySchema.safeParse(broken).success).toBe(false);
    expect(configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(policy) })).toEqual(policy);
    for (const bad of [{ ...policy, engineProfile: { ...policy.engineProfile, pageRedrawRecoveryPolicy: undefined } }, withLadder(steps.length - 1)])
      expect(() => configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(bad) })).toThrow('engine_page_delivery_scope_required');
    expect(() => configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...policy, qaWorkerDispatch: undefined }) })).toThrow();
    for (const [chosen, expected] of [[policy, PAGE_DELIVERY_LADDER], [redraw, undefined]] as const) {
      const f = await fixture('pass', 'pass', { policy: chosen });
      await expect(f.run()).rejects.toBe(handoffBoundary);
      expect(stages.pages.mock.calls.slice(-1)[0][0].pageDelivery).toBe(expected);
    }
  });
  it('page-evidence-recovery/v1 rides only on the ladder, adds no slot, and reaches the page runner', async () => {
    const ladder = withLadder();
    const policy = engineSpendPolicySchema.parse({ ...ladder, engineProfile: { ...ladder.engineProfile, pageEvidenceRecoveryPolicy: PAGE_EVIDENCE_RECOVERY } });
    expect(engineOrderSteps(policy)).toEqual(engineOrderSteps(ladder));
    const a = engineCustomerAuthority('synthetic_order', opts, hash('d'), policy);
    expect(a).toMatchObject({ pageDeliveryPolicy: PAGE_DELIVERY_LADDER, pageEvidenceRecoveryPolicy: PAGE_EVIDENCE_RECOVERY });
    expect(engineOrderAuthoritySchema.safeParse(a).success).toBe(true);
    expect(engineOrderAuthoritySchema.safeParse({ ...a, pageDeliveryPolicy: undefined }).success).toBe(false);
    expect(configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(policy) })).toEqual(policy);
    expect(() => configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...policy,
      engineProfile: { ...policy.engineProfile, pageDeliveryPolicy: undefined } }) })).toThrow('engine_page_evidence_scope_required');
    for (const [chosen, expected] of [[policy, PAGE_EVIDENCE_RECOVERY], [ladder, undefined]] as const) {
      const f = await fixture('pass', 'pass', { policy: chosen });
      await expect(f.run()).rejects.toBe(handoffBoundary);
      expect(stages.pages.mock.calls.slice(-1)[0][0].pageEvidence).toBe(expected);
    }
  });
  it('Codex F10: under the policy no saved page record is resumed; every page is re-derived from its receipts', async () => {
    const saved = { pageNumber: 0, status: 'qa_supported', chosen: { candidate: { imageName: 'page_0_0.png', imageSha: hash('f') } } };
    const redrawOnly = engineSpendPolicySchema.parse({ ...newPolicy, engineProfile: { ...newPolicy.engineProfile,
      savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY } });
    const ladder = await fixture('pass', 'pass', { policy: withLadder(), loads: { native_page_0: saved } });
    await expect(ladder.run()).rejects.toBe(handoffBoundary);
    expect(stages.pages.mock.calls.slice(-1)[0][0].resumePages).toBeUndefined();
    // Without the policy the historical resume reads the saved record (here its image receipt is denied, proving it was attempted).
    const historical = await fixture('pass', 'pass', { policy: redrawOnly, loads: { native_page_0: saved } });
    await expect(historical.run()).rejects.toThrow('provider_or_database_forbidden');
  });
  it('a third drawing the meter refuses before dispatch is the named budget outcome under the policy only', async () => {
    const redrawOnly = engineSpendPolicySchema.parse({ ...newPolicy, engineProfile: { ...newPolicy.engineProfile,
      savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY } });
    for (const [chosen, expected] of [[withLadder(), AUDITION_PAGE_CORRECTION_BUDGET_EXHAUSTED], [redrawOnly, 'engine_step_not_authorized']] as const) {
      const f = await fixture('pass', 'pass', { policy: chosen, refuse: ['page_2_2'] });
      await expect(f.run()).rejects.toBe(handoffBoundary);
      const render = stages.pages.mock.calls.slice(-1)[0][0].render as (step: string, prompt: string, refs: unknown[], mode: string) => Promise<unknown>;
      const refs = [f.image(f.child, 'reference_child'), f.image(f.companion, 'reference_companion')];
      const code = await Promise.resolve().then(() => render('page_2_2', 'Synthetic ladder prompt.', refs, 'book_identity'))
        .then(() => null, (e: Error & { code?: string }) => e.code ?? e.message);
      expect(code).toBe(expected);
    }
  });
});

describe('a delivered page reaches the book only under its policy and only when deliverable', () => {
  const passed = { status: 'passed', resemblanceScore: .82, threshold: .7, subjectVisible: true, sameChild: true, reasonCode: 'same_child', attempts: 1, model: 'gpt-4o' };
  const page = (n: number, extra: Record<string, unknown> = {}) => ({ pageNumber: n, status: 'qa_supported', contextSha: hash('c'), requirementIds: [], attempts: [],
    chosen: { attempt: 0, candidate: { imageName: `page_${n}_0.png`, imageSha: hash(String(n)) }, review: {}, status: 'qa_supported', identity: passed,
      assessment: { findings: [], counts: { story: 0, identity: 0, continuity: 0, detail: 0, safety: 0 }, safetyBlocked: false, invalidCitations: 0 } }, ...extra });
  const delivered = (chosen: Record<string, unknown> = {}): Record<string, any> => page(2, { status: 'held', delivery: { version: PAGE_DELIVERY_LADDER, reason: 'edit_exhausted', ladderAttempt: null },
    chosen: { ...page(2).chosen, status: 'held', ...chosen } });
  const book = (two: unknown) => Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7, 8].map(n => [`page_${n}`, n === 2 ? two : page(n)]));
  const codeOf = (work: () => unknown) => { try { work(); return null; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
  it('selects the delivered page under the policy; refuses it without, or when its chosen attempt is not deliverable', () => {
    expect(selectSupportedNativePages(book(delivered()) as any, PAGE_DELIVERY_LADDER)[2].delivery).toEqual(delivered().delivery);
    expect(codeOf(() => selectSupportedNativePages(book(delivered()) as any))).toBe('engine_native_book_held');
    expect(codeOf(() => selectSupportedNativePages(book(delivered({ identity: { ...passed, status: 'failed', resemblanceScore: .69, sameChild: false } })) as any,
      PAGE_DELIVERY_LADDER))).toBe('engine_native_book_held');
    expect(codeOf(() => selectSupportedNativePages(book(page(2, { status: 'held' })) as any, PAGE_DELIVERY_LADDER))).toBe('engine_native_book_held');
  });
});

describe('single-instance review opt-in reaches the native page runner', () => {
  // Codex HOLD 396D8EC1 P2: the opt-in needs the delivery ladder, whose residual report is the only place a suspicion is shown.
  const withLadderOnly = () => {
    const draft = engineSpendPolicySchema.parse({ ...newPolicy, engineProfile: { ...newPolicy.engineProfile, savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY,
      pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY, pageDeliveryPolicy: PAGE_DELIVERY_LADDER } });
    return engineSpendPolicySchema.parse({ ...draft, maximumCalls: engineOrderSteps(draft).length });
  };
  const withSingle = () => { const ladder = withLadderOnly();
    return engineSpendPolicySchema.parse({ ...ladder, engineProfile: { ...ladder.engineProfile, singleInstanceReviewPolicy: SINGLE_INSTANCE_REVIEW } }); };
  it('carries single-instance-review/v1 only with saved-page recovery and the delivery ladder, under the QA queue scope, with no new slots', async () => {
    const policy = withSingle(), ladderOnly = withLadderOnly();
    const a = engineCustomerAuthority('synthetic_order', opts, hash('d'), policy);
    expect(a).toMatchObject({ savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, singleInstanceReviewPolicy: SINGLE_INSTANCE_REVIEW });
    expect(engineOrderSteps(policy)).toEqual(engineOrderSteps(ladderOnly));
    expect(engineOrderAuthoritySchema.safeParse({ ...a, savedPageRecoveryPolicy: undefined }).success).toBe(false);
    const env = { ...activate, ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake', GENERATION_SECRET: 'synthetic-only',
      VERCEL_DEPLOYMENT_ID: 'dpl_synthetic' };
    expect(configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(policy) })).toEqual(policy);
    const without = (missing: string) => () => configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...policy,
      engineProfile: { ...policy.engineProfile, [missing]: undefined } }) });
    expect(without('savedPageRecoveryPolicy')).toThrow(/_scope_required$/);
    expect(without('pageDeliveryPolicy')).toThrow('engine_single_instance_review_scope_required');
    for (const [chosen, expected] of [[policy, SINGLE_INSTANCE_REVIEW], [ladderOnly, undefined]] as const) {
      const f = await fixture('pass', 'pass', { policy: chosen });
      await expect(f.run()).rejects.toBe(handoffBoundary);
      expect(stages.pages.mock.calls.slice(-1)[0][0].singleInstance).toBe(expected);
    }
  });
});

describe('review error recovery opt-in reaches the native page runner', () => {
  const withRecovery = () => engineSpendPolicySchema.parse({ ...newPolicy, engineProfile: { ...newPolicy.engineProfile,
    savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, reviewErrorRecoveryPolicy: REVIEW_ERROR_RECOVERY } });
  it('carries review-error-recovery/v1 only with saved-page recovery, under the QA queue scope, with no new slots', async () => {
    const policy = withRecovery();
    const a = engineCustomerAuthority('synthetic_order', opts, hash('d'), policy);
    expect(a).toMatchObject({ savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, reviewErrorRecoveryPolicy: REVIEW_ERROR_RECOVERY });
    expect(engineOrderSteps(policy)).toEqual(engineOrderSteps(newPolicy));
    expect(engineOrderAuthoritySchema.safeParse({ ...a, savedPageRecoveryPolicy: undefined }).success).toBe(false);
    const env = { ...activate, ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake', GENERATION_SECRET: 'synthetic-only',
      VERCEL_DEPLOYMENT_ID: 'dpl_synthetic' };
    expect(configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(policy) })).toEqual(policy);
    expect(() => configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...policy,
      engineProfile: { ...policy.engineProfile, savedPageRecoveryPolicy: undefined } }) })).toThrow('engine_review_error_recovery_scope_required');
    for (const [chosen, expected] of [[policy, REVIEW_ERROR_RECOVERY], [newPolicy, undefined]] as const) {
      const f = await fixture('pass', 'pass', { policy: chosen });
      await expect(f.run()).rejects.toBe(handoffBoundary);
      expect(stages.pages.mock.calls.slice(-1)[0][0].reviewErrorRecovery).toBe(expected);
    }
  });
  it('accepts a named validation error only on a page re-ask under the policy', async () => {
    const codeOf = (work: () => unknown) => Promise.resolve().then(work).then(() => null, (e: Error & { code?: string }) => e.code ?? e.message);
    for (const [chosen, allowed] of [[withRecovery(), true], [newPolicy, false]] as const) {
      const f = await fixture('pass', 'pass', { policy: chosen });
      await expect(f.run()).rejects.toBe(handoffBoundary);
      const judge = stages.pages.mock.calls.slice(-1)[0][0].judge as (...a: unknown[]) => Promise<unknown>;
      const candidate = f.image(f.child, 'page_2_0');
      const at = (step: string, kind: string) => codeOf(() => judge(step, candidate, {}, hash('c'), [], null, kind, undefined, 'audition_review_landmark_inventory'));
      expect(await at('page_2_0_qa', 'page')).toBe('engine_review_error_recovery_scope');
      expect(await at('sheet_entities_0_qa2', 'sheet')).toBe('engine_review_error_recovery_scope');
      if (allowed) expect(await at('page_2_0_qa2', 'page')).not.toBe('engine_review_error_recovery_scope');
      else expect(await at('page_2_0_qa2', 'page')).toBe('engine_review_error_recovery_scope');
      // Codex F13: an output-limit cutoff's successor is the exact original request; a named cutoff is refused before any call.
      const fresh = f.fresh.length;
      expect(await codeOf(() => judge('page_2_0_qa2', candidate, {}, hash('c'), [], null, 'page', undefined, 'audition_pixel_output_limit')))
        .toBe('engine_review_error_recovery_scope');
      expect(f.fresh.length).toBe(fresh);
    }
  });
});

describe('a correction drawing the meter refuses before dispatch', () => {  const withRecovery = () => engineSpendPolicySchema.parse({ ...newPolicy, engineProfile: { ...newPolicy.engineProfile,
    savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY } });
  const pageRender = async (policy: typeof newPolicy) => {
    const f = await fixture('pass', 'pass', { policy, refuse: ['page_2_0', 'page_2_1'] });
    await expect(f.run()).rejects.toBe(handoffBoundary);
    const render = stages.pages.mock.calls.slice(-1)[0][0].render as (step: string, prompt: string, refs: unknown[], mode: string) => Promise<unknown>;
    const refs = [f.image(f.child, 'reference_child'), f.image(f.companion, 'reference_companion')];
    // A distinct prompt per step: the same body for two attempts of one frame is (correctly) a refused repeated draw.
    return (step: string) => render(step, 'Synthetic page prompt for ' + step + '.', refs, 'book_identity').then(
      () => ({ error: undefined as unknown, code: undefined as string | undefined }),
      (e: Error & { code?: string }) => ({ error: e as unknown, code: e.code }));
  };
  it('is the named correction-budget outcome for page_N_1 under saved-page recovery; a first drawing keeps the terminal refusal', async () => {
    const draw = await pageRender(withRecovery());
    expect((await draw('page_2_1')).code).toBe(AUDITION_PAGE_CORRECTION_BUDGET_EXHAUSTED);
    expect((await draw('page_2_1')).error).toBeInstanceOf(ReviewedAuditionError);
    expect((await draw('page_2_0')).code).toBe('engine_budget_exhausted');
  });
  it('keeps the historical terminal refusal without saved-page recovery', async () => {
    const draw = await pageRender(newPolicy);
    expect((await draw('page_2_1')).code).toBe('engine_budget_exhausted');
  });
});

describe('the proposed protected-Preview profile', () => {
  it('the deployed 11/23 profile plus the three new opt-ins validates, adds exactly three slots and fits 121 calls / $12', () => {
    // engineProfile of SPEND-POLICY.json deployed on e51ec04c (dpl_CTBZertfuedXDb1uYY95bpYWd6vm), verbatim.
    const deployed = engineSpendPolicySchema.parse({ ...basePolicy, maximumMicroUsd: 12_000_000, maximumCalls: 121,
      qaWorkerDispatch: ENGINE_QA_QUEUE_DISPATCH, engineProfile: { version: ENGINE_CURRENT_CUSTOMER_V9,
        imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' },
        hostedResponsesWaitPolicy: 'hosted-responses-wait/v1', hostedLocationsRepairPolicy: 'hosted-locations-repair/v1',
        materialFunctionPolicy: 'entity-material-function/v2', storyComparisonPolicy: 'story-comparison-impact/v1',
        storyboardRequirementShapePolicy: 'storyboard-requirement-shape/v1', storyboardRefusalRepairPolicy: 'storyboard-compile-refusal-repair/v1',
        storyContentRepairPolicy: 'story-content-repair/v1', storyComparisonOutputRetryPolicy: 'story-comparison-output-retry/v1',
        savedPageRecoveryPolicy: 'saved-page-recovery/v1' } });
    const proposed = engineSpendPolicySchema.parse({ ...deployed, engineProfile: { ...deployed.engineProfile,
      hostedSheetRepairPolicy: ENGINE_HOSTED_SHEET_REPAIR, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY,
      narrationRetryPolicy: NARRATION_RETRY_POLICY } });
    const before = engineOrderSteps(deployed), after = engineOrderSteps(proposed);
    expect(after.filter(s => !before.some(p => p.id === s.id)).map(s => s.id)).toEqual(['sheet_entities_1', 'sheet_entities_1_qa', 'narration_retry']);
    expect(after.length).toBe(before.length + 3);
    expect(after.length).toBeLessThanOrEqual(121);
    const env = { ...activate, ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake', GENERATION_SECRET: 'synthetic-only',
      VERCEL_DEPLOYMENT_ID: 'dpl_synthetic' };
    expect(configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(proposed) })).toEqual(proposed);
    const authority = engineCustomerAuthority('synthetic_order', opts, hash('d'), proposed);
    expect(engineOrderAuthoritySchema.safeParse(authority).success).toBe(true);
    expect(authority).toMatchObject({ hostedSheetRepairPolicy: ENGINE_HOSTED_SHEET_REPAIR, pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY,
      narrationRetryPolicy: NARRATION_RETRY_POLICY, budget: { maximumMicroUsd: 12_000_000, maximumCalls: 121 } });
    console.log(`PROPOSED_PROFILE_SLOTS before=${before.length} after=${after.length}`);
  });
});

describe('the saved review of the held QA order classifies as repairable', () => {
  const dir = process.env.SH_LIVE_ORDER_EVIDENCE;
  it.skipIf(!dir)('order cmwt1rtm: the exact saved sheet_entities_0_qa answer is one bound story finding that receives the edit', () => {
    const saved = JSON.parse(readFileSync(`${dir}/sheet_entities_0_qa.json`, 'utf8')) as { result: { output: { candidateSha: string; contextSha: string } } };
    const raw = saved.result.output;
    const { review, assessment } = assessAuditionReview(raw, raw.candidateSha, raw.contextSha, ['sheet_scope']);
    const attempt: AuditionAttempt = { attempt: 0, candidate: { imageName: 'sheet_entities_0.png', imageSha: raw.candidateSha },
      review, assessment, status: 'unavailable' };
    attempt.status = attemptStatus('sheet', attempt);
    expect(attempt.status).toBe('held');
    const findings = assessment.findings.filter(f => f.impact !== 'detail');
    expect(hostedSheetHoldReason(assessment, findings)).toBe('material');
    const correction = hostedEntitiesCorrection({ entities: [{ id: 'chicks' }, { id: 'striped_feather' }], props: [], pageDeferred: [] }, findings);
    expect(correction).toContain('- sheet_scope: draw every tile in its INITIAL story form only.');
    expect(correction).toContain('upper-right chick wears the striped feather as a hat');
  });
});
