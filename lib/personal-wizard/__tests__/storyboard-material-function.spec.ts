import { runSimpleWizardBook } from '../simple-book-flow';
import { personalBookProviderPayload, personalBookProviderSchema } from '../book-openai';
import { assertEngineContinuityOptions, ENTITY_MATERIAL_FUNCTION_V2 } from '../engine-continuity-contracts';
import { vi } from 'vitest';
import { prepareSimpleStory, writeSimpleStory, type SimpleStoryDraft } from '../simple-story-engine';
import { createCurrentSimpleStorySource } from '../simple-story-source';
import { prepareCurrentPersonalStoryboard } from '../storyboard';
import { runSimpleStoryboardDiagnostic, type SimpleStoryboardDiagnosticCall } from '../simple-storyboard-diagnostic';
import { textCanonOptions } from '../../../scripts/personal-simple-story';
import { describe, expect, it } from 'vitest';
import { ENTITY_MATERIAL_FUNCTION_VERSION, MATERIAL_EVIDENCE_SPAN_RANGE, builtFromSchema, compileMaterialFunction, evidenceSpanRange, splitMaterialFunction, materialRenderAppendix } from '../storyboard-material-function';
import { INSTANCE_DISTINCTION_VERSION } from '../storyboard-instance-distinction';
import { personalStoryboardFixture } from './personal-storyboard-fixture';
import { resolvePersonalWizardOptions } from '../options';
import { preparePersonalStoryboard, compilePersonalStoryboard, personalStoryboardReviewInput, storyboardDraftSchema, personalStoryboardFrame, storyboardReviewDisposition } from '../storyboard';
import { sentenceOffsets, sourceSpans } from '../storyboard-claim-basis';
import { simpleReferenceDesigns } from '../simple-reference-designs';
import { auditionSheetContext, auditionPageChecks, auditionJudgeInstruction } from '../simple-book-reviewed-audition';

const E='personal_storyboard_material_function';
const texts=['A court','They built the court from the colourful blocks.'];
const plan={continuity:{entities:[{id:'court'},{id:'block'}]}};
const instances={version:INSTANCE_DISTINCTION_VERSION,populations:[{locationId:'garden',kinds:['block']}],entities:[]};
const lineage=(sources: any[]=[{entityId:'block'}])=>({sources,evidence:{citation:'p1:s1',quote:texts[1]}});
const rows=(b: unknown=lineage())=>[{id:'court',builtFrom:b},{id:'block',builtFrom:null}];
const compile=(r: unknown=rows())=>compileMaterialFunction(plan,instances,texts,r);

