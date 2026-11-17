import { describe, expect, it } from 'vitest';
import { prepareSimpleStory, writeSimpleStory, type SimpleStoryCall } from '../simple-story-engine';
import { SIMPLE_CHILD_MOMENTUM_EXPERIENCE, SIMPLE_CHILD_MOMENTUM_VERSION } from '../simple-story-experience';
import { resolvePersonalWizardOptions } from '../options';
import { createCurrentSimpleStorySource, simpleStoryFindingIsMaterial, simpleStoryReadingPackets } from '../simple-story-source';
import { causalSourceReviewPacket, compileCausalSourceReading, compileCausalSourceReadingWithCorrection, CausalExperimentError,
  type CitationCorrectionCall } from '../story-causal-experiment';
import { citationTokens, impactSourceCriticSchema, restoreSourceCitationReview, sourceCriticSchema } from '../story-source-citations';
import { STORY_COMPARISON_IMPACT_INSTRUCTIONS, STORY_COMPARISON_IMPACT_V1 } from '../story-comparison-impact';
import { createSolWritingTransport, prepareSolWritingWire, SOL_WRITING } from '../../../scripts/personal-sol-writing-transport';

// Provider-free: synthetic author/editor outputs and synthetic reviewer answers. No real model judgment is asserted here.
const options = resolvePersonalWizardOptions();
const request = () => ({ kind: 'personal_book_request', version: 'reviewed-personal-book-request/v3', draftId: 'd_impact00001', draftRevision: 1,
  child: { name: 'נוי', age: 5, address: 'girl', residence: 'עיר הדמיון', nameSource: 'typed', ageSource: 'typed', addressSource: 'typed', residenceSource: 'typed' },
  facts: [{ id: 'f_impact00001', kind: 'interest', value: 'כדורים', source: 'typed' }], noDifficulty: true,
  storyPlace: null, companion: { id: 'dragon_dini' }, intent: { kind: 'just_for_fun' }, avoid: [],
  appearance: { photo: 'none' }, bookOptions: { lengthId: 'short', voiceId: null } });
function syntheticOutput(call: SimpleStoryCall) {
  const value = { title: 'נוי ודיני בחצר',
    pages: Array.from({ length: 8 }, (_, p) => ({ text: `נוי ודיני משחקות בכדור. ${Array.from({ length: 80 }, (_, k) => `מילה${p}x${k}`).join(' ')}.` })),
    childGoal: 'נוי רוצה לשחק', companionWant: 'דיני רוצה לשחק', comicPromise: 'משחק משותף', ending: 'הן ממשיכות לשחק',
    pageMap: Array.from({ length: 8 }, (_, i) => ({ location: 'חצר דמיונית', transitionReason: 'המשחק נמשך', childAction: 'נוי זורקת',
      companionAction: 'דיני תופסת', consequence: 'המשחק נמשך', continuity: 'הכדור בחצר', factIds: i ? [] : ['f_impact00001'] })),
    resilienceMoments: [{ page: 4, childChoice: 'נוי בוחרת לשחק', whatHelps: 'הכדור משותף' }], writingContractVersion: SIMPLE_CHILD_MOMENTUM_VERSION };
  return call.stage === 'author' ? value : { ...value, editorChanges: ['Synthetic unchanged story, not literary improvement.'] };
}
let sequence = 0;
async function solRecord(call: SimpleStoryCall) {
  const output = syntheticOutput(call), raw = { id: `resp_synthetic_${call.stage}_impact_${sequence++}`, model: SOL_WRITING.model, status: 'completed',
    service_tier: 'default', output_text: JSON.stringify(output), usage: { input_tokens: 100, output_tokens: 100 },
    output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(output), annotations: [] }] }] };
  return createSolWritingTransport({ key: () => 'SYNTHETIC-NOT-A-REAL-KEY', fetch: async () => new Response(JSON.stringify(raw),
    { status: 200, headers: { 'content-type': 'application/json' } }) })(prepareSolWritingWire(call), call, new AbortController().signal);
}
async function fixture() {
  const req = request(), p = prepareSimpleStory(req, options, 'comparison-impact', SIMPLE_CHILD_MOMENTUM_EXPERIENCE), records: Record<string, any> = {};
  const generated = await writeSimpleStory(p, async call => { const r = await solRecord(call); records[call.stage] = r;
    return { output: r.output, usage: r.usage!, estimatedUsd: r.estimatedMicroUsd! / 1e6 }; }, { model: SOL_WRITING.model, reservedUsd: 1.2 });
  const source = createCurrentSimpleStorySource(req, generated, records as any, options, SOL_WRITING.model);
  return { req, source, v1: simpleStoryReadingPackets(req, source, options), v2: simpleStoryReadingPackets(req, source, options, STORY_COMPARISON_IMPACT_V1) };
}
type Unit = { id: string; text: string };
const ref = (u: Unit) => ({ startId: u.id, endId: u.id, anchor: citationTokens(u.text).slice(0, 2).join(' ') });
/** One comparison row shaped like the held order's finding: a meaningful relational loss, cited on both versions. */
function answer(numbered: ReturnType<typeof causalSourceReviewPacket>, rows: Record<string, unknown>[]) {
  const body = numbered.packet as any, o = body.original.pages[4].units as Unit[], r = body.revised.pages[4].units as Unit[];
  return { packetDigest: numbered.packetDigest, summary: 'Synthetic comparison answer for the impact contract only.',
    findings: rows.map(row => ({ severity: 'meaningful', kind: 'new_regression', criterion: 'Preserve reciprocal companionship in the revision.',
      explanation: 'Synthetic explanation: the companion still helps in the revised passage.', original: [ref(o[0])], revised: [ref(r[0])], ...row })) };
}
const code = (run: () => unknown) => { try { run(); } catch (error) { return error instanceof CausalExperimentError ? error.code : String(error); } return null; };

