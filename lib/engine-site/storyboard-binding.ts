/** Versioned mechanical child binding: unchanged admitted world + current child authority + NEW review. */
import 'server-only';
import { canonicalHash } from '@/lib/canonical-json';
import { engineStoryboardSpan } from './local-trial-recovery-policy';
import { prepareCurrentPersonalStoryboard, compilePersonalStoryboard, storyboardReviewDisposition } from '@/lib/personal-wizard/storyboard';
import { reviewSimpleStoryboardDraft } from '@/lib/personal-wizard/simple-storyboard-diagnostic';
import { existingChildAppearanceData, assertExistingChildAppearance, type ExistingChildAppearance } from '@/lib/personal-wizard/existing-child-appearance';
import { PREPARATION_CONTRACTS } from '@/lib/personal-wizard/source-preparation-contracts';
import { storyboardBoundCandidate } from '@/lib/personal-wizard/storyboard-bound-candidate';
import { admitStoryboardPopulationSupplement, applyStoryboardPopulationSupplement } from '@/lib/personal-wizard/storyboard-population-supplement';
import { boundRepairScope, assertBoundRepairScope } from '@/lib/personal-wizard/storyboard-bound-repair-scope';
import { BOOK_SEQUENCE_TERMINAL_DEPARTURE } from '@/lib/local-book-sequence';
import { engineErrorChain } from './failure-diagnosis';
import { nativePlanningAuthority } from './landmark-review-continuation-record';
import { ENGINE_RESPONSES_OUTPUT_LIMIT } from './story-comparison-retry-policy';
import { STORYBOARD_REVIEW_CAPACITY } from '@/lib/personal-wizard/storyboard-review-capacity';
import { personalBookProviderPayload, decodePersonalBookProviderOutput } from '@/lib/personal-wizard/book-openai';
import { STORYBOARD_BOUND_REPAIR_VERSION, assertStoryboardRepair, isRefusalRepair, type StoryboardRepair, type AnyStoryboardRepair } from '@/lib/personal-wizard/storyboard-repair';
import type { EngineRuntime } from './durable-worker';
import type { EngineProviderPorts } from './provider-plans';
import { prepareEngineResponse } from './provider-plans';
import { prepareEngineStoryboard, engineStoryboardRequest, type StorySnapshot } from './story-preparation';
import { engineSiteFail, ENGINE_STORYBOARD_PREPARATION_REFUSED } from './contract';
import { engineRefusalOutsideCalls } from './failure-policy';
import { isCurrentCustomerEngine, usesTypedCustomerCorrections } from './current-engine-policy';
import { ENGINE_STORYBOARD_BINDING, ENGINE_BOUND_REVIEW_STEP, ENGINE_BOUND_REPAIR_STEP, ENGINE_BOUND_REPAIR_REVIEW_STEP, ENGINE_BOUND_CANDIDATE } from './storyboard-binding-policy';
import { ENGINE_RESPONSE_SCHEMA_POLICY } from './response-schema';
import { engineBoardCompileFlags, enginePreparationContracts, engineStoryboardContracts } from './storyboard-concurrency-policy';
import type { EngineOrderAuthority } from './contract';
import { BOOK_RECORD_CONTINUE_V1 } from '@/lib/personal-wizard/book-continue-policy';

export { ENGINE_STORYBOARD_BINDING, ENGINE_BOUND_REVIEW_STEP } from './storyboard-binding-policy';
const supported = (s:string) => ['review_supported','review_supported_with_notes'].includes(s);
// Board recompile flags: authority-aware (engineBoardCompileFlags); a repair's parentCompile adds a compile option only if that board used it.
const parents = new WeakMap<object,string>();
const freeze = <T>(v:T):T => { if(v&&typeof v==='object'&&!Object.isFrozen(v)){for(const x of Object.values(v))freeze(x);Object.freeze(v);}return v; };