describe('entity-material-function/v1: source-bound general construction',()=>{
  it('the full flow rejects an invalid visual contract before any text-provider callback',async()=>{
    const callback=vi.fn();
    await expect(runSimpleWizardBook({request:{},options:{} as never,seed:'synthetic',signal:new AbortController().signal,
      opus:callback,reader:callback,visual:callback,engineContinuity:{materialFunction:true}} as never)).rejects.toThrow('engine_continuity_policy');
    expect(callback).not.toHaveBeenCalled();
  });
  it('refuses malformed flags or a missing instance contract before any planning call',()=>{
    expect(assertEngineContinuityOptions(undefined)).toBeUndefined();
    for(const v of [{},{materialFunction:false},{materialFunction:true,other:true},{materialFunction:true}])
      expect(()=>assertEngineContinuityOptions(v)).toThrow('engine_continuity_policy');
    expect(assertEngineContinuityOptions({materialFunction:true},true)).toEqual({materialFunction:true});
  });
  it('binds a construction to exact manuscript span and declared entity components',()=>{
    expect(compile()).toEqual({version:ENTITY_MATERIAL_FUNCTION_VERSION,entities:[{id:'court',builtFrom:lineage()}]});
    expect(compile(rows(null)).entities).toEqual([]);
  });
  it('accepts declared location populations as components, never guessed source kinds',()=>{
    expect(compile(rows(lineage([{locationId:'garden',kind:'block'}]))).entities).toHaveLength(1);
    for(const source of [{locationId:'missing',kind:'block'},{locationId:'garden',kind:'stone'},{locationId:'garden',kind:'Block'}])
      expect(()=>compile(rows(lineage([source])))).toThrow(E);
  });
  it('refuses missing annotations, unknown or duplicate owners, unknown/self/duplicate components',()=>{
    for(const r of [rows().slice(0,1),[...rows(),rows()[0]],[{id:'other',builtFrom:null},rows()[1]],
      rows(lineage([{entityId:'court'}])),rows(lineage([{entityId:'missing'}])),rows(lineage([{entityId:'block'},{entityId:'block'}])),
      [{id:'court'},{id:'block',builtFrom:null}]]) expect(()=>compile(r)).toThrow(E);
  });
  it('refuses unquoted evidence, a quote from another span and invented fields',()=>{
    for(const evidence of [{citation:'p1:s2',quote:texts[1]},{citation:'p1:s1',quote:'Invented colourful blocks.'},{citation:'p0:s1',quote:texts[1]}])
      expect(()=>compile(rows({...lineage(),evidence}))).toThrow(E);
    expect(builtFromSchema.safeParse({...lineage(),shape:'cube'}).success).toBe(false);
  });
  it('refuses cyclic material ownership, but shared acyclic components do not recurse repeatedly',()=>{
    expect(()=>compile([{id:'court',builtFrom:lineage()},{id:'block',builtFrom:lineage([{entityId:'court'}])}])).toThrow(E);
  });
  it('unmarked contexts produce byte-empty appendices; malformed opt-in markers refuse',()=>{
    expect(materialRenderAppendix({})).toBe('');
    expect(()=>materialRenderAppendix({materialFunction:{version:'wrong',entities:[]}})).toThrow();
  });
});

