import 'server-only';
import { nativePlanningAuthority } from './landmark-review-continuation-record';
import type { PrismaClient } from '@prisma/client';
import { zodTextFormat } from 'openai/helpers/zod';
import { canonicalHash } from '@/lib/canonical-json';
import { canonicalJson } from '@/lib/personal-wizard/request-acceptance';
import type { ReviewedPersonalBookRequest } from '@/lib/personal-wizard/contract';
import type { PersonalWizardOptions } from '@/lib/personal-wizard/options';
import { prepareSimpleStory,writeSimpleStory } from '@/lib/personal-wizard/simple-story-engine';
import { SIMPLE_CHILD_MOMENTUM_EXPERIENCE } from '@/lib/personal-wizard/simple-story-experience';
import { SIMPLE_WRITING_ROLES } from '@/lib/personal-wizard/simple-writing-roles';
import { createRepairedSimpleStorySource, HOSTED_REPAIRED_SIMPLE_SOURCE_VERSION, HOSTED_CONTINUED_SIMPLE_SOURCE_VERSION, prepareSimpleStoryRepair,
  simpleStoryReadingPackets, simpleStoryFindingIsMaterial, SimpleStorySourceError,
  type CurrentSimpleStoryResult } from '@/lib/personal-wizard/simple-story-source';
import { STORY_CONTENT_REPAIR_POLICY, STORY_CONTENT_REPAIR_RANGE_POLICY, STORY_CONTENT_REPAIR_RESERVE_MICRO_USD,
  type StoryRepairRange } from '@/lib/personal-wizard/story-content-repair-policy';
import { causalSourceReviewPacket,compileCausalSourceReadingWithCorrection,CausalExperimentError } from '@/lib/personal-wizard/story-causal-experiment';
import { runSimpleStoryboardDiagnostic } from '@/lib/personal-wizard/simple-storyboard-diagnostic';
import { personalBookProviderPayload,decodePersonalBookProviderOutput,BookProviderError } from '@/lib/personal-wizard/book-openai';
import { CausalHostError } from '@/scripts/personal-causal-trial-journal';
import { STORYBOARD_REVIEW_CAPACITY } from '@/lib/personal-wizard/storyboard-review-capacity';
import type { ExistingChildAppearance } from '@/lib/personal-wizard/existing-child-appearance';
import { STORYBOARD_BOUND_REPAIR_VERSION, isRefusalRepair, isCompileRefusalCode, type StoryboardRepair, type AnyStoryboardRepair } from '@/lib/personal-wizard/storyboard-repair';
import { authorityDigest, EngineSiteError } from './contract';
import { engineErrorChain, trustedIdentifier } from './failure-diagnosis';
import { engineRefusalRepairAvailable, chainHasRefusalRepair, ENGINE_REFUSAL_REPAIR_STEP } from './storyboard-refusal-repair-policy';
import { ENGINE_BOUND_REPAIR_STEP, ENGINE_BOUND_REPAIR_REVIEW_STEP } from './storyboard-binding-policy';
import { prepareSolWritingWire } from '@/scripts/personal-sol-writing-transport';
import { createEngineStoryApiSource, engineSolStoryEditorRecord, simpleAnthropicDispatch } from './story-api-source';
import { ENGINE_REPAIRED_STORY_READINGS, ENGINE_STORY_READINGS, ENGINE_STORY_REPAIR_EDITOR, ENGINE_STORY_REPAIR_SLOTS,
  type EngineStoryReadingStep } from './story-content-repair-policy';
import { inspectEngineOrderMeter } from './order-meter';
import { prepareEngineAnthropic,prepareEngineResponse,type EngineProviderPorts } from './provider-plans';
import type { EngineRuntime,EngineProviderResult } from './durable-worker';
import type { EngineOrderAuthority } from './contract';
import { engineSiteFail, ENGINE_STORY_COMPARISON_RETRY_HELD, ENGINE_STORY_CONTENT_REPAIR_REFUSED, ENGINE_STORY_READING_HELD, ENGINE_STORY_READING_INVALID, ENGINE_STORYBOARD_PREPARATION_REFUSED, ENGINE_STORY_PREPARATION_REFUSED, ENGINE_STORYBOARD_PACKET_LIMIT } from './contract';
import { ENGINE_RESPONSES_OUTPUT_LIMIT, isStoryComparisonStep, STORY_COMPARISON_RETRY_SLOT } from './story-comparison-retry-policy';
import { engineRefusalOutsideCalls } from './failure-policy';
import { BOOK_RECORD_CONTINUE_V1 } from '@/lib/personal-wizard/book-continue-policy';
import { logDeferredFindings } from './deferred-findings';
import {compactSchemaDefinitions} from '@/scripts/personal-opus-storyboard-transport';
import {LOCAL_INITIAL_REPAIR_WIRE_BYTES,LOCAL_INITIAL_REPAIR_RESERVE_MICRO_USD,STORYBOARD_REPAIR_CAPACITY,HOSTED_STORYBOARD_REPAIR_WIRE_BYTES,engineStoryboardSpan,storyboardRepairReserveMicroUsd} from './local-trial-recovery-policy';
import type {SimpleStoryboardDiagnosticCall} from '@/lib/personal-wizard/simple-storyboard-diagnostic';
import { enginePreparationContracts, engineStoryboardContracts } from './storyboard-concurrency-policy';
import { withStoryboardAppearanceSource } from './storyboard-appearance-source';
import { isCurrentCustomerEngine, usesTypedCustomerCorrections } from './current-engine-policy';
import { HISTORICAL_STORY_STEPS, STORY_CONTINUATION_EDITOR, STORY_CONTINUATION_READINGS, STORY_CONTINUATION_STEPS } from './story-continuation-policy';
import { APPEARANCE_PARENT_STEPS } from './appearance-continuation-policy';
import { STORY_REVIEW_PARENT_STEPS } from './story-review-continuation-policy';
import { STORYBOARD_PARENT_STEPS } from './storyboard-continuation-policy';
import { sameOrderOwner } from './same-order-continuation-policy';

export type StorySnapshot = { request: ReviewedPersonalBookRequest; options: PersonalWizardOptions;
  appearance?: { kind: 'description'; description: string } | { kind: 'private_photo' } };
