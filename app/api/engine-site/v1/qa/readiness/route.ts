import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { ENGINE_QA_SESSION_ID, ENGINE_QA_SESSION_PREFIX, engineQaRequired, engineQaScope, engineQaMaxOrders } from '@/lib/engine-site/qa-order-policy';
import { engineSiteCheckoutEnabled } from '@/lib/engine-site/offer';
import { engineOrderIntakeEnabled } from '@/lib/engine-site/personal-orders';
import { engineQaVoiceIntakeSettings } from '@/lib/engine-site/qa-voice-intake';
import { configuredEngineSpendPolicy, engineProfileAuthority } from '@/lib/engine-site/platform-policy';
import { ENGINE_HOSTED_RESPONSES_WAIT_MS } from '@/lib/engine-site/current-engine-policy';
import { assertEnginePrivateDatabase, assertEnginePrivateStoragePolicy } from '@/lib/engine-site/private-assets';
import { engineFulfillmentEnabled } from '@/lib/engine-site/lifecycle-config';
import { engineOperatorIds } from '@/lib/engine-site/reader';
import { findProdResourceLeak } from '@/lib/generation-chunked/env-separation-guard';
import { createClient } from '@supabase/supabase-js';
import { ENGINE_PRIVATE_BUCKET } from '@/lib/engine-site/private-storage';
import { engineDispatchConfigurationAvailable } from '@/lib/generation-chunked/chain-worker';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const present = (name: string) => typeof process.env[name] === 'string' && process.env[name]!.trim().length > 0;
const ok = async (check: () => unknown) => { try { await check(); return true; } catch { return false; } };

/**
 * QA Preview only. Report non-secret configuration and readiness before any order.
 * A broken QA binding must never initiate database or storage access.
 */