describe('story-comparison-impact/v1: finished-story impact on the draft-versus-edit comparison', () => {
  it('leaves every historical packet, schema and wire byte unchanged without the policy', async () => {
    const f = await fixture();
    expect(simpleStoryReadingPackets(f.req, f.source, options, undefined)).toEqual(f.v1);
    expect(f.v1.comparison).not.toHaveProperty('finishedStoryImpact');
    expect(f.v1.comparison.instructions).not.toContain('finishedStoryImpact');
    expect(causalSourceReviewPacket(f.v1.comparison).schema).toBe(sourceCriticSchema);
    // The final-only reading and the original packet are identical under both contracts.
    expect(f.v2.final).toEqual(f.v1.final);
    expect(f.v2.original).toEqual(f.v1.original);
    expect(causalSourceReviewPacket(f.v2.final).schema).toBe(sourceCriticSchema);
    expect(() => simpleStoryReadingPackets(f.req, f.source, options, 'story-comparison-impact/v0' as never)).toThrow('comparison_impact_policy');
  });

  it('binds the marker and instructions into the comparison wire and its strict answer schema', async () => {
    const f = await fixture(), numbered = causalSourceReviewPacket(f.v2.comparison);
    expect(f.v2.comparison.instructions.endsWith(STORY_COMPARISON_IMPACT_INSTRUCTIONS)).toBe(true);
    expect(numbered.schema).toBe(impactSourceCriticSchema);
    expect((numbered.packet as any).finishedStoryImpact).toBe(STORY_COMPARISON_IMPACT_V1);
    expect(numbered.packetDigest).not.toBe(causalSourceReviewPacket(f.v1.comparison).packetDigest);
    expect(numbered.instructions).toContain('Deleting the child\'s important action or the companion\'s substantial role is breaks_requirement');
    // A marker on a final-only packet, or an unknown marker, is refused before any wire exists.
    expect(() => causalSourceReviewPacket({ ...f.v1.final, finishedStoryImpact: STORY_COMPARISON_IMPACT_V1 } as never)).toThrow();
    expect(() => causalSourceReviewPacket({ ...f.v2.comparison, finishedStoryImpact: 'other' } as never)).toThrow();
    // The request it actually sent restores to the same strict review.
    expect(restoreSourceCitationReview(numbered.packet, numbered.instructions).schema).toBe(impactSourceCriticSchema);
    expect(() => restoreSourceCitationReview({ ...(numbered.packet as object), finishedStoryImpact: 'other' }, numbered.instructions)).toThrow();
  });

  it('holds only when the finished story fails a requirement; blocking and remaining problems keep holding', async () => {
    const f = await fixture(), numbered = causalSourceReviewPacket(f.v2.comparison);
    const decide = (row: Record<string, unknown>) =>
      compileCausalSourceReading(f.v2.comparison, answer(numbered, [row])).findings.map(simpleStoryFindingIsMaterial)[0];
    // The held order's shape: a meaningful relational loss whose need is still carried by the revised story.
    expect(decide({ finishedStoryImpact: 'requirement_still_met' })).toBe(false);
    // An edit that deletes the companion's substantial role or the child's important action.
    expect(decide({ finishedStoryImpact: 'breaks_requirement' })).toBe(true);
    expect(decide({ severity: 'blocking', finishedStoryImpact: 'requirement_still_met' })).toBe(true);
    expect(decide({ kind: 'remaining_problem', finishedStoryImpact: 'not_applicable' })).toBe(true);
    expect(decide({ kind: 'improvement', finishedStoryImpact: 'not_applicable' })).toBe(false);
    expect(decide({ severity: 'polish', finishedStoryImpact: 'requirement_still_met' })).toBe(false);
    // The historical rule is unchanged: the same meaningful regression without the contract still holds.
    const v1 = causalSourceReviewPacket(f.v1.comparison), old = answer(v1, [{}]);
    expect(compileCausalSourceReading(f.v1.comparison, old).findings.map(simpleStoryFindingIsMaterial)).toEqual([true]);
  });

  it('refuses a missing, misplaced or unpaired impact and any impact outside the contract', async () => {
    const f = await fixture(), numbered = causalSourceReviewPacket(f.v2.comparison), v1 = causalSourceReviewPacket(f.v1.comparison);
    expect(code(() => compileCausalSourceReading(f.v2.comparison, answer(numbered, [{}])))).toBe('critic_binding');
    expect(code(() => compileCausalSourceReading(f.v2.comparison, answer(numbered, [{ finishedStoryImpact: 'not_applicable' }])))).toBe('critic_finished_impact');
    expect(code(() => compileCausalSourceReading(f.v2.comparison, answer(numbered, [{ kind: 'improvement', finishedStoryImpact: 'breaks_requirement' }])))).toBe('critic_finished_impact');
    expect(code(() => compileCausalSourceReading(f.v2.comparison, answer(numbered, [{ finishedStoryImpact: 'maybe' }])))).toBe('critic_binding');
    expect(code(() => compileCausalSourceReading(f.v1.comparison, answer(v1, [{ finishedStoryImpact: 'requirement_still_met' }])))).toBe('critic_binding');
  });

  it('keeps the impact byte-identical through the one bounded citation correction', async () => {
    const f = await fixture(), numbered = causalSourceReviewPacket(f.v2.comparison), body = numbered.packet as any;
    const raw = answer(numbered, [{ finishedStoryImpact: 'requirement_still_met' }]);
    const good = raw.findings[0].revised[0], wrong = body.revised.pages[4].units[1] as Unit;
    raw.findings[0].revised = [{ ...good, startId: wrong.id, endId: wrong.id }];
    const before = structuredClone(raw), calls: CitationCorrectionCall[] = [];
    const result = await compileCausalSourceReadingWithCorrection(f.v2.comparison, raw, async call => {
      calls.push(call); const input = JSON.parse(call.input);
      return { correctionDigest: input.correctionDigest, corrections: input.correction.invalid.map((row: any) => ({ path: row.path, ...good })) };
    });
    expect(calls).toHaveLength(1);
    expect(raw).toEqual(before);
    expect(result.reading.sourceEvidence.output.findings[0]).toMatchObject({ finishedStoryImpact: 'requirement_still_met', kind: 'new_regression' });
    expect(result.reading.findings.map(simpleStoryFindingIsMaterial)).toEqual([false]);
  });
});
