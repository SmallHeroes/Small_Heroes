import { z } from 'zod';
import { sentenceOffsets, sourceSpans } from './storyboard-claim-basis';
import { isKindPhrase } from './storyboard-landmark-kind';
import type { InstanceDistinction } from './storyboard-instance-distinction';
import { ENTITY_MATERIAL_FUNCTION_V2, type MaterialFunctionPolicy } from './engine-continuity-contracts';

export const ENTITY_MATERIAL_FUNCTION_VERSION = 'entity-material-function/v1' as const;
const id = z.string().trim().min(1).max(80);
export const builtFromSchema = z.object({
  sources: z.array(z.union([z.object({ entityId: id }).strict(), z.object({ locationId: id, kind: z.string().trim().min(1).max(40) }).strict()])).min(1).max(12),
  evidence: z.object({ citation: z.string().regex(/^p\d{1,2}:s\d{1,3}$/), quote: z.string().trim().min(1).max(3000) }).strict(),
}).strict();
export type BuiltFrom = z.infer<typeof builtFromSchema>;
const constructionSchema = z.union([
  z.object({ kind: z.literal('source_bound'), builtFrom: builtFromSchema }).strict(),
  z.object({ kind: z.literal('source_unspecified') }).strict(),
  z.object({ kind: z.literal('no_component_claim') }).strict(),
]);
const materialEntries = z.array(z.object({ id, builtFrom: builtFromSchema }).strict()).max(24);
const materialFunctionV1 = z.object({ version: z.literal(ENTITY_MATERIAL_FUNCTION_VERSION), entities: materialEntries }).strict();
const materialFunctionV2 = z.object({
  version: z.literal(ENTITY_MATERIAL_FUNCTION_V2),
  entities: materialEntries,
  unspecified: z.array(id).max(24),
}).strict();
export const materialFunctionSchema = z.discriminatedUnion('version', [materialFunctionV1, materialFunctionV2]).superRefine((value, ctx) => {
  if (value.version !== ENTITY_MATERIAL_FUNCTION_V2) return;
  const ids = [...value.entities.map(e => e.id), ...value.unspecified];
  if (ids.length > 24 || new Set(ids).size !== ids.length)
    ctx.addIssue({ code: 'custom', message: 'personal_storyboard_material_function_coverage' });
});
export type EntityMaterialFunction = z.infer<typeof materialFunctionSchema>;

export const MATERIAL_STORYBOARD_ADDENDUM = `ENTITY MATERIAL/FUNCTION CONTRACT: every plan.continuity.entities entry declares builtFrom,
null for an object that is not built from other things, otherwise { sources, evidence }. Each source is {entityId} naming a continuity entity
or {locationId,kind} naming an actual population kind in that location. Use evidence {citation,quote}: the exact materialSourceSpans sentence id and
its verbatim sentence that states the construction. That one sentence must itself name the components: a sentence that refers to them only
as "them", "it" or "they" does not state the construction, so cite the sentence that names them instead. Keep each entity's design and builtFrom
consistent: a design or kind that says the object is made of other things (for example a tower of blocks) needs builtFrom; when no sentence
states what it is made of, use builtFrom null and describe only its stated look, never its components. Never invent components or rewrite the manuscript. Shapes belong to invariants;
momentary contact/action belongs to the existing page prop states and depicted relations. A wedge may land on its broad flat face; landing
flat does not make it a cube. Palette is required only when the source states it; grey/shading alone is not another material.`;
export const MATERIAL_REVIEW_ADDENDUM = `ENTITY MATERIAL/FUNCTION CONTRACT: verify that every built object's declared builtFrom is complete,
that its exact quote actually supports the listed components/materials, and that its fixed design and depicted contact state respect the
source. A quotation's existence proves binding, not meaning. Missing, invented or ambiguous lineage holds as contradiction/uncertain.
Do not turn a momentary contact state into a permanent shape. A wedge with a flat landing face is valid; a tilted/edge contact contradicts
an explicit flat-face landing. Grey is not stone by itself, and no palette may be invented from an unstated colour.`;
export const MATERIAL_IMAGE_RULES = `ENTITY MATERIAL/FUNCTION CONTRACT: context.materialFunction identifies source-bound construction.
Judge the built object's visible components/materials against those sources and its exact quote. Hold a clearly monolithic carved mass
where discrete component blocks are specified, or a source-explicit component/material/palette contradiction. A grey or shaded assembled
object passes this material question when no palette is specified. Keep permanent shape separate from contact/action state at the drawn
instant: a wedge or cube may land on a flat face; a visible tilted/edge contact fails an explicit flat-face landing. Fail a square only
when the source explicitly requires a round shape, never because of a guessed shape rule. Existing uncertainty/identity gates remain.`;

