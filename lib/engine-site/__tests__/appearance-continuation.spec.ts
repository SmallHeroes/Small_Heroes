import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalHash } from '@/lib/canonical-json';
import { QUALITY_CATEGORIES, previewQualityContextSha } from '@/lib/local-preview-quality';
import { LANDMARK_DESIGN_HEAD_VERSION, assessAuditionReview, bindLandmarkReviewCatalogue } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { LANDMARK_REVIEW_CATALOGUE, LANDMARK_REVIEW_CONTINUATION_HOLD_OUTPUT, SAVED_PAGE_HOLD_OUTPUT, SAVED_PAGE_RECOVERY } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { STORYBOARD_BOOK_CHECKS, STORYBOARD_FRAME_CHECKS } from '@/lib/personal-wizard/storyboard';
import type { SimpleStoryboardDiagnosticCall } from '@/lib/personal-wizard/simple-storyboard-diagnostic';
import { engineTestDb } from './engine-test-db';
import { syntheticEngineActivationEnv, syntheticEngineOrderInput, syntheticEngineQaEnv, syntheticQaOrigin } from './synthetic-order';
import { prepareEngineOrder, resolveEngineWizardOptions } from '../personal-orders';
import { startEnginePersonalJob } from '../personal-jobs';
import { authorityDigest, ENGINE_SAVED_PAGE_HELD, ENGINE_STORYBOARD_PREPARATION_REFUSED, STORYBOARD_APPEARANCE_SOURCE } from '../contract';
import { activateEngineAppearanceContinuation } from '../appearance-continuation';
import { APPEARANCE_CONTINUATION, APPEARANCE_CONTINUATION_SLOTS, APPEARANCE_PARENT_DIAGNOSIS, APPEARANCE_PARENT_STEPS } from '../appearance-continuation-policy';
import { readAppearanceContinuationRecord } from '../appearance-continuation-record';
import { confirmEngineQaFakePayment, matchesEngineQaQueuePayment } from '../qa-fake-payment';
import { inspectEngineOrderMeter, readEngineCallResult, reserveEngineCall, settleEngineCall } from '../order-meter';
import { parseEngineCheckpoint, recoverableResponseFailure } from '../durable-worker';
import { assetBytesSha256, persistEnginePrivateAsset } from '../private-assets';
import type { EnginePrivateStorage } from '../private-storage';
import { enginePolicyDigest, type EngineSpendPolicy } from '../platform-policy';
import { storyContinuationLedgerPin } from '../story-continuation-record';
import { withStoryboardAppearanceSource } from '../storyboard-appearance-source';
import { ENGINE_HOSTED_SHEET_REPAIR } from '../hosted-entities-policy';
import { ENGINE_HOSTED_LOCATIONS_REPAIR, LOCATIONS_SHEET_DIRECTION_V3 } from '../hosted-locations-policy';
import { activateEngineLandmarkReviewContinuation } from '../landmark-review-continuation';
import { LANDMARK_REVIEW_CONTINUATION, LANDMARK_REVIEW_RETIRED_STEP, landmarkReviewSuccessorStep } from '../landmark-review-continuation-policy';
import { nativePlanningAuthority, readLandmarkReviewContinuationRecord } from '../landmark-review-continuation-record';
import { createNativeReviewCaller } from '../native-page-review';
import type { EngineProviderResult, EngineRuntime, PreparedEngineCall } from '../durable-worker';
import { activateEngineFrameReviewContinuation } from '../frame-review-continuation';
import { readFrameReviewContinuationRecord } from '../frame-review-continuation-record';
import { FRAME_REVIEW_HOLD_OUTPUT, FRAME_REVIEW_MATERIALITY, FRAME_REVIEW_RETIRED_STEP, frameReviewSuccessorStep } from '../frame-review-materiality';
import { activateQaFrameSweep } from '../qa-frame-sweep-continuation';
import { QA_FRAME_SWEEP_BOOK, QA_FRAME_SWEEP_COMPLETE, QA_FRAME_SWEEP_RECORD } from '../qa-frame-sweep-policy';
import { readQaFrameSweepRecord } from '../qa-frame-sweep-record';
import { activateQaFrameRepair } from '../qa-frame-repair-continuation';
import { readQaFrameRepairRecord } from '../qa-frame-repair-record';
import { qaFrameRepairCanDisplay, type QaFrameRepairTarget } from '../qa-frame-repair-policy';
import type { FrameSweepRow } from '@/lib/personal-wizard/frame-review-sweep';
import { FRAME_REVIEW_SWEEP } from '@/lib/personal-wizard/frame-review-sweep';
import { validateQaFrameSweepBook } from '../materialize';
import { engineFamilyBookReady, engineQaCanReadFrameSweep, loadEngineReaderBook } from '../reader';

