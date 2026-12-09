import {it,expect} from 'vitest';
import {personalStoryboardFixture} from './personal-storyboard-fixture';
import {resolvePersonalWizardOptions} from '../options';
import {preparePersonalStoryboard,compilePersonalStoryboard} from '../storyboard';
import {auditionPageContext,auditionJudgeInstruction,LANDMARK_DESIGN_HEAD_VERSION,LANDMARK_COVERAGE_TOPOLOGY_VERSION} from '../simple-book-reviewed-audition';
import {SINGLE_INSTANCE_REVIEW,SINGLE_INSTANCE_JUDGE_RULES,singleInstanceFromContext,normalizeDuplicateFinding} from '../single-instance-policy';
import {REVIEW_ERROR_RECOVERY} from '../review-error-recovery-policy';

const contextFor=async(singleInstance?:typeof SINGLE_INSTANCE_REVIEW)=>{
  // Same compiled native source as engine-continuity-combined.spec (landmark kinds bound), so the page context is the real v7 one.
  const f=await personalStoryboardFixture('short','elephant_momo'),flags=Array(16).fill(undefined);flags[2]=true;flags[15]=true;
  const source=preparePersonalStoryboard(...([f.request,f.result,resolvePersonalWizardOptions(),...flags,{materialFunction:true,companionScale:true}] as unknown as Parameters<typeof preparePersonalStoryboard>));
  const draft=structuredClone(f.draft) as any;draft.plan.continuity.companionStandingHeightInChildHeights=.7;
  for(const l of draft.plan.locations)l.population=[];
  for(const e of draft.plan.continuity.entities){e.invariants.push({attribute:'kind',value:e.id==='hut'?'hut':'ribbon'});e.builtFrom=null;}
  const book=compilePersonalStoryboard(source,draft);
  const image=(name:string)=>({imageName:name+'.png',imageSha:name.padEnd(64,'a').slice(0,64)});
  const images=[image('c'),image('d'),image('e'),image('f')];
  const refs={entities:{image:images[2],status:'approved_reference' as const,knownFlaws:[]},locations:{image:images[3],status:'approved_reference' as const,knownFlaws:[]}};
  return auditionPageContext(book,{pageNumber:1},1,'Momo',images,refs,null,LANDMARK_DESIGN_HEAD_VERSION,LANDMARK_COVERAGE_TOPOLOGY_VERSION,true,
    undefined,undefined,undefined,undefined,REVIEW_ERROR_RECOVERY,singleInstance);
};

it('single-instance-review/v1 is bound in the page context and only then adds its judge rule (absent: bytes unchanged)',async()=>{
  const before=await contextFor(),after=await contextFor(SINGLE_INSTANCE_REVIEW);
  expect(before.context).not.toHaveProperty('singleInstance');
  expect(after.context).toMatchObject({singleInstance:SINGLE_INSTANCE_REVIEW});
  expect(after.contextSha).not.toBe(before.contextSha);
  const {singleInstance,requirementIds,...rest}=after.context as Record<string,unknown> & {requirementIds:string[]};
  expect(singleInstance).toBe(SINGLE_INSTANCE_REVIEW);
  const {requirementIds:oldIds,...oldRest}=before.context as Record<string,unknown> & {requirementIds:string[]};
  expect(rest).toEqual(oldRest);
  // The only other change: one typed duplicate requirement per bound cast member and story object (never a landmark), appended in order.
  const landmarks=new Set((before.context as any).checks.uniqueLandmarks.map((l:{id:string})=>l.id));
  const subjects=[...new Set(oldIds.flatMap(id=>{const m=/^(?:cast|entity):(.+)$/.exec(id);return m&&!landmarks.has(m[1])?[m[1]]:[];}))];
  expect(subjects.length).toBeGreaterThan(1);
  expect(requirementIds).toEqual([...oldIds,...subjects.map(s=>'single_instance:'+s),...subjects.map(s=>'possible_instance:'+s)]);
  expect(requirementIds.some(id=>[...landmarks].some(l=>id.endsWith('_instance:'+l)))).toBe(false);
  const old=auditionJudgeInstruction('page',before.context),next=auditionJudgeInstruction('page',after.context);
  expect(old).not.toContain('SINGLE INSTANT');
  expect(next).toBe(old+'\n'+SINGLE_INSTANCE_JUDGE_RULES);
  expect(SINGLE_INSTANCE_JUDGE_RULES).toMatch(/single_instance:ID when you are sure/);
  expect(SINGLE_INSTANCE_JUDGE_RULES).toMatch(/possible_instance:ID when it might be/);
  // The controls Codex named stay non-copies in the rule text (model perception itself is not provable offline).
  for(const control of [/Reflections/,/population/,/partly hidden/,/independently of any other issue in the same check/])expect(SINGLE_INSTANCE_JUDGE_RULES).toMatch(control);
});

it('Codex HOLD 9E6EC0BA: each bound duplicate citation carries its own certainty; safety, identity and unbound citations are untouched',()=>{
  const f=(requirement:string,verdict:'defect'|'uncertain',impact:string,bound=true,category='props')=>({category,requirement,verdict,impact,note:'n',bound});
  expect(normalizeDuplicateFinding(f('single_instance:ball','uncertain','detail'))).toMatchObject({verdict:'defect',impact:'story'});
  expect(normalizeDuplicateFinding(f('single_instance:ball','defect','continuity'))).toMatchObject({verdict:'defect',impact:'story'});
  expect(normalizeDuplicateFinding(f('possible_instance:hat','defect','story'))).toMatchObject({verdict:'uncertain',impact:'detail'});
  // Codex HOLD 396D8EC1: certainty follows the requirement even for a protected label; the protected label itself is kept.
  expect(normalizeDuplicateFinding(f('single_instance:boat','uncertain','identity'))).toMatchObject({verdict:'defect',impact:'identity'});
  expect(normalizeDuplicateFinding(f('possible_instance:ribbon','defect','identity'))).toMatchObject({verdict:'uncertain',impact:'identity'});
  expect(normalizeDuplicateFinding(f('single_instance:ball','defect','safety'))).toMatchObject({verdict:'defect',impact:'safety'});
  // Inside a safety, identity or anatomy check a suspicion keeps its label (so the check still gates); a certain copy is never a detail.
  for(const category of ['identity','safety','anatomy']){
    expect(normalizeDuplicateFinding(f('possible_instance:fox','defect','story',true,category))).toMatchObject({verdict:'uncertain',impact:'story'});
    expect(normalizeDuplicateFinding(f('single_instance:fox','uncertain','detail',true,category))).toMatchObject({verdict:'defect',impact:'story'});
  }
  for(const kept of [f('single_instance:ball','uncertain','detail',false),f('scene_plan','uncertain','story')])expect(normalizeDuplicateFinding(kept)).toEqual(kept);
});

it('an unknown single-instance marker refuses, in the context reader and in the builder',async()=>{
  expect(singleInstanceFromContext({})).toBeUndefined();
  expect(()=>singleInstanceFromContext({singleInstance:'single-instance-review/v2'})).toThrow('audition_single_instance_binding');
  await expect(contextFor('single-instance-review/v2' as typeof SINGLE_INSTANCE_REVIEW)).rejects.toThrow('audition_single_instance_binding');
});
