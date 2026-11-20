import {describe,expect,it,vi,beforeEach} from 'vitest';
import {canonicalHash} from '@/lib/canonical-json';
// Orchestration of storyboard-bound-candidate/v1 in the engine binding (admission, origin, bound stage, bound repair input, restore).
// The real compiler side is personal-wizard/storyboard-bound-candidate.spec; the real order's receipts are the offline probe in the handoff.
const m=vi.hoisted(()=>({reviewed:[] as unknown[],status:'review_supported'}));
vi.mock('@/lib/personal-wizard/storyboard',()=>({
 prepareCurrentPersonalStoryboard:(...args:any[])=>({source:args[1],existing:args[args.length-1]}),
 compilePersonalStoryboard:(_source:any,draft:any)=>({...structuredClone(draft),version:'synthetic-world',sourceDigest:'a'.repeat(64),storyboardDigest:'b'.repeat(64)}),
 storyboardReviewDisposition:(_book:any,review:any)=>({disposition:review.disposition}),
}));
vi.mock('@/lib/personal-wizard/existing-child-appearance',async original=>({...await original<any>(),
 assertExistingChildAppearance:()=>{},existingChildAppearanceData:(x:any)=>({synthetic:x.candidateSha})}));
vi.mock('@/lib/personal-wizard/simple-storyboard-diagnostic',()=>({reviewSimpleStoryboardDraft:async(_args:any,draft:any)=>{m.reviewed.push(structuredClone(draft));
 return {status:m.status,sourceDigest:'a'.repeat(64),storyboardDigest:'b'.repeat(64),rawReview:{disposition:m.status},
  storyboard:{...structuredClone(draft),version:'synthetic-world',sourceDigest:'a'.repeat(64),storyboardDigest:'b'.repeat(64)},draftOrigin:{canonicalSha256:canonicalHash(draft)}};}}));
import {admitEngineBindingParent,assertEngineBoundWorld,engineBindingOrigin,prepareEngineBoundStoryboard,engineBoundRepairInput,engineBoundRepairOrigin,
 assertEngineRestoredBinding} from '../storyboard-binding';
import {ENGINE_BOUND_REPAIR_STEP,ENGINE_BOUND_REPAIR_REVIEW_STEP,ENGINE_BOUND_REVIEW_STEP,ENGINE_STORYBOARD_BINDING,ENGINE_BOUND_CANDIDATE} from '../storyboard-binding-policy';
import {ENGINE_CURRENT_CUSTOMER_V2} from '../current-engine-policy';
import {ENGINE_RESPONSE_SCHEMA_POLICY} from '../response-schema';
import {STORYBOARD_REFUSAL_REPAIR_VERSION} from '@/lib/personal-wizard/storyboard-repair';

const steps=[ENGINE_BOUND_REVIEW_STEP,ENGINE_BOUND_REPAIR_STEP,ENGINE_BOUND_REPAIR_REVIEW_STEP].map(id=>({id,maximumMicroUsd:1_200_000}));
const RESOLUTION={finding:'page:6:moment',cause:'composition',confirmed:'c',hypothesis:'',impact:'story',remedy:'r',changed:['p6:plan'],quotes:[],check:'k'};
const ORIGIN_KEYS=['appearanceSha256','childImageSha256','parentDraftSha256','parentReviewSha256','parentSourceDigest','parentStoryboardDigest','plannerInvoked','version','worldSha256'];
function fixture(resolutions:unknown[]=[RESOLUTION],withRepair:'ordinary'|'refusal'|'none'='ordinary'){
 const authority:any={orderId:'synthetic_order',requestSha256:'c'.repeat(64),optionsSha256:'d'.repeat(64),purpose:'customer',currentEngine:ENGINE_CURRENT_CUSTOMER_V2,
  storyboardBindingPolicy:ENGINE_STORYBOARD_BINDING,responseSchemaPolicy:ENGINE_RESPONSE_SCHEMA_POLICY,budget:{steps}};
 const runtime:any={checkpoint:{ownerId:'synthetic_owner',draftId:'synthetic_draft',authority},signal:new AbortController().signal};
 const snapshot:any={request:{},options:{}},source:any={synthetic:'bound-candidate-fixture'};
 const draft={plan:{actorAppearance:{child:{clothing:['shirt','trousers']}},pages:[{composition:'fixed'}]},sequence:{state:'fixed'},
  selfCheck:{version:'storyboard-self-check/v1',frames:[{claims:['fixed']}],designs:[],resolutions}};
 const repair=withRepair==='ordinary'?{parentStoryboardDigest:'e'.repeat(64),draft:{held:true},review:{disposition:'review_held'}}
  :withRepair==='refusal'?{refusal:STORYBOARD_REFUSAL_REPAIR_VERSION,parentSourceDigest:'e'.repeat(64),draft:{refused:true},code:'storyboard_claim_basis_withhold_binding'}:undefined;
 const initial={draft,diagnostic:{sourceDigest:'a'.repeat(64),storyboardDigest:'b'.repeat(64),rawReview:{disposition:'review_supported'}}};
 const existing:any={originalSourceDigest:'a'.repeat(64),originalStoryboardDigest:'b'.repeat(64),child:{clothing:['shirt','trousers']},candidateSha:'f'.repeat(64)};
 return {authority,runtime,snapshot,source,draft,repair,initial,existing};
}
const admit=(f:ReturnType<typeof fixture>)=>admitEngineBindingParent(f.runtime,f.snapshot,f.source,f.initial,f.repair as any);
const book=(draft:unknown)=>({...structuredClone(draft) as object,version:'synthetic-world',sourceDigest:'9'.repeat(64),storyboardDigest:'8'.repeat(64)}) as any;
beforeEach(()=>{m.reviewed.length=0;m.status='review_supported';});