describe('material/function production compiler and image projection (no provider)',()=>{
  async function world(enabled=true){
    const f=await personalStoryboardFixture(),options=resolvePersonalWizardOptions(),flags=Array(16).fill(undefined);
    flags[2]=true;flags[15]=true;
    const source=preparePersonalStoryboard(...([f.request,f.result,options,...flags,...(enabled?[{materialFunction:true}]:[])] as Parameters<typeof preparePersonalStoryboard>));
    const draft=structuredClone(f.draft) as any;
    for(const l of draft.plan.locations)l.population=[];
    for(const e of draft.plan.continuity.entities){e.invariants.push({attribute:'kind',value:e.id==='hut'?'hut':'ribbon'});if(enabled)e.builtFrom=null;}
    const spans=sourceSpans([f.result.manuscript.title,...f.result.manuscript.pages.map(p=>p.text)]);
    if(enabled)draft.plan.continuity.entities.find((e:any)=>e.id==='hut').builtFrom={sources:[{entityId:'ribbon'}],evidence:{citation:spans.p1[0].id,quote:spans.p1[0].text}};
    return {...f,source,draft,book:compilePersonalStoryboard(source,draft)};
  }
  it('is opt-in, binds the compiled book/review and preserves legacy plan data without annotations',async()=>{
    const on=await world(),off=await world(false);
    expect(on.book.materialFunction?.entities[0].id).toBe('hut');
    expect(personalStoryboardReviewInput(on.book).materialFunction).toEqual(on.book.materialFunction);
    expect(off.book.materialFunction).toBeUndefined();expect(on.book.sourceDigest).not.toBe(off.book.sourceDigest);
    expect(on.book.plan.continuity!.entities.some(e=>'builtFrom' in e)).toBe(false);
    const stripped=splitMaterialFunction(on.draft);
    expect(compilePersonalStoryboard(off.source,stripped.draft).plan).toEqual(on.book.plan);
  });
  it('extends the actual planner schema with explicit nullable builtFrom and refuses unquoted data before admission',async()=>{
    const w=await world(),bad=structuredClone(w.draft);
    bad.plan.continuity.entities[0].builtFrom.evidence.quote='not a manuscript sentence';
    expect(()=>compilePersonalStoryboard(w.source,bad)).toThrow(E);
    const schema=storyboardDraftSchema({landmarkKindContract:true,instanceDistinctionContract:true,engineContinuity:{materialFunction:true}}) as any;
    const entity=schema.shape.plan.shape.continuity.shape.entities.element;
    expect(entity.safeParse(w.draft.plan.continuity.entities[1]).success).toBe(true);
    const missing={...w.draft.plan.continuity.entities[1]};delete missing.builtFrom;
    expect(entity.safeParse(missing).success).toBe(false);
    const wire=personalBookProviderSchema({stage:'storyboard',input:'{}',instructions:'synthetic',maxOutputTokens:1000,
      context:{narrativeSpreads:8,sourceDigest:'a'.repeat(64),landmarkKindContract:true,instanceDistinctionContract:true,
        engineContinuity:{materialFunction:true}}}) as any;
    expect(wire.shape.plan.shape.continuity.shape.entities.element.shape.builtFrom.safeParse(null).success).toBe(true);
  });
  it('reaches real sheet contexts and both render/judge instructions; page metadata is scoped to visibility',async()=>{
    const w=await world(),designs=simpleReferenceDesigns(w.book,true);
    const sheet=auditionSheetContext('entities',designs.entities);
    expect(sheet.context.materialFunction).toEqual(w.book.materialFunction);
    expect(sheet.requirementIds).toContain('material:hut');
    expect(materialRenderAppendix(sheet.context)).toContain(w.book.materialFunction!.entities[0].builtFrom.evidence.quote);
    expect(auditionJudgeInstruction('sheet',sheet.context)).toContain('A grey or shaded assembled');
    const checks=auditionPageChecks(w.book,0,'synthetic companion');
    expect(checks.materialFunction?.entities.every(e=>w.book.plan.continuity!.pages[0].visibleEntityIds.includes(e.id))).toBe(true);
  });
  it('a recorded material/contact contradiction holds actual frame admission; accepted wedge/grey cases do not invent a defect',async()=>{
    const w=await world();
    // Controlled reviewer answers prove gating, not pixel recognition or model diligence.
    const cases=[
      ['wedge on a flat face',false],['cube on a flat face',false],['grey/shaded assembled blocks; no stated palette',false],
      ['assembled blocks in the source palette',false],['tilted edge contradicts flat-face landing',true],
      ['monolithic carved mass replaces discrete source blocks',true],['grey contradicts a source-explicit colourful palette',true],
      ['square contradicts a source-explicit round shape',true],
    ] as const;
    for(const [observation,held] of cases){
      const review={...structuredClone(w.review),sourceDigest:w.book.sourceDigest,storyboardDigest:w.book.storyboardDigest};
      if(held)Object.assign(review.bookChecks.find(c=>c.category==='continuity')!,{verdict:'contradiction',observation});
      expect(storyboardReviewDisposition(w.book,review).disposition).toBe(held?'held_contradiction':'review_supported');
      if(held)expect(()=>personalStoryboardFrame(w.book,review,1,w.current)).toThrow('held_contradiction');
      else expect(personalStoryboardFrame(w.book,review,1,w.current).context.storyboardDigest).toBe(w.book.storyboardDigest);
    }
  });

});


