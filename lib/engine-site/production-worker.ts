import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { assertEnginePolicyCurrent, configuredEngineSpendPolicy, enginePolicyDigest } from './platform-policy';
import { productionEnginePrivateStorage } from './private-storage';
import { loadEngineOrderSnapshot, startEnginePersonalJob } from './personal-jobs';
import { runEngineDurableInvocation, parseEngineCheckpoint, ENGINE_QA_QUEUE_BUDGET_MS, ENGINE_QA_INLINE_POLL_MS, type EngineRuntime } from './durable-worker';
import { createEngineNativeRecipe } from './native-recipe';
import { engineSiteFail } from './contract';
import { createEngineMaterializer } from './materialize';
import { engineFulfillmentEnabled, reconcileEngineBook, failEngineOrder, engineSiteOrigin } from './fulfillment';
import { assertEnvSeparation, assertProdGenerationAllowed } from '@/lib/generation-chunked/env-separation-guard';
import { engineAbsoluteDeadlineExpired } from './execution-deadlines';
import { ENGINE_QA_FAKE_PROVIDER, ENGINE_QA_VOICE, engineQaScope } from './qa-order-policy';
import { sendBookReadyEmail } from '@/backend/lib/email';

/** engine-inline-poll/v1: ENGINE_QA_INLINE_POLL_MS=0 turns inline polling off (synthetic queue tests drive pending answers one wake at a time). */
function qaInlinePollMs() {
  const raw = process.env.ENGINE_QA_INLINE_POLL_MS;
  const value = raw === undefined ? ENGINE_QA_INLINE_POLL_MS : Number(raw);
  // 0 turns it off; anything else must be a sane poll interval (1-60 s), never a tight loop of writes and provider requests.
  return Number.isInteger(value) && (value === 0 || value >= 1_000 && value <= 60_000) ? value : ENGINE_QA_INLINE_POLL_MS;
}

export async function startProductionPersonalJob(db: PrismaClient, orderId: string) {
  const policy = configuredEngineSpendPolicy();
  if (policy.qaWorkerDispatch) engineSiteFail('engine_qa_queue_worker_required');
  return startEnginePersonalJob(db, orderId, policy);
}
type Finishing = { materialize: (r: EngineRuntime) => Promise<void>; accept: (r: EngineRuntime) => Promise<void> };

export function runProductionPersonalWorker(db: PrismaClient, orderId: string, executor: 'chunk' | 'long' = 'chunk', finishing?: Finishing) {
  return runWorker(db, orderId, executor, finishing, false);
}

export function runQueuedQaPersonalWorker(db: PrismaClient, orderId: string) {
  assertProdGenerationAllowed();
  assertEnvSeparation();
  return runWorker(db, orderId, 'chunk', undefined, true);
}