const stores: Awaited<ReturnType<typeof engineTestDb>>[] = [];
afterEach(async () => { for (const s of stores.splice(0)) await s.pg.close(); vi.unstubAllEnvs(); });
const orderId = 'synthetic_order', sha = '2'.repeat(64);
const savedReview = {
  sourceDigest: 'a'.repeat(64), storyboardDigest: 'c'.repeat(64),
  bookChecks: STORYBOARD_BOOK_CHECKS.map(category => category === 'continuity' ? {
    category, verdict: 'uncertain', observation: 'Synthetic explicit wardrobe conflict in the anchor.',
    issues: [{ impact: 'identity', ref: 'cast:child', basis: 'contradiction', citation: '', whyNotMaterial: '', note: 'Synthetic shoes differ.' }],
  } : { category, verdict: 'supported', observation: 'Synthetic control.', issues: [] }),
  frames: Array.from({ length: 9 }, (_, pageNumber) => ({ pageNumber,
    checks: STORYBOARD_FRAME_CHECKS.map(category => ({ category, verdict: 'supported', observation: 'Synthetic control.', issues: [] })) })),
};
const policy: EngineSpendPolicy = {
  version: 'engine-site-spend-policy/v1', sourceRevision: 'a'.repeat(40), maximumMicroUsd: 12_000_000, maximumCalls: 121,
  approvalReference: 'test_only', approvedBy: 'synthetic', approvedAt: '2026-11-27T20:00:00.000Z',
  paidProviderActivation: 'owner_approved_live_personal_orders', qaWorkerDispatch: 'vercel-qa-queue/v1',
  engineProfile: { version: 'customer-current-engine/v9',
    imageModelPolicy: { version: 'image26-local-book/v1', model: 'gpt-image-2.6-sunburst', complexity: 'medium' },
    hostedLocationsRepairPolicy: ENGINE_HOSTED_LOCATIONS_REPAIR, locationsSheetDirectionPolicy: LOCATIONS_SHEET_DIRECTION_V3,
    hostedSheetRepairPolicy: ENGINE_HOSTED_SHEET_REPAIR, storyComparisonPolicy: 'story-comparison-impact/v1',
    storyContentRepairPolicy: 'story-content-repair/v2', storyComparisonOutputRetryPolicy: 'story-comparison-output-retry/v1',
    narrationRetryPolicy: 'narration-retry/v2', savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY },
};
async function setup() {
  const s = await engineTestDb(); stores.push(s);
  for (const [key, value] of Object.entries({ ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv() })) vi.stubEnv(key, value);
  vi.stubEnv('ENGINE_SITE_QA_PAYMENT', 'fake');
  const qa = prepareEngineOrder({ ...syntheticEngineOrderInput('dad_v2'), fictionalQa: true }, s.parent, resolveEngineWizardOptions());
  await s.pg.query('UPDATE "WizardSession" SET "sessionId"=$1,data=$2 WHERE id=$3',
    [qa.sessionId, JSON.stringify({ ...qa.snapshot, inputSha256: qa.inputSha256 }), 'synthetic_session']);
  await s.pg.exec('ALTER TABLE "Order" ADD COLUMN "paymentId" text, ADD COLUMN "userId" text, ADD COLUMN "selectedVoice" text, ADD COLUMN "checkoutAttemptToken" text, ADD COLUMN "checkoutAttemptAt" timestamptz');
  await s.pg.query('UPDATE "Order" SET status=$1,"paymentProvider"=NULL,"paymeTransactionId"=NULL,"userId"=$2,"selectedVoice"=$3,data=data || $4::jsonb WHERE id=$5',
    ['pending_payment', s.parent.id, 'dad_v2', JSON.stringify({ storySourceHash: qa.inputSha256, selectedVoice: 'dad_v2' }), orderId]);
  const payment = { version: 'vercel-qa-queue/v1' as const, deploymentId: 'dpl_syntheticOld', policySha256: enginePolicyDigest(policy) };
  await confirmEngineQaFakePayment(s.db, orderId, s.parent.id, payment);
  await startEnginePersonalJob(s.db, orderId, policy);
  const checkpoint = async () => parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId } }))!.pipelineCache);
  const parent = await checkpoint();
  const objects = new Map<string, Buffer>();
  const storage: EnginePrivateStorage = { async put(key, bytes) { objects.set(key, Buffer.from(bytes)); },
    async read(key) { return objects.get(key)!; }, async sign() { throw Error('not_used'); } };
  for (const step of APPEARANCE_PARENT_STEPS) {
    const wireSha256 = canonicalHash({ step, synthetic: true });
    const slot = parent.authority.budget.steps.find(entry => entry.id === step)!;
    await reserveEngineCall(s.db, { authority: parent.authority, call: { step, wireSha256, maximumMicroUsd: slot.maximumMicroUsd } });
    const saved = { wireSha256, completed: true, result: {
      output: step === 'prep_child_bound_review' ? savedReview : { synthetic: true }, raw: {}, estimatedMicroUsd: 12,
    } };
    const asset = await persistEnginePrivateAsset(s.db, storage, { ownerId: parent.ownerId, draftId: parent.draftId, orderId, kind: 'receipt',
      contentType: 'application/json' }, Buffer.from(JSON.stringify(saved)));
    await settleEngineCall(s.db, { authority: parent.authority, step, wireSha256, completed: true, estimatedMicroUsd: 12,
      receiptSha256: canonicalHash(saved), privateResultAssetId: asset.assetId });
    parent.calls[step] = { wireSha256, resultAssetId: asset.assetId, requestAssetId: asset.assetId, settled: true, polls: 0, deadlineAt: Date.now() };
  }
  parent.phase = 'operator';
  parent.failure = { version: 'engine-failure-diagnosis/v1', chain: [
    { name: 'EngineSiteError', code: ENGINE_STORYBOARD_PREPARATION_REFUSED }, { name: 'Error', code: APPEARANCE_PARENT_DIAGNOSIS },
  ] };
  await s.db.order.update({ where: { id: orderId }, data: { status: 'needs_human_qa', manualReviewRequired: true,
    deliveryHoldReason: 'engine_site_hold:infrastructure', lastError: ENGINE_STORYBOARD_PREPARATION_REFUSED } });
  await s.db.generationJob.update({ where: { orderId }, data: { currentStage: 'engine_site_operator', pipelineCache: { engineSite: parent } } });
  const ledger = () => s.db.atomicOperationReceipt.findMany({ where: { orderId, kind: { in: ['engine_site_call_claim_v1', 'engine_site_call_result_v1'] } } });
  const history = await ledger(), oldLedger = storyContinuationLedgerPin(history);
  const next: EngineSpendPolicy = { ...policy, sourceRevision: 'b'.repeat(40),
    engineProfile: { ...policy.engineProfile!, storyboardAppearanceSource: STORYBOARD_APPEARANCE_SOURCE } };
  vi.stubEnv('ENGINE_SITE_SOURCE_REVISION', next.sourceRevision);
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA', next.sourceRevision);
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticNew');
  vi.stubEnv('GENERATION_SECRET', 'SYNTHETIC_ONLY');
  vi.stubEnv('ENGINE_SITE_SPEND_POLICY', JSON.stringify(next));
  const grant = { version: APPEARANCE_CONTINUATION, orderId, sourceRevision: next.sourceRevision,
    expectedDeliveryFence: (await s.db.order.findUniqueOrThrow({ where: { id: orderId } })).deliveryFenceVersion,
    parentAuthoritySha256: authorityDigest(parent.authority), parentCheckpointSha256: canonicalHash(parent),
    parentLedgerSha256: oldLedger, originalPaymentSha256: canonicalHash(payment), boundReviewSha256: canonicalHash(savedReview),
    approvedReviewSha256: sha, expiresAt: Date.now() + 120_000 };
  const configure = (value = grant) => vi.stubEnv('ENGINE_SITE_QA_APPEARANCE_CONTINUATION', JSON.stringify(value));
  configure();
  const activate = (actor = s.parent.id) => activateEngineAppearanceContinuation(s.db, () => storage, orderId, actor, syntheticQaOrigin);
  return { ...s, storage, parentCheckpoint: parent, checkpoint, payment, oldLedger, ledger, grant, configure, activate };
}