describe('material/function actual diagnostic boundary with injected text transports only',()=>{
  it.each([
    { policy: undefined, held: false }, { policy: undefined, held: true },
    { policy: ENTITY_MATERIAL_FUNCTION_V2, held: false }, { policy: ENTITY_MATERIAL_FUNCTION_V2, held: true },
  ])('propagates the contract across every await, $policy held=$held', async ({ policy, held }) => {
    const engineContinuity = { materialFunction: true as const, ...(policy ? { materialFunctionPolicy: policy } : {}) };
    const f=await personalStoryboardFixture(),options=textCanonOptions(resolvePersonalWizardOptions()),plan=f.result.plan;
    const prepared=prepareSimpleStory(f.request,options,'material-diagnostic-fixture');
    const draft:SimpleStoryDraft={title:plan.title,childGoal:plan.childGoal,companionWant:plan.companionWant,comicPromise:plan.comicPromise,
      ending:plan.ending,pages:f.result.manuscript.pages.map(p=>({text:p.text+' נועה ודיני משחקות בציור.'})),
      pageMap:plan.beats.map(({pageNumber:_n,...b})=>b),resilienceMoments:plan.resilience.moments.map(({pageNumber,...m})=>({page:pageNumber,...m}))};
    const records:Record<string,any>={};
    const generated=await writeSimpleStory(prepared,async call=>{
      const output=call.stage==='author'?structuredClone(draft):{...structuredClone(draft),editorChanges:['Synthetic structure only.']};
      const usage={inputTokens:1000,outputTokens:2000},termination={code:0,signal:null};
      records[call.stage]={output,usage,estimatedMicroUsd:100000,metadata:{kind:'cli_reported_estimate_not_invoice',reportedModels:['claude-opus-5-5'],termination},
        raw:{termination,killConfirmed:true,stopped:false,stdout:JSON.stringify({type:'result',subtype:'success',is_error:false,
          session_id:call.stage==='author'?'11111111-1111-4111-8111-111111111111':'22222222-2222-4222-8222-222222222222',
          total_cost_usd:.1,modelUsage:{'claude-opus-5-5':usage},structured_output:output})}};
      return {output,usage,estimatedUsd:.1};
    },{model:'claude-opus-5-5',reservedUsd:2});
    const writerResult=createCurrentSimpleStorySource(f.request,generated,records as {author:unknown;editor:unknown},options);
    const flags=Array(16).fill(undefined);flags[2]=true;flags[15]=true;
    const source=prepareCurrentPersonalStoryboard(...([f.request,writerResult,options,...flags,engineContinuity] as unknown as Parameters<typeof prepareCurrentPersonalStoryboard>));
    const annotated=structuredClone(f.draft) as any;
    for(const l of annotated.plan.locations)l.population=[];
    if (policy) annotated.plan.recurringProps[0].design = held ? 'a metal ribbon used as a magnet' : 'one red ribbon';
    for (const e of annotated.plan.continuity.entities) {
      e.invariants.push({ attribute: 'kind', value: e.id === 'hut' ? 'hut' : 'ribbon' });
      if (policy) e.construction = { kind: e.id === 'ribbon' ? 'source_unspecified' : 'no_component_claim' };
      else e.builtFrom = null;
    }
    const book=compilePersonalStoryboard(source,annotated),review={...structuredClone(f.review),sourceDigest:book.sourceDigest,storyboardDigest:book.storyboardDigest};
    if(held)Object.assign(review.bookChecks.find(c=>c.category==='continuity')!,{verdict:'contradiction',observation: policy ? 'The invented magnetic material changes the action.' : 'Source construction is not supported.'});
    const generate=vi.fn(async(call:SimpleStoryboardDiagnosticCall)=>structuredClone(call.stage==='storyboard'?annotated:review));
    const result=await runSimpleStoryboardDiagnostic({request:f.request,writerResult,options,signal:new AbortController().signal,generate,
      landmarkKindContract:true,instanceDistinctionContract:true,engineContinuity});
    expect(generate).toHaveBeenCalledTimes(2);
    expect(JSON.parse(generate.mock.calls[0][0].input).materialSourceSpans.p1).toBeDefined();
    expect(generate.mock.calls.every(([call])=>call.context.engineContinuity?.materialFunction)).toBe(true);
    const [planner, reviewer] = generate.mock.calls.map(([call]) => call);
    expect(reviewer.instructions).toContain('ENTITY MATERIAL/FUNCTION CONTRACT');
    const wire = personalBookProviderPayload(planner, 'gpt-6.1-sol');
    expect(JSON.stringify(wire.text.format)).toContain(policy ? '"construction"' : '"builtFrom"');
    if (policy) {
      const v2Rule = 'When the story leaves material or component makeup open';
      expect(planner.instructions).toContain(v2Rule);
      expect(reviewer.instructions).toContain(v2Rule);
      expect(reviewer.instructions).not.toContain('Missing, invented or ambiguous lineage holds');
      expect(JSON.parse(reviewer.input).materialFunction.unspecified).toEqual(['ribbon']);
      expect(generate.mock.calls.every(([call]) => call.context.engineContinuity?.materialFunctionPolicy === policy)).toBe(true);
    } else {
      expect(reviewer.instructions).toContain('Missing, invented or ambiguous lineage holds');
      expect(wire.instructions).not.toContain('source_unspecified');
    }
    expect(JSON.parse(generate.mock.calls[1][0].input).materialFunction).toEqual(book.materialFunction);
    expect(result.status).toBe(held?'held_contradiction':'review_supported');
    expect(result.framePackets.length).toBe(held?0:book.narrativeSpreads+1);
  });
});