function input(snapshot:StorySnapshot, source:unknown, repair?:AnyStoryboardRepair, existing?:ExistingChildAppearance,authority?:EngineOrderAuthority){
 return prepareCurrentPersonalStoryboard(snapshot.request,source,snapshot.options,true,true,true,undefined,true,true,repair,
  true,true,true,true,true,true,true,true,true,(authority?engineStoryboardContracts(authority,snapshot):PREPARATION_CONTRACTS).engineContinuity,existing);
}
function scope(runtime:EngineRuntime){const c=runtime.checkpoint,a=c.authority;return {orderId:a.orderId,requestSha256:a.requestSha256,optionsSha256:a.optionsSha256,ownerId:c.ownerId,draftId:c.draftId,
 ...(a.storyboardConcurrencyPolicy?{storyboardConcurrencyPolicy:a.storyboardConcurrencyPolicy}:{}),
 ...(a.materialFunctionPolicy?{materialFunctionPolicy:a.materialFunctionPolicy}:{}),
 ...(a.storyboardRequirementShapePolicy?{storyboardRequirementShapePolicy:a.storyboardRequirementShapePolicy}:{}),
 ...(a.storyboardRefusalRepairPolicy?{storyboardRefusalRepairPolicy:a.storyboardRefusalRepairPolicy}:{}),
 ...(a.storyboardRefusalRecoveryPolicy?{storyboardRefusalRecoveryPolicy:a.storyboardRefusalRecoveryPolicy}:{}),
 ...(a.storyboardLocalizedFindingPolicy?{storyboardLocalizedFindingPolicy:a.storyboardLocalizedFindingPolicy}:{})};}
/** The caller must have obtained source/initial through its live runtime or complete raw receipt replay.
 * This compiler rechecks the actual draft + bound review; a supplied diagnostic alone is never authority.
 * The bound stage compiles, reviews and returns the parent's bound candidate (storyboard-bound-candidate/v1), derived here from the verified
 * accepted draft: a diagnosed repair's resolutions are that stage's history, kept with the raw draft, review and repair chain and bound in
 * the origin. A draft without resolutions is its own candidate (the same object and bytes), so every existing binding is unchanged. */
export function admitEngineBindingParent(runtime:EngineRuntime,snapshot:StorySnapshot,source:unknown,
 initial:{draft:unknown;diagnostic:{sourceDigest:string;storyboardDigest:string;rawReview:unknown}},repair?:AnyStoryboardRepair){
 const authority=runtime.checkpoint.authority,flags=engineBoardCompileFlags(authority);
 const original=input(snapshot,source,repair,undefined,authority),book=compilePersonalStoryboard(original,initial.draft,flags),review=storyboardReviewDisposition(book,initial.diagnostic.rawReview);
 if(book.sourceDigest!==initial.diagnostic.sourceDigest||book.storyboardDigest!==initial.diagnostic.storyboardDigest)engineSiteFail('engine_binding_parent_not_supported');
 // A held parent binds ONLY through this order's typed population supplement (storyboard-population-supplement/v1): the held decision and
 // the raw draft/review stay exactly as they are; the bound candidate gains only the named kinds and the fresh bound review judges it.
 const held=supported(review.disposition)?undefined:engineHeldBoardSupplement(authority,book,initial.diagnostic.rawReview,initial.draft);
 // book-record-continue/v1: a held parent without a supplement still binds; its held review is a deferred finding, never a pass.
 if(!supported(review.disposition)&&!held&&authority.bookContinuationPolicy!==BOOK_RECORD_CONTINUE_V1)engineSiteFail('engine_binding_parent_not_supported');
 // Resolutions exist only as the answer to a diagnosis that an ordinary repair of this stage carried and the compile above verified them
 // against. Any other history (no repair, a compile-refusal repair, resolutions the compiled plan does not carry) is unbound: it stops.
 const derived=storyboardBoundCandidate(initial.draft);
 if(derived&&(!repair||isRefusalRepair(repair)||(book.selfCheck?.resolutions?.length??0)!==derived.resolutions.length))
  engineSiteFail('engine_binding_history_unbound');
 const candidate=derived?derived.candidate:initial.draft;
 const boundDraft=held?applyStoryboardPopulationSupplement(candidate,held.record):candidate;
 // The world the bound board must equal: the parent's own, or (supplement only) the parent's raw draft with exactly the named kinds.
 const worldBook=held?compilePersonalStoryboard(original,held.draft,flags):undefined;
 const parent=freeze({version:ENGINE_STORYBOARD_BINDING,scope:scope(runtime),source,sourceSha256:canonicalHash(source),draft:initial.draft,
  draftSha256:canonicalHash(initial.draft),review:initial.diagnostic.rawReview,reviewSha256:canonicalHash(initial.diagnostic.rawReview),book,
  boundDraft,boundDraftSha256:canonicalHash(boundDraft),
  ...(derived?{history:{version:ENGINE_BOUND_CANDIDATE,repairSha256:canonicalHash(repair),resolutionsSha256:canonicalHash(derived.resolutions)}}:{}),
  ...(held&&worldBook?{populationSupplement:{record:held.record,recordSha256:canonicalHash(held.record),heldDisposition:held.decision.disposition,worldBook}}:{})});
 parents.set(parent,canonicalHash(parent));return parent;
}
export type EngineStoryboardBindingParent=ReturnType<typeof admitEngineBindingParent>;
/**
 * This order's typed population supplement for exactly this held board, admitted against its raw review and raw draft
 * (storyboard-population-supplement/v1), or undefined. The record rides only on the QA-only generic same-order chain (a binding whose parent
 * hold is engine_storyboard_held); exactly one record must name this board. Never a pass: the decision stays held.
 */
