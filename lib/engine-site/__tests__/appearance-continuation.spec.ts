import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalHash } from '@/lib/canonical-json';
import { STORYBOARD_BOOK_CHECKS, STORYBOARD_FRAME_CHECKS } from '@/lib/personal-wizard/storyboard';
import type { SimpleStoryboardDiagnosticCall } from '@/lib/personal-wizard/simple-storyboard-diagnostic';
import { engineTestDb } from './engine-test-db';
import { syntheticEngineActivationEnv, syntheticEngineOrderInput, syntheticEngineQaEnv, syntheticQaOrigin } from './synthetic-order';
import { prepareEngineOrder, resolveEngineWizardOptions } from '../personal-orders';
import { startEnginePersonalJob } from '../personal-jobs';
import { authorityDigest, ENGINE_STORYBOARD_PREPARATION_REFUSED, STORYBOARD_APPEARANCE_SOURCE } from '../contract';
import { activateEngineAppearanceContinuation } from '../appearance-continuation';
import { APPEARANCE_CONTINUATION, APPEARANCE_CONTINUATION_SLOTS, APPEARANCE_PARENT_DIAGNOSIS, APPEARANCE_PARENT_STEPS } from '../appearance-continuation-policy';
import { readAppearanceContinuationRecord } from '../appearance-continuation-record';
import { confirmEngineQaFakePayment, matchesEngineQaQueuePayment } from '../qa-fake-payment';
import { inspectEngineOrderMeter, readEngineCallResult, reserveEngineCall, settleEngineCall } from '../order-meter';
import { parseEngineCheckpoint } from '../durable-worker';
import { persistEnginePrivateAsset } from '../private-assets';
import type { EnginePrivateStorage } from '../private-storage';
import { enginePolicyDigest, type EngineSpendPolicy } from '../platform-policy';
import { storyContinuationLedgerPin } from '../story-continuation-record';
import { withStoryboardAppearanceSource } from '../storyboard-appearance-source';
import { ENGINE_HOSTED_SHEET_REPAIR } from '../hosted-entities-policy';
import { ENGINE_HOSTED_LOCATIONS_REPAIR, LOCATIONS_SHEET_DIRECTION_V3 } from '../hosted-locations-policy';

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
    narrationRetryPolicy: 'narration-retry/v2' },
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
  return { ...s, parentCheckpoint: parent, checkpoint, payment, oldLedger, ledger, grant, configure, activate };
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