describe('entity-material-function/v2, source-unspecified construction', () => {
  const engineContinuity = { materialFunction: true, materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2 } as const;

  it('compiles only the declared components and keeps explicit unspecified IDs', () => {
    const annotations = [
      { id: 'court', construction: { kind: 'source_bound', builtFrom: lineage() } },
      { id: 'block', construction: { kind: 'source_unspecified' } },
    ];
    expect(compileMaterialFunction(plan, instances, texts, annotations, ENTITY_MATERIAL_FUNCTION_V2)).toEqual({
      version: ENTITY_MATERIAL_FUNCTION_V2, entities: [{ id: 'court', builtFrom: lineage() }], unspecified: ['block'],
    });
    for (const invalid of [rows(), annotations.slice(0, 1), [...annotations, annotations[1]],
      [{ id: 'court', construction: { kind: 'source_unspecified', builtFrom: lineage() } }, annotations[1]],
      [{ id: 'court', construction: { kind: 'source_bound', builtFrom: lineage([{ entityId: 'missing' }]) } }, annotations[1]],
      [{ id: 'court', construction: { kind: 'source_bound', builtFrom: { ...lineage(), evidence: { citation: 'p1:s1', quote: 'A different sentence.' } } } }, annotations[1]]]) {
      expect(() => compileMaterialFunction(plan, instances, texts, invalid, ENTITY_MATERIAL_FUNCTION_V2)).toThrow(E);
    }
    expect(() => compileMaterialFunction(plan, instances, texts, annotations)).toThrow(E);
    expect(() => assertEngineContinuityOptions({ materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2 }, true)).toThrow('engine_continuity_policy');
    expect(() => materialRenderAppendix({ materialFunction: {
      version: ENTITY_MATERIAL_FUNCTION_V2, entities: [{ id: 'court', builtFrom: lineage() }], unspecified: ['court'],
    } })).toThrow('personal_storyboard_material_function_coverage');
  });

  it('keeps the same declaration in review and scopes both sheets and pages without inventing a material check', async () => {
    const f = await personalStoryboardFixture(), options = resolvePersonalWizardOptions();
    const prepare = (policy: typeof engineContinuity | { materialFunction: true }) => {
      const args: Parameters<typeof preparePersonalStoryboard> = [f.request, f.result, options];
      args[5] = true; // landmarkKindContract
      args[18] = true; // instanceDistinctionContract
      args[19] = policy;
      return preparePersonalStoryboard(...args);
    };
    const v1Source = prepare({ materialFunction: true }), source = prepare(engineContinuity);
    const draft = structuredClone(f.draft) as any;
    for (const location of draft.plan.locations) location.population = [];
    draft.plan.recurringProps[0].design = 'one red ribbon';
    for (const e of draft.plan.continuity.entities) {
      e.invariants.push({ attribute: 'kind', value: e.id === 'hut' ? 'hut' : 'ribbon' });
      e.construction = { kind: e.id === 'ribbon' ? 'source_unspecified' : 'no_component_claim' };
    }
    const book = compilePersonalStoryboard(source, draft);
    const oldDraft = structuredClone(splitMaterialFunction(draft, ENTITY_MATERIAL_FUNCTION_V2).draft) as typeof draft;
    for (const e of oldDraft.plan.continuity.entities) e.builtFrom = null;
    const v1 = compilePersonalStoryboard(v1Source, oldDraft);
    expect(v1.materialFunction).toEqual({ version: ENTITY_MATERIAL_FUNCTION_VERSION, entities: [] });
    expect(book.plan).toEqual(v1.plan);
    expect(book.sourceDigest).not.toBe(v1.sourceDigest);
    expect(book.storyboardDigest).not.toBe(v1.storyboardDigest);
    expect(() => compilePersonalStoryboard(v1Source, draft)).toThrow();
    expect(() => compilePersonalStoryboard(source, oldDraft)).toThrow();
    const mixed = structuredClone(draft);
    mixed.plan.continuity.entities[0].builtFrom = null;
    expect(() => compilePersonalStoryboard(source, mixed)).toThrow();
    const oldReview = { ...f.review, sourceDigest: v1.sourceDigest, storyboardDigest: v1.storyboardDigest };
    expect(() => storyboardReviewDisposition(book, oldReview)).toThrow();

    const packet = { version: ENTITY_MATERIAL_FUNCTION_V2, entities: [], unspecified: ['ribbon'] };
    expect(personalStoryboardReviewInput(book).materialFunction).toEqual(packet);
    expect(book.plan.continuity!.entities.find(e => e.id === 'hut')?.invariants).toContainEqual({ attribute: 'material', value: 'wood' });
    const designs = simpleReferenceDesigns(book, true, true, f.result.manuscript.pages.map(p => p.text), true);
    const entities = auditionSheetContext('entities', designs.entities);
    const locations = auditionSheetContext('locations', designs.locations);
    expect(entities.context.materialFunction).toEqual(packet);
    expect(locations.context.materialFunction).toEqual({ ...packet, unspecified: [] });
    expect(materialRenderAppendix(entities.context)).toContain('visually neutral surface');
    expect(auditionJudgeInstruction('sheet', entities.context)).toContain('ordinary paint, shading or texture alone');
    expect(auditionPageChecks(book, 0, 'synthetic companion').materialFunction).toEqual(packet);
    const hidden = auditionPageChecks(book, 2, 'synthetic companion');
    expect(hidden.materialFunction).toEqual({ ...packet, unspecified: [] });
    expect(hidden.requirementIds).not.toContain('material:ribbon');
  });
});

