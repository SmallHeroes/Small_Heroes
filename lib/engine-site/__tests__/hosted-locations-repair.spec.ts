import type { PrismaClient } from '@prisma/client';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalHash } from '@/lib/canonical-json';
import type { BookDesignReferenceRole } from '@/lib/generate-image';
import { ENTITY_MATERIAL_FUNCTION_V2 } from '@/lib/personal-wizard/engine-continuity-contracts';
import { QUALITY_CATEGORIES } from '@/lib/local-preview-quality';
import type { SavedSheet } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { createEngineNativeRecipe } from '../native-recipe';
import type { EngineCheckpoint, EngineProviderResult, EngineRuntime, PreparedEngineCall } from '../durable-worker';
import { ENGINE_CURRENT_CUSTOMER_V9, ENGINE_HOSTED_RESPONSES_WAIT_POLICY } from '../current-engine-policy';
import { configuredEngineSpendPolicy, ENGINE_QA_QUEUE_DISPATCH, engineOrderSteps, engineSpendPolicySchema } from '../platform-policy';
import { engineOrderAuthoritySchema } from '../contract';
import { engineCustomerAuthority } from '../personal-jobs';
import { ENGINE_SITE_LAUNCH_OFFER } from '../offer-definition';
import { assetBytesSha256 } from '../private-assets';
import { ENGINE_HOSTED_LOCATIONS_REPAIR, HOSTED_LOCATIONS_EDIT, HOSTED_LOCATIONS_HELD, HOSTED_LOCATIONS_REPAIR_PARENT,
  HOSTED_LOCATIONS_REVIEW, HOSTED_LOCATIONS_REPAIR_STEPS, LOCATIONS_SHEET_DIRECTION, LOCATIONS_SHEET_DIRECTION_V2,
  LOCATIONS_SHEET_DIRECTION_V3, LOCATION_STATE_PLAN_STEP } from '../hosted-locations-policy';
import { assertEnginePolicyCurrent, engineProfileAuthority } from '../platform-policy';
import { ENGINE_HOSTED_SHEET_REPAIR } from '../hosted-entities-policy';
import { syntheticEngineActivationEnv, syntheticEngineOrderInput, syntheticEngineQaEnv } from './synthetic-order';
import { hash } from './fixtures';
import { prepareEngineImage } from '../provider-plans';