export function engineHeldBoardSupplement(authority:EngineOrderAuthority,book:ReturnType<typeof compilePersonalStoryboard>,rawReview:unknown,rawDraft:unknown){
 const records=(authority.sameOrderContinuations??[]).flatMap(b=>b.populationSupplement&&b.parentHold==='engine_storyboard_held'?[b.populationSupplement]:[])
  .filter(r=>r.storyboardDigest===book.storyboardDigest);
 if(records.length!==1||!authority.storyboardBindingPolicy)return undefined;
 return admitStoryboardPopulationSupplement(book,rawReview,rawDraft,records[0]);
}
/** The held initial board continues to the child anchor only under engineHeldBoardSupplement (the gate before any anchor spend). */
export function engineHeldInitialAdmitted(runtime:EngineRuntime,snapshot:StorySnapshot,source:unknown,
 initial:{draft:unknown;diagnostic:{storyboardDigest:string;rawReview:unknown}},repair?:AnyStoryboardRepair){
 const authority=runtime.checkpoint.authority,book=compilePersonalStoryboard(input(snapshot,source,repair,undefined,authority),initial.draft,engineBoardCompileFlags(authority));
 return book.storyboardDigest===initial.diagnostic.storyboardDigest&&!!engineHeldBoardSupplement(authority,book,initial.diagnostic.rawReview,initial.draft);
}
function assertParent(parent:EngineStoryboardBindingParent,runtime:EngineRuntime,source:unknown){
 if(!parents.has(parent)||parents.get(parent)!==canonicalHash(parent)||canonicalHash(parent.scope)!==canonicalHash(scope(runtime))||canonicalHash(source)!==parent.sourceSha256)engineSiteFail('engine_binding_parent_changed');
}
/** Exact equality prevents id, population, material, geometry, state or composition loss without language heuristics. */
function world(book:ReturnType<typeof compilePersonalStoryboard>){
 // Only these identity/provenance fields legitimately change. Include every other current/future compiled contract.
 const {sourceDigest:_source,storyboardDigest:_digest,repair:_repair,existingChildAppearance:_child,...acceptedWorld}=book;
 // A diagnosed repair's resolutions are that stage's history (bound in the origin, storyboard-bound-candidate/v1), never world state: the
 // bound board, a new plan, has none. Every other self-check is compared whole, and a book without resolutions is the same world.
 const selfCheck=acceptedWorld.selfCheck;
 return selfCheck?.resolutions?.length?{...acceptedWorld,selfCheck:{...selfCheck,resolutions:[]}}:acceptedWorld;
}
/** A supplemented parent's world is its supplemented board (only the named population kinds differ from the held parent). */
const parentWorld=(parent:EngineStoryboardBindingParent)=>'populationSupplement' in parent&&parent.populationSupplement?parent.populationSupplement.worldBook:parent.book;
export function assertEngineBoundWorld(parent:EngineStoryboardBindingParent,book:ReturnType<typeof compilePersonalStoryboard>){
 if(!parents.has(parent)||parents.get(parent)!==canonicalHash(parent)||canonicalHash(world(parentWorld(parent)))!==canonicalHash(world(book)))engineSiteFail('engine_binding_world_changed');
}
export function engineBindingOrigin(parent:EngineStoryboardBindingParent,existing:ExistingChildAppearance){
 if(!parents.has(parent)||parents.get(parent)!==canonicalHash(parent))engineSiteFail('engine_binding_parent_changed');
 assertExistingChildAppearance(existing);
 if(existing.originalSourceDigest!==parent.book.sourceDigest||existing.originalStoryboardDigest!==parent.book.storyboardDigest||
  canonicalHash(existing.child.clothing)!==canonicalHash(parent.book.plan.actorAppearance!.child.clothing))engineSiteFail('engine_binding_child_origin_changed');
 return {version:ENGINE_STORYBOARD_BINDING,parentSourceDigest:parent.book.sourceDigest,parentStoryboardDigest:parent.book.storyboardDigest,
  parentDraftSha256:parent.draftSha256,parentReviewSha256:parent.reviewSha256,appearanceSha256:canonicalHash(existingChildAppearanceData(existing)),
  childImageSha256:existing.candidateSha,worldSha256:canonicalHash(world(parentWorld(parent))),plannerInvoked:false as const,
  // Only a derived candidate is recorded (its version, its bytes, and the repair chain and resolutions it set aside); otherwise exactly as before.
  ...(parent.history?{boundCandidate:{...parent.history,draftSha256:parent.boundDraftSha256}}:{}),
  // Only a supplemented (held) parent records it: the typed record, the held disposition kept as it was, the parent's own world and the bound draft.
  ...('populationSupplement' in parent&&parent.populationSupplement?{populationSupplement:{version:parent.populationSupplement.record.version,
   recordSha256:parent.populationSupplement.recordSha256,heldDisposition:parent.populationSupplement.heldDisposition,
   parentWorldSha256:canonicalHash(world(parent.book)),boundDraftSha256:parent.boundDraftSha256}}:{})};
}
export async function prepareEngineBoundStoryboard(runtime:EngineRuntime,snapshot:StorySnapshot,source:unknown,ports:EngineProviderPorts,
 parent:EngineStoryboardBindingParent,existing:ExistingChildAppearance){
 const check=()=>{assertParent(parent,runtime,source);return engineBindingOrigin(parent,existing);};const origin=check(),authority=runtime.checkpoint.authority;
 if(authority.storyboardBindingPolicy!==ENGINE_STORYBOARD_BINDING||authority.responseSchemaPolicy!==ENGINE_RESPONSE_SCHEMA_POLICY||
  !authority.budget.steps.some(s=>s.id===ENGINE_BOUND_REVIEW_STEP))engineSiteFail('engine_binding_policy_required');
 // A compile or preflight refusal of the bound draft (outside any call) is named once, with its exact cause.
 return engineRefusalOutsideCalls(runtime,ENGINE_STORYBOARD_PREPARATION_REFUSED,async runtime=>{
 // Compile and compare BEFORE buying a review. The raw accepted draft is never changed or "fixed"; the bound candidate is derived from it
 // at admission (storyboard-bound-candidate/v1) and is the only draft this stage compiles, reviews and returns.
 const bound=compilePersonalStoryboard(input(snapshot,source,undefined,existing,authority),parent.boundDraft,engineBoardCompileFlags(authority));assertEngineBoundWorld(parent,bound);
 const diagnostic=await reviewSimpleStoryboardDraft({request:snapshot.request,writerResult:source,options:snapshot.options,signal:runtime.signal,
  ...engineStoryboardContracts(authority,snapshot),existingChildAppearance:existing,reviewCapacity:STORYBOARD_REVIEW_CAPACITY.version,
  generate:async call=>{
   check();if(call.stage!=='review'||call.context.sourceDigest!==bound.sourceDigest||call.context.storyboardDigest!==bound.storyboardDigest)engineSiteFail('engine_binding_review_changed');
   // storyboard-span-capacity/v1: measured once, on the transmitted payload, by prepareEngineResponse (byte-identical wire).
   const plan=engineStoryboardRequest(()=>prepareEngineResponse(nativePlanningAuthority(runtime.checkpoint,ENGINE_BOUND_REVIEW_STEP),ENGINE_BOUND_REVIEW_STEP,
    personalBookProviderPayload(call,'gpt-6.1-sol',engineStoryboardSpan(authority)?{measuredByCaller:true}:undefined),x=>decodePersonalBookProviderOutput(call,x),ports));
   const answer=await runtime.call(plan);
   check();return answer.output;
  }},parent.boundDraft);
 check();assertEngineBoundWorld(parent,diagnostic.storyboard);
 if(diagnostic.draftOrigin?.canonicalSha256!==parent.boundDraftSha256||canonicalHash(parent.boundDraft)!==parent.boundDraftSha256||
  canonicalHash(parent.draft)!==parent.draftSha256)engineSiteFail('engine_binding_draft_changed');
 return {diagnostic,draft:parent.boundDraft,bindingParent:origin};
 });
}