describe('material-evidence-span-range/v1: an exact same-page anchor-to-full-span-end evidence range (compile only)', () => {
  const page = 'They built the court.  From the blue blocks! And the red ones? Then they played… All day. Until dark. The end.';
  const T = ['A court', page, 'Another page. Here.'];
  const s = sourceSpans(T).p1.map(x => x.text), quote = (a: number, b: number) => page.slice(page.indexOf(s[a]), page.indexOf(s[b]) + s[b].length);
  it('keeps sourceSpans serialized bytes unchanged on the shared segmentation helper', () => {
    expect(JSON.stringify(sourceSpans(['A court', ' One. Two!  Three?\nFour… "Five." Six', '']))).toBe(JSON.stringify({ p0: [{ id: 'p0:s1', text: 'A court' }],
      p1: [{ id: 'p1:s1', text: 'One.' }, { id: 'p1:s2', text: 'Two!' }, { id: 'p1:s3', text: 'Three?' }, { id: 'p1:s4', text: 'Four…' }, { id: 'p1:s5', text: '"Five."' }, { id: 'p1:s6', text: 'Six' }], p2: [] }));
    const text = ' One. Two!  Three?\nFour… "Five." Six';
    expect(sentenceOffsets(text).map(o => text.slice(o.start, o.end))).toEqual(sourceSpans(['', text]).p1.map(x => x.text));
  });
  it('accepts only the exact anchor start through a later full sentence end, original whitespace included, at most six sentences', () => {
    expect(evidenceSpanRange(T, 'p1:s2', quote(1, 3))).toEqual({ from: 'p1:s2', to: 'p1:s4' });
    expect(evidenceSpanRange(T, 'p1:s1', quote(0, 1))).toEqual({ from: 'p1:s1', to: 'p1:s2' });
    expect(evidenceSpanRange(T, 'p1:s1', quote(0, 5))).toEqual({ from: 'p1:s1', to: 'p1:s6' });
    expect(evidenceSpanRange(T, 'p1:s1', quote(0, 6))).toBeUndefined(); // seven sentences
    expect(evidenceSpanRange(T, 'p1:s2', s[1])).toBeUndefined(); // a single sentence is the strict path, not a range
  });
  it('refuses a non-canonical citation, another page, a partial end, a moved anchor and skipped text', () => {
    for (const c of ['p01:s2', 'p1:s02', 'p1:s0', 'p+1:s2', 'P1:s2', 'p1:s2 ', 'p9:s1', 'p1:s99']) expect(evidenceSpanRange(T, c, quote(1, 3))).toBeUndefined();
    expect(evidenceSpanRange(T, 'p2:s1', quote(1, 3))).toBeUndefined();
    expect(evidenceSpanRange(T, 'p1:s2', quote(1, 3).slice(0, -1))).toBeUndefined();
    expect(evidenceSpanRange(T, 'p1:s2', quote(1, 3).slice(1))).toBeUndefined();
    expect(evidenceSpanRange(T, 'p1:s1', quote(1, 3))).toBeUndefined();
    expect(evidenceSpanRange(T, 'p1:s2', `${s[1]} ${s[3]}`)).toBeUndefined();
    expect(evidenceSpanRange(T, 'p1:s1', quote(0, 1).replace('  ', ' '))).toBeUndefined();
  });
  it('the compiler records a used range only when asked; strict otherwise; a bad quote still refuses with the option', () => {
    const lin = (citation: string, q: string) => [{ id: 'court', builtFrom: { sources: [{ entityId: 'block' }], evidence: { citation, quote: q } } }, { id: 'block', builtFrom: null }];
    expect(() => compileMaterialFunction(plan, instances, T, lin('p1:s2', quote(1, 3)))).toThrow(E);
    const used: unknown[] = [];
    expect(compileMaterialFunction(plan, instances, T, lin('p1:s2', quote(1, 3)), undefined, { record: r => used.push(r) }).entities[0].id).toBe('court');
    expect(used).toEqual([{ id: 'court', from: 'p1:s2', to: 'p1:s4' }]);
    const none: unknown[] = [];
    compileMaterialFunction(plan, instances, T, lin('p1:s2', s[1]), undefined, { record: r => none.push(r) });
    expect(none).toEqual([]);
    for (const [c, q] of [['p01:s2', quote(1, 3)], ['p1:s1', quote(1, 3)], ['p1:s2', quote(1, 3).slice(0, -1)]])
      expect(() => compileMaterialFunction(plan, instances, T, lin(c, q), undefined, { record: () => undefined })).toThrow(E);
  });
  it('the board option needs the source material policy, and a board that uses no range is byte-identical with no marker', async () => {
    const f = await personalStoryboardFixture(), options = resolvePersonalWizardOptions();
    const prepare = (policy: object) => { const args: Parameters<typeof preparePersonalStoryboard> = [f.request, f.result, options];
      args[5] = true; args[18] = true; args[19] = policy as never; return preparePersonalStoryboard(...args); };
    const source = prepare({ materialFunction: true, materialFunctionPolicy: ENTITY_MATERIAL_FUNCTION_V2 }), v1Source = prepare({ materialFunction: true });
    const draft = structuredClone(f.draft) as any;
    for (const location of draft.plan.locations) location.population = [];
    draft.plan.recurringProps[0].design = 'one red ribbon';
    for (const e of draft.plan.continuity.entities) {
      e.invariants.push({ attribute: 'kind', value: e.id === 'hut' ? 'hut' : 'ribbon' });
      e.construction = { kind: e.id === 'ribbon' ? 'source_unspecified' : 'no_component_claim' };
    }
    const strict = compilePersonalStoryboard(source, structuredClone(draft)), ranged = compilePersonalStoryboard(source, structuredClone(draft), { materialEvidenceSpans: true });
    expect(JSON.stringify(ranged)).toBe(JSON.stringify(strict));
    expect('materialEvidenceSpans' in ranged).toBe(false);
    expect('materialEvidenceSpans' in personalStoryboardReviewInput(ranged)).toBe(false);
    const oldDraft = structuredClone(splitMaterialFunction(draft, ENTITY_MATERIAL_FUNCTION_V2).draft) as any;
    for (const e of oldDraft.plan.continuity.entities) e.builtFrom = null;
    expect(() => compilePersonalStoryboard(v1Source, oldDraft, { materialEvidenceSpans: true })).toThrow('personal_storyboard_material_evidence_spans_policy');
    expect(() => compilePersonalStoryboard(source, structuredClone(draft), { materialEvidenceSpans: 1 as never })).toThrow('personal_storyboard_material_evidence_spans_policy');
    expect(MATERIAL_EVIDENCE_SPAN_RANGE).toBe('material-evidence-span-range/v1');
  });
});