const stages = vi.hoisted(() => ({
  meter: vi.fn(), pages: vi.fn(), guide: vi.fn(),
  opening: false,
  plan: {
    actorAppearance: { child: { clothing: ['synthetic coat'] } },
    recurringProps: [{ id: 'bell', design: 'A round brass bell.' }],
    locations: [{ id: 'yard', design: 'A bridge next to a recessed path.' }],
    continuity: {
      entities: [
        { id: 'bell', kind: 'prop', invariants: [{ attribute: 'material', value: 'brass' }] },
        { id: 'bridge', kind: 'landmark', invariants: [{ attribute: 'material', value: 'wood' }] },
      ],
      pages: [],
    },
  },
}));
const settledSnow = 'Fresh snow covers the path.';
const tracks = 'A row of footprints crosses the path.';
const openingPlan = () => {
  const pages = Array.from({ length: 3 }, (_, pageNumber) => ({ pageNumber, locationId: 'yard' }));
  return { ...stages.plan, pages, locations: [{ id: 'yard', design: `A bridge next to a recessed path. ${settledSnow} ${tracks}` }],
    continuity: { ...stages.plan.continuity, pages: pages.map(({ pageNumber }) => ({ pageNumber, visibleLocationIds: ['yard'],
      visibleEntityIds: ['bridge'], changes: [] })) } };
};
// The story/child is already admitted at this stage. Keep actual sheet design, prompt, provider-plan,
// raw review and attempt selection code in the fixture. Observe the handoff to the real frame producer.
vi.mock('@/lib/personal-wizard/storyboard', async load => ({
  ...await load<typeof import('@/lib/personal-wizard/storyboard')>(),
  prepareCurrentPersonalStoryboard: () => ({ companionDescription: 'synthetic' }),
  compilePersonalStoryboard: () => ({ plan: stages.opening ? openingPlan() : stages.plan, sequence: { mutableAttributes: [], pages: [] },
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
  // The restore's binding check (its own coverage: storyboard-binding.spec); this spec exercises the locations stage after it.
  assertEngineRestoredBinding: (_r: unknown, _snapshot: unknown, prepared: { draft: unknown; initialDraft: unknown; bindingParent: unknown }) => {
    if (canonicalHash(prepared.bindingParent) !== canonicalHash({ synthetic: true }) || canonicalHash(prepared.draft) !== canonicalHash(prepared.initialDraft))
      throw Error('engine_binding_cached_origin_changed');
  },
}));
vi.mock('@/lib/personal-wizard/location-spatial-direction', async load => ({
  ...await load<typeof import('@/lib/personal-wizard/location-spatial-direction')>(),
  locationSpatialDirection: () => ({ routes: [], placements: [{ entityId: 'bridge', targetId: 'yard', relation: 'at' }] }),
}));
vi.mock('@/lib/personal-wizard/location-spatial-guide', async load => ({
  ...await load<typeof import('@/lib/personal-wizard/location-spatial-guide')>(), locationSpatialGuide: stages.guide,
}));
vi.mock('@/lib/personal-wizard/native-page-proof-frames', () => ({ runNativeBookFrames: stages.pages }));
vi.mock('../order-meter', async load => ({
  ...await load<typeof import('../order-meter')>(), inspectEngineOrderMeter: stages.meter,
}));

type ReviewCase = 'pass' | 'detail' | 'material' | 'uncertain' | 'unbound' | 'safety' | 'wrong_candidate' | 'duplicate_landmark' |
  'scope' | 'scope_detail' | 'scope_and_landmark';
const denied = () => { throw Error('provider_or_database_forbidden'); };
const handoffBoundary = Error('synthetic_pages_boundary');
const invocationBoundary = Error('synthetic_invocation_boundary');
const opts = { imageQuality: 'low' as const, optionsSha256: hash('c'), offerSha256: canonicalHash(ENGINE_SITE_LAUNCH_OFFER) };
const activate = syntheticEngineActivationEnv();
const oldPolicy = engineSpendPolicySchema.parse({
  ...JSON.parse(activate.ENGINE_SITE_SPEND_POLICY), maximumMicroUsd: 12_000_000, maximumCalls: 121, qaWorkerDispatch: ENGINE_QA_QUEUE_DISPATCH,
  engineProfile: { version: ENGINE_CURRENT_CUSTOMER_V9, hostedResponsesWaitPolicy: ENGINE_HOSTED_RESPONSES_WAIT_POLICY,
    imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' } },
});
const newPolicy = engineSpendPolicySchema.parse({ ...oldPolicy, engineProfile: {
  ...oldPolicy.engineProfile, hostedLocationsRepairPolicy: ENGINE_HOSTED_LOCATIONS_REPAIR,
} });
const ownershipPolicy = engineSpendPolicySchema.parse({ ...newPolicy, engineProfile: {
  ...newPolicy.engineProfile, locationsSheetDirectionPolicy: LOCATIONS_SHEET_DIRECTION,
} });
const locationOnlyPolicy = { ...ownershipPolicy, engineProfile: {
  ...ownershipPolicy.engineProfile!, locationsSheetDirectionPolicy: LOCATIONS_SHEET_DIRECTION_V2,
} };
const openingPolicy = { ...locationOnlyPolicy, engineProfile: {
  ...locationOnlyPolicy.engineProfile, locationsSheetDirectionPolicy: LOCATIONS_SHEET_DIRECTION_V3,
} };

async function fixture(first: ReviewCase, second: ReviewCase = 'pass',
  options: { legacy?: boolean; unchanged?: boolean; interruptBeforeRepairReview?: boolean; materialV2?: boolean; sheetV2?: boolean;
    ownership?: boolean; locationOnly?: boolean; guide?: boolean; opening?: 'valid' | 'invalid' } = {}) {
  const policy = options.opening ? openingPolicy : options.locationOnly ? locationOnlyPolicy : options.materialV2 ? { ...newPolicy, engineProfile: { ...newPolicy.engineProfile!,
    materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2 } } : options.sheetV2 ? { ...newPolicy, engineProfile: { ...newPolicy.engineProfile!,
    hostedSheetRepairPolicy: ENGINE_HOSTED_SHEET_REPAIR } } : options.ownership ? ownershipPolicy : options.legacy ? oldPolicy : newPolicy;
  const authority = engineCustomerAuthority('synthetic_order', opts, hash('d'), policy);
  const [entities, locations, correction, child, companion] = await Promise.all(['green', 'red', 'yellow', 'blue', 'purple'].map(background =>
    sharp({ create: { width: 1024, height: 1024, channels: 3, background } }).png().toBuffer()));
  const guide = options.guide ? await sharp({ create: { width: 64, height: 64, channels: 3, background: 'grey' } }).png().toBuffer() : null;
  stages.guide.mockResolvedValue(guide);
  const image = (bytes: Buffer, step: string) => ({ imageName: step + '.png', imageSha: assetBytesSha256(bytes) });
  const prepared = { child: image(child, 'reference_child'), childB64: child.toString('base64'),
    companion: image(companion, 'reference_companion'), companionB64: companion.toString('base64'),
    source: { manuscript: { pages: options.opening ? [{ text: settledSnow }, { text: tracks }] : [{ text: 'synthetic page' }] } },
    sourceDigest: hash(), storyboardDigest: hash('b'),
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
    load: async name => name === 'prepared_source' ? prepared : null, result: denied, advance: async () => denied(),
    save: async (name, value) => {
      if (records.has(name)) expect(records.get(name)).toEqual(value);
      else records.set(name, structuredClone(value));
    },
    async call(plan) {
      plan.revalidate?.();
      const { step, wireSha256 } = plan.call;
      const prior = receipts.get(step);
      if (prior) { expect(checkpoint.calls[step].wireSha256).toBe(wireSha256); return prior; }
      if (interrupt && step === HOSTED_LOCATIONS_REVIEW) { interrupt = false; throw invocationBoundary; }
      fresh.push(plan);
      let output: unknown;
      if (step === LOCATION_STATE_PLAN_STEP.id) {
        const { body } = plan.wire as { body: { input: string } };
        const { inputSha256, fields } = JSON.parse(body.input) as { inputSha256: string; fields: { field: number; section: string; value: string }[] };
        output = { inputSha256, fields: fields.map(({ field, section, value }) => ({ field, parts: section === 'location' ? [
          { quote: 'A bridge next to a recessed path.', phase: 'fixed', pages: [], evidence: null },
          { quote: settledSnow, phase: 'opening', pages: [0, 1], evidence: null },
          { quote: tracks, phase: 'later', pages: [options.opening === 'valid' ? 2 : 1], evidence: { pageNumber: 2, quote: tracks } },
        ] : [{ quote: value, phase: 'fixed', pages: [], evidence: null }] })) };
      } else if (step.endsWith('_qa')) {
        const wire = plan.wire as { body: { input: Array<{ content: Array<{ text: string }> }> } };
        const { contextSha, candidateSha } = JSON.parse(wire.body.input[0].content[0].text);
        const verdict = step === 'sheet_entities_0_qa' ? 'pass' : step === HOSTED_LOCATIONS_REVIEW ? second : first;
        output = {
          candidateSha: verdict === 'wrong_candidate' ? hash('e') : candidateSha, contextSha,
          checks: QUALITY_CATEGORIES.map(category => {
            const applies = verdict !== 'pass' && verdict !== 'wrong_candidate' && category === (verdict === 'safety' ? 'safety' : 'environment');
            const requirements = verdict === 'scope_and_landmark' ? ['sheet_scope', 'landmark_unique:bridge'] :
              [verdict === 'scope' || verdict === 'scope_detail' ? 'sheet_scope' : verdict === 'unbound' ? 'design:different_yard' :
                verdict === 'safety' ? 'safety' : verdict === 'duplicate_landmark' ? 'landmark_unique:bridge' : 'design:yard'];
            return { category, observation: 'synthetic observation', correction: applies ? 'UNTRUSTED_DIRECTION_SENTINEL' : '',
              verdict: applies ? verdict === 'uncertain' ? 'uncertain' : 'defect' : 'pass',
              issues: applies ? requirements.map(requirement => ({ impact: verdict === 'detail' || verdict === 'scope_detail' ? 'detail' :
                verdict === 'safety' ? 'safety' : 'continuity', requirement, note: 'UNTRUSTED_NOTE_SENTINEL' })) : [] };
          }),
        };
      } else {
        const bytes = step === 'sheet_entities_0' ? entities :
          step === 'sheet_locations_0' || options.unchanged ? locations : correction;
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
  return { run: () => { stages.opening = !!options.opening; return recipe(runtime); }, checkpoint, fresh, records, image, entities, locations, correction, child, companion, guide };
}
const initial = ['sheet_entities_0', 'sheet_entities_0_qa', 'sheet_locations_0', 'sheet_locations_0_qa'];
const steps = (plans: PreparedEngineCall[]) => plans.map(plan => plan.call.step);
const lastLocations = () => stages.pages.mock.calls.slice(-1)[0]?.[0].reuseSheets.locations as SavedSheet;

afterEach(() => { vi.clearAllMocks(); });

describe('hosted sheet correction in the actual native recipe', () => {
  it.each(['pass', 'detail'] as const)('uses the first sheet after %s without an edit', async result => {
    const f = await fixture(result);
    await expect(f.run()).rejects.toBe(handoffBoundary);
    expect(steps(f.fresh)).toEqual(initial);
    expect(lastLocations().chosen.attempt).toBe(0);
    expect(f.records.size).toBe(0);
    expect(stages.meter).not.toHaveBeenCalled();
  });

  it('carries the same optional material authority from the hosted order to the native full book', async () => {
    const f = await fixture('pass', 'pass', { materialV2: true });
    await expect(f.run()).rejects.toBe(handoffBoundary);
    expect(steps(f.fresh)).toEqual(initial);
    expect(stages.pages).toHaveBeenCalledTimes(1);
    expect(stages.pages.mock.calls[0][0].materialFunctionPolicy).toBe(ENTITY_MATERIAL_FUNCTION_V2);
  });

  it('edits once with source requirements and ordered references, reviews the exact new image, and passes both attempts on', async () => {
    const f = await fixture('material');
    await expect(f.run()).rejects.toBe(handoffBoundary);
    expect(steps(f.fresh)).toEqual([...initial, HOSTED_LOCATIONS_EDIT, HOSTED_LOCATIONS_REVIEW]);
    const edit = f.fresh[4].wire as { mode: string; references: string[]; body: { prompt: string; quality: string; size: string } };
    expect(edit.mode).toBe('images.edit');
    expect(edit.references).toEqual([f.locations, f.child, f.companion].map(assetBytesSha256));
    expect(edit.body).toMatchObject({ quality: 'low', size: '1024x1024' });
    expect(edit.body.prompt).toContain('design:yard');
    expect(edit.body.prompt).toContain('A bridge next to a recessed path.');
    expect(edit.body.prompt).not.toContain('UNTRUSTED_');
    expect(lastLocations().attempts.map(a => a.status)).toEqual(['held', 'qa_supported']);
    expect(lastLocations().chosen.candidate.imageSha).toBe(assetBytesSha256(f.correction));
    expect(lastLocations().chosen.review).toMatchObject({ candidateSha: assetBytesSha256(f.correction), contextSha: lastLocations().contextSha });
    expect(f.records.get(HOSTED_LOCATIONS_REPAIR_PARENT)).toMatchObject({
      rejectedSha: assetBytesSha256(f.locations), acceptedEntitiesSha: assetBytesSha256(f.entities),
      childSha: assetBytesSha256(f.child), requirements: ['design:yard'], contextSha: lastLocations().contextSha,
    });
  });

  it.each([['uncertain', 'uncertain'], ['unbound', 'invalid_review'], ['wrong_candidate', 'invalid_review'], ['safety', 'safety']] as const)(
    'holds for %s without dispatching a repair', async (review, reason) => {
      const f = await fixture(review);
      await expect(f.run()).rejects.toThrow(HOSTED_LOCATIONS_HELD);
      expect(steps(f.fresh)).toEqual(initial);
      expect(stages.pages).not.toHaveBeenCalled();
      expect(f.checkpoint.locationsSheetHold).toMatchObject({ attempt: 0, reason });
    });

  it('with hosted-sheet-repair/v2 an unresolved (uncertain) bound finding gets the same one edit and fresh review', async () => {
    const f = await fixture('uncertain', 'pass', { sheetV2: true });
    await expect(f.run()).rejects.toBe(handoffBoundary);
    expect(steps(f.fresh)).toEqual([...initial, HOSTED_LOCATIONS_EDIT, HOSTED_LOCATIONS_REVIEW]);
    expect((f.fresh[4].wire as { body: { prompt: string } }).body.prompt).toContain('design:yard');
    expect(lastLocations().attempts.map(a => a.status)).toEqual(['held', 'qa_supported']);
    expect(f.records.get(HOSTED_LOCATIONS_REPAIR_PARENT)).toMatchObject({ requirements: ['design:yard'] });
  });

  it.each([['unbound', 'invalid_review'], ['safety', 'safety']] as const)('with v2, %s still holds without an edit', async (review, reason) => {
    const f = await fixture(review, 'pass', { sheetV2: true });
    await expect(f.run()).rejects.toThrow(HOSTED_LOCATIONS_HELD);
    expect(steps(f.fresh)).toEqual(initial);
    expect(f.checkpoint.locationsSheetHold).toMatchObject({ attempt: 0, reason });
  });

  it.each([{ logicalCalls: 120, accountedMicroUsd: 2_000_000 }, { logicalCalls: 16, accountedMicroUsd: 10_600_001 }])(
    'requires enough capacity for both calls before editing (%o)', async meter => {
      const f = await fixture('material');
      stages.meter.mockResolvedValue({ ...meter, blocked: false });
      await expect(f.run()).rejects.toThrow(HOSTED_LOCATIONS_HELD);
      expect(steps(f.fresh)).toEqual(initial);
      expect(f.checkpoint.locationsSheetHold?.reason).toBe('budget');
    });

  it('holds with the new finding after the single corrected attempt', async () => {
    const f = await fixture('material', 'material');
    await expect(f.run()).rejects.toThrow(HOSTED_LOCATIONS_HELD);
    expect(f.checkpoint.locationsSheetHold).toEqual({ attempt: 1, reason: 'material',
      findings: [{ requirement: 'design:yard', note: 'UNTRUSTED_NOTE_SENTINEL' }] });
    expect(steps(f.fresh)).toEqual([...initial, HOSTED_LOCATIONS_EDIT, HOSTED_LOCATIONS_REVIEW]);
    expect(stages.pages).not.toHaveBeenCalled();
  });

  it('does not buy a review of identical pixels', async () => {
    const f = await fixture('material', 'pass', { unchanged: true });
    await expect(f.run()).rejects.toThrow(HOSTED_LOCATIONS_HELD);
    expect(f.checkpoint.locationsSheetHold).toMatchObject({ attempt: 1, reason: 'unchanged_image' });
    expect(steps(f.fresh)).toEqual([...initial, HOSTED_LOCATIONS_EDIT]);
  });

  it('continues from the recorded edit after interruption without a fresh edit or a second reservation check', async () => {
    const f = await fixture('material', 'pass', { interruptBeforeRepairReview: true });
    await expect(f.run()).rejects.toBe(invocationBoundary);
    await expect(f.run()).rejects.toBe(handoffBoundary);
    expect(steps(f.fresh)).toEqual([...initial, HOSTED_LOCATIONS_EDIT, HOSTED_LOCATIONS_REVIEW]);
    expect(stages.meter).toHaveBeenCalledOnce();
  });

  it('keeps the pre-opt-in behavior on an older authority', async () => {
    const f = await fixture('material', 'pass', { legacy: true });
    await expect(f.run()).rejects.toThrow('engine_reference_sheet_held');
    expect(steps(f.fresh)).toEqual(initial);
    expect(f.checkpoint.locationsSheetHold).toBeUndefined();
  });

  it('adds exactly the two declared slots on the protected current bundle', () => {
    expect(engineOrderSteps(oldPolicy)).toHaveLength(109);
    expect(engineOrderSteps(newPolicy)).toHaveLength(111);
    expect(engineOrderSteps(newPolicy).filter(s => !engineOrderSteps(oldPolicy).some(p => p.id === s.id))).toEqual(HOSTED_LOCATIONS_REPAIR_STEPS);
    const a = engineCustomerAuthority('synthetic_order', opts, hash('d'), newPolicy);
    expect(engineOrderAuthoritySchema.safeParse({ ...a,
      budget: { ...a.budget, steps: a.budget.steps.filter(step => step.id !== HOSTED_LOCATIONS_REVIEW) } }).success).toBe(false);
    const env = { ...activate, ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake', GENERATION_SECRET: 'synthetic-only',
      VERCEL_DEPLOYMENT_ID: 'dpl_synthetic', ENGINE_SITE_SPEND_POLICY: JSON.stringify(newPolicy) };
    expect(configuredEngineSpendPolicy(env)).toEqual(newPolicy);
    expect(() => configuredEngineSpendPolicy({ ...env,
      ENGINE_SITE_SPEND_POLICY: JSON.stringify({ ...newPolicy, qaWorkerDispatch: undefined }) })).toThrow('engine_hosted_locations_repair_scope');
    expect(() => configuredEngineSpendPolicy({ ...env, VERCEL_ENV: 'production' })).toThrow('engine_qa_order_scope_required');
  });
});

// locations-sheet-direction/v1 (cmwv1j7h hold): the hosted locations sheet names each unique landmark's one owning view, and the focused
// edit no longer grants a partial view in general terms. Absent, the first draw and the edit are byte-identical.
describe('location landmark ownership in the actual native recipe', () => {
  const prompt = (plan: PreparedEngineCall) => (plan.wire as { body: { prompt: string } }).body.prompt;
  it('adds the ownership block to the first draw and nothing else changes', async () => {
    const plain = await fixture('pass'), owned = await fixture('pass', 'pass', { ownership: true });
    await expect(plain.run()).rejects.toBe(handoffBoundary);
    await expect(owned.run()).rejects.toBe(handoffBoundary);
    const [before, after] = [plain, owned].map(f => prompt(f.fresh[2]));
    expect(before).not.toContain('LANDMARK OWNERSHIP');
    expect(after).toContain('\nLANDMARK OWNERSHIP\n');
    expect(after).toContain('- bridge: only in yard.');
    expect(after.replace(/\nLANDMARK OWNERSHIP\n[\s\S]*$/, '')).toBe(before);
    // The entities sheet and every other wire are untouched by the locations-only policy (besides the authority digest).
    expect(prompt(owned.fresh[0])).toBe(prompt(plain.fresh[0]));
  });

  it('the focused edit of a duplicate landmark names its owner instead of granting a general partial view', async () => {
    const owned = await fixture('duplicate_landmark', 'pass', { ownership: true });
    await expect(owned.run()).rejects.toBe(handoffBoundary);
    expect(steps(owned.fresh)).toEqual([...initial, HOSTED_LOCATIONS_EDIT, HOSTED_LOCATIONS_REVIEW]);
    const edit = prompt(owned.fresh[4]);
    expect(edit).toContain('Draw bridge only in yard, once and complete.');
    expect(edit).not.toContain('Preserve a source-required opening or endpoint as a small partial view');
    expect(edit).toContain('\nLANDMARK OWNERSHIP\n');
    const plain = await fixture('duplicate_landmark');
    await expect(plain.run()).rejects.toBe(handoffBoundary);
    const before = prompt(plain.fresh[4]);
    expect(before).toContain('Show one readable main depiction of bridge in yard.');
    expect(before).toContain('Preserve a source-required opening or endpoint as a small partial view');
    expect(before).not.toContain('LANDMARK OWNERSHIP');
  });

  it('is a QA-scoped opt-in that requires the hosted locations bundle and binds the order authority', () => {
    const env = { ...activate, ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake', GENERATION_SECRET: 'synthetic-only',
      VERCEL_DEPLOYMENT_ID: 'dpl_synthetic', ENGINE_SITE_SPEND_POLICY: JSON.stringify(ownershipPolicy) };
    expect(configuredEngineSpendPolicy(env)).toEqual(ownershipPolicy);
    expect(engineOrderSteps(ownershipPolicy)).toEqual(engineOrderSteps(newPolicy));
    expect(engineProfileAuthority(ownershipPolicy)).toMatchObject({ locationsSheetDirectionPolicy: LOCATIONS_SHEET_DIRECTION });
    const unbundled = { ...oldPolicy, engineProfile: { ...oldPolicy.engineProfile!, locationsSheetDirectionPolicy: LOCATIONS_SHEET_DIRECTION } };
    expect(() => configuredEngineSpendPolicy({ ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(unbundled) })).toThrow('engine_locations_sheet_direction_scope');
    const a = engineCustomerAuthority('synthetic_order', opts, hash('d'), ownershipPolicy);
    expect(a.locationsSheetDirectionPolicy).toBe(LOCATIONS_SHEET_DIRECTION);
    expect(engineOrderAuthoritySchema.safeParse({ ...a, hostedLocationsRepairPolicy: undefined }).success).toBe(false);
    // An order created under the ownership policy refuses to run under a profile without it, and vice versa.
    expect(() => assertEnginePolicyCurrent(a, { ...env, ENGINE_SITE_SPEND_POLICY: JSON.stringify(newPolicy) })).toThrow('engine_runtime_policy_changed');
    const plainAuthority = engineCustomerAuthority('synthetic_order', opts, hash('d'), newPolicy);
    expect(() => assertEnginePolicyCurrent(plainAuthority, env)).toThrow('engine_runtime_policy_changed');
  });
});

describe('actor-free location drawing on the hosted native recipe', () => {
  const drawing = (plan: PreparedEngineCall) => plan.wire as {
    mode: string; references: string[]; body: { prompt: string; quality: string; complexity: string };
  };

  it.each([false, true])('redraws scope leakage from source with one fresh review (guide: %s)', async guide => {
    const f = await fixture('scope_and_landmark', 'pass', { locationOnly: true, guide });
    await expect(f.run()).rejects.toBe(handoffBoundary);
    expect(steps(f.fresh)).toEqual([...initial, HOSTED_LOCATIONS_EDIT, HOSTED_LOCATIONS_REVIEW]);
    const expectedReferences = f.guide ? [assetBytesSha256(f.guide)] : [];
    const [first, redraw] = [f.fresh[2], f.fresh[4]].map(drawing);
    for (const image of [first, redraw]) {
      expect(image.references).toEqual(expectedReferences);
      expect(image.mode).toBe(guide ? 'images.edit' : 'images.generate');
      expect(image.body).toMatchObject({ quality: 'low', complexity: 'medium' });
      expect(image.body.prompt).toContain('LANDMARK OWNERSHIP');
      expect(image.body.prompt).not.toContain('approved character references');
    }
    expect(redraw.body.prompt).toContain('FOCUSED LOCATIONS REDRAW');
    expect(redraw.body.prompt).toContain('Draw bridge only in yard, once and complete.');
    expect(redraw.body.prompt).toContain('Exclude bell');
    expect(redraw.body.prompt).not.toMatch(/first reference is the image to edit|REJECTED reference sheet|UNTRUSTED_/);
    expect(drawing(f.fresh[0]).references).toEqual([f.child, f.companion].map(assetBytesSha256));
    const review = f.fresh[5].wire as { body: { input: { content: { text: string }[] }[] } };
    const reviewed = JSON.parse(review.body.input[0].content[0].text);
    expect(reviewed.imageRoles.slice(-2)).toEqual(['canonical_child', 'canonical_companion']);
    expect(reviewed.candidateSha).toBe(assetBytesSha256(f.correction));
    expect(reviewed.contextSha).toBe(lastLocations().contextSha);
    expect(lastLocations().attempts.map(a => a.status)).toEqual(['held', 'qa_supported']);
    expect(f.records.get(HOSTED_LOCATIONS_REPAIR_PARENT)).toMatchObject({
      rejectedSha: assetBytesSha256(f.locations), requirements: ['sheet_scope', 'landmark_unique:bridge'],
    });
  });

  it('edits a local geography defect with the target and its guide', async () => {
    const f = await fixture('material', 'pass', { locationOnly: true, guide: true });
    await expect(f.run()).rejects.toBe(handoffBoundary);
    const edit = drawing(f.fresh[4]);
    expect(edit.references).toEqual([f.locations, f.guide!].map(assetBytesSha256));
    expect(edit.body.prompt).toContain('FOCUSED SHEET EDIT');
    expect(edit.body.prompt).toContain('The layout guide is an abstract spatial diagram.');
    expect(edit.body.prompt).not.toContain('approved character references');
  });

  it('reuses the redraw after interruption and stops on repeated scope leakage', async () => {
    const f = await fixture('scope', 'scope', { locationOnly: true, interruptBeforeRepairReview: true });
    await expect(f.run()).rejects.toBe(invocationBoundary);
    await expect(f.run()).rejects.toThrow(HOSTED_LOCATIONS_HELD);
    expect(steps(f.fresh)).toEqual([...initial, HOSTED_LOCATIONS_EDIT, HOSTED_LOCATIONS_REVIEW]);
    expect(stages.meter).toHaveBeenCalledOnce();
    expect(stages.pages).not.toHaveBeenCalled();
    expect(f.checkpoint.locationsSheetHold).toMatchObject({ attempt: 1, reason: 'material', findings: [{ requirement: 'sheet_scope' }] });
  });

  it.each([['scope_detail', handoffBoundary], ['safety', HOSTED_LOCATIONS_HELD], ['wrong_candidate', HOSTED_LOCATIONS_HELD]] as const)(
    'does not redraw a first verdict of %s', async (verdict, boundary) => {
      const f = await fixture(verdict, 'pass', { locationOnly: true });
      await expect(f.run()).rejects.toThrow(boundary);
      expect(steps(f.fresh)).toEqual(initial);
    });

  it('binds the new transport to the opted-in locations drawing slots and rejects actor roles', async () => {
    const f = await fixture('pass', 'pass', { locationOnly: true });
    const { authority } = f.checkpoint;
    const ports = { fetch: denied, openAIKey: denied, anthropicKey: denied, image: denied };
    const input = (role: BookDesignReferenceRole) => ({ finalPrompt: 'Synthetic location', referenceMode: 'book_location_sheet' as const,
      referenceRoles: [role], exactReferenceBytes: [f.child], referenceImages: [`data:image/png;base64,${f.child.toString('base64')}`] });
    expect(() => prepareEngineImage(authority, 'sheet_locations_0', input('child_design_authority'), ports)).toThrow('Invalid explicit book design reference roles');
    expect(() => prepareEngineImage(authority, HOSTED_LOCATIONS_EDIT, input('companion_design_authority'), ports)).toThrow('Invalid explicit book design reference roles');
    expect(() => prepareEngineImage(authority, 'sheet_locations_0', input('rejected_edit_target'), ports)).toThrow('engine_locations_image_reference_scope');
    expect(() => prepareEngineImage(authority, 'sheet_entities_0', input('location_layout_guide'), ports)).toThrow('engine_locations_image_reference_scope');
    expect(() => prepareEngineImage(authority, HOSTED_LOCATIONS_EDIT, { finalPrompt: 'Legacy drawing' }, ports)).toThrow('engine_locations_image_reference_scope');
    expect(() => prepareEngineImage({ ...authority, locationsSheetDirectionPolicy: LOCATIONS_SHEET_DIRECTION }, 'sheet_locations_0',
      input('location_layout_guide'), ports)).toThrow('engine_locations_image_reference_scope');
    expect(engineOrderSteps(locationOnlyPolicy)).toEqual(engineOrderSteps(ownershipPolicy));
  });
});

describe('opening-state projection on the hosted native recipe', () => {
  const newSteps = [...initial.slice(0, 2), LOCATION_STATE_PLAN_STEP.id, ...initial.slice(2)];

  it('reuses one admitted projection across a redraw and a worker wake-up', async () => {
    const f = await fixture('scope', 'pass', { opening: 'valid', interruptBeforeRepairReview: true });
    await expect(f.run()).rejects.toBe(invocationBoundary);
    await expect(f.run()).rejects.toBe(handoffBoundary);
    expect(steps(f.fresh)).toEqual([...newSteps, HOSTED_LOCATIONS_EDIT, HOSTED_LOCATIONS_REVIEW]);
    for (const index of [3, 5]) {
      const drawing = f.fresh[index].wire as { mode: string; references: string[]; body: { prompt: string } };
      expect(drawing.mode).toBe('images.generate');
      expect(drawing.references).toEqual([]);
      expect(drawing.body.prompt).toContain(settledSnow);
      expect(drawing.body.prompt).not.toContain(tracks);
      expect(drawing.body.prompt).not.toContain('EXCLUSIONS FOR RECOGNITION ONLY');
    }
    const projection = stages.pages.mock.calls[0][0].current.locationsOpeningState;
    expect(projection.value('location', 'yard', 'design', 1)).not.toContain(tracks);
    expect(projection.value('location', 'yard', 'design', 2)).toContain(tracks);
    const finalReview = f.fresh[6].wire as { body: { instructions: string; input: { content: { text: string }[] }[] } };
    const { candidateSha, contextSha, context } = JSON.parse(finalReview.body.input[0].content[0].text);
    expect(finalReview.body.instructions).toContain('context.locationsOpeningState.drawing');
    expect(context.locationsOpeningState).toMatchObject({ sha256: projection.sha256,
      later: [{ id: 'yard', pages: [2], evidence: { pageNumber: 2, quote: tracks } }] });
    expect(JSON.stringify(context.locationsOpeningState.drawing)).not.toContain(tracks);
    expect(candidateSha).toBe(assetBytesSha256(f.correction));
    expect(contextSha).toBe(lastLocations().contextSha);
  });

  it('refuses a forged early frame before drawing or asking the sheet judge', async () => {
    const f = await fixture('pass', 'pass', { opening: 'invalid' });
    await expect(f.run()).rejects.toThrow('engine_locations_opening_state_invalid');
    expect(steps(f.fresh)).toEqual(newSteps.slice(0, 3));
    expect(stages.pages).not.toHaveBeenCalled();
  });

  it('adds exactly one allowance to the existing profile and requires it at admission', () => {
    expect(engineOrderSteps(openingPolicy)).toEqual([...engineOrderSteps(locationOnlyPolicy), LOCATION_STATE_PLAN_STEP]);
    const a = engineCustomerAuthority('synthetic_order', opts, hash('d'), openingPolicy);
    expect(engineOrderAuthoritySchema.safeParse({ ...a, locationsSheetDirectionPolicy: LOCATIONS_SHEET_DIRECTION_V2 }).success).toBe(false);
    expect(engineOrderAuthoritySchema.safeParse({ ...a, budget: { ...a.budget, steps: engineOrderSteps(locationOnlyPolicy) } }).success).toBe(false);
    expect(engineOrderAuthoritySchema.safeParse({ ...a, budget: { ...a.budget, maximumCalls: a.budget.steps.length - 1 } }).success).toBe(false);
  });
});