/** Whether this authority owns the bound repair (the current customer engine with both slots); every other authority keeps the old stop. */
export function engineBoundRepairAvailable(authority:EngineOrderAuthority){
 return usesTypedCustomerCorrections(authority)&&authority.storyboardBindingPolicy===ENGINE_STORYBOARD_BINDING&&authority.responseSchemaPolicy===ENGINE_RESPONSE_SCHEMA_POLICY&&
  [ENGINE_BOUND_REVIEW_STEP,ENGINE_BOUND_REPAIR_STEP,ENGINE_BOUND_REPAIR_REVIEW_STEP].every(id=>authority.budget.steps.some(s=>s.id===id));
}
/**
 * The exact bound-repair input: the bound board (the admitted parent's bound candidate recompiled UNCHANGED with this appearance, recompiled
 * here and compared with the parent's world) and the raw bound review that held it. Nothing is supplied as authority: the storyboard engine
 * recompiles that board again from this input and refuses a review that does not hold it.
 */
export function engineBoundRepairInput(snapshot:StorySnapshot,source:unknown,parent:EngineStoryboardBindingParent,existing:ExistingChildAppearance,
 rawReview:unknown,authority:EngineOrderAuthority):StoryboardRepair{
 if(!parents.has(parent)||parents.get(parent)!==canonicalHash(parent)||canonicalHash(source)!==parent.sourceSha256)engineSiteFail('engine_binding_parent_changed');
 engineBindingOrigin(parent,existing);
 const bound=compilePersonalStoryboard(input(snapshot,source,undefined,existing,authority),parent.boundDraft,engineBoardCompileFlags(authority));assertEngineBoundWorld(parent,bound);
 if(supported(storyboardReviewDisposition(bound,rawReview).disposition))engineSiteFail('engine_bound_repair_not_held');
 const repair={parentStoryboardDigest:bound.storyboardDigest,draft:structuredClone(parent.boundDraft),review:structuredClone(rawReview),
  parentCompile:{selfCheckNames:true as const,stagingFields:true as const,selfCheckSourceSpans:true as const,...(bound.materialEvidenceSpans?{materialEvidenceSpans:true as const}:{})},binding:STORYBOARD_BOUND_REPAIR_VERSION};
 assertStoryboardRepair(repair);return repair;
}
/** The provenance of a repaired binding: the unchanged parent origin plus the held bound board and review the one repair replaced. */
export function engineBoundRepairOrigin(snapshot:StorySnapshot,source:unknown,parent:EngineStoryboardBindingParent,existing:ExistingChildAppearance,
 repair:StoryboardRepair,authority:EngineOrderAuthority){
 const expected=engineBoundRepairInput(snapshot,source,parent,existing,repair.review,authority);
 if(canonicalHash(repair)!==canonicalHash(expected))engineSiteFail('engine_bound_repair_parent_changed');
 return {...engineBindingOrigin(parent,existing),plannerInvoked:true as const,
  boundRepair:{version:STORYBOARD_BOUND_REPAIR_VERSION,boundStoryboardDigest:repair.parentStoryboardDigest,boundReviewSha256:canonicalHash(repair.review)}};
}
/**
 * The restore of a saved bound board (native-recipe, after a worker pause): the parent is admitted again from the saved raw history (initial
 * draft, review and repair chain), and the saved origin, draft and board must be exactly what that parent derives, with the unchanged bound
 * board (its candidate) or its one bound repair. Nothing saved is trusted as authority. Returns the re-admitted parent.
 */