describe('description-bound storyboard planning and continuation', () => {
  it.each(['storyboard', 'review'] as const)('puts the frozen appearance in the %s call and preserves older and photo calls', stage => {
    const call = { stage, input: '{"story":{"pages":[]}}', instructions: 'Original compiler instructions.' } as SimpleStoryboardDiagnosticCall;
    const appearance = { kind: 'description' as const, description: 'חולצה ירוקה ונעלי ספורט צהובות' };
    const opted = { storyboardAppearanceSource: STORYBOARD_APPEARANCE_SOURCE };
    expect(withStoryboardAppearanceSource(call, {}, appearance)).toBe(call);
    expect(withStoryboardAppearanceSource(call, opted, { kind: 'private_photo' })).toBe(call);
    const updated = withStoryboardAppearanceSource(call, opted, appearance);
    expect(JSON.parse(updated.input)).toEqual({ story: { pages: [] }, parentAppearance: { version: STORYBOARD_APPEARANCE_SOURCE, description: appearance.description } });
    expect(updated.instructions).toContain(stage === 'storyboard' ? 'Fill only unspecified wardrobe details' : 'identity finding on cast:child');
  });

  it('opens exactly one successor under the original budget, without replaying a paid slot or changing the frozen history', async () => {
    const s = await setup(), start = await s.activate();
    expect(await s.activate()).toEqual(start);
    expect(await matchesEngineQaQueuePayment(s.db, orderId, start.dispatch)).toBe(true);
    expect(await matchesEngineQaQueuePayment(s.db, orderId, s.payment)).toBe(false);
    expect(storyContinuationLedgerPin(await s.ledger())).toBe(s.oldLedger);
    const successor = await s.checkpoint();
    expect(successor.appearanceParentAuthority).toEqual(s.parentCheckpoint.authority);
    expect(successor.calls).toEqual(s.parentCheckpoint.calls);
    expect(successor.authority.budget).toMatchObject({ maximumCalls: 121, maximumMicroUsd: 12_000_000 });
    expect(successor.authority.budget.steps).toHaveLength(121);
    expect(await readEngineCallResult(s.db, successor.authority, 'prep_child_bound_review'))
      .toMatchObject({ estimatedMicroUsd: 12, authoritySha256: authorityDigest(s.parentCheckpoint.authority) });
    const old = s.parentCheckpoint.authority.budget.steps.find(slot => slot.id === 'page_0_0')!;
    await expect(reserveEngineCall(s.db, { authority: s.parentCheckpoint.authority,
      call: { step: old.id, wireSha256: sha, maximumMicroUsd: old.maximumMicroUsd } }))
      .rejects.toThrow('engine_appearance_continuation_parent_closed');
    const fresh = successor.authority.budget.steps.find(slot => slot.id === APPEARANCE_CONTINUATION_SLOTS.initial_storyboard)!;
    expect(await reserveEngineCall(s.db, { authority: successor.authority,
      call: { step: fresh.id, wireSha256: sha, maximumMicroUsd: fresh.maximumMicroUsd } })).toMatchObject({ dispatchGranted: true });
    expect(await inspectEngineOrderMeter(s.db, successor.authority)).toMatchObject({ logicalCalls: 11, pendingCalls: 1, knownEstimateMicroUsd: 120 });
  });

  it('refuses a different operator, different saved review, and an expired grant with no change to the order', async () => {
    const s = await setup();
    await expect(s.activate('wrong_actor')).rejects.toThrow('engine_appearance_continuation_unavailable');
    s.configure({ ...s.grant, boundReviewSha256: '0'.repeat(64) });
    await expect(s.activate()).rejects.toThrow('engine_appearance_continuation_evidence_changed');
    s.configure({ ...s.grant, expiresAt: Date.now() - 1 });
    await expect(s.activate()).rejects.toThrow('engine_appearance_continuation_unavailable');
    expect(await readAppearanceContinuationRecord(s.db, orderId)).toBeNull();
    expect(await s.checkpoint()).toEqual(s.parentCheckpoint);
    expect(storyContinuationLedgerPin(await s.ledger())).toBe(s.oldLedger);
  });
});

const firstFrameBytes = Buffer.from('synthetic original frame');

async function heldLandmarkPage() {
  const s = await setup();
  const previous = await s.activate(), cp = await s.checkpoint();
  const admitted = (await s.db.order.findUniqueOrThrow({ where: { id: orderId } })).deliveryFenceVersion;
  const write = async (value: unknown) => (await persistEnginePrivateAsset(s.db, s.storage, {
    orderId, ownerId: cp.ownerId, draftId: cp.draftId, kind: 'receipt', contentType: 'application/json',
  }, Buffer.from(JSON.stringify(value)))).assetId;
  const kind = { id: 'f1', aspect: 'kind', text: 'channel', clause: 'channel', decisive: true } as const;
  const landmarks = [{ id: 'stream', plannedVisible: true, features: [kind,
    { id: 'f2', aspect: 'distinction', text: 'short crescent', clause: 'short crescent', decisive: true } as const] },
  { id: 'ditch', plannedVisible: false, features: [kind] }];
  const instances = { version: 'instance-distinction/v1', entities: [
    { id: 'stream', kind: 'channel', distinction: 'short crescent', state: 'visible' },
    { id: 'ditch', kind: 'channel', distinction: 'square outline', state: 'offstage' },
  ], populations: [] };
  const context = { version: 'audition-page-context/v7', packet: { pageNumber: 1 },
    landmarkTopology: 'landmark-topology/v2', landmarkCoverage: 'landmark-candidate-coverage/v1',
    landmarkDesignHead: LANDMARK_DESIGN_HEAD_VERSION, instanceDistinction: 'instance-distinction/v1',
    anatomy: { version: 'audition-structural-anatomy/v2', castIds: [] },
    requirementIds: ['landmark_unique:stream', 'landmark_unique:ditch', 'safety'],
    checks: { uniqueLandmarks: landmarks, castIdentity: [], instances } };
  const contextSha = previewQualityContextSha(context), candidateSha = assetBytesSha256(firstFrameBytes);
  const review = {
    candidateSha, contextSha, checks: QUALITY_CATEGORIES.map(category => ({ category, verdict: 'pass',
      observation: 'Synthetic already-bound test observation.', correction: '', issues: [] })),
    anatomy: { version: 'audition-structural-anatomy/v2', actors: [] },
    landmarkInventory: {
      objects: [{ objectId: 'o1', region: 'upper left', description: 'A short crescent channel.', quadrants: ['top_left'] }],
      landmarks: [
        { landmarkId: 'stream', candidates: [{ objectId: 'o1', association: 'this_landmark', evidence: 'Its channel has a crescent.',
          featureChecks: [{ featureId: 'f1', observed: 'matches' }, { featureId: 'f2', observed: 'matches' }] }] },
        { landmarkId: 'ditch', candidates: [{ objectId: 'o1', association: 'set_dressing', evidence: 'There is no square outline.',
          featureChecks: [{ featureId: 'f1', observed: 'matches' }] }] },
      ],
      topology: {
        version: 'landmark-topology/v2', relations: [], bindings: [
          { landmarkId: 'stream', objectId: 'o1', sourceKind: 'channel', extent: 'whole_instance', evidence: 'One visible crescent channel.' },
          { landmarkId: 'ditch', objectId: 'o1', sourceKind: 'channel', extent: 'not_instance', evidence: 'Visible outline is not square.' },
        ],
        coverage: { version: 'landmark-candidate-coverage/v1', populations: [], scans: ['top_left','top_right','bottom_left','bottom_right'].map(quadrant => ({
          quadrant, status: 'complete', unresolvedReason: 'none', objectIds: quadrant === 'top_left' ? ['o1'] : [],
          populationIds: [], uncertainLandmarkIds: [], evidence: 'Synthetic complete visual region.',
        })) },
      },
    },
  };
  const malformedId = structuredClone(review);
  malformedId.landmarkInventory.landmarks[1].candidates[0].featureChecks.push({ featureId: 'bad_id', observed: 'contradicted' });
  const reviewInput = { candidateSha, contextSha, context };
  for (const [step, output] of [
    ['page_0_0', { imageSha: sha }], ['page_1_0', { imageSha: candidateSha }],
    ['page_1_0_qa', malformedId], ['page_1_0_qa2', review],
  ] as const) {
    const wire = { step, body: { input: [{ content: [{ text: JSON.stringify(reviewInput) }] }] } };
    const wireSha256 = canonicalHash(wire), maximumMicroUsd = cp.authority.budget.steps.find(slot => slot.id === step)!.maximumMicroUsd;
    const call = { step, wireSha256, maximumMicroUsd };
    const requestAssetId = await write({ authoritySha256: authorityDigest(cp.authority), wire, call });
    await reserveEngineCall(s.db, { authority: cp.authority, call });
    const result = { wireSha256, completed: true, result: { output, raw: {}, estimatedMicroUsd: 13, usable: true } };
    const resultAssetId = await write(result);
    await settleEngineCall(s.db, { authority: cp.authority, step, wireSha256, completed: true,
      estimatedMicroUsd: 13, receiptSha256: canonicalHash(result), privateResultAssetId: resultAssetId });
    cp.calls[step] = { requestAssetId, wireSha256, resultAssetId, settled: true, deadlineAt: Date.now() + 1000, polls: 0 };
  }
  const hold = { version: SAVED_PAGE_RECOVERY, pageNumber: 1, attempts: 1, reason: 'unusable_evidence',
    candidateSha, rechecked: true, reviewEndedAtOutputLimit: false, requirements: [] };
  const source = { synthetic: 'accepted manuscript and board' };
  cp.outputs = { prepared_source: await write(source), [SAVED_PAGE_HOLD_OUTPUT]: await write(hold),
    native_page_0: await write({ pageNumber: 0, status: 'qa_supported', chosen: { candidate: { imageName: 'page_0_0.png', imageSha: sha } } }) };
  cp.phase = 'operator';
  cp.failure = { version: 'engine-failure-diagnosis/v1', chain: [{ name: 'EngineSiteError', code: ENGINE_SAVED_PAGE_HELD }] };
  await s.db.order.update({ where: { id: orderId }, data: { status: 'needs_human_qa', manualReviewRequired: true,
    deliveryHoldReason: 'engine_site_hold:infrastructure', lastError: ENGINE_SAVED_PAGE_HELD } });
  await s.db.generationJob.update({ where: { orderId }, data: { currentStage: 'engine_site_operator', pipelineCache: { engineSite: cp } } });
  const ledgerPin = storyContinuationLedgerPin(await s.ledger());
  const next: EngineSpendPolicy = { ...policy, sourceRevision: 'c'.repeat(40),
    engineProfile: { ...policy.engineProfile!, storyboardAppearanceSource: STORYBOARD_APPEARANCE_SOURCE, landmarkReviewCatalogue: LANDMARK_REVIEW_CATALOGUE } };
  vi.stubEnv('ENGINE_SITE_SOURCE_REVISION', next.sourceRevision);
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA', next.sourceRevision);
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticCatalogue');
  vi.stubEnv('ENGINE_SITE_SPEND_POLICY', JSON.stringify(next));
  const grant = { version: LANDMARK_REVIEW_CONTINUATION, orderId, sourceRevision: next.sourceRevision, pageNumber: 1,
    expectedDeliveryFence: admitted, candidateSha, parentContextSha: contextSha,
    parentAuthoritySha256: authorityDigest(cp.authority), parentCheckpointSha256: canonicalHash(cp), parentLedgerSha256: ledgerPin,
    originalPaymentSha256: canonicalHash(s.payment), preparedSourceSha256: canonicalHash(source), savedPageHoldSha256: canonicalHash(hold),
    approvedReviewSha256: sha, expiresAt: Date.now() + 120_000, historicalSteps: Object.keys(cp.calls).sort() };
  const configure = (value = grant) => vi.stubEnv('ENGINE_SITE_QA_LANDMARK_REVIEW_CONTINUATION', JSON.stringify(value));
  configure();
  const activate = () => activateEngineLandmarkReviewContinuation(s.db, () => s.storage, orderId, s.parent.id, syntheticQaOrigin);
  return { ...s, context, contextSha, landmarks, instances, review, cp, grant, activate, configure, previous, ledgerPin };
}

