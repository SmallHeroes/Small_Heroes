import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import { lockEngineOrder } from './order-meter';
import { lockOrderForExceptionCase,openExceptionCase } from '@/lib/generation-chunked/exception-case';
import { recordEngineOperatorNotice } from './operator-notices';
import { HOSTED_LOCATIONS_HELD } from './hosted-locations-policy';
import { ENGINE_STORYBOARD_PREPARATION_REFUSED, ENGINE_STORY_PREPARATION_REFUSED, EngineSiteError } from './contract';
import type { EngineFailureDiagnosis } from './failure-diagnosis';
import type { EngineRuntime } from './durable-worker';

const ENGINE_INFRA_CODE = 'engine_infrastructure_unavailable';

export const ENGINE_INFRA_SCOPE = 'engine_site_infrastructure';
/** Caller already owns the Order fence. This is a manual case, never an automatic refund/redrive. */
export async function openEngineInfrastructureCase(tx: Prisma.TransactionClient, orderId:string, domain:string, code:string,
  diagnosis?: EngineFailureDiagnosis) {
  const lock=await lockOrderForExceptionCase(tx,orderId);if(!lock)throw Error('engine_order_missing');
  const row=await openExceptionCase(tx,{orderId,scope:ENGINE_INFRA_SCOPE,kind:'infra_transient',reason:code,
    initialStatus:'open',nextActionAt:null,metadata:{domain,operatorRequired:true},fenceExisting:true},lock);
  if(row.actionAttemptedAt||!['open','retry_scheduled'].includes(row.status))throw Error('engine_operator_case_conflict');
  await tx.exceptionCase.update({where:{id:row.id},data:{status:'open',nextActionAt:null,leaseExpiresAt:null,
    resolution:{operatorRequired:true,outcome:'infrastructure_hold',domain,code}}});
  await recordEngineOperatorNotice(tx,{caseId:row.id,orderId,scope:ENGINE_INFRA_SCOPE,domain,code},diagnosis);
}

export const ENGINE_INFRA_MAX_FAILURES = 3;
export const ENGINE_INFRA_BACKOFF_MS = [30_000, 120_000, 600_000] as const;
const ENGINE_CODE = /^engine_[a-z_]+$/;
const MAX_CAUSES = 6;
/** One error's own engine code: its string code property when it has one, otherwise its message. */
function ownEngineCode(error: unknown) {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  const value = typeof code === 'string' ? code : error instanceof Error ? error.message : '';
  return ENGINE_CODE.test(value) ? value : undefined;
}
/**
 * The shared storyboard driver's and compiler's own refusals: of a saved planner answer (compile and source checks) or of the
 * engine's planned review input (the driver's preflight). Each is a function of the order's saved receipts, so a replay reaches the
 * same refusal. Excluded: cancellation, and a failed provider callback, whose cause decides (a transport or database fault stays one).
 */
function storyboardPreparationRefusal(error: unknown) {
  if (!(error instanceof Error)) return false;
  const driver = /^simple_storyboard_diagnostic_([a-z0-9_]+)$/.exec(error.message)?.[1];
  if (driver !== undefined) return driver !== 'cancelled' && !driver.endsWith('_callback_failed');
  return /^personal_storyboard_[a-z0-9_]+$/.test(error.message) &&
    !['personal_storyboard_cancelled', 'personal_storyboard_author_failed'].includes(error.message);
}
/**
 * The stop code: the first engine code along the error's cause chain (a wrapper keeps the engine's own reason), then a storyboard
 * preparation refusal, otherwise the infrastructure category. The original exception itself is kept by engineFailureDiagnosis.
 */
export function engineErrorCode(error: unknown) {
  const seen = new Set<unknown>();
  for (let current = error, depth = 0; current !== undefined && current !== null && depth < MAX_CAUSES && !seen.has(current);
    current = current instanceof Error ? (current as { cause?: unknown }).cause : undefined, depth += 1) {
    seen.add(current);
    const code = ownEngineCode(current);
    if (code) return code;
    if (storyboardPreparationRefusal(current)) return ENGINE_STORYBOARD_PREPARATION_REFUSED;
    // The story writer's own refusal of a saved author or editor answer (SimpleStoryError: simple_story_<check>).
    if (current instanceof Error && /^simple_story_[a-z0-9_]+$/.test(current.message)) return ENGINE_STORY_PREPARATION_REFUSED;
  }
  return ENGINE_INFRA_CODE;
}
/**
 * Runs a story or storyboard preparation stage whose code reads no provider, store or database outside runtime.call. An exception raised
 * outside a call, without an engine code of its own, is a refusal of the saved or supplied input (a compile, source or preflight rule of
 * any of the compiler's modules), the same on every replay: it becomes `code`, with the original error as its cause. An exception from
 * inside a call (a pause, a lease, a transport, storage or database fault) is rethrown unchanged.
 */
export async function engineRefusalOutsideCalls<T>(runtime: EngineRuntime, code: typeof ENGINE_STORYBOARD_PREPARATION_REFUSED | typeof ENGINE_STORY_PREPARATION_REFUSED,
  work: (runtime: EngineRuntime) => Promise<T>): Promise<T> {
  let inCall = false;
  const tracked: EngineRuntime = { ...runtime, async call(plan) { inCall = true; const result = await runtime.call(plan); inCall = false; return result; } };
  try { return await work(tracked); }
  catch (error) {
    const named = engineErrorCode(error);
    // An engine error of its own (including an already named refusal of a nested stage) keeps its code.
    if (inCall || error instanceof EngineSiteError || ![ENGINE_INFRA_CODE, ENGINE_STORYBOARD_PREPARATION_REFUSED, ENGINE_STORY_PREPARATION_REFUSED].includes(named)) throw error;
    throw Object.assign(new EngineSiteError(code), { cause: error });
  }
}
export function engineOwnershipLost(error: unknown) {
  return ['engine_worker_order_ineligible', 'engine_worker_lease_lost', 'engine_worker_checkpoint_changed',
    'engine_worker_cancelled', 'engine_order_not_dispatchable'].includes(engineErrorCode(error));
}
/**
 * An explicit allowlist: unknown exceptions and transport outcomes can never authorize a refund. It reads only the outermost
 * error's own code, never a cause: a wrapper cannot turn a wrapped engine code into a refund.
 */