export function assertEngineRestoredBinding(runtime:EngineRuntime,snapshot:StorySnapshot,prepared:{source:unknown;initialDraft:unknown;initialReview:unknown;
 initialRepair?:AnyStoryboardRepair;bindingParent?:unknown;bindingRepair?:StoryboardRepair;bindingDeparture?:{record:unknown;heldReview:unknown};draft:unknown;appearance:unknown},
 initial:{sourceDigest:string;storyboardDigest:string},appearance:ExistingChildAppearance,book:ReturnType<typeof compilePersonalStoryboard>){
 const authority=runtime.checkpoint.authority;
 const parent=admitEngineBindingParent(runtime,snapshot,prepared.source,{draft:prepared.initialDraft,diagnostic:{
  sourceDigest:initial.sourceDigest,storyboardDigest:initial.storyboardDigest,rawReview:prepared.initialReview}},prepared.initialRepair);
 if(prepared.bindingDeparture!==undefined){
  // A departure-corrected board: the same accepted parent, its held bound board/review, the chain record and the spent repair, re-derived.
  const d=prepared.bindingDeparture,c=engineBoundDepartureCandidate(snapshot,prepared.source,parent,appearance,d.heldReview,authority,runtime.checkpoint.calls);
  if(prepared.bindingRepair!==undefined||canonicalHash(c.record)!==canonicalHash(d.record)||canonicalHash(prepared.draft)!==canonicalHash(c.candidate)||
   book.storyboardDigest!==c.board.storyboardDigest||
   canonicalHash(prepared.bindingParent)!==canonicalHash(engineBoundDepartureOrigin(parent,appearance,d.heldReview,c.record,c.heldBoardDigest)))
   engineSiteFail('engine_binding_cached_origin_changed');
 }else if(prepared.bindingRepair!==undefined){
  // The repaired board's origin: the same accepted parent, its unchanged bound board and the bound review that held it.
  if(canonicalHash(prepared.bindingParent)!==canonicalHash(engineBoundRepairOrigin(snapshot,prepared.source,parent,appearance,prepared.bindingRepair,authority)))
   engineSiteFail('engine_binding_cached_origin_changed');
  if(canonicalHash(book.existingChildAppearance)!==canonicalHash(prepared.appearance))engineSiteFail('engine_bound_repair_child_changed');
 }else{
  if(canonicalHash(prepared.bindingParent)!==canonicalHash(engineBindingOrigin(parent,appearance))||
   canonicalHash(prepared.draft)!==parent.boundDraftSha256)engineSiteFail('engine_binding_cached_origin_changed');
  assertEngineBoundWorld(parent,book);
 }
 return parent;
}
/**
 * One focused repair of a held bound board (storyboard-bound-repair/v1), then a NEW review of the repaired board. The child stays pinned:
 * the planner gets the existing appearance as typed identity authority and its schema/compile refuse any other clothing. The world is
 * allowed to change only through this repair of the bound review's own findings, so the accepted parent stays the recorded origin.
 */