describe('a diagnosed landmark catalogue mismatch on a saved image', () => {
  it('preserves both old authorities and allows one freshly bound review under the same meter', async () => {
    const s = await heldLandmarkPage();
    s.configure({ ...s.grant, parentContextSha: '0'.repeat(64) });
    await expect(s.activate()).rejects.toThrow('engine_landmark_review_continuation_evidence_changed');
    expect(await readLandmarkReviewContinuationRecord(s.db, orderId)).toBeNull();
    s.configure();
    const activated = await s.activate();
    expect(await s.activate()).toEqual(activated);
    expect(await matchesEngineQaQueuePayment(s.db, orderId, s.previous.dispatch)).toBe(false);
    expect(await matchesEngineQaQueuePayment(s.db, orderId, activated.dispatch)).toBe(true);
    expect(storyContinuationLedgerPin(await s.ledger())).toBe(s.ledgerPin);
    const successor = await s.checkpoint();
    expect(successor.calls).toEqual(s.cp.calls);
    expect(successor.outputs).toEqual(s.cp.outputs);
    expect(successor.authority.budget.steps).toHaveLength(121);
    expect(successor.authority.budget.steps.some(slot => slot.id === LANDMARK_REVIEW_RETIRED_STEP)).toBe(false);
    expect(nativePlanningAuthority(successor, 'page_1_0')).toEqual(s.cp.authority);
    expect(await readEngineCallResult(s.db, successor.authority, 'story_author')).toMatchObject({
      estimatedMicroUsd: 12, authoritySha256: authorityDigest(s.parentCheckpoint.authority) });
    expect(await readEngineCallResult(s.db, successor.authority, 'page_1_0_qa')).toMatchObject({
      estimatedMicroUsd: 13, authoritySha256: authorityDigest(s.cp.authority) });
    await expect(reserveEngineCall(s.db, { authority: s.cp.authority, call: { step: 'page_1_1', wireSha256: sha,
      maximumMicroUsd: s.cp.authority.budget.steps.find(slot => slot.id === 'page_1_1')!.maximumMicroUsd } }))
      .rejects.toThrow('engine_landmark_review_continuation_parent_closed');
    const fresh: PreparedEngineCall[] = [];
    const deny = (): never => { throw Error('test_provider_forbidden'); };
    const caller = createNativeReviewCaller({ checkpoint: successor, signal: new AbortController().signal,
      async call(plan: PreparedEngineCall) { fresh.push(plan); return { output: 'synthetic admission only' }; } } as unknown as EngineRuntime,
    { fetch: deny, openAIKey: deny, anthropicKey: deny });
    await expect(caller('page_1_0_qa', { model: 'gpt-6.1-sol', store: false, service_tier: 'default',
      reasoning: { effort: 'medium' }, instructions: 'Synthetic', input: '{}', max_output_tokens: 400,
      text: { format: { type: 'json_schema', name: 'synthetic', strict: true,
        schema: { type: 'object', additionalProperties: false, properties: {}, required: [] } } } }, 'page'))
      .resolves.toBe('synthetic admission only');
    expect(fresh).toHaveLength(1);
    expect(fresh[0].call.step).toBe(landmarkReviewSuccessorStep(1));
    const first = await reserveEngineCall(s.db, { authority: successor.authority, call: fresh[0].call });
    expect(first.dispatchGranted).toBe(true);
    expect((await reserveEngineCall(s.db, { authority: successor.authority, call: fresh[0].call })).dispatchGranted).toBe(false);
    expect(await inspectEngineOrderMeter(s.db, successor.authority)).toMatchObject({ logicalCalls: 15, pendingCalls: 1, knownEstimateMicroUsd: 172 });
  });

  it('requires a genuine new binding and typed evidence for the missing offstage feature', async () => {
    const s = await heldLandmarkPage();
    const aligned = bindLandmarkReviewCatalogue(s.landmarks, s.instances.entities);
    expect(aligned[0]).toBe(s.landmarks[0]);
    expect(aligned[1]).toMatchObject({ plannedVisible: false, features: [s.landmarks[1].features[0],
      { id: 'f2', decisive: true, aspect: 'distinction', text: 'square outline' }] });
    const nextContext = { ...s.context, landmarkReviewCatalogue: LANDMARK_REVIEW_CATALOGUE,
      checks: { ...s.context.checks, uniqueLandmarks: aligned } };
    const nextSha = previewQualityContextSha(nextContext);
    const fresh = structuredClone(s.review);
    const assess = (raw: unknown) => assessAuditionReview(raw, s.grant.candidateSha, nextSha, s.context.requirementIds,
      aligned, 'landmark-topology/v2', [], 'instance-distinction/v1');
    expect(() => assess(fresh)).toThrow();
    fresh.contextSha = nextSha;
    fresh.landmarkInventory.landmarks[1].candidates[0].featureChecks.push({ featureId: 'f2', observed: 'contradicted' });
    expect(assess(fresh).assessment.landmarks?.find(l => l.landmarkId === 'ditch')).toMatchObject({ instances: 0, topologyUncertain: false });
    fresh.landmarkInventory.landmarks[1].candidates[0].featureChecks[1].observed = 'not_visible';
    expect(() => assess(fresh)).toThrow('Unusable typed landmark topology');
  });
});