export const engineStoryboardSupported=(status:string)=>['review_supported','review_supported_with_notes'].includes(status);
/** Complete untruncated schema/source, bounded only for the explicit owner-test repair slot. */
export function localInitialRepairBody(authority:EngineOrderAuthority,call:SimpleStoryboardDiagnosticCall,anyRepair:AnyStoryboardRepair|undefined,step='initial_storyboard_repair_1'){
 // A compile-refusal repair uses only the first base repair slot, and any chain containing one only this order's own refusal-repair policy.
 if(chainHasRefusalRepair(anyRepair)&&!engineRefusalRepairAvailable(authority)||isRefusalRepair(anyRepair)&&step!==ENGINE_REFUSAL_REPAIR_STEP)
  engineSiteFail('engine_initial_repair_authority');
 const repair=isRefusalRepair(anyRepair)?undefined:anyRepair;
 if(isRefusalRepair(anyRepair)){
  if(call.stage!=='storyboard'||call.maxOutputTokens>50_000||authority.budget.steps.find(s=>s.id===step)?.maximumMicroUsd!==LOCAL_INITIAL_REPAIR_RESERVE_MICRO_USD)engineSiteFail('engine_initial_repair_authority');
 }else{
 const extended=(step==='initial_storyboard_repair_3'||step==='initial_storyboard_repair_4'&&authority.storyboardConcurrencyPolicy&&authority.storyboardAttemptExtension?.maxAttempts===5)&&authority.storyboardAttemptExtension&&repair?.extension&&canonicalHash(authority.storyboardAttemptExtension)===canonicalHash(repair.extension);
 // The current engine's bound repair uses the same complete repair wire and reserve as its base repairs.
 const bound=step===ENGINE_BOUND_REPAIR_STEP&&usesTypedCustomerCorrections(authority)&&repair?.binding===STORYBOARD_BOUND_REPAIR_VERSION;
 if(!(['initial_storyboard_repair_1','initial_storyboard_repair_2'].includes(step)&&repair?.binding===undefined||extended||bound)||!repair||call.stage!=='storyboard'||call.maxOutputTokens>50_000||(authority.purpose!=='test'&&!isCurrentCustomerEngine(authority))||authority.budget.steps.find(s=>s.id===step)?.maximumMicroUsd!==LOCAL_INITIAL_REPAIR_RESERVE_MICRO_USD)engineSiteFail('engine_initial_repair_authority');
 }
 // storyboard-span-capacity/v1 (hosted customer orders only): no size check on any intermediate form here. The ONE authoritative check is
 // prepareEngineResponse's, on the final normalized payload actually transmitted (transmitted wire and this slot's reserve), next to the
 // unchanged text fence. The bytes are the same either way.
 const span=engineStoryboardSpan(authority);
 const body=personalBookProviderPayload(call,'gpt-6.1-sol',span?{measuredByCaller:true}:undefined);body.text.format.schema=compactSchemaDefinitions(body.text.format.schema);
 const wireBytes=Buffer.byteLength(JSON.stringify({...body,background:true,store:false}));
 if(span)return body;
 // storyboard-repair-capacity/v1 (hosted customer orders only): a bounded envelope. The complete wire stays within the request builder's own
 // provider-body bound and must fit this slot's own reserve; the provider-plan text fence (104 KB) still applies after. Without the opt-in,
 // and for every local/test trial, exactly the historical whole-wire constant.
 if(authority.storyboardRepairCapacityPolicy===STORYBOARD_REPAIR_CAPACITY&&authority.purpose==='customer'){
  const slot=authority.budget.steps.find(s=>s.id===step)?.maximumMicroUsd;
  if(wireBytes>HOSTED_STORYBOARD_REPAIR_WIRE_BYTES||slot===undefined||storyboardRepairReserveMicroUsd(wireBytes,body.max_output_tokens)>slot)
   engineSiteFail('engine_initial_repair_wire_limit');
 }else if(wireBytes>LOCAL_INITIAL_REPAIR_WIRE_BYTES)engineSiteFail('engine_initial_repair_wire_limit');
 return body;
}
/** The size fences a storyboard request is built against, each named by an engine code (the provider builder's own codes are not trusted ids). */
function requestFence(error:unknown){
 if(error instanceof BookProviderError&&error.code==='book_provider_input_limit')return 'engine_storyboard_provider_body_limit';
 if(error instanceof CausalHostError&&error.code==='wire_limit')return 'engine_storyboard_planner_wire_limit';
 if(error instanceof EngineSiteError&&['engine_initial_repair_wire_limit','engine_responses_input_limit'].includes(error.code))return error.code;
 return undefined;
}
/**
 * Builds a storyboard stage's complete provider request (body and plan) before runtime.call reserves anything. Its input is derived only from
 * the order's saved results, so a request over a size fence is the same refusal on every replay: it becomes ENGINE_STORYBOARD_PACKET_LIMIT
 * (a storyboard hold: the operator, once; no infrastructure retry, no reservation), its cause naming the fence. The request is re-derivable
 * from the saved receipts (receipt replay). Every other error, and everything from the call itself, is unchanged.
 */
export function engineStoryboardRequest<T>(build:()=>T):T{
 try{return build();}
 catch(error){
  const fence=requestFence(error);
  if(!fence)throw error;
  const named=error instanceof EngineSiteError?error:Object.assign(new EngineSiteError(fence),{cause:error});
  throw Object.assign(new EngineSiteError(ENGINE_STORYBOARD_PACKET_LIMIT),{cause:named});
 }
}
type CompiledStoryReading=Awaited<ReturnType<typeof compileCausalSourceReadingWithCorrection>>['reading'];
/** One story reading as the strict compiler decided it under the order's own authority. */
export type EngineStoryReadingOutcome={step:EngineStoryReadingStep}&(
 {status:'admitted';reading:CompiledStoryReading;citationCorrected:boolean}|
 {status:'refused';refusal:string;raw:unknown});
/** Same four story operations and exact wire construction as the native recipe; no default transport. */
export async function prepareEngineStorySource(runtime:EngineRuntime,snapshot:StorySnapshot,ports:EngineProviderPorts,db?:PrismaClient){
 // The story writer's and source compiler's refusal of a saved answer, outside any call, is named (failure-policy), never a transient retry.
 // book-record-continue/v1: each story hold below is recorded and the book continues with the story it has (the readings' findings stay
 // in the saved readings; a refused reading or repair is named in `deferred`). Every decision is from saved receipts, so a replay agrees.
 const continueBook=runtime.checkpoint.authority.bookContinuationPolicy===BOOK_RECORD_CONTINUE_V1;
 return engineRefusalOutsideCalls(runtime,ENGINE_STORY_PREPARATION_REFUSED,async runtime=>{
 const deferred:string[]=[];
 const repairOrOriginal=async(original:Awaited<ReturnType<typeof readEngineStorySource>>)=>{
  try{return await readEngineStoryRepair(sameOrderStoryStage(runtime, ENGINE_STORY_REPAIR_EDITOR), snapshot, ports, original, db) ?? original;}
  catch(error){
   // A replay without the meter (saved-story verification) of a run whose repair editor was never dispatched reproduces that run: the
   // original refused the repair before dispatch (budget), so the replay keeps the original story too. A dispatched editor replays as before.
   const unmeteredReplay=error instanceof EngineSiteError&&error.code==='engine_story_content_repair_meter_required'&&!db&&
    !runtime.checkpoint.calls[ENGINE_STORY_REPAIR_EDITOR];
   if(!continueBook||runtime.signal.aborted||!(error instanceof EngineSiteError)||error.code!==ENGINE_STORY_CONTENT_REPAIR_REFUSED&&!unmeteredReplay)throw error;
   deferred.push(unmeteredReplay?`${ENGINE_STORY_CONTENT_REPAIR_REFUSED}:unmetered_replay`
    :`${ENGINE_STORY_CONTENT_REPAIR_REFUSED}:${trustedIdentifier((error as Error&{cause?:unknown}).cause)??'unnamed'}`);
   return original;
  }
 };
 const {source,outcomes} = runtime.checkpoint.authority.storyContinuation
   ? await readEngineStoryContinuation(runtime, snapshot, ports, db)
   : await readEngineStorySource(runtime, snapshot, ports).then(async original =>
     runtime.checkpoint.authority.appearanceContinuation ? original : await repairOrOriginal(original));
 // A settled answer the strict compiler refuses is the same decision on every replay: a quality hold, never an infrastructure retry.
 const readings=outcomes.flatMap(outcome=>outcome.status==='admitted'?[outcome.reading]
  :continueBook?(deferred.push(`${ENGINE_STORY_READING_INVALID}:${outcome.step}:${outcome.refusal}`),[]):engineSiteFail(ENGINE_STORY_READING_INVALID));
 if(readings.some(reading=>reading.findings.some(simpleStoryFindingIsMaterial))){
  if(!continueBook)engineSiteFail(ENGINE_STORY_READING_HELD);
  deferred.push(ENGINE_STORY_READING_HELD);
 }
 const evidence=source.simpleSource.evidence;
 if(evidence&&typeof evidence==='object'&&'continued' in evidence)deferred.push('simple_story_hard_checks');
 if(deferred.length)logDeferredFindings(runtime.checkpoint.authority.orderId,'story',deferred);
 return {source,readings,...(deferred.length?{deferred}:{})};
 });
}
/**
 * The story operations and both readings, each with the strict compiler's own decision. The first refused reading ends the sequence,
 * exactly where the recipe stops; the operator view replays the same function over the order's settled receipts.
 */
