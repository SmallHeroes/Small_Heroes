import { describe, expect, it } from 'vitest';
import { zodTextFormat } from 'openai/helpers/zod';
import { personalStoryboardFixture } from './personal-storyboard-fixture';
import { resolvePersonalWizardOptions } from '../options';
import { preparePersonalStoryboard, storyboardDraftSchema, storyboardInstructions } from '../storyboard';
import { assertEngineContinuityOptions, STORYBOARD_REQUIREMENT_SHAPE_V1 } from '../engine-continuity-contracts';
import { CLAIM_BASIS_STORYBOARD_ADDENDUM, REQUIREMENT_SHAPE_STORYBOARD_RULE, claimBasisRequirementSchema, shapedClaimBasisRequirementSchema,
  validateClaimBasis, withRequirementShape } from '../storyboard-claim-basis';
import { personalBookProviderSchema } from '../book-openai';
import { standardEngineResponseSchema } from '../../engine-site/response-schema';

const options = resolvePersonalWizardOptions();
const SHAPE = { requirementShape: STORYBOARD_REQUIREMENT_SHAPE_V1 } as const;
const ctx = { narrativeSpreads: 8, sourceDigest: 'a'.repeat(64), storyboardDigest: 'b'.repeat(64), momentContract: true, drawnInstantContract: true,
  selfCheckContract: true, reviewImpactPolicy: true, claimBasisContract: true };
const provider = (extra: Record<string, unknown> = {}) => personalBookProviderSchema({ stage: 'storyboard', context: { ...ctx, ...extra } } as any) as any;
const frameOf = (schema: any) => schema.shape.moments.shape.frames.element.shape;
/** The JSON schema of a requirement element as the provider receives it ($refs of the SDK's output resolved). */
function wireRequirement(schema: any) {
  const json = standardEngineResponseSchema(zodTextFormat(schema, 'probe').schema as Record<string, unknown>) as any;
  const deref = (node: any): any => node?.$ref ? deref(String(node.$ref).replace(/^#\//, '').split('/').reduce((at: any, key) => at[key], json)) : node;
  // Fully resolved (the SDK writes repeated sub-schemas once and refers to them), so a comparison sees the provider's actual constraint.
  const resolve = (node: any): any => {
    const n = deref(node);
    if (Array.isArray(n)) return n.map(resolve);
    if (!n || typeof n !== 'object') return n;
    return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, k === 'properties' ? Object.fromEntries(Object.entries(v as object).map(([p, s]) => [p, resolve(s)]))
      : k === 'items' || k === 'anyOf' ? resolve(v) : v]));
  };
  return resolve(deref(deref(deref(deref(json.properties.moments).properties.frames).items).properties.requirements).items);
}
const flags = { momentContract: true, drawnInstantContract: true, selfCheckContract: true, claimBasisContract: true } as const;
const requirement = (kind: string, entityId: string | null, revealPage: number | null) =>
  ({ kind, subject: 'the red ribbon in the hand', evidence: 'the ribbon stays with her', entityId, revealPage });
/** The compiler's own structural rule for one requirement of one frame (a cover frame; no withhold binding beyond shape is judged here). */
const compilerShapeRule = (r: ReturnType<typeof requirement>) => {
  try { validateClaimBasis([{ requirements: [r as any], staging: [] }], {} as any, { pages: [] } as any, ['t'], () => []); return 'admitted'; }
  catch (error) { return (error as Error).message; }
};