it.each(['same', 'unusable', 'different', 'foreign', 'missing', 'sweep', 'repair'] as const)(
  'atomically authenticates both frame reviews before one fresh call (%s earlier evidence)', async earlier => {
  const s = await heldLandmarkPage(), catalogue = await s.activate(), cp = await s.checkpoint();
  const write = async (value: unknown) => (await persistEnginePrivateAsset(s.db, s.storage, {
    orderId, ownerId: cp.ownerId, draftId: cp.draftId, kind: 'receipt', contentType: 'application/json',
  }, Buffer.from(JSON.stringify(value)))).assetId;
  const pixels = Buffer.from('synthetic corrected image bytes'), candidateSha = assetBytesSha256(pixels), b64 = pixels.toString('base64');
  const requirement = 'moment_requirement:0';
  const context = { ...s.context, requirementIds: [...s.context.requirementIds, requirement],
    packet: { ...s.context.packet, moment: { requirements: [{ kind: 'show' }] } },
    checks: { ...s.context.checks, uniqueLandmarks: bindLandmarkReviewCatalogue(s.landmarks, s.instances.entities) } };
  const parentContextSha = previewQualityContextSha(context);
  const assessment = structuredClone(s.review);
  assessment.candidateSha = candidateSha;
  assessment.contextSha = parentContextSha;
  const props = assessment.checks.find(check => check.category === 'props')!;
  Object.assign(props, { verdict: 'defect', correction: 'Correct this proportion.',
    issues: [{ impact: 'story', requirement, note: 'Synthetic proportion in the existing frame.' }] });
  const offstage = assessment.landmarkInventory.landmarks[1].candidates[0];
  offstage.featureChecks.push({ featureId: 'f2', observed: 'contradicted' });
  const firstAssessment = structuredClone(assessment);
  firstAssessment.candidateSha = earlier === 'foreign' ? '0'.repeat(64) : s.grant.candidateSha;
  if (earlier === 'different') Object.assign(firstAssessment.checks.find(check => check.category === 'props')!, {
    issues: [{ impact: 'continuity', requirement, note: 'A different classification of the earlier finding.' }],
  });
  const firstStep = landmarkReviewSuccessorStep(1);
  const identity = { status: 'passed', sameChild: true, subjectVisible: true, reasonCode: 'same_child', threshold: 0.70, resemblanceScore: 0.93 };
  for (const [step, output] of [
    [firstStep, earlier === 'unusable' ? { synthetic: true } : firstAssessment], ['page_1_0_identity', identity],
    ['page_1_1', { b64, imageSha: candidateSha }], ['page_1_1_qa', assessment], ['page_1_1_identity', identity],
  ] as const) {
    if (step === firstStep && earlier === 'missing') continue;
    const isFirst = step === firstStep, inputSha = isFirst ? s.grant.candidateSha : candidateSha;
    const wire = { authoritySha256: authorityDigest(cp.authority), step: isFirst ? 'page_1_0_qa' : step,
      body: { model: 'gpt-6.1-sol', service_tier: 'default', reasoning: { effort: 'medium' }, input: [{ content: [
      { type: 'input_text', text: JSON.stringify({ candidateSha: inputSha, contextSha: parentContextSha, context }) },
      { type: 'input_image', image_url: `data:image/png;base64,${isFirst ? firstFrameBytes.toString('base64') : b64}` },
    ] }] } };
    const wireSha256 = canonicalHash(wire), maximumMicroUsd = cp.authority.budget.steps.find(slot => slot.id === step)!.maximumMicroUsd;
    const call = { step, wireSha256, maximumMicroUsd };
    const requestAssetId = await write({ authoritySha256: authorityDigest(cp.authority), wire, call });
    await reserveEngineCall(s.db, { authority: cp.authority, call });
    const estimatedMicroUsd = isFirst || step === 'page_1_1_qa' ? 500 : 13;
    const raw = { model: 'gpt-6.1-sol', status: 'completed', service_tier: 'default', output_text: JSON.stringify(output),
      usage: { input_tokens: 100, output_tokens: 30 } };
    const receipt = { wireSha256, completed: true, result: { output, raw, estimatedMicroUsd, usable: true } };
    const resultAssetId = await write(receipt);
    await settleEngineCall(s.db, { authority: cp.authority, step, wireSha256, completed: true, estimatedMicroUsd,
      receiptSha256: canonicalHash(receipt), privateResultAssetId: resultAssetId });
    cp.calls[step] = { requestAssetId, wireSha256, resultAssetId, settled: true, deadlineAt: Date.now() + 1000, polls: 0 };
  }
  const hold = { version: SAVED_PAGE_RECOVERY, pageNumber: 1, attempts: 2, reason: 'edit_exhausted', candidateSha,
    rechecked: false, reviewEndedAtOutputLimit: false, requirements: [requirement] };
  cp.outputs[LANDMARK_REVIEW_CONTINUATION_HOLD_OUTPUT] = await write(hold);
  cp.outputs.page_retry_1 = await write({ contextSha: parentContextSha, parentImageSha: s.grant.candidateSha,
    decision: { action: 'edit_once', requirements: [requirement] } });
  cp.phase = 'operator';
  cp.failure = { version: 'engine-failure-diagnosis/v1', chain: [{ name: 'EngineSiteError', code: ENGINE_SAVED_PAGE_HELD }] };
  await s.db.order.update({ where: { id: orderId }, data: { status: 'needs_human_qa', manualReviewRequired: true,
    deliveryHoldReason: 'engine_site_hold:infrastructure', lastError: ENGINE_SAVED_PAGE_HELD } });
  await s.db.generationJob.update({ where: { orderId }, data: { currentStage: 'engine_site_operator', pipelineCache: { engineSite: cp } } });
  const parentLedgerSha256 = storyContinuationLedgerPin(await s.ledger());
  const next: EngineSpendPolicy = { ...policy, sourceRevision: 'd'.repeat(40), engineProfile: { ...policy.engineProfile!,
    storyboardAppearanceSource: STORYBOARD_APPEARANCE_SOURCE, landmarkReviewCatalogue: LANDMARK_REVIEW_CATALOGUE,
    frameReviewMateriality: FRAME_REVIEW_MATERIALITY } };
  vi.stubEnv('ENGINE_SITE_SOURCE_REVISION', next.sourceRevision);
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA', next.sourceRevision);
  vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticFrameReview');
  vi.stubEnv('ENGINE_SITE_SPEND_POLICY', JSON.stringify(next));
  const grant = { version: FRAME_REVIEW_MATERIALITY, orderId, sourceRevision: next.sourceRevision, pageNumber: 1, candidateSha,
    expectedDeliveryFence: (await s.db.order.findUniqueOrThrow({ where: { id: orderId } })).deliveryFenceVersion,
    parentContextSha, requirement, parentAuthoritySha256: authorityDigest(cp.authority), parentCheckpointSha256: canonicalHash(cp),
    parentLedgerSha256, originalPaymentSha256: canonicalHash(s.payment), savedPageHoldSha256: canonicalHash(hold),
    approvedReviewSha256: sha, expiresAt: Date.now() + 120_000, historicalSteps: Object.keys(cp.calls).sort() };
  const configure = (overrides = {}) => vi.stubEnv('ENGINE_SITE_QA_FRAME_REVIEW_CONTINUATION', JSON.stringify({ ...grant, ...overrides }));
  // Model a transaction pooler that expires overlapping reads of this order's locked row.
  // The real SQL still runs for admitted transactions.
  let orderTransactionOpen = false;
  const activationDb = earlier === 'same' ? new Proxy(s.db, {
    get(target, key, receiver) {
      const method = Reflect.get(target, key, receiver);
      if (key !== '$transaction') return method;
      return async (...args: unknown[]) => {
        if (orderTransactionOpen) throw Object.assign(new Error('Synthetic same-order lock timeout'), { code: 'P2028' });
        orderTransactionOpen = true;
        try { return await Reflect.apply(method, target, args); }
        finally { orderTransactionOpen = false; }
      };
    },
  }) : s.db;
  const activate = (actor = s.parent.id) => activateEngineFrameReviewContinuation(activationDb, () => s.storage, orderId, actor, syntheticQaOrigin);
  if (earlier !== 'same' && earlier !== 'sweep' && earlier !== 'repair') {
    configure();
    await expect(activate()).rejects.toThrow(earlier === 'missing'
      ? 'engine_frame_review_continuation_hold_changed' : 'engine_frame_review_continuation_evidence_changed');
    expect(await readFrameReviewContinuationRecord(s.db, orderId)).toBeNull();
    expect(await s.checkpoint()).toEqual(cp);
    expect(storyContinuationLedgerPin(await s.ledger())).toBe(parentLedgerSha256);
    expect(await matchesEngineQaQueuePayment(s.db, orderId, catalogue.dispatch)).toBe(true);
    return;
  }
  configure({ parentLedgerSha256: 'f'.repeat(64) });
  await expect(activate()).rejects.toThrow('engine_frame_review_continuation_parent_ledger_changed');
  expect(await readFrameReviewContinuationRecord(s.db, orderId)).toBeNull();
  expect(await s.checkpoint()).toEqual(cp);
  configure();
  await expect(activate('another_operator')).rejects.toThrow('engine_frame_review_continuation_unavailable');
  const activated = await activate();
  expect(await activate()).toEqual(activated);
  expect(await matchesEngineQaQueuePayment(s.db, orderId, catalogue.dispatch)).toBe(false);
  expect(await matchesEngineQaQueuePayment(s.db, orderId, activated.dispatch)).toBe(true);
  expect(storyContinuationLedgerPin(await s.ledger())).toBe(parentLedgerSha256);
  const successor = await s.checkpoint();
  expect(successor.calls).toEqual(cp.calls);
  expect(successor.outputs).toEqual(cp.outputs);
  expect(successor.frameReviewParentAuthority).toEqual(cp.authority);
  expect(successor.authority.budget.steps).toHaveLength(121);
  expect(successor.authority.budget.steps.some(slot => slot.id === FRAME_REVIEW_RETIRED_STEP)).toBe(false);
  const older = cp.authority.budget.steps.find(slot => slot.id === 'page_2_0')!;
  await expect(reserveEngineCall(s.db, { authority: cp.authority, call: { step: older.id, wireSha256: sha, maximumMicroUsd: older.maximumMicroUsd } }))
    .rejects.toThrow('engine_frame_review_continuation_parent_closed');
  const fresh = { step: frameReviewSuccessorStep(1), wireSha256: sha, maximumMicroUsd: 600_000 };
  expect((await reserveEngineCall(s.db, { authority: successor.authority, call: fresh })).dispatchGranted).toBe(true);
  if (earlier === 'sweep' || earlier === 'repair') {
    // The previous continuation is fully metered. This exercise starts at a new held page, with the approved prefix.
    const secondPage = [0, 1].flatMap(a => ['', '_qa', '_identity'].map(tail => `page_2_${a}${tail}`));
    const savedSteps = [fresh.step, ...secondPage];
    for (const step of savedSteps) {
      const wireSha256 = step === fresh.step ? fresh.wireSha256 : canonicalHash(step);
      const maximumMicroUsd = successor.authority.budget.steps.find(slot => slot.id === step)!.maximumMicroUsd;
      if (step !== fresh.step) await reserveEngineCall(s.db, { authority: successor.authority, call: { step, wireSha256, maximumMicroUsd } });
      const receipt = { wireSha256, completed: true, result: { output: { sha: candidateSha }, raw: {}, estimatedMicroUsd: 10, usable: true } };
      const assetId = await write(receipt);
      await settleEngineCall(s.db, { authority: successor.authority, step, wireSha256, completed: true, estimatedMicroUsd: 10,
        receiptSha256: canonicalHash(receipt), privateResultAssetId: assetId });
      successor.calls[step] = { wireSha256, requestAssetId: assetId, resultAssetId: assetId, settled: true, deadlineAt: Date.now() + 1000, polls: 0 };
    }
    const nextHold = { ...hold, pageNumber: 2 };
    successor.outputs[FRAME_REVIEW_HOLD_OUTPUT] = await write(nextHold);
    successor.outputs.native_page_1 = await write({ pageNumber: 1, status: 'qa_supported' });
    successor.phase = 'operator';
    successor.failure = cp.failure;
    await s.db.order.update({ where: { id: orderId }, data: { status: 'needs_human_qa', manualReviewRequired: true,
      deliveryHoldReason: 'engine_site_hold:infrastructure', lastError: ENGINE_SAVED_PAGE_HELD } });
    await s.db.generationJob.update({ where: { orderId }, data: { currentStage: 'engine_site_operator', pipelineCache: { engineSite: successor } } });
    const heldOrder = await s.db.order.findUniqueOrThrow({ where: { id: orderId } });
    const history = storyContinuationLedgerPin(await s.ledger());
    const surveyPolicy = { ...next, sourceRevision: 'e'.repeat(40) };
    vi.stubEnv('ENGINE_SITE_SOURCE_REVISION', surveyPolicy.sourceRevision);
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', surveyPolicy.sourceRevision);
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticSweep');
    vi.stubEnv('ENGINE_SITE_SPEND_POLICY', JSON.stringify(surveyPolicy));
    const survey = { version: FRAME_REVIEW_SWEEP, orderId, sourceRevision: surveyPolicy.sourceRevision,
      pageNumber: 2, candidateSha, holdSha256: canonicalHash(nextHold), parentAuthoritySha256: authorityDigest(successor.authority),
      parentCheckpointSha256: canonicalHash(successor), parentLedgerSha256: history, originalPaymentSha256: canonicalHash(s.payment),
      historicalSteps: Object.keys(successor.calls).sort(), approvedReviewSha256: sha,
      expectedDeliveryFence: heldOrder.deliveryFenceVersion, expiresAt: Date.now() + 120_000 };
    const setSweep = (preset = survey) => vi.stubEnv('ENGINE_SITE_QA_FRAME_SWEEP', JSON.stringify(preset));
    const start = (actor = s.parent.id, origin = syntheticQaOrigin) => activateQaFrameSweep(s.db, () => s.storage, orderId, actor, origin);
    setSweep({ ...survey, holdSha256: sha });
    await expect(start()).rejects.toThrow('engine_qa_frame_sweep_parent_changed');
    setSweep();
    await expect(start('foreign_actor')).rejects.toThrow('engine_qa_frame_sweep_unavailable');
    await expect(start(s.parent.id, 'https://unrelated.example')).rejects.toThrow('engine_qa_frame_sweep_unavailable');
    expect(await readQaFrameSweepRecord(s.db, orderId)).toBeNull();
    const surveyActivation = await start();
    expect(await start()).toEqual(surveyActivation);
    expect((await s.db.atomicOperationReceipt.findMany({ where: { orderId, kind: QA_FRAME_SWEEP_RECORD } }))).toHaveLength(1);
    expect(await matchesEngineQaQueuePayment(s.db, orderId, activated.dispatch)).toBe(false);
    expect(await matchesEngineQaQueuePayment(s.db, orderId, surveyActivation.dispatch)).toBe(true);
    const current = await s.checkpoint();
    expect(current.phase).toBe('native');
    expect(current.calls).toEqual(successor.calls);
    expect(current.outputs).toEqual(successor.outputs);
    expect(current.qaFrameSweepParentAuthority).toEqual(successor.authority);
    expect(storyContinuationLedgerPin(await s.ledger())).toBe(history);
    const frameCall = (step: string, authority = current.authority) => reserveEngineCall(s.db, { authority,
      call: { step, wireSha256: canonicalHash(step), maximumMicroUsd: authority.budget.steps.find(slot => slot.id === step)!.maximumMicroUsd } });
    await expect(frameCall('page_3_0', successor.authority)).rejects.toThrow('engine_qa_frame_sweep_parent_closed');
    await expect(frameCall('page_3_1')).rejects.toThrow('engine_step_not_authorized');
    await expect(frameCall('page_3_0_qa2')).rejects.toThrow('engine_step_not_authorized');
    await expect(frameCall('page_2_0')).rejects.toThrow('engine_step_not_authorized');
    expect((await frameCall('page_3_0')).dispatchGranted).toBe(true);
    expect((await frameCall('page_3_0')).dispatchGranted).toBe(false);
    expect(await inspectEngineOrderMeter(s.db, current.authority)).toMatchObject({ knownEstimateMicroUsd: 1281, pendingCalls: 1 });
    const settle = async (step: string, result: EngineProviderResult) => {
      const wireSha256 = canonicalHash(step), completed = result.usable !== false;
      const receipt = { wireSha256, completed, result }, assetId = await write(receipt);
      const eligibility = recoverableResponseFailure(current.authority, step, completed, result, wireSha256);
      await settleEngineCall(s.db, { authority: current.authority, step, wireSha256, completed, estimatedMicroUsd: result.estimatedMicroUsd,
        receiptSha256: canonicalHash(receipt), privateResultAssetId: assetId, ...eligibility });
      current.calls[step] = { wireSha256, requestAssetId: assetId, resultAssetId: assetId, settled: true, deadlineAt: Date.now() + 1_000, polls: 0 };
      return readEngineCallResult(s.db, current.authority, step);
    };
    await settle('page_3_0', { output: {}, raw: {}, usable: true, estimatedMicroUsd: 30 });
    const filtered = { raw: { id: 'resp_filter', model: 'gpt-6.2-sol', service_tier: 'default', status: 'incomplete', error: null,
      incomplete_details: { reason: 'content_filter' }, max_output_tokens: 1000, usage: { input_tokens: 100, output_tokens: 100 } },
      output: null, estimatedMicroUsd: 1200, usable: false, sweepReviewFiltered: true as const };
    expect(recoverableResponseFailure(current.authority, 'page_3_0_qa', false, { ...filtered, estimatedMicroUsd: null })).toEqual({});
    expect(recoverableResponseFailure(current.authority, 'page_3_0_qa', false, { ...filtered, estimatedMicroUsd: 1199 })).toEqual({});
    expect(recoverableResponseFailure(current.authority, 'page_3_0_qa', false, { ...filtered, raw: { ...filtered.raw, id: 'foreign' } })).toEqual({});
    expect(recoverableResponseFailure(current.authority, 'page_2_0_qa', false, filtered)).toEqual({});
    expect(recoverableResponseFailure(current.authority, 'page_3_0_qa2', false, filtered)).toEqual({});
    expect(recoverableResponseFailure(successor.authority, 'page_3_0_qa', false, filtered)).toEqual({});
    expect((await frameCall('page_3_0_qa')).dispatchGranted).toBe(true);
    if (earlier === 'repair') await settle('page_3_0_qa', { output: {}, raw: {}, usable: true, estimatedMicroUsd: 1200 });
    else expect(await settle('page_3_0_qa', filtered)).toMatchObject({ completed: false, sweepReviewFiltered: true, estimatedMicroUsd: 1200 });
    expect(await inspectEngineOrderMeter(s.db, current.authority)).toMatchObject({
      blocked: false, failedCalls: earlier === 'repair' ? 0 : 1, pendingCalls: 0, unknownCalls: 0, knownEstimateMicroUsd: 2511,
    });
    expect((await frameCall('page_4_0_qa')).dispatchGranted).toBe(true);
    if (earlier === 'repair') await settle('page_4_0_qa', { output: {}, raw: {}, usable: true, estimatedMicroUsd: 1 });
    expect(engineQaCanReadFrameSweep(s.parent.id, syntheticQaOrigin)).toBe(true);
    expect(engineQaCanReadFrameSweep(s.parent.id, 'https://unrelated.example')).toBe(false);
    await expect(loadEngineReaderBook(s.db, s.storage, orderId, true)).rejects.toThrow('engine_reader_not_materialized');
    // A well-formed diagnostic stays within private QA even when all materialized assets exist.
    const image = { assetId: 'ca0336c8-544d-4475-802a-62db7bab2199', sha256: candidateSha };
    const report = Array.from({ length: 9 }, (_, n) => ({ pageNumber: n, contextSha: sha, image: { imageName: `page_${n}_${n === 2 ? 1 : 0}.png`, imageSha: candidateSha },
      withheld: false, status: n === 2 ? 'held' : 'qa_supported', attempts: Array.from({ length: n === 2 ? 2 : 1 }, (_, attempt) => ({
        attempt, status: n === 2 ? 'held' : 'qa_supported', imageSha: candidateSha, identityScore: 0.94, findings: [],
      })) }));
    const text = 'Synthetic text', textSha256 = assetBytesSha256(Buffer.from(text));
    const book = { version: 'engine-site-reader/v1', title: text, childName: s.prepared.snapshot.request.child.name, voiceId: 'dad_v2', pdf: image,
      pages: report.map(row => ({ pageNumber: row.pageNumber, text, image, audio: image, duration: 1.2 })),
      manifest: { version: 'engine-site-book/v1', orderId, authoritySha256: authorityDigest(current.authority), sourceSha256: sha,
        storyboardSha256: sha, imageQuality: current.authority.imageQuality, pdfSha256: candidateSha,
        pages: report.map(row => ({ pageNumber: row.pageNumber, textSha256, imageSha256: candidateSha, audioSha256: candidateSha })) } };
    const envelope = { version: FRAME_REVIEW_SWEEP, book, report };
    if (earlier === 'repair') Object.assign(report[3], { status: 'review_unusable', withheld: true,
      attempts: [{ attempt: 0, status: 'review_unusable', error: 'audition_review_landmark_topology', imageSha: candidateSha, identityScore: null, findings: [] }] });
    expect(() => validateQaFrameSweepBook({ checkpoint: current }, { ...envelope, report: report.slice(0, 8) })).toThrow();
    current.phase = 'operator';
    current.outputs[QA_FRAME_SWEEP_BOOK] = await write(envelope);
    await s.db.generationJob.update({ where: { orderId }, data: { currentStage: 'engine_site_operator', pipelineCache: { engineSite: current } } });
    await s.db.order.update({ where: { id: orderId }, data: { status: 'needs_human_qa', manualReviewRequired: true,
      deliveryHoldReason: 'engine_site_hold:infrastructure', lastError: QA_FRAME_SWEEP_COMPLETE } });
    await expect(loadEngineReaderBook(s.db, s.storage, orderId)).rejects.toThrow('engine_reader_not_materialized');
    const diagnostic = await loadEngineReaderBook(s.db, s.storage, orderId, true);
    expect(diagnostic.diagnostic).toEqual(report);
    expect(await engineFamilyBookReady(s.db, diagnostic)).toBe(false);
    expect((await start()).runnable).toBe(false);
    if (earlier === 'repair') {
      const pinned = await s.checkpoint(), originalRows = storyContinuationLedgerPin(await s.ledger());
      const order = await s.db.order.findUniqueOrThrow({ where: { id: orderId } });
      const nextPolicy = { ...surveyPolicy, sourceRevision: 'a'.repeat(40) };
      vi.stubEnv('ENGINE_SITE_SOURCE_REVISION', nextPolicy.sourceRevision);
      vi.stubEnv('VERCEL_GIT_COMMIT_SHA', nextPolicy.sourceRevision);
      vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'dpl_syntheticTargetedRepair');
      vi.stubEnv('ENGINE_SITE_SPEND_POLICY', JSON.stringify(nextPolicy));
      const repair = { version: 'qa-frame-repair/v1', orderId, sourceRevision: nextPolicy.sourceRevision,
        originalPaymentSha256: canonicalHash(s.payment), expectedDeliveryFence: order.deliveryFenceVersion,
        approvedReviewSha256: sha, expiresAt: Date.now() + 120_000, parentCheckpointSha256: canonicalHash(pinned),
        parentAuthoritySha256: authorityDigest(current.authority), parentBookSha256: canonicalHash(envelope),
        parentLedgerSha256: originalRows, historicalSteps: Object.keys(pinned.calls).sort(), targets: [
          { pageNumber: 2, action: 'edit_once', attempt: 2, candidateSha, contextSha: sha, closeContainers: ['jar'], comparisonPage: null },
          { pageNumber: 3, action: 'review_saved', attempt: 0, candidateSha, contextSha: sha, reviewError: 'audition_review_landmark_topology' },
        ] };
      const configureRepair = (override = {}) => vi.stubEnv('ENGINE_SITE_QA_FRAME_REPAIR', JSON.stringify({ ...repair, ...override }));
      const requestRepair = (actor = s.parent.id, origin = syntheticQaOrigin) => activateQaFrameRepair(s.db, () => s.storage, orderId, actor, origin);
      configureRepair({ parentBookSha256: 'f'.repeat(64) });
      await expect(requestRepair()).rejects.toThrow('engine_qa_frame_repair_parent_changed');
      expect(await readQaFrameRepairRecord(s.db, orderId)).toBeNull();
      configureRepair();
      await expect(requestRepair('foreign_actor')).rejects.toThrow('engine_qa_frame_repair_unavailable');
      await expect(requestRepair(s.parent.id, 'https://unrelated.example')).rejects.toThrow('engine_qa_frame_repair_unavailable');
      const started = await requestRepair();
      expect(await requestRepair()).toEqual(started);
      const nextCheckpoint = await s.checkpoint();
      expect(nextCheckpoint.calls).toEqual(pinned.calls);
      expect(nextCheckpoint.outputs).toEqual(pinned.outputs);
      expect(nextCheckpoint.authority.budget.steps).toHaveLength(121);
      expect(storyContinuationLedgerPin(await s.ledger())).toBe(originalRows);
      expect(await matchesEngineQaQueuePayment(s.db, orderId, surveyActivation.dispatch)).toBe(false);
      expect(await matchesEngineQaQueuePayment(s.db, orderId, started.dispatch)).toBe(true);
      await expect(frameCall('page_4_0', current.authority)).rejects.toThrow('engine_qa_frame_repair_parent_closed');
      await expect(frameCall('page_2_1_qa2', nextCheckpoint.authority)).rejects.toThrow('engine_step_not_authorized');
      expect((await frameCall('page_3_0_qa2', nextCheckpoint.authority)).dispatchGranted).toBe(true);
      expect((await frameCall('page_3_0_qa2', nextCheckpoint.authority)).dispatchGranted).toBe(false);
    }
    return;
  }
  expect((await reserveEngineCall(s.db, { authority: successor.authority, call: fresh })).dispatchGranted).toBe(false);
  expect(await inspectEngineOrderMeter(s.db, successor.authority)).toMatchObject({ logicalCalls: 20, pendingCalls: 1, knownEstimateMicroUsd: 1211 });
});