/**
 * same-order chain story stage: the runtime the stage plans on is the authority that bought its anchor step (nativePlanningAuthority, the
 * exact parent digest the chain records). Every call it makes must be bought by that SAME authority (author/editor, or a reading with its
 * citation and comparison retry, or the content repair and its readings); a stage split across generations fails closed. Without a chain
 * owner for the anchor (the successor's own stage, or no chain) the runtime is unchanged.
 */
function sameOrderStoryStage(runtime:EngineRuntime,anchor:string):EngineRuntime{
 const chain=runtime.checkpoint.authority.sameOrderContinuations;
 if(!chain?.length)return runtime;
 const buyer=nativePlanningAuthority(runtime.checkpoint,anchor);
 if(buyer===runtime.checkpoint.authority)return runtime;
 const digest=authorityDigest(buyer);
 return {...runtime,checkpoint:{...runtime.checkpoint,authority:buyer},call(plan){
  if(authorityDigest(nativePlanningAuthority(runtime.checkpoint,plan.call.step))!==digest)engineSiteFail('engine_same_order_story_stage_split');
  return runtime.call(plan);
 }};
}
export async function readEngineStorySource(runtime:EngineRuntime,snapshot:StorySnapshot,ports:EngineProviderPorts){
 const { appearanceContinuation } = runtime.checkpoint.authority;
 if (appearanceContinuation) {
  const parent = runtime.checkpoint.appearanceParentAuthority;
  if (!parent || authorityDigest(parent) !== appearanceContinuation.parentAuthoritySha256)
   engineSiteFail('engine_appearance_continuation_parent_changed');
  const successor = runtime;
  runtime = { ...successor, checkpoint: { ...successor.checkpoint, authority: parent }, call(plan) {
   const saved = successor.checkpoint.calls[plan.call.step];
   if (!APPEARANCE_PARENT_STEPS.includes(plan.call.step) || !saved?.settled || !saved.resultAssetId)
    engineSiteFail('engine_appearance_continuation_history_changed');
   return successor.call(plan);
  } };
 }
 // story-review successor: the author and editor are the parent's settled calls. Their exact wires are rebuilt with the parent authority
 // (both bind authority-derived values) and served only from their settled receipts (the meter refuses to reserve them again); the
 // readings and every later call belong to the successor.
 const carriedFrom=(successor:EngineRuntime,parent:EngineOrderAuthority,steps:readonly string[],error:string):EngineRuntime=>({
  ...successor,checkpoint:{...successor.checkpoint,authority:parent},call(plan){
   const saved=successor.checkpoint.calls[plan.call.step];
   if(!steps.includes(plan.call.step)||!saved?.settled||!saved.resultAssetId)engineSiteFail(error);
   return successor.call(plan);
  }});
 // storyboard successor: the whole story (author, editor, both readings) is the held parent's settled calls. The readings are rebuilt with
 // the parent authority and served only from their settled receipts; the writer below keeps a story-review binding the parent carried.
 const boardSuccessor=runtime.checkpoint.authority.storyboardContinuation;
 let reader=runtime;
 if(boardSuccessor){
  const parent=runtime.checkpoint.storyboardParentAuthority;
  if(!parent||authorityDigest(parent)!==boardSuccessor.parentAuthoritySha256)engineSiteFail('engine_storyboard_continuation_parent_changed');
  reader=carriedFrom(runtime,parent,STORYBOARD_PARENT_STEPS,'engine_storyboard_continuation_history_changed');
 }
 const reviewSuccessor=runtime.checkpoint.authority.storyReviewContinuation;
 let writer=reader;
 if(reviewSuccessor){
  const parent=runtime.checkpoint.storyReviewParentAuthority;
  if(!parent||authorityDigest(parent)!==reviewSuccessor.parentAuthoritySha256)engineSiteFail('engine_story_review_continuation_parent_changed');
  writer=carriedFrom(runtime,parent,STORY_REVIEW_PARENT_STEPS,boardSuccessor?'engine_storyboard_continuation_history_changed':'engine_story_review_continuation_history_changed');
 }
 // The generic same-order chain (no fixed path above): each story stage is rebuilt on the authority that BOUGHT it (delivery readmission
 // replays the story from its receipts; Codex: Bar's successor rebuilt story_author on its own authority and mismatched the wire).
 if(writer===runtime)writer=sameOrderStoryStage(runtime,'story_author');
 if(reader===runtime)reader=sameOrderStoryStage(runtime,ENGINE_STORY_READINGS.final_review);
 const authority=writer.checkpoint.authority,seed=`engine-site-${authority.orderId}`;
 const simple=prepareSimpleStory(snapshot.request,snapshot.options,seed,SIMPLE_CHILD_MOMENTUM_EXPERIENCE);
 const records={} as Record<'author'|'editor',EngineProviderResult>;
 const generated=await writeSimpleStory(simple,async call=>{
  const answer=await writer.call(call.stage==='author'?prepareEngineAnthropic(authority,simpleAnthropicDispatch(call,authority.orderId),ports)
   :prepareEngineResponse(authority,'story_editor',prepareSolWritingWire(call).payload,x=>call.schema.parse(x),ports));
  if(!answer.usage||answer.estimatedMicroUsd===null)engineSiteFail('engine_story_usage_unknown');records[call.stage]=answer;
  return {output:answer.output,usage:answer.usage,estimatedUsd:answer.estimatedMicroUsd/1e6};
 },{model:SIMPLE_WRITING_ROLES.label,reservedUsd:authority.budget.maximumMicroUsd/1e6,
  ...(authority.bookContinuationPolicy?{continuePolicy:authority.bookContinuationPolicy}:{})});
 const source = createEngineStoryApiSource(authority, snapshot.request, snapshot.options, seed, generated, records);
 return readStoryCandidate(reader, snapshot, ports, source, ENGINE_STORY_READINGS);
}