export async function GET() {
  if (!engineQaRequired()) return NextResponse.json({ error: 'unavailable' }, { status: 404 });
  const qa = engineQaScope();
  let policy: ReturnType<typeof configuredEngineSpendPolicy> | null = null;
  try { policy = configuredEngineSpendPolicy(); } catch { policy = null; }
  const profile = policy ? engineProfileAuthority(policy) : {};
  const maxOrders = engineQaMaxOrders();
  const databasePrivate = qa !== null && await ok(() => assertEnginePrivateDatabase(prisma));
  const usedOrders = qa && databasePrivate ? await prisma.wizardSession.count({ where: { OR: [
    { sessionId: ENGINE_QA_SESSION_ID }, { sessionId: { startsWith: ENGINE_QA_SESSION_PREFIX } },
  ] } }).catch(() => null) : null;
  const qaParentExists = qa && databasePrivate
    ? await prisma.userAccount.count({ where: { id: qa.parentId } }).then(count => count === 1, () => false) : false;
  const body = {
    qaScope: qa !== null, payment: qa?.payment ?? null, maxOrders,
    availableOrders: usedOrders === null ? null : Math.max(0, maxOrders - usedOrders),
    qaParentExists, qaParentCanReview: qa !== null && engineOperatorIds().includes(qa.parentId),
    workerDispatchConfigured: qa !== null && policy !== null && (policy.qaWorkerDispatch !== undefined || engineDispatchConfigurationAvailable()),
    ...(policy?.qaWorkerDispatch ? { workerDispatch: policy.qaWorkerDispatch } : {}),
    productionResourceLeak: findProdResourceLeak(process.env) !== null,
    flags: { checkout: engineSiteCheckoutEnabled(), intake: engineOrderIntakeEnabled(), fulfillment: engineFulfillmentEnabled() },
    // Non-secret: whether the order Wizard offers voice, its models and per-process ceilings (never the key or the parent).
    voiceIntake: (() => {
      const voice = engineQaVoiceIntakeSettings();
      return voice.enabled ? { enabled: true, transcribeModel: voice.config.transcribeModel, extractModel: voice.config.extractModel,
        budgetUsdPerInstance: voice.config.budgetUsd, maxJobsPerInstance: voice.config.maxJobs } : { enabled: false, reason: voice.reason };
    })(),
    spendPolicy: policy ? { valid: true, revisionMatches: true, maximumUsd: policy.maximumMicroUsd / 1e6, maximumCalls: policy.maximumCalls,
      currentEngine: 'currentEngine' in profile, profileVersion: policy.engineProfile?.version ?? null,
      imageModel: policy.engineProfile?.imageModelPolicy ?? null,
      ...(policy.engineProfile?.materialFunctionPolicy ? {
        materialFunctionPolicy: policy.engineProfile.materialFunctionPolicy,
      } : {}),
      ...(policy.engineProfile?.storyComparisonPolicy ? {
        storyComparisonPolicy: policy.engineProfile.storyComparisonPolicy,
      } : {}),
      ...(policy.engineProfile?.storyContentRepairPolicy ? {
        storyContentRepairPolicy: policy.engineProfile.storyContentRepairPolicy,
      } : {}),
      ...(policy.engineProfile?.savedPageRecoveryPolicy ? { savedPageRecoveryPolicy: policy.engineProfile.savedPageRecoveryPolicy } : {}),
      ...(policy.engineProfile?.pageRedrawRecoveryPolicy ? { pageRedrawRecoveryPolicy: policy.engineProfile.pageRedrawRecoveryPolicy } : {}),
      ...(policy.engineProfile?.coverCameraRecoveryPolicy ? { coverCameraRecoveryPolicy: policy.engineProfile.coverCameraRecoveryPolicy } : {}),
      ...(policy.engineProfile?.narrationRetryPolicy ? { narrationRetryPolicy: policy.engineProfile.narrationRetryPolicy } : {}),
      ...(policy.engineProfile?.storyComparisonOutputRetryPolicy ? {
        storyComparisonOutputRetryPolicy: policy.engineProfile.storyComparisonOutputRetryPolicy,
      } : {}),
      ...(policy.engineProfile?.storyboardRequirementShapePolicy ? {
        storyboardRequirementShapePolicy: policy.engineProfile.storyboardRequirementShapePolicy,
      } : {}),
      ...(policy.engineProfile?.storyboardRefusalRepairPolicy ? {
        storyboardRefusalRepairPolicy: policy.engineProfile.storyboardRefusalRepairPolicy,
      } : {}),
      ...(policy.engineProfile?.storyboardRefusalRecoveryPolicy ? {
        storyboardRefusalRecoveryPolicy: policy.engineProfile.storyboardRefusalRecoveryPolicy,
      } : {}),
      ...(policy.engineProfile?.storyboardLocalizedFindingPolicy ? {
        storyboardLocalizedFindingPolicy: policy.engineProfile.storyboardLocalizedFindingPolicy,
      } : {}),
      ...(policy.engineProfile?.bookContinuationPolicy ? { bookContinuationPolicy: policy.engineProfile.bookContinuationPolicy } : {}),
      ...(policy.engineProfile?.storyboardAppearanceSource ? { storyboardAppearanceSource: policy.engineProfile.storyboardAppearanceSource } : {}),
      ...(policy.engineProfile?.landmarkReviewCatalogue ? { landmarkReviewCatalogue: policy.engineProfile.landmarkReviewCatalogue } : {}),
      ...(policy.engineProfile?.frameReviewMateriality ? { frameReviewMateriality: policy.engineProfile.frameReviewMateriality } : {}),
      ...(policy.engineProfile?.frameContinuityDrawPolicy ? { frameContinuityDrawPolicy: policy.engineProfile.frameContinuityDrawPolicy } : {}),
      ...(policy.engineProfile?.reviewCalibrationPolicy ? { reviewCalibrationPolicy: policy.engineProfile.reviewCalibrationPolicy } : {}),
      ...(policy.engineProfile?.reviewErrorRecoveryPolicy ? { reviewErrorRecoveryPolicy: policy.engineProfile.reviewErrorRecoveryPolicy } : {}),
      ...(policy.engineProfile?.singleInstanceReviewPolicy ? { singleInstanceReviewPolicy: policy.engineProfile.singleInstanceReviewPolicy } : {}),
      ...(policy.engineProfile?.pageDeliveryPolicy ? { pageDeliveryPolicy: policy.engineProfile.pageDeliveryPolicy } : {}),
      ...(policy.engineProfile?.pageEvidenceRecoveryPolicy ? { pageEvidenceRecoveryPolicy: policy.engineProfile.pageEvidenceRecoveryPolicy } : {}),
      ...(policy.engineProfile?.storyboardRepairCapacityPolicy ? { storyboardRepairCapacityPolicy: policy.engineProfile.storyboardRepairCapacityPolicy } : {}),
      ...(policy.engineProfile?.storyboardSpanCapacityPolicy ? { storyboardSpanCapacityPolicy: policy.engineProfile.storyboardSpanCapacityPolicy } : {}),
      ...(policy.engineProfile?.materialEvidenceSpanPolicy ? { materialEvidenceSpanPolicy: policy.engineProfile.materialEvidenceSpanPolicy } : {}),
      ...(policy.engineProfile?.boundPopulationDistinctionPolicy ? { boundPopulationDistinctionPolicy: policy.engineProfile.boundPopulationDistinctionPolicy } : {}),
      ...(policy.engineProfile?.hostedLocationsRepairPolicy ? {
        hostedLocationsRepairPolicy: policy.engineProfile.hostedLocationsRepairPolicy,
      } : {}),
      ...(policy.engineProfile?.locationsSheetDirectionPolicy ? {
        locationsSheetDirectionPolicy: policy.engineProfile.locationsSheetDirectionPolicy,
      } : {}),
      ...(policy.engineProfile?.hostedSheetRepairPolicy ? {
        hostedSheetRepairPolicy: policy.engineProfile.hostedSheetRepairPolicy,
      } : {}),
      ...(policy.engineProfile?.hostedResponsesWaitPolicy ? {
        hostedResponsesWaitPolicy: policy.engineProfile.hostedResponsesWaitPolicy,
        hostedResponsesWaitSeconds: ENGINE_HOSTED_RESPONSES_WAIT_MS / 1000,
      } : {}) } : { valid: false },
    database: { private: databasePrivate, storagePolicy: qa !== null && await ok(() => assertEnginePrivateStoragePolicy(prisma)) },
    // The service-role client can see the private bucket (proves the storage credential belongs to this project).
    privateBucket: qa !== null && await ok(async () => {
      const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!url || !key) throw Error('missing');
      const result = await createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }).storage.getBucket(ENGINE_PRIVATE_BUCKET);
      if (result.error || result.data?.public !== false) throw Error('bucket');
    }),
    credentials: Object.fromEntries(['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ELEVENLABS_API_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
      'GENERATION_SECRET', 'DATABASE_URL', 'DIRECT_URL', 'RESEND_API_KEY', 'VERCEL_AUTOMATION_BYPASS_SECRET'].map(name => [name, present(name)])),
  };
  return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
}