describe('storyboard-bound-candidate/v1: the bound stage binds a diagnosed repair as a new plan, keeping its history',()=>{
 it('admission derives the candidate (only the resolutions emptied) and keeps the raw draft, review, repair chain and resolutions as bound history',()=>{
  const f=fixture(),parent=admit(f);
  expect(parent.draft).toBe(f.draft);expect(Object.isFrozen(parent.draft)).toBe(true);expect((parent.draft as any).selfCheck.resolutions).toEqual([RESOLUTION]);
  expect(parent.boundDraft).toEqual({...f.draft,selfCheck:{...f.draft.selfCheck,resolutions:[]}});
  expect(parent.boundDraftSha256).toBe(canonicalHash(parent.boundDraft));
  expect(parent.history).toEqual({version:ENGINE_BOUND_CANDIDATE,repairSha256:canonicalHash(f.repair),resolutionsSha256:canonicalHash([RESOLUTION])});
  const origin=engineBindingOrigin(parent,f.existing) as any;
  expect(origin.boundCandidate).toEqual({...parent.history,draftSha256:parent.boundDraftSha256});
  expect([origin.parentDraftSha256,origin.parentReviewSha256]).toEqual([canonicalHash(f.draft),canonicalHash(f.initial.diagnostic.rawReview)]);
  // The world is compared without the resolutions (history), every other byte whole: the candidate's board is the same world, a changed one is not.
  expect(()=>assertEngineBoundWorld(parent,book(parent.boundDraft))).not.toThrow();
  const changed:any=structuredClone(parent.boundDraft);changed.plan.pages[0].composition='moved';
  expect(()=>assertEngineBoundWorld(parent,book(changed))).toThrow('engine_binding_world_changed');
  const frames:any=structuredClone(parent.boundDraft);frames.selfCheck.frames[0].claims=['other'];
  expect(()=>assertEngineBoundWorld(parent,book(frames))).toThrow('engine_binding_world_changed');
 });
 it('a draft without resolutions is its own candidate: the same object and bytes, and the origin keeps exactly its earlier fields',()=>{
  for(const repair of ['ordinary','refusal','none'] as const){
   const f=fixture([],repair),parent=admit(f);
   expect(parent.boundDraft).toBe(parent.draft);expect(parent.boundDraftSha256).toBe(parent.draftSha256);expect('history' in parent).toBe(false);
   expect(Object.keys(engineBindingOrigin(parent,f.existing)).sort()).toEqual(ORIGIN_KEYS);
  }
 });
 it('resolutions without the ordinary repair that diagnosed them, or that the compiled plan does not carry, are unbound history: admission stops',()=>{
  expect(()=>admit(fixture([RESOLUTION],'none'))).toThrow('engine_binding_history_unbound');
  expect(()=>admit(fixture([RESOLUTION],'refusal'))).toThrow('engine_binding_history_unbound');
 });
 it('the bound stage compiles, reviews and returns the candidate; the bound repair takes it as its parent draft',async()=>{
  const f=fixture(),parent=admit(f);
  const r=await prepareEngineBoundStoryboard(f.runtime,f.snapshot,f.source,{} as never,parent,f.existing);
  expect(m.reviewed).toEqual([parent.boundDraft]);expect(r.draft).toBe(parent.boundDraft);
  expect(r.bindingParent).toEqual(engineBindingOrigin(parent,f.existing));
  const repair=engineBoundRepairInput(f.snapshot,f.source,parent,f.existing,{disposition:'review_held'},f.authority);
  expect(repair.draft).toEqual(parent.boundDraft);
 });
 it('restore after a pause re-derives the binding from the saved raw history: the saved candidate and origin bind, anything else refuses',()=>{
  const f=fixture(),parent=admit(f),origin=engineBindingOrigin(parent,f.existing);
  const saved=JSON.parse(JSON.stringify({source:f.source,initialDraft:f.draft,initialReview:f.initial.diagnostic.rawReview,initialRepair:f.repair,
   bindingParent:origin,draft:parent.boundDraft,appearance:{synthetic:f.existing.candidateSha}}));
  const restore=(p:any,b=book(p.draft))=>assertEngineRestoredBinding(f.runtime,f.snapshot,p,f.initial.diagnostic,f.existing,b);
  expect(restore(saved).boundDraftSha256).toBe(parent.boundDraftSha256);
  expect(()=>restore({...saved,draft:f.draft})).toThrow('engine_binding_cached_origin_changed');
  const {boundCandidate:_record,...unrecorded}=origin as any;
  expect(()=>restore({...saved,bindingParent:unrecorded})).toThrow('engine_binding_cached_origin_changed');
  expect(()=>restore({...saved,initialRepair:undefined})).toThrow('engine_binding_history_unbound');
  // The one bound repair restores with its own recorded origin, whose parent draft is the candidate.
  const bindingRepair=engineBoundRepairInput(f.snapshot,f.source,parent,f.existing,{disposition:'review_held'},f.authority);
  const repaired={...saved,bindingRepair,bindingParent:engineBoundRepairOrigin(f.snapshot,f.source,parent,f.existing,bindingRepair,f.authority),draft:{repaired:true}};
  const repairedBook={...book(repaired.draft),existingChildAppearance:{synthetic:f.existing.candidateSha}};
  expect(()=>restore(JSON.parse(JSON.stringify(repaired)),repairedBook)).not.toThrow();
  expect(()=>restore({...repaired,bindingRepair:{...bindingRepair,draft:f.draft}},repairedBook)).toThrow(/engine_bound_repair_parent_changed|engine_binding_cached_origin_changed/);
 });
});