export async function prepareEngineBoundRepair(runtime:EngineRuntime,snapshot:StorySnapshot,source:Parameters<typeof prepareEngineStoryboard>[2],
 ports:EngineProviderPorts,parent:EngineStoryboardBindingParent,existing:ExistingChildAppearance,held:{diagnostic:{status:string;sourceDigest:string;storyboardDigest:string;rawReview:unknown}}){
 const authority=runtime.checkpoint.authority;
 if(!engineBoundRepairAvailable(authority))engineSiteFail('engine_bound_repair_authority');
 assertParent(parent,runtime,source);
 const repair=engineBoundRepairInput(snapshot,source,parent,existing,held.diagnostic.rawReview,authority);
 if(supported(held.diagnostic.status)||held.diagnostic.storyboardDigest!==repair.parentStoryboardDigest)engineSiteFail('engine_bound_repair_parent_changed');
 const result=await prepareEngineStoryboard(runtime,snapshot,source,ports,'bound_repair',existing,repair);
 assertParent(parent,runtime,source);
 const bindingParent=engineBoundRepairOrigin(snapshot,source,parent,existing,repair,authority);
 if(canonicalHash(result.diagnostic.storyboard.existingChildAppearance)!==canonicalHash(existingChildAppearanceData(existing)))engineSiteFail('engine_bound_repair_child_changed');
 return {diagnostic:result.diagnostic,draft:result.draft,repair,bindingParent};
}