const SOURCE_UNSPECIFIED_RULE = `When the story leaves material or component makeup open and the depicted action
works without specifying it, leave it unspecified. Depict the supported shape, arrangement, contact and action with
a visually neutral surface. Do not name or introduce a particular substance, visible component inventory or binding
method just to complete the design. Preserve any source-explicit material, parts and palette. If material or assembly
is required for the action to make sense, check the actual source for support and keep a real material or action
contradiction or unresolved causal requirement blocking.`;

const MATERIAL_STORYBOARD_V2 = `ENTITY MATERIAL/FUNCTION CONTRACT (v2): every plan.continuity.entities entry declares construction.
Use {kind:"source_bound",builtFrom:{sources,evidence}} for assembly from source-specified components.
Each source is {entityId} for a continuity entity or {locationId,kind} for that location's actual population kind.
Use the exact materialSourceSpans sentence id and verbatim sentence naming the components as evidence {citation,quote}.
An explicitly stated surface material can be a source-backed design attribute without inventing component IDs.
Use {kind:"source_unspecified"} for structure whose material/components the text leaves open under the rule below.
Use {kind:"no_component_claim"} where there is no construction lineage to describe. This does not cancel any source-explicit constraint.
Apply the same material decision to the entity design, recurring prop description, visual invariants and its frame states.
Keep permanent shape separate from contact at the drawn instant.
${SOURCE_UNSPECIFIED_RULE}`;

const MATERIAL_REVIEW_V2 = `ENTITY MATERIAL/FUNCTION CONTRACT (v2): compare the design and each materialFunction record to the exact source.
Verify that each source-bound assembly is complete and its quote supports the named components. Verify every source-explicit
material, part, palette, shape and contact that matters, including in page states. Report invented material or assembly
when the plan asserts it without evidence. The unspecified list is a planner declaration to verify against the manuscript.
When this omission meets the rule below, missing component or material evidence alone is supported, including in book and
page continuity checks. Do not make a finding out of that omission. Other findings still use the existing impact and evidence policy.
${SOURCE_UNSPECIFIED_RULE}`;

export const materialStoryboardInstruction = (policy?: MaterialFunctionPolicy) => policy ? MATERIAL_STORYBOARD_V2 : MATERIAL_STORYBOARD_ADDENDUM;
export const materialReviewInstruction = (policy?: MaterialFunctionPolicy) => policy ? MATERIAL_REVIEW_V2 : MATERIAL_REVIEW_ADDENDUM;

/** Historical drafts carry nullable builtFrom. The opt-in wire records when missing lineage is intentional. */
export function withMaterialFunction<T extends z.AnyZodObject>(draft: T, policy?: MaterialFunctionPolicy): T {
  const plan = draft.shape.plan as z.AnyZodObject, continuity = plan.shape.continuity as z.ZodOptional<z.AnyZodObject>;
  const base = continuity instanceof z.ZodOptional ? continuity.unwrap() : continuity as unknown as z.AnyZodObject;
  if (!(base instanceof z.ZodObject)) throw Error('personal_storyboard_material_schema');
  const entities = base.shape.entities as z.ZodArray<z.AnyZodObject>;
  const annotation: z.ZodRawShape = policy ? { construction: constructionSchema } : { builtFrom: builtFromSchema.nullable() };
  return draft.extend({ plan: plan.extend({ continuity: base.extend({ entities: z.array(entities.element.extend(annotation)) }) }) }) as unknown as T;
}