describe('storyboard-requirement-shape/v1 (prospective): the claim basis requirement as two explicit wire shapes', { timeout: 120_000 }, () => {
  it('absent: the exact existing schema objects and instruction; present: only the requirement element changes', () => {
    const off = provider(), on = provider({ engineContinuity: SHAPE });
    expect(frameOf(off).requirements.element).toBe(claimBasisRequirementSchema);
    expect(frameOf(on).requirements.element).toBe(shapedClaimBasisRequirementSchema);
    // Bounds, frame count and every other frame and draft key are the existing ones, in the same order.
    expect(frameOf(on).requirements._def.maxLength).toEqual(frameOf(off).requirements._def.maxLength);
    expect(on.shape.moments.shape.frames._def.exactLength).toEqual({ value: 9, message: undefined });
    expect(Object.keys(frameOf(on))).toEqual(Object.keys(frameOf(off)));
    expect(Object.keys(on.shape)).toEqual(Object.keys(off.shape));
    for (const key of Object.keys(frameOf(off)).filter(k => k !== 'requirements')) expect(frameOf(on)[key]).toBe(frameOf(off)[key]);
    const draftOff = storyboardDraftSchema(flags) as any, draftOn = storyboardDraftSchema({ ...flags, engineContinuity: SHAPE }) as any;
    expect(frameOf(draftOff).requirements.element).toBe(claimBasisRequirementSchema);
    expect(frameOf(draftOn).requirements.element).toBe(shapedClaimBasisRequirementSchema);
    expect(storyboardInstructions(flags)).not.toContain(REQUIREMENT_SHAPE_STORYBOARD_RULE);
    expect(storyboardInstructions({ ...flags, engineContinuity: SHAPE })).toBe(storyboardInstructions(flags).replace(CLAIM_BASIS_STORYBOARD_ADDENDUM,
      CLAIM_BASIS_STORYBOARD_ADDENDUM + '\n' + REQUIREMENT_SHAPE_STORYBOARD_RULE));
  });

  it('on the wire, show/avoid can only carry null entityId and revealPage; withhold must carry both (strict, all keys required)', () => {
    const flat = wireRequirement(provider()), shaped = wireRequirement(provider({ engineContinuity: SHAPE }));
    expect(flat.anyOf).toBeUndefined();
    expect(shaped.anyOf).toHaveLength(2);
    const [showAvoid, withhold] = shaped.anyOf;
    for (const branch of shaped.anyOf) {
      expect(branch).toMatchObject({ type: 'object', additionalProperties: false });
      expect([...branch.required].sort()).toEqual(['entityId', 'evidence', 'kind', 'revealPage', 'subject']);
      expect(Object.keys(branch.properties)).toEqual(Object.keys(flat.properties));
      expect(branch.properties.subject).toEqual(flat.properties.subject);
      expect(branch.properties.evidence).toEqual(flat.properties.evidence);
    }
    expect(showAvoid.properties.kind.enum).toEqual(['show', 'avoid']);
    expect(showAvoid.properties.entityId).toEqual({ type: 'null' });
    expect(showAvoid.properties.revealPage).toEqual({ type: 'null' });
    expect(withhold.properties.kind).toMatchObject({ const: 'withhold' });
    expect(withhold.properties.entityId).toMatchObject({ type: 'string', pattern: '^[a-z][a-z0-9_]{0,49}$' });
    expect(withhold.properties.revealPage).toMatchObject({ type: 'integer', minimum: 1, maximum: 16 });
  });

  it('decodes only the shapes the compiler admits: the schema, the instruction and the compiler agree on every combination', () => {
    const element = frameOf(provider({ engineContinuity: SHAPE })).requirements.element;
    const rows = ['show', 'avoid', 'withhold'].flatMap(kind => [null, 'companion'].flatMap(entityId => [null, 3].map(revealPage => requirement(kind, entityId, revealPage))));
    for (const r of rows) {
      const shaped = element.safeParse(r).success, flat = claimBasisRequirementSchema.safeParse(r).success, rule = compilerShapeRule(r);
      // Every shaped value is a value of the flat schema the compiler parses.
      if (shaped) expect(flat).toBe(true);
      if (r.kind !== 'withhold') {
        expect(shaped).toBe(r.entityId === null && r.revealPage === null);
        expect(rule).toBe(shaped ? 'admitted' : 'storyboard_claim_basis_requirement_shape');
      } else if (r.entityId === null || r.revealPage === null) {
        expect(shaped).toBe(false);
        expect(rule).toBe('storyboard_claim_basis_withhold_binding');
      } else expect(shaped).toBe(true); // its binding to an entity and a reveal page stays the compiler's existing withhold rule
    }
    // The refused order's shape: a show requirement naming its entity.
    expect(element.safeParse(requirement('show', 'companion', null)).success).toBe(false);
    expect(claimBasisRequirementSchema.safeParse(requirement('show', 'companion', null)).success).toBe(true);
    // The instruction states the same two shapes, and the claim basis addendum's own null rule is unchanged.
    expect(CLAIM_BASIS_STORYBOARD_ADDENDUM).toContain('show and avoid requirements give entityId and revealPage null');
    expect(REQUIREMENT_SHAPE_STORYBOARD_RULE).toContain('show or avoid: {kind, subject, evidence, entityId: null, revealPage: null}');
    expect(REQUIREMENT_SHAPE_STORYBOARD_RULE).toContain('withhold: {kind: "withhold", subject, evidence, entityId, revealPage}');
  });

  it('needs the claim basis, admits only its version, and enters the source contracts (a new digest only when present)', async () => {
    expect(() => personalBookProviderSchema({ stage: 'storyboard', context: { ...ctx, claimBasisContract: undefined, engineContinuity: SHAPE } } as any))
      .toThrow('book_provider_context');
    expect(() => storyboardDraftSchema({ momentContract: true, drawnInstantContract: true, engineContinuity: SHAPE })).toThrow('requirement_shape_policy');
    expect(() => assertEngineContinuityOptions({ requirementShape: 'storyboard-requirement-shape/v0' })).toThrow('engine_continuity_policy');
    expect(() => withRequirementShape(storyboardDraftSchema({ momentContract: true, drawnInstantContract: true }) as any)).toThrow('requirement_shape_schema');
    const f = await personalStoryboardFixture();
    const prep = (engineContinuity?: typeof SHAPE, withoutBasis?: 'without_basis') => preparePersonalStoryboard(f.request, f.result, options, undefined, true,
      undefined, undefined, undefined, undefined, undefined, true, undefined, true, true, withoutBasis ? undefined : true, undefined, undefined, undefined, undefined,
      engineContinuity);
    const plain = prep(), shaped = prep(SHAPE);
    expect(shaped.sourceDigest).not.toBe(plain.sourceDigest);
    expect(prep(undefined).sourceDigest).toBe(plain.sourceDigest);
    expect(() => prep(SHAPE, 'without_basis')).toThrow('requirement_shape_policy');
  });
});