/**
 * storyboard-terminal-departure/v1 on the QA-only generic chain: this order's typed bound departure correction, or undefined. Exactly one
 * record (a binding whose parent hold is engine_worker_saved_result_unusable) must name this held bound board.
 */
export function engineBoundDepartureRecord(authority:EngineOrderAuthority,boundStoryboardDigest:string){
 const records=(authority.sameOrderContinuations??[]).flatMap(b=>b.boundDeparture&&b.parentHold==='engine_worker_saved_result_unusable'?[b.boundDeparture]:[])
  .filter(r=>r.boundStoryboardDigest===boundStoryboardDigest);
 return records.length===1&&authority.storyboardBindingPolicy?records[0]:undefined;
}
/** The bound repair's own saved answer was cut at its output limit (the exact settled receipt, replayed, never re-bought). */
export function engineBoundRepairOutputCut(error:unknown){
 const codes=engineErrorChain(error).map(e=>e&&typeof e==='object'&&'code' in e?(e as {code:unknown}).code:undefined);
 return codes.includes('engine_worker_saved_result_unusable')&&codes[codes.length-1]===ENGINE_RESPONSES_OUTPUT_LIMIT;
}
/**
 * The deterministic one-entry candidate of a held bound board whose genuine bound review blocks ONLY on one terminal transition's asserted
 * destination: the bound draft with that transition's `to` replaced by `departed` (no destination), its evidence unchanged. Admitted only when
 * the record binds this bound board, its raw review and the spent bound repair's wire; every blocking issue is exactly `p{n}:transition:{entity}`
 * (continuity); n is the terminal page; the entity is a supporting character not drawn on that page; the held transition cites exactly the
 * record's quote from an established state; and the candidate passes the typed bound-repair scope gate (only that entry changed).
 */
export function engineBoundDepartureCandidate(snapshot:StorySnapshot,source:unknown,parent:EngineStoryboardBindingParent,existing:ExistingChildAppearance,
 rawReview:unknown,authority:EngineOrderAuthority,checkpointCalls:Readonly<Record<string,{wireSha256:string;settled?:boolean}>>){
 if(!parents.has(parent)||parents.get(parent)!==canonicalHash(parent)||canonicalHash(source)!==parent.sourceSha256)engineSiteFail('engine_binding_parent_changed');
 engineBindingOrigin(parent,existing);
 const flags=engineBoardCompileFlags(authority);
 const bound=compilePersonalStoryboard(input(snapshot,source,undefined,existing,authority),parent.boundDraft,flags);assertEngineBoundWorld(parent,bound);
 const record=engineBoundDepartureRecord(authority,bound.storyboardDigest),bad=():never=>engineSiteFail('engine_bound_departure_refused');
 if(!record)return bad();
 const decision=storyboardReviewDisposition(bound,rawReview),impact=decision.impact;
 if(supported(decision.disposition)||!impact||!impact.blocking.length||decision.reviewDigest!==record.boundReviewDigest)return bad();
 if(impact.blocking.some(f=>f.reason!=='blocking_impact'||!f.issues.length||f.issues.some(i=>i.ref!==record.ref||i.impact!=='continuity')))return bad();
 const failed=checkpointCalls[ENGINE_BOUND_REPAIR_STEP];
 if(!failed?.settled||failed.wireSha256!==record.failedRepairWireSha256)return bad();
 const draft=parent.boundDraft as {sequence?:{pages?:{transitions?:{entityId:string;from:{relation:string};to:{relation:string;targetId:string|null};evidence:string}[]}[]};
  plan?:{continuity?:{entities?:{id:string;kind:string}[];pages?:{visibleEntityIds?:string[]}[]}}};
 const pages=draft.sequence?.pages??[],n=record.pageNumber,page=pages[n-1];
 if(n!==pages.length||!page)return bad();
 const held=(page.transitions??[]).filter(x=>x.entityId===record.entityId);
 if(held.length!==1||held[0].evidence!==record.quote||held[0].from.relation==='unestablished'||held[0].to.relation==='departed')return bad();
 if(draft.plan?.continuity?.entities?.find(e=>e.id===record.entityId)?.kind!=='supporting_character'||
  (draft.plan?.continuity?.pages?.[n]?.visibleEntityIds??[]).includes(record.entityId))return bad();
 const candidate=structuredClone(parent.boundDraft) as typeof draft;
 candidate.sequence!.pages![n-1].transitions!.find(x=>x.entityId===record.entityId)!.to={relation:'departed',targetId:null};
 assertBoundRepairScope(boundRepairScope(impact.blocking,parent.boundDraft),parent.boundDraft,candidate);
 const board=compilePersonalStoryboard(input(snapshot,source,undefined,existing,authority),candidate,{...flags,terminalDeparture:true});
 if(canonicalHash(board.terminalDepartures)!==canonicalHash({version:BOOK_SEQUENCE_TERMINAL_DEPARTURE,departures:[{entityId:record.entityId,pageNumber:n,evidence:record.quote}]}))return bad();
 return {record,candidate:candidate as unknown,board,heldBoardDigest:bound.storyboardDigest};
}
/** The provenance of a departure-corrected binding: the unchanged parent origin plus the held bound board/review and the spent repair. */
export function engineBoundDepartureOrigin(parent:EngineStoryboardBindingParent,existing:ExistingChildAppearance,rawReview:unknown,
 record:NonNullable<ReturnType<typeof engineBoundDepartureRecord>>,heldBoardDigest:string){
 return {...engineBindingOrigin(parent,existing),plannerInvoked:true as const,boundDeparture:{version:record.version,recordSha256:canonicalHash(record),
  boundStoryboardDigest:heldBoardDigest,boundReviewSha256:canonicalHash(rawReview),failedRepairWireSha256:record.failedRepairWireSha256}};
}
/**
 * The held bound board's typed departure correction, reviewed by a NEW genuine review in the existing unused bound-repair review slot (the
 * spent, output-cut bound repair stays settled and counted; no planner is called). Its own bound-review hold is the only input.
 */