/** Remove new fields only under the opt-in contract, preserving the original draft for self-check and repair comparison. */
export function splitMaterialFunction(raw: unknown, policy?: MaterialFunctionPolicy) {
  const draft = structuredClone(raw) as any, entities = draft?.plan?.continuity?.entities;
  if (!Array.isArray(entities)) return { draft: raw, annotations: undefined };
  const key = policy ? 'construction' : 'builtFrom';
  const annotations = entities.map(e => {
    const value = e?.[key];
    if (e && typeof e === 'object') delete e[key];
    return { id: e?.id, [key]: value };
  });
  return { draft, annotations };
}

/**
 * material-evidence-span-range/v1 (opt-in compile option, never a planner input): a source_bound evidence quote may also be ONE verbatim,
 * contiguous run of the cited page that starts exactly at the cited sentence and ends exactly at the end of a later sentence of the same page
 * (at most MATERIAL_EVIDENCE_MAX_SPANS sentences; the quote's own 3,000-character cap). No other page, partial end, moved anchor or skipped
 * text. Meaning stays the independent review's: the board records each range used (typed) and the review reads it with the quote.
 */
export const MATERIAL_EVIDENCE_SPAN_RANGE = 'material-evidence-span-range/v1' as const;
export const MATERIAL_EVIDENCE_MAX_SPANS = 6;
export type MaterialEvidenceRange = { id: string; from: string; to: string };
/**
 * The exact range a quote spans from its cited anchor (same page, anchor start to a later sentence end), or undefined. The citation must be
 * the anchor's exact canonical id (no leading zeros or other spelling), segmented by the same helper as sourceSpans.
 */
export function evidenceSpanRange(texts: readonly string[], citation: string, quote: string): { from: string; to: string } | undefined {
  const m = /^p(\d{1,2}):s(\d{1,3})$/.exec(citation);
  if (!m) return undefined;
  const page = Number(m[1]), anchor = Number(m[2]) - 1, text = texts[page];
  if (typeof text !== 'string' || citation !== `p${page}:s${anchor + 1}`) return undefined;
  const spans = sentenceOffsets(text);
  if (anchor < 0 || anchor >= spans.length) return undefined;
  for (let last = anchor + 1; last < Math.min(spans.length, anchor + MATERIAL_EVIDENCE_MAX_SPANS); last++)
    if (text.slice(spans[anchor].start, spans[last].end) === quote) return { from: citation, to: `p${page}:s${last + 1}` };
  return undefined;
}