async function runWorker(db: PrismaClient, orderId: string, executor: 'chunk' | 'long', finishing: Finishing | undefined, queued: boolean) {
  // Admission before storage construction or deferred credential access. No .env/file-based key fallback.
  const policy = configuredEngineSpendPolicy();
  if (queued !== Boolean(policy.qaWorkerDispatch))
    return { kind: 'skipped' as const, code: 'engine_qa_queue_transport_mismatch' };
  const job = await db.generationJob.findUnique({ where: { orderId } });
  const checkpoint = job ? parseEngineCheckpoint(job.pipelineCache) : null;
  if (checkpoint && (checkpoint.authority.sourceRevision !== policy.sourceRevision ||
      queued && checkpoint.authority.policySha256 !== enginePolicyDigest(policy)))
    return { kind: 'skipped' as const, code: 'engine_executor_revision_mismatch' };
  const loaded = await loadEngineOrderSnapshot(db, orderId), storage = productionEnginePrivateStorage();
  if (checkpoint?.authority.qaFrameSweep && (!queued || engineQaScope()?.payment !== 'fake' ||
      loaded.order.paymentProvider !== ENGINE_QA_FAKE_PROVIDER || loaded.snapshot.request.bookOptions.voiceId !== ENGINE_QA_VOICE ||
      checkpoint.phase === 'accept'))
    engineSiteFail('engine_qa_frame_sweep_scope');
  const reconcile = async () => {
    const result = await reconcileEngineBook(db, orderId, {
      storage, origin: engineSiteOrigin(), acceptanceBudgetMs: queued ? 480_000 : 180_000,
      // qa-book-email-self-send: the QA queue has no outbox cron on Preview; reconcile gates this to the fake-payment Preview, and the
      // queue wake that ran this worker publishes the email's retry before it acks.
      ...(queued ? { sendBookEmail: sendBookReadyEmail, emailRetry: 'caller' as const } : {}),
    });
    return ['acceptance_pending', 'retry_scheduled', 'busy'].includes(result.status);
  };
  // A fresh queue callback can complete free acceptance after the worker sealed the book.
  if (queued && engineFulfillmentEnabled() && checkpoint?.phase === 'accept')
    return await reconcile() ? { kind: 'pending' as const, phase: 'accept' as const } :
      { kind: 'progress' as const, phase: 'accept' as const };
  const key = (name: 'OPENAI_API_KEY' | 'ANTHROPIC_API_KEY') => {
    const value = process.env[name]; if (!value || /\s/.test(value)) engineSiteFail('engine_provider_credential_unavailable'); return value;
  };
  const recipe = createEngineNativeRecipe({ db, storage, snapshot: loaded.snapshot,
    ports: { fetch, openAIKey: () => key('OPENAI_API_KEY'), anthropicKey: () => key('ANTHROPIC_API_KEY') },
    materialize: createEngineMaterializer({ db, storage, snapshot: loaded.snapshot, narration: { fetch, key: () => {
      const value = process.env.ELEVENLABS_API_KEY; if (!value || /\s/.test(value)) engineSiteFail('engine_provider_credential_unavailable'); return value;
    } } }), ...finishing });
  const result = await runEngineDurableInvocation(db, orderId, { executor, storage, recipe,
    ...(queued ? { invocationBudgetMs: ENGINE_QA_QUEUE_BUDGET_MS, inlinePollMs: qaInlinePollMs(), multiCall: true } : {}),
    assertAdmission: async authority => {
      assertEnginePolicyCurrent(authority);
      if (authority.requestSha256 !== loaded.inputSha256) engineSiteFail('engine_worker_input_changed');
      const continuation = authority.coverContinuation ?? authority.storyContinuation;
      if (continuation && (!queued || engineAbsoluteDeadlineExpired(new Date(continuation.activatedAt))))
        engineSiteFail(authority.coverContinuation ? 'engine_cover_continuation_deadline' : 'engine_story_continuation_deadline');
      if (authority.appearanceContinuation && (!queued || engineAbsoluteDeadlineExpired(loaded.order.createdAt)))
        engineSiteFail('engine_appearance_continuation_deadline');
      if (authority.landmarkReviewContinuation && (!queued || engineAbsoluteDeadlineExpired(loaded.order.createdAt)))
        engineSiteFail('engine_landmark_review_continuation_deadline');
      if (authority.storyReviewContinuation && (!queued || engineAbsoluteDeadlineExpired(loaded.order.createdAt)))
        engineSiteFail('engine_story_review_continuation_deadline');
      if (authority.storyboardContinuation && (!queued || engineAbsoluteDeadlineExpired(loaded.order.createdAt)))
        engineSiteFail('engine_storyboard_continuation_deadline');
      if (authority.storyboardRepairContinuation && (!queued || engineAbsoluteDeadlineExpired(loaded.order.createdAt)))
        engineSiteFail('engine_storyboard_repair_continuation_deadline');
      if (authority.sameOrderContinuations?.length && (!queued || engineAbsoluteDeadlineExpired(loaded.order.createdAt)))
        engineSiteFail('engine_same_order_continuation_deadline');
    } });
  // The paid worker lease is released before free acceptance/publication takes its Order/policy locks.
  if (engineFulfillmentEnabled()) {
    if (result.kind === 'held' && result.terminalWritten) await failEngineOrder(db, orderId, result.code);
    else if (result.kind === 'progress' && result.phase === 'accept') {
      // Readmission verifies the entire archive. Give it a new invocation instead of the time left after generation.
      if (queued) return { kind: 'pending' as const, phase: 'accept' as const };
      await reconcile();
    }
  }
  return result;
}