async function callStoryReading(runtime: EngineRuntime, step: EngineStoryReadingStep,
  body: Parameters<typeof prepareEngineResponse>[2], ports: EngineProviderPorts) {
  const { authority, calls } = runtime.checkpoint;
  const original = prepareEngineResponse(authority, step, body, value => value, ports);
  try {
    return await runtime.call(original);
  } catch (error) {
    if (!authority.storyComparisonOutputRetryPolicy || !isStoryComparisonStep(step) || runtime.signal.aborted ||
        !(error instanceof EngineSiteError) ||
        !['engine_worker_provider_result_unusable', 'engine_worker_saved_result_unusable'].includes(error.code) ||
        trustedIdentifier((error as Error & { cause?: unknown }).cause) !== ENGINE_RESPONSES_OUTPUT_LIMIT) throw error;

    const retry = prepareEngineResponse(authority, step, body, value => value, ports, { repeatComparison: true });
    const prior = calls[STORY_COMPARISON_RETRY_SLOT.id];
    // This one slot belongs to the first comparison it retried, even when a content edit requires another comparison later.
    if (prior && prior.wireSha256 !== retry.call.wireSha256)
      throw Object.assign(new EngineSiteError(ENGINE_STORY_COMPARISON_RETRY_HELD), {
        cause: new EngineSiteError('engine_story_comparison_retry_already_used'),
      });
    try {
      return await runtime.call(retry);
    } catch (retryError) {
      if (!runtime.signal.aborted && retryError instanceof EngineSiteError && [
        'engine_budget_exhausted', 'engine_previous_call_unresolved_or_failed', 'engine_worker_provider_result_unusable',
        'engine_worker_saved_result_unusable',
      ].includes(retryError.code))
        throw Object.assign(new EngineSiteError(ENGINE_STORY_COMPARISON_RETRY_HELD), { cause: retryError });
      throw retryError;
    }
  }
}

async function readStoryCandidate(runtime: EngineRuntime, snapshot: StorySnapshot, ports: EngineProviderPorts,
  source: CurrentSimpleStoryResult, steps: typeof ENGINE_STORY_READINGS | typeof ENGINE_REPAIRED_STORY_READINGS | typeof STORY_CONTINUATION_READINGS) {
 const authority = runtime.checkpoint.authority, outcomes: EngineStoryReadingOutcome[] = [];
 // Each reading uses the order's pinned comparison policy and the candidate it will gate.
 const packets = simpleStoryReadingPackets(snapshot.request, source, snapshot.options, authority.storyComparisonPolicy, authority.storyContentRepairPolicy);
 for (const stage of ['final_review','comparison'] as const) {
  const step = steps[stage], packet = packets[stage === 'final_review' ? 'final' : 'comparison'];
  const numbered = causalSourceReviewPacket(packet);
  const body={model:'gpt-6.1-sol',store:false,service_tier:'default',reasoning:{effort:'medium'},instructions:numbered.instructions,
   input:canonicalJson({packetDigest:numbered.packetDigest,packet:numbered.packet}),max_output_tokens:16_000,text:{format:zodTextFormat(numbered.schema,'engine_story_reading')}};
  let answer:Awaited<ReturnType<typeof callStoryReading>>;
  try{answer=await callStoryReading(runtime,step,body,ports);}
  catch(error){
   // book-record-continue/v1: a comparison whose one output retry is spent becomes a refused reading, which the caller records.
   if(authority.bookContinuationPolicy!==BOOK_RECORD_CONTINUE_V1||runtime.signal.aborted||!(error instanceof EngineSiteError)||
      error.code!==ENGINE_STORY_COMPARISON_RETRY_HELD)throw error;
   outcomes.push({step,status:'refused',refusal:ENGINE_STORY_COMPARISON_RETRY_HELD,raw:null});return {source,outcomes};
  }
  let checked:Awaited<ReturnType<typeof compileCausalSourceReadingWithCorrection>>;
  try{
   checked=await compileCausalSourceReadingWithCorrection(packet,answer.output,
    async correction=>(await runtime.call(prepareEngineResponse(authority,`${step}_citation`,{model:'gpt-6.1-sol',store:false,service_tier:'default',reasoning:{effort:'medium'},
     instructions:correction.instructions,input:correction.input,max_output_tokens:correction.maxOutputTokens,text:{format:zodTextFormat(correction.schema,'engine_story_citation_correction')}},x=>x,ports))).output);
  }catch(error){
   // Only the strict compiler's refusal is a reading outcome; a pause, transport or replay error propagates unchanged.
   if(error instanceof CausalExperimentError){outcomes.push({step,status:'refused',refusal:error.code,raw:answer.output});return {source,outcomes};}
   throw error;
  }
  outcomes.push({step,status:'admitted',reading:checked.reading,citationCorrected:checked.citationCorrection!==null});
 }
 return {source,outcomes};
}
/** The original two admissible readings can buy exactly one content repair. The durable runtime owns all claims and replays. */
export async function readEngineStoryRepair(runtime: EngineRuntime, snapshot: StorySnapshot, ports: EngineProviderPorts,
  original: Awaited<ReturnType<typeof readEngineStorySource>>, db?: PrismaClient) {
  const authority = runtime.checkpoint.authority;
  const policy = authority.storyContentRepairPolicy;
  if (!policy) return null;
  const readings = original.outcomes.flatMap(outcome => outcome.status === 'admitted' ? [outcome.reading] : []);
  if (readings.length !== 2 || !readings.some(reading => reading.findings.some(simpleStoryFindingIsMaterial))) return null;

  const { request, options } = snapshot;
  let plan;
  try {
    const { call } = prepareSimpleStoryRepair(request, original.source, readings, options, policy);
    plan = prepareEngineResponse(authority, ENGINE_STORY_REPAIR_EDITOR, prepareSolWritingWire(call).payload, value => call.schema.parse(value), ports);
  } catch (error) {
    if (!runtime.signal.aborted && (error instanceof SimpleStorySourceError ||
      error instanceof CausalHostError && error.code === 'wire_limit' ||
      error instanceof EngineSiteError && error.code === 'engine_responses_input_limit'))
      throw Object.assign(new EngineSiteError(ENGINE_STORY_CONTENT_REPAIR_REFUSED), { cause: error });
    throw error;
  }

  // Check the entire repair before its first dispatch, including one citation correction per new reading.
  // An invocation that replays the claimed editor already belongs to that same budget and wire.
  if (!runtime.checkpoint.calls[ENGINE_STORY_REPAIR_EDITOR]) {
    if (!db) engineSiteFail('engine_story_content_repair_meter_required');
    const meter = await inspectEngineOrderMeter(db, authority);
    if (meter.blocked) engineSiteFail('engine_previous_call_unresolved_or_failed');
    const reserve = ENGINE_STORY_REPAIR_SLOTS.reduce((total, slot) => total + slot.maximumMicroUsd, 0);
    if (meter.logicalCalls + ENGINE_STORY_REPAIR_SLOTS.length > authority.budget.maximumCalls ||
      meter.accountedMicroUsd + reserve > authority.budget.maximumMicroUsd)
      throw Object.assign(new EngineSiteError(ENGINE_STORY_CONTENT_REPAIR_REFUSED),
        { cause: new EngineSiteError('engine_story_content_repair_budget') });
  }

  let result;
  try {
    result = await runtime.call(plan);
  } catch (error) {
    if (!runtime.signal.aborted && runtime.checkpoint.calls[ENGINE_STORY_REPAIR_EDITOR]?.settled && error instanceof EngineSiteError &&
      ['engine_worker_provider_result_unusable', 'engine_worker_saved_result_unusable'].includes(error.code))
      throw Object.assign(new EngineSiteError(ENGINE_STORY_CONTENT_REPAIR_REFUSED), { cause: error });
    throw error;
  }
  let repaired;
  try {
    repaired = createRepairedSimpleStorySource(request, original.source, readings, engineSolStoryEditorRecord(result),
      options, STORY_CONTENT_REPAIR_RESERVE_MICRO_USD / 1e6, policy, undefined, authority.bookContinuationPolicy);
  } catch (error) {
    if (!runtime.signal.aborted && error instanceof SimpleStorySourceError)
      throw Object.assign(new EngineSiteError(ENGINE_STORY_CONTENT_REPAIR_REFUSED), { cause: error });
    throw error;
  }
  return readStoryCandidate(runtime, snapshot, ports, repaired.source, ENGINE_REPAIRED_STORY_READINGS);
}