export function engineDeterministicFailure(error: unknown) {
  const code = ownEngineCode(error) ?? 'engine_infrastructure_unavailable';
  return /^(engine_readmission_|engine_saved_|engine_final_|engine_claim_corrupt$|engine_result_corrupt$)/.test(code) ||
    ['engine_private_bytes_changed', 'engine_reader_order_changed', 'engine_reader_manifest_binding',
      'engine_budget_exhausted', 'engine_native_review_reask_limit', 'engine_runtime_policy_changed',
      'engine_worker_input_changed', 'engine_worker_call_changed',
      'engine_worker_wire_changed', 'engine_worker_output_changed', 'engine_worker_result_changed',
      'engine_worker_saved_result_invalid', 'engine_worker_provider_result_unusable', 'engine_worker_saved_result_unusable',
      'engine_native_book_held', 'engine_child_style_held', 'engine_reference_sheet_held', HOSTED_LOCATIONS_HELD,
      'engine_operator_rejected', 'engine_automatic_acceptance_held','engine_narration_media_invalid'].includes(code);
}
export const engineRecoveryKey = (orderId: string, domain: string) => `engine-site-recovery/v1/${orderId}/${domain}`;
export async function engineRecoveryDue(db: Pick<Prisma.TransactionClient, 'wizardSession'>, orderId: string, domain: string, now = Date.now()) {
  const row = await db.wizardSession.findUnique({ where: { sessionId: engineRecoveryKey(orderId, domain) } });
  const data = row?.data as { attempts?: number; nextAt?: number } | undefined;
  return !data || (data.attempts ?? 0) < ENGINE_INFRA_MAX_FAILURES && (data.nextAt ?? 0) <= now;
}
export async function clearEngineInfrastructureFault(db: Pick<Prisma.TransactionClient, 'wizardSession'>, orderId: string, domain: string) {
  const sessionId=engineRecoveryKey(orderId,domain), row=await db.wizardSession.findUnique({where:{sessionId}});
  const data=row?.data as { attempts?: number } | undefined;
  if (data && (data.attempts ?? 0)>0 && (data.attempts ?? 0)<ENGINE_INFRA_MAX_FAILURES)
    await db.wizardSession.update({where:{sessionId},data:{data:{...data,attempts:0,nextAt:0,recoveredAt:new Date().toISOString()}}});
}
/** Bounded free retries, then a durable operator hold. This never creates a refund liability. */
export async function recordEngineInfrastructureFault(db: PrismaClient, orderId: string, domain: string, error: unknown, now = Date.now()) {
  return db.$transaction(async tx => {
    const order = await lockEngineOrder(tx, orderId);
    const job = await tx.generationJob.findUnique({ where: { orderId } });
    if (job?.lockedBy && job.leaseExpiresAt && job.leaseExpiresAt.getTime() > now) return { status: 'busy' as const };
    // A late free-read failure cannot revoke an authorized external send or an already delivered book.
    if(await tx.deliveryOutbox.findFirst({where:{orderId,scope:'engine_site_book',OR:[
      {status:'processing',sendAttempted:true},{status:'sent',sentAt:{not:null}},
    ]}}))return {status:'busy' as const};
    if (order.status === 'failed' || order.deliveryHoldReason && !['engine_site_hold:operator_review', 'engine_site_hold:infrastructure'].includes(order.deliveryHoldReason))
      return { status: 'operator_reconciliation_required' as const };
    const sessionId = engineRecoveryKey(orderId, domain), prior = await tx.wizardSession.findUnique({ where: { sessionId } });
    const data = prior?.data as { attempts?: number; nextAt?: number } | undefined;
    if (data && (data.nextAt ?? 0) > now && (data.attempts ?? 0) < ENGINE_INFRA_MAX_FAILURES) return { status: 'retry_scheduled' as const };
    const attempts = Math.min(ENGINE_INFRA_MAX_FAILURES, (data?.attempts ?? 0) + 1), parked = attempts === ENGINE_INFRA_MAX_FAILURES;
    const state = { version: 'engine-site-infrastructure-recovery/v1', orderId, domain, attempts,
      nextAt: now + ENGINE_INFRA_BACKOFF_MS[attempts - 1], code: engineErrorCode(error), recordedAt: new Date(now).toISOString() };
    await tx.wizardSession.upsert({ where: { sessionId }, create: { sessionId, data: state }, update: { data: state } });
    if (parked) {
      await tx.order.update({ where: { id: orderId }, data: { status: 'needs_human_qa', manualReviewRequired: true,
        deliveryHoldReason: 'engine_site_hold:infrastructure', lastError: state.code, deliveryFenceVersion: { increment: 1 } } });
      await tx.generationJob.updateMany({ where: { orderId }, data: { currentStage: 'engine_site_operator', retryable: false, lastError: state.code } });
      await tx.bookReadiness.updateMany({ where: { orderId, scope: 'engine_site_book' }, data: { status: 'blocked', reason: 'engine_infrastructure_operator_required' } });
      await openEngineInfrastructureCase(tx,orderId,domain,state.code);
    }
    return { status: parked ? 'operator_reconciliation_required' as const : 'retry_scheduled' as const };
  });
}