export async function prepareEngineBoundDeparture(runtime:EngineRuntime,snapshot:StorySnapshot,source:unknown,ports:EngineProviderPorts,
 parent:EngineStoryboardBindingParent,existing:ExistingChildAppearance,held:{diagnostic:{status:string;storyboardDigest:string;rawReview:unknown}}){
 const authority=runtime.checkpoint.authority;
 if(!engineBoundRepairAvailable(authority))engineSiteFail('engine_bound_repair_authority');
 assertParent(parent,runtime,source);
 if(supported(held.diagnostic.status))engineSiteFail('engine_bound_departure_refused');
 const c=engineBoundDepartureCandidate(snapshot,source,parent,existing,held.diagnostic.rawReview,authority,runtime.checkpoint.calls);
 if(c.heldBoardDigest!==held.diagnostic.storyboardDigest)engineSiteFail('engine_bound_departure_refused');
 const bindingParent=engineBoundDepartureOrigin(parent,existing,held.diagnostic.rawReview,c.record,c.heldBoardDigest);
 return engineRefusalOutsideCalls(runtime,ENGINE_STORYBOARD_PREPARATION_REFUSED,async runtime=>{
  const diagnostic=await reviewSimpleStoryboardDraft({request:snapshot.request,writerResult:source,options:snapshot.options,signal:runtime.signal,
   ...engineStoryboardContracts(authority,snapshot),terminalDeparture:true,existingChildAppearance:existing,reviewCapacity:STORYBOARD_REVIEW_CAPACITY.version,
   generate:async call=>{
    assertParent(parent,runtime,source);
    if(call.stage!=='review'||call.context.storyboardDigest!==c.board.storyboardDigest||call.context.sourceDigest!==c.board.sourceDigest)engineSiteFail('engine_binding_review_changed');
    const plan=engineStoryboardRequest(()=>prepareEngineResponse(authority,ENGINE_BOUND_REPAIR_REVIEW_STEP,
     personalBookProviderPayload(call,'gpt-6.1-sol',engineStoryboardSpan(authority)?{measuredByCaller:true}:undefined),x=>decodePersonalBookProviderOutput(call,x),ports));
    const answer=await runtime.call(plan);
    assertParent(parent,runtime,source);return answer.output;
   }},c.candidate);
  if(diagnostic.storyboard.storyboardDigest!==c.board.storyboardDigest||diagnostic.draftOrigin?.canonicalSha256!==canonicalHash(c.candidate))
   engineSiteFail('engine_binding_draft_changed');
  return {diagnostic,draft:c.candidate,bindingParent,departure:c.record,heldReview:held.diagnostic.rawReview};
 });
}