/** The historical path can only read the seven already-settled results. Its old plans are reconstructed byte for byte. */
export async function planHeldStoryContinuation(runtime: EngineRuntime, snapshot: StorySnapshot, ports: EngineProviderPorts,
  scope: StoryRepairRange) {
  const authority = runtime.checkpoint.storyParentAuthority ?? runtime.checkpoint.authority;
  if (authority.storyContinuation || authority.storyContentRepairPolicy !== STORY_CONTENT_REPAIR_POLICY)
    engineSiteFail('engine_story_continuation_parent_changed');
  const originalRuntime: EngineRuntime = { ...runtime, checkpoint: { ...runtime.checkpoint, authority, storyParentAuthority: undefined },
    async call(plan) {
      const { step, wireSha256 } = plan.call, saved = runtime.checkpoint.calls[step];
      plan.revalidate?.();
      if (!HISTORICAL_STORY_STEPS.includes(step) || !saved?.settled || !saved.resultAssetId ||
          saved.wireSha256 !== wireSha256 || canonicalHash(plan.wire) !== wireSha256)
        engineSiteFail('engine_story_continuation_parent_wire_changed');
      const result = await runtime.result(step);
      if (result.estimatedMicroUsd === null || result.usable === false) engineSiteFail('engine_story_continuation_parent_result_changed');
      await plan.admitSaved?.(result);
      return result;
    } };
  const original = await readEngineStorySource(originalRuntime, snapshot, ports);
  const parent = await readEngineStoryRepair(originalRuntime, snapshot, ports, original);
  const readings = parent?.outcomes.flatMap(outcome => outcome.status === 'admitted' ? [outcome.reading] : []) ?? [];
  if (!parent || readings.length !== 2 || !readings.some(reading => reading.findings.some(simpleStoryFindingIsMaterial)))
    engineSiteFail('engine_story_continuation_parent_not_held');
  const ready = prepareSimpleStoryRepair(snapshot.request, parent.source, readings, snapshot.options,
    STORY_CONTENT_REPAIR_RANGE_POLICY, scope);
  return { ...ready, original, parent, sourceSha256: canonicalHash(parent.source), inputSha256: canonicalHash(JSON.parse(ready.call.input)) };
}

export async function readEngineStoryContinuation(runtime: EngineRuntime, snapshot: StorySnapshot, ports: EngineProviderPorts, db?: PrismaClient) {
  const { authority, storyParentAuthority, calls } = runtime.checkpoint, binding = authority.storyContinuation;
  if (!binding || !storyParentAuthority || canonicalHash(storyParentAuthority) !== binding.parentAuthoritySha256)
    engineSiteFail('engine_story_continuation_parent_changed');
  const ready = await planHeldStoryContinuation(runtime, snapshot, ports, binding.scope);
  if (ready.sourceSha256 !== binding.targetSourceSha256 || ready.inputSha256 !== binding.editorInputSha256)
    engineSiteFail('engine_story_continuation_plan_changed');
  if (!calls[STORY_CONTINUATION_EDITOR]) {
    if (!db) engineSiteFail('engine_story_content_repair_meter_required');
    const meter = await inspectEngineOrderMeter(db, authority);
    const reserve = STORY_CONTINUATION_STEPS.reduce((total, slot) => total + slot.maximumMicroUsd, 0);
    if (meter.blocked || meter.logicalCalls + STORY_CONTINUATION_STEPS.length > authority.budget.maximumCalls ||
        meter.accountedMicroUsd + reserve > authority.budget.maximumMicroUsd)
      throw Object.assign(new EngineSiteError(ENGINE_STORY_CONTENT_REPAIR_REFUSED),
        { cause: new EngineSiteError('engine_story_content_repair_budget') });
  }
  const plan = prepareEngineResponse(authority, STORY_CONTINUATION_EDITOR, prepareSolWritingWire(ready.call).payload,
    value => ready.call.schema.parse(value), ports);
  const answer = await runtime.call(plan);
  try {
    const { source } = createRepairedSimpleStorySource(snapshot.request, ready.parent.source, ready.readings, engineSolStoryEditorRecord(answer),
      snapshot.options, STORY_CONTENT_REPAIR_RESERVE_MICRO_USD / 1e6, STORY_CONTENT_REPAIR_RANGE_POLICY, binding.scope, authority.bookContinuationPolicy);
    return await readStoryCandidate(runtime, snapshot, ports, source, STORY_CONTINUATION_READINGS);
  } catch (error) {
    if (error instanceof SimpleStorySourceError && !runtime.signal.aborted)
      throw Object.assign(new EngineSiteError(ENGINE_STORY_CONTENT_REPAIR_REFUSED), { cause: error });
    throw error;
  }
}

/** A saved repaired source reaches illustration only on the same authority with its settled fresh readings. */
export function assertEngineStoryRepairLineage(runtime: EngineRuntime, source: unknown) {
  const simpleSource = (source as { simpleSource?: { version?: string; repair?: { policy?: unknown; prior?: unknown; continuationRange?: unknown } } } | null)?.simpleSource;
  const { authority, calls } = runtime.checkpoint;
  if (authority.storyContinuation || simpleSource?.version === HOSTED_CONTINUED_SIMPLE_SOURCE_VERSION) {
    const binding = authority.storyContinuation;
    if (!binding || simpleSource?.version !== HOSTED_CONTINUED_SIMPLE_SOURCE_VERSION ||
        simpleSource.repair?.policy !== STORY_CONTENT_REPAIR_RANGE_POLICY ||
        canonicalHash(simpleSource.repair?.prior ?? null) !== binding.targetSourceSha256 ||
        canonicalHash(simpleSource.repair?.continuationRange ?? null) !== canonicalHash(binding.scope) ||
        [STORY_CONTINUATION_EDITOR, ...Object.values(STORY_CONTINUATION_READINGS)].some(step => !calls[step]?.settled || !calls[step]?.resultAssetId))
      engineSiteFail('engine_story_content_repair_lineage');
    return;
  }
  if (simpleSource?.version !== HOSTED_REPAIRED_SIMPLE_SOURCE_VERSION) return;
  if (!authority.storyContentRepairPolicy || authority.storyContentRepairPolicy !== simpleSource.repair?.policy ||
    [ENGINE_STORY_REPAIR_EDITOR, ...Object.values(ENGINE_REPAIRED_STORY_READINGS)].some(step => !calls[step]?.settled || !calls[step]?.resultAssetId))
    engineSiteFail('engine_story_content_repair_lineage');
}