it('requires categorical identity and the exact saved candidate before showing a re-reviewed hold', () => {
  const candidateSha = 'a'.repeat(64), contextSha = 'b'.repeat(64);
  const target: QaFrameRepairTarget = { action: 'review_saved', pageNumber: 3, attempt: 0, candidateSha, contextSha,
    reviewError: 'audition_review_landmark_topology' };
  const row: FrameSweepRow = { pageNumber: 3, status: 'held', withheld: false, contextSha, image: { imageName: 'page_3_0.png', imageSha: candidateSha },
    attempts: [{ attempt: 0, status: 'held', imageSha: candidateSha, identityScore: 1, identityVerified: false,
      findings: [{ requirement: 'scene_plan', impact: 'story', verdict: 'defect', note: 'Visible geometry is imprecise.' }] }] };
  expect(qaFrameRepairCanDisplay(target, row)).toBe(false);
  delete row.attempts[0].identityVerified;
  expect(qaFrameRepairCanDisplay(target, row)).toBe(false);
  row.attempts[0].identityVerified = true;
  expect(qaFrameRepairCanDisplay(target, row)).toBe(true);
  expect(qaFrameRepairCanDisplay(target, { ...row, contextSha: 'c'.repeat(64) })).toBe(false);
  row.attempts[0].findings[0].impact = 'identity';
  expect(qaFrameRepairCanDisplay(target, row)).toBe(false);
  row.attempts[0].findings[0].impact = 'safety';
  expect(qaFrameRepairCanDisplay(target, row)).toBe(false);
});