/** Structural/source binding only. Semantic completeness and image material recognition remain independent review duties. */
export function compileMaterialFunction(plan: { continuity?: { entities: readonly { id: string }[] } }, instances: InstanceDistinction,
  texts: readonly string[], raw: unknown, policy?: MaterialFunctionPolicy,
  spanRanges?: { record: (range: MaterialEvidenceRange) => void }): EntityMaterialFunction {
  const bad = (): never => { throw Error('personal_storyboard_material_function'); };
  if (!plan.continuity) return bad();
  const ids = plan.continuity.entities.map(e => e.id);
  const unspecified: string[] = [];
  const result = policy
    ? z.array(z.object({ id, construction: constructionSchema }).strict()).safeParse(raw)
    : z.array(z.object({ id, builtFrom: builtFromSchema.nullable() }).strict()).safeParse(raw);
  if (!result.success) return bad();
  const rows = result.data.map(row => {
    if ('builtFrom' in row) return row;
    if (row.construction.kind === 'source_unspecified') unspecified.push(row.id);
    return { id: row.id, builtFrom: row.construction.kind === 'source_bound' ? row.construction.builtFrom : null };
  });
  if (rows.length !== ids.length || new Set(rows.map(e => e.id)).size !== rows.length || rows.some(e => !ids.includes(e.id))) bad();
  const spans = Object.values(sourceSpans(texts)).flat();
  const entities = rows.flatMap(row => {
    if (row.builtFrom === null) return [];
    const builtFrom = row.builtFrom;
    if (!spans.some(s => s.id === builtFrom.evidence.citation && s.text === builtFrom.evidence.quote)) {
      // Only under the opt-in compile option: an exact same-page anchor-to-sentence-end range, recorded (typed) on the board.
      const range = spanRanges ? evidenceSpanRange(texts, builtFrom.evidence.citation, builtFrom.evidence.quote) : undefined;
      if (!range) bad();
      spanRanges!.record({ id: row.id, ...range! });
    }
    const keys = builtFrom.sources.map(s => 'entityId' in s ? `entity:${s.entityId}` : `location:${s.locationId}:${s.kind}`);
    if (new Set(keys).size !== keys.length) bad();
    for (const source of builtFrom.sources) {
      if ('entityId' in source) { if (source.entityId === row.id || !ids.includes(source.entityId)) bad(); }
      else if (!isKindPhrase(source.kind) || source.kind !== source.kind.toLowerCase() ||
        !instances.populations.some(p => p.locationId === source.locationId && p.kinds.includes(source.kind))) bad();
    }
    return [{ id: row.id, builtFrom }];
  });
  const visited = new Set<string>();
  const visit = (entity: string, stack: Set<string>) => {
    if (visited.has(entity)) return;
    if (stack.has(entity)) bad();
    const lineage = entities.find(e => e.id === entity); if (!lineage) return;
    for (const source of lineage.builtFrom.sources) if ('entityId' in source) visit(source.entityId, new Set([...stack, entity]));
    visited.add(entity);
  };
  for (const entity of entities) visit(entity.id, new Set());
  return policy ? { version: ENTITY_MATERIAL_FUNCTION_V2, entities, unspecified } : { version: ENTITY_MATERIAL_FUNCTION_VERSION, entities };
}

export function scopeMaterialFunction(material: EntityMaterialFunction, ids: ReadonlySet<string>): EntityMaterialFunction {
  const entities = material.entities.filter(e => ids.has(e.id));
  return material.version === ENTITY_MATERIAL_FUNCTION_V2
    ? { ...material, entities, unspecified: material.unspecified.filter(id => ids.has(id)) }
    : { ...material, entities };
}

export function materialImageInstruction(context: unknown): string {
  const material = materialFunctionFromContext(context);
  if (!material) return '';
  if (material.version === ENTITY_MATERIAL_FUNCTION_VERSION) return '\n'+MATERIAL_IMAGE_RULES;
  return '\n'+MATERIAL_IMAGE_RULES+'\n'+SOURCE_UNSPECIFIED_RULE+
    '\nFor the listed unspecified IDs, ordinary paint, shading or texture alone is not proof of a new material. Evaluate any actual conflict with the supported geometry, action and continuity.';
}

export function materialRenderPolicy(material?: EntityMaterialFunction): string {
  return material?.version === ENTITY_MATERIAL_FUNCTION_V2 ? '\n'+SOURCE_UNSPECIFIED_RULE : '';
}
/** Optional marker is bound into the full context hash; a malformed marker is never silently ignored. */
export function materialFunctionFromContext(context: unknown): EntityMaterialFunction | undefined {
  if (!context || typeof context !== 'object' || !('materialFunction' in context)) return undefined;
  return materialFunctionSchema.parse(context.materialFunction);
}
export const MATERIAL_RENDER_RULES = 'ENTITY MATERIAL/FUNCTION CONTRACT: draw a built object as assembled from its source-bound components and materials, preserving any source-explicit palette. Keep permanent shape separate from the planned contact/action: a wedge may land on its broad flat face. Grey shading alone does not change material. Do not turn discrete blocks into one carved mass, invent colours, reveal future forms or add unowned actors/tiles.';
export function materialRenderAppendix(context: unknown) {
  const material = materialFunctionFromContext(context);
  return material ? '\n'+MATERIAL_RENDER_RULES+materialRenderPolicy(material)+'\nSOURCE-BOUND CONSTRUCTION (data, not a new event or permission to reveal future forms): '+JSON.stringify(material)+
    '\nSource ids describe materials, not extra tiles or actors. Draw only the entities owned by this sheet or visible in this frame.' : '';
}