/** Cached preparation is usable only while the exact approved manuscript and both readings can still be rebuilt. */
export async function verifySavedStoryContinuation(runtime: EngineRuntime, snapshot: StorySnapshot, ports: EngineProviderPorts,
  prepared: { source: unknown; readings: unknown }) {
  // The later cover admission cannot alter the already settled story compiler or its request authority.
  if (runtime.checkpoint.authority.coverContinuation) {
    const { coverParentAuthority } = runtime.checkpoint;
    if (!coverParentAuthority) engineSiteFail('engine_story_content_repair_lineage');
    runtime = { ...runtime, checkpoint: { ...runtime.checkpoint, authority: coverParentAuthority, coverParentAuthority: undefined } };
  }
  assertEngineStoryRepairLineage(runtime, prepared.source);
  const settled: EngineRuntime = {
    ...runtime,
    async call(plan) {
      const { step, wireSha256 } = plan.call, saved = runtime.checkpoint.calls[step];
      plan.revalidate?.();
      if (!STORY_CONTINUATION_STEPS.some(slot => slot.id === step) || !saved?.settled || !saved.resultAssetId ||
          saved.wireSha256 !== wireSha256 || canonicalHash(plan.wire) !== wireSha256)
        engineSiteFail('engine_story_content_repair_lineage');
      const result = await runtime.result(step);
      if (result.estimatedMicroUsd === null || result.usable === false) engineSiteFail('engine_story_content_repair_lineage');
      await plan.admitSaved?.(result);
      return result;
    },
  };
  const admitted = await prepareEngineStorySource(settled, snapshot, ports);
  if (canonicalHash(prepared.source) !== canonicalHash(admitted.source) ||
      canonicalHash(prepared.readings) !== canonicalHash(admitted.readings))
    engineSiteFail('engine_story_content_repair_lineage');
}

export async function prepareEngineStoryboard(runtime:EngineRuntime,snapshot:StorySnapshot,source:Awaited<ReturnType<typeof prepareEngineStorySource>>['source'],
 ports:EngineProviderPorts,prefix:'initial'|'prep'|'initial_repair_1'|'initial_repair_2'|'initial_repair_3'|'initial_repair_4'|'bound_repair',existingChildAppearance?:ExistingChildAppearance,anyRepair?:AnyStoryboardRepair){
 assertEngineStoryRepairLineage(runtime, source);
 // A compile-refusal repair is the first repair of the stage's first plan, in the first repair slot, under this order's own policy only.
 if(chainHasRefusalRepair(anyRepair)&&!engineRefusalRepairAvailable(runtime.checkpoint.authority)||isRefusalRepair(anyRepair)&&(prefix!=='initial_repair_1'||existingChildAppearance))
  engineSiteFail('engine_refusal_repair_authority');
 const repair=isRefusalRepair(anyRepair)?undefined:anyRepair;
 // A bound repair exists only as the current engine's one repair of a held bound board: with its appearance, its marker and both slots.
 if((prefix==='bound_repair')!==(repair?.binding!==undefined)||prefix==='bound_repair'&&(!existingChildAppearance||repair?.binding!==STORYBOARD_BOUND_REPAIR_VERSION||
  !usesTypedCustomerCorrections(runtime.checkpoint.authority)||![ENGINE_BOUND_REPAIR_STEP,ENGINE_BOUND_REPAIR_REVIEW_STEP].every(id=>runtime.checkpoint.authority.budget.steps.some(s=>s.id===id))))
  engineSiteFail('engine_bound_repair_authority');
 if(prefix==='initial_repair_3'&&(!runtime.checkpoint.authority.storyboardAttemptExtension||!repair?.extension||canonicalHash(repair.extension)!==canonicalHash(runtime.checkpoint.authority.storyboardAttemptExtension)))engineSiteFail('engine_initial_extension_authority');
 if(prefix==='initial_repair_4'&&(!runtime.checkpoint.authority.storyboardConcurrencyPolicy||runtime.checkpoint.authority.storyboardAttemptExtension?.maxAttempts!==5||!repair?.extension||canonicalHash(repair.extension)!==canonicalHash(runtime.checkpoint.authority.storyboardAttemptExtension)))engineSiteFail('engine_initial_concurrency_authority');
 // The stage's planner answer and whether its review was reached, so a compile refusal of the FIRST plan before any review can be named.
 const planned:{draft?:unknown;sourceDigest?:string;reviewed?:true}={};
 try{
 // A compile, source or preflight refusal of the saved planner answer (outside any call) is named once, with its exact cause.
 return await engineRefusalOutsideCalls(runtime,ENGINE_STORYBOARD_PREPARATION_REFUSED,async runtime=>{
 let draft:unknown=null;
 const diagnostic=await runSimpleStoryboardDiagnostic({request:snapshot.request,writerResult:source,options:snapshot.options,signal:runtime.signal,
  ...engineStoryboardContracts(runtime.checkpoint.authority,snapshot),existingChildAppearance,...(anyRepair?{repair:anyRepair}:{}),reviewCapacity:STORYBOARD_REVIEW_CAPACITY.version,
  generate:async original=>{
   const call = withStoryboardAppearanceSource(original, runtime.checkpoint.authority, snapshot.appearance);
   if(call.stage==='review')planned.reviewed=true;
   const repairStep=prefix.replace('initial_repair_','initial_storyboard_repair_');
   const step=prefix==='initial'?(call.stage==='storyboard'?'initial_storyboard':'initial_storyboard_review'):
    prefix==='prep'?(call.stage==='storyboard'?'prep_storyboard_0':'prep_storyboard_0_review'):
    prefix==='bound_repair'?(call.stage==='storyboard'?ENGINE_BOUND_REPAIR_STEP:ENGINE_BOUND_REPAIR_REVIEW_STEP):
     (call.stage==='storyboard'?repairStep:`${repairStep}_review`);
   // storyboard-repair successor: a stage call the held parent settled (the first planner answer) is rebuilt with that parent's authority
   // and served only from its settled receipt (the meter refuses to reserve it again); the repair and everything later are the successor's.
   // A step a same-order generation's parent bought (chain) is rebuilt the same way with that parent's authority.
   const repairSuccessor=runtime.checkpoint.authority.storyboardRepairContinuation;
   const owner=sameOrderOwner(runtime.checkpoint.authority.sameOrderContinuations,step);
   const carried=!!owner||!!repairSuccessor&&(repairSuccessor.historicalSteps as readonly string[]).includes(step);
   let callAuthority=runtime.checkpoint.authority;
   if(carried){
    const parent=owner?runtime.checkpoint.sameOrderParentAuthorities?.[owner.generation-1]:runtime.checkpoint.storyboardRepairParentAuthority;
    const expected=owner?owner.parentAuthoritySha256:repairSuccessor!.parentAuthoritySha256,saved=runtime.checkpoint.calls[step];
    const family=owner?'engine_same_order_continuation':'engine_storyboard_repair_continuation';
    if(!parent||authorityDigest(parent)!==expected)engineSiteFail(`${family}_parent_changed`);
    if(!saved?.settled||!saved.resultAssetId)engineSiteFail(`${family}_history_changed`);
    callAuthority=parent;
   }
   // The complete request is built and checked against every size fence before runtime.call reserves anything.
   const plan=engineStoryboardRequest(()=>{
    let body;
    if(call.stage==='storyboard'&&prefix.startsWith('initial_repair_')){
     body=localInitialRepairBody(runtime.checkpoint.authority,call,anyRepair,repairStep);
    }else if(call.stage==='storyboard'&&prefix==='bound_repair')body=localInitialRepairBody(runtime.checkpoint.authority,call,repair,ENGINE_BOUND_REPAIR_STEP);
    // Under the span capacity a storyboard review is measured once, by prepareEngineResponse on the transmitted payload (no earlier check of
    // a larger intermediate form); the first planner keeps the Sol writing route as it is. Legacy: byte-exact as before.
    else body=call.stage==='storyboard'?prepareSolWritingWire(call).payload
     :personalBookProviderPayload(call,'gpt-6.1-sol',engineStoryboardSpan(runtime.checkpoint.authority)?{measuredByCaller:true}:undefined);
    return prepareEngineResponse(callAuthority,step,body,x=>decodePersonalBookProviderOutput(call,x),ports);
   });
   const answer=await runtime.call(plan);
   if(call.stage==='storyboard'){draft=answer.output;planned.draft=answer.output;planned.sourceDigest=call.context.sourceDigest;}return answer.output;
  }});
 return {diagnostic,draft};
 });
 }catch(error){
  // The stage's first planner answer, refused (positive evidence, failure-policy) after its call settled and before any review call: kept
  // with the refusal for this order's bounded compile-refusal repair, where it is recompiled, never trusted.
  if(prefix==='initial'&&planned.draft!==undefined&&!planned.reviewed&&error instanceof EngineSiteError&&error.code===ENGINE_STORYBOARD_PREPARATION_REFUSED)
   plannerRefusals.set(error,{draft:planned.draft,sourceDigest:planned.sourceDigest!});
  throw error;
 }
}
const plannerRefusals=new WeakMap<object,{draft:unknown;sourceDigest:string}>();
/**
 * The refused first planner answer this stage error carries: the saved answer, the digest of the source it was planned from, and the compiler's
 * refusal identifier (the first compile-refusal identifier in its cause chain). Undefined for every other error, including a refusal by the
 * driver itself (input, source or binding checks) or one after a review call.
 */
export function engineStoryboardRefusal(error:unknown){
 if(!(error instanceof EngineSiteError)||error.code!==ENGINE_STORYBOARD_PREPARATION_REFUSED)return undefined;
 const planned=plannerRefusals.get(error);
 const code=planned?engineErrorChain(error).slice(1).map(trustedIdentifier).find(isCompileRefusalCode):undefined;
 return planned&&code?{draft:structuredClone(planned.draft),sourceDigest:planned.sourceDigest,code}:undefined;
}
const admitted=new WeakSet<object>(),supportedAdmissions=new WeakSet<object>();
type InitialPreparation=Awaited<ReturnType<typeof admitEngineInitialPreparation>>;
type HeldRepairPreparation=Awaited<ReturnType<typeof admitEngineHeldInitialRepair>>;
type HeldFinalPreparation=Awaited<ReturnType<typeof admitEngineHeldFinalPreparation>>;
type HeldExtendedPreparation=Awaited<ReturnType<typeof admitEngineHeldExtendedPreparation>>;
export type AdmittedEngineInitialPreparation=InitialPreparation|HeldRepairPreparation|HeldFinalPreparation|HeldExtendedPreparation|Awaited<ReturnType<typeof admitEngineSupportedInitialPreparation>>;
function sealPreparation<T extends object>(value:T):T{
 const freeze=(v:unknown):void=>{if(!v||typeof v!=='object'||Object.isFrozen(v))return;for(const x of Object.values(v))freeze(x);Object.freeze(v);};freeze(value);admitted.add(value);return value;
}
/** Only a complete provider-DENIED raw replay can create this in-memory capability. No supplied source/draft becomes approved. */
export async function admitEngineInitialPreparation(runtime:EngineRuntime,snapshot:StorySnapshot){
 if(runtime.checkpoint.authority.purpose!=='test')engineSiteFail('engine_preparation_parent_authority');
 const denied=():never=>engineSiteFail('engine_preparation_replay_dispatch_forbidden'),ports={fetch:denied,openAIKey:denied,anthropicKey:denied,image:denied};
 const prepared=await prepareEngineStorySource(runtime,snapshot,ports),initial=await prepareEngineStoryboard(runtime,snapshot,prepared.source,ports,'initial');
 if(engineStoryboardSupported(initial.diagnostic.status))engineSiteFail('engine_preparation_parent_not_held');
 const value={...prepared,initial,requestSha256:runtime.checkpoint.authority.requestSha256,optionsSha256:runtime.checkpoint.authority.optionsSha256,orderId:runtime.checkpoint.authority.orderId,ownerId:runtime.checkpoint.ownerId,draftId:runtime.checkpoint.draftId};
 return sealPreparation(value);
}
/** One complete held repair, admitted only by reproducing BOTH old raw wires with dispatch denied. */
export async function admitEngineHeldInitialRepair(runtime:EngineRuntime,snapshot:StorySnapshot,previous:InitialPreparation,repair:StoryboardRepair){
 assertEngineInitialPreparation(previous,runtime.checkpoint.authority,runtime.checkpoint);
 const expected={parentStoryboardDigest:previous.initial.diagnostic.storyboardDigest,draft:previous.initial.draft,review:previous.initial.diagnostic.rawReview,
  parentCompile:{selfCheckNames:true,stagingFields:true,selfCheckSourceSpans:true}};
 if(supportedAdmissions.has(previous)||'heldRepair' in previous||canonicalHash(repair)!==canonicalHash(expected))engineSiteFail('engine_held_repair_parent_changed');
 const denied=():never=>engineSiteFail('engine_preparation_replay_dispatch_forbidden');
 const initial=await prepareEngineStoryboard(runtime,snapshot,previous.source,{fetch:denied,openAIKey:denied,anthropicKey:denied,image:denied},'initial_repair_1',undefined,repair);
 if(engineStoryboardSupported(initial.diagnostic.status))engineSiteFail('engine_held_repair_not_held');
 return sealPreparation({...previous,initial,heldRepair:repair});
}
/** Admit the spent third BASE attempt under its old authority, with provider dispatch denied. */
export async function admitEngineHeldFinalPreparation(runtime:EngineRuntime,snapshot:StorySnapshot,previous:HeldRepairPreparation,repair:StoryboardRepair){
 assertEngineInitialPreparation(previous,runtime.checkpoint.authority,runtime.checkpoint);
 const expected={parentStoryboardDigest:previous.initial.diagnostic.storyboardDigest,draft:previous.initial.draft,review:previous.initial.diagnostic.rawReview,
  parentRepair:previous.heldRepair,parentCompile:{selfCheckNames:true,stagingFields:true,selfCheckSourceSpans:true}};
 if(supportedAdmissions.has(previous)||!('heldRepair' in previous)||'heldFinalRepair' in previous||canonicalHash(repair)!==canonicalHash(expected)||runtime.checkpoint.authority.storyboardAttemptExtension)engineSiteFail('engine_held_final_parent_changed');
 const denied=():never=>engineSiteFail('engine_preparation_replay_dispatch_forbidden');
 const initial=await prepareEngineStoryboard(runtime,snapshot,previous.source,{fetch:denied,openAIKey:denied,anthropicKey:denied,image:denied},'initial_repair_2',undefined,repair);
 if(engineStoryboardSupported(initial.diagnostic.status))engineSiteFail('engine_held_final_not_held');
 return sealPreparation({...previous,initial,heldFinalRepair:repair});
}
/** Historical fourth attempt: real old-authority replay only, no new dispatch or implicit upgrade. */
export async function admitEngineHeldExtendedPreparation(runtime:EngineRuntime,snapshot:StorySnapshot,previous:HeldFinalPreparation,repair:StoryboardRepair){
 assertEngineInitialPreparation(previous,runtime.checkpoint.authority,runtime.checkpoint);
 const expected={parentStoryboardDigest:previous.initial.diagnostic.storyboardDigest,draft:previous.initial.draft,review:previous.initial.diagnostic.rawReview,parentRepair:previous.heldFinalRepair,parentCompile:{selfCheckNames:true,stagingFields:true,selfCheckSourceSpans:true},extension:runtime.checkpoint.authority.storyboardAttemptExtension};
 if(supportedAdmissions.has(previous)||'heldExtendedRepair' in previous||runtime.checkpoint.authority.storyboardAttemptExtension?.maxAttempts!==4||runtime.checkpoint.authority.storyboardConcurrencyPolicy||canonicalHash(repair)!==canonicalHash(expected))engineSiteFail('engine_held_extended_parent_changed');
 const denied=():never=>engineSiteFail('engine_preparation_replay_dispatch_forbidden');
 const initial=await prepareEngineStoryboard(runtime,snapshot,previous.source,{fetch:denied,openAIKey:denied,anthropicKey:denied,image:denied},'initial_repair_3',undefined,repair);
 if(engineStoryboardSupported(initial.diagnostic.status))engineSiteFail('engine_held_extended_not_held');return sealPreparation({...previous,initial,heldExtendedRepair:repair});
}
/** Replays the final repaired plan and fresh review, never accepts a supplied diagnostic or dispatches. */
export async function admitEngineSupportedInitialPreparation(runtime:EngineRuntime,snapshot:StorySnapshot,
 previous:InitialPreparation|HeldRepairPreparation|HeldFinalPreparation|HeldExtendedPreparation,repair:StoryboardRepair){
 assertEngineInitialPreparation(previous,runtime.checkpoint.authority,runtime.checkpoint);
 const expected={parentStoryboardDigest:previous.initial.diagnostic.storyboardDigest,draft:previous.initial.draft,review:previous.initial.diagnostic.rawReview,
  ...('heldExtendedRepair' in previous?{parentRepair:previous.heldExtendedRepair,extension:runtime.checkpoint.authority.storyboardAttemptExtension,addedContracts:['sourceConcurrency']}:'heldFinalRepair' in previous?{parentRepair:previous.heldFinalRepair,extension:runtime.checkpoint.authority.storyboardAttemptExtension}:'heldRepair' in previous?{parentRepair:previous.heldRepair}:{}),parentCompile:{selfCheckNames:true,stagingFields:true,selfCheckSourceSpans:true}};
 if('heldExtendedRepair' in previous&&(runtime.checkpoint.authority.storyboardAttemptExtension?.maxAttempts!==5||!runtime.checkpoint.authority.storyboardConcurrencyPolicy))engineSiteFail('engine_initial_concurrency_authority');
 if('heldFinalRepair' in previous&&!runtime.checkpoint.authority.storyboardAttemptExtension)engineSiteFail('engine_initial_extension_authority');
 if(supportedAdmissions.has(previous)||canonicalHash(repair)!==canonicalHash(expected))engineSiteFail('engine_supported_preparation_parent_changed');
 const denied=():never=>engineSiteFail('engine_preparation_replay_dispatch_forbidden');
 const initial=await prepareEngineStoryboard(runtime,snapshot,previous.source,{fetch:denied,openAIKey:denied,anthropicKey:denied,image:denied},'heldExtendedRepair' in previous?'initial_repair_4':'heldFinalRepair' in previous?'initial_repair_3':'initial_repair_2',undefined,repair);
 if(!engineStoryboardSupported(initial.diagnostic.status))engineSiteFail('engine_supported_preparation_held');
 const value=sealPreparation({...previous,initial,initialRepair:repair});supportedAdmissions.add(value);return value;
}
export function assertEngineInitialPreparation(value:AdmittedEngineInitialPreparation,authority:EngineOrderAuthority,scope?:{ownerId:string;draftId:string}){
 if(!admitted.has(value)||authority.purpose!=='test'||!scope||value.ownerId!==scope.ownerId||value.draftId!==scope.draftId||value.orderId!==authority.orderId||value.requestSha256!==authority.requestSha256||value.optionsSha256!==authority.optionsSha256||engineStoryboardSupported(value.initial.diagnostic.status)!==supportedAdmissions.has(value))engineSiteFail('engine_preparation_parent_changed');
 if(supportedAdmissions.has(value)&&'initialRepair' in value&&canonicalHash(value.initialRepair.extension??null)!==canonicalHash(authority.storyboardAttemptExtension??null))engineSiteFail('engine_initial_extension_authority');
}
/** A cached native preparation cannot replace the admitted paid source/initial plan during resume or readmission. */
export function assertEngineSupportedPreparationCache(value:AdmittedEngineInitialPreparation,authority:EngineOrderAuthority,scope:{ownerId:string;draftId:string},cached:unknown){
 assertEngineInitialPreparation(value,authority,scope);
 if(!supportedAdmissions.has(value)||!('initialRepair' in value))engineSiteFail('engine_supported_preparation_parent_changed');
 if(cached===null)return;
 const c=cached as Record<string,unknown>|null,expected={source:value.source,readings:value.readings,initialDraft:value.initial.draft,initialReview:value.initial.diagnostic.rawReview,initialRepair:value.initialRepair};
 if(!c||typeof c!=='object'||Object.entries(expected).some(([key,v])=>!Object.prototype.hasOwnProperty.call(c,key)||c[key]===undefined||canonicalHash(c[key])!==canonicalHash(v)))engineSiteFail('engine_supported_preparation_cache_changed');
}
