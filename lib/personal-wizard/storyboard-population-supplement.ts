/**
 * storyboard-population-supplement/v1: a protected, typed, NARROW supplement of one location's repeated-dressing population, for a held
 * storyboard whose review blocks ONLY on that population. It pre-admits only the child-binding path (a NEW bound candidate that a fresh
 * independent bound review must judge); it never turns the held review into a pass and never frames or draws the held board.
 *
 * The record binds: the compiled held board (storyboard digest), its own raw review (the review digest derived here), the exact raw draft the
 * board was compiled from (canonical digest), one location, the 1-3 kinds to append, and the exact manuscript evidence (a canonical source
 * span id and its verbatim text). Admitted only when ALL hold, mechanically (no reviewer prose and no lexical interpretation is read):
 * - the typed decision is a contradiction hold and EVERY blocking issue cites exactly `location:<locationId>` with impact `continuity`;
 * - every page-scoped blocking finding is on a frame planned at that location, and so is the evidence span's page;
 * - the evidence quote is exactly that span of the book's own frozen manuscript (sourceSpans of the compiled source);
 * - the location declares a population (instance distinction) and each kind is a new lowercase kind phrase that no tracked entity uses as its
 *   id or kind (cosmetic dressing only, never an identity-bearing object).
 */
import { canonicalHash } from '@/lib/canonical-json';
import { canonicalJson } from './request-acceptance';
import { isKindPhrase } from './storyboard-landmark-kind';
import { sourceSpans } from './storyboard-claim-basis';
import { storyboardReviewDisposition, storyboardBookTexts, type PersonalStoryboard } from './storyboard';
import { STORYBOARD_POPULATION_SUPPLEMENT } from './storyboard-population-supplement-policy';
export { STORYBOARD_POPULATION_SUPPLEMENT };

export type StoryboardPopulationSupplement = { version: typeof STORYBOARD_POPULATION_SUPPLEMENT; storyboardDigest: string; reviewDigest: string;
  draftSha256: string; locationId: string; addKinds: string[]; evidence: { citation: string; quote: string } };

const HASH = /^[a-f0-9]{64}$/, ID = /^[A-Za-z0-9_.-]{1,80}$/, CITATION = /^p([1-9]\d?):s([1-9]\d{0,2})$/;
const fail = (code: string): never => { throw Error(`personal_storyboard_population_supplement_${code}`); };
const norm = (v: unknown) => typeof v === 'string' ? v.trim().toLowerCase() : v;
type DraftShape = { plan?: { pages?: { locationId?: unknown }[]; locations?: { id?: unknown; population?: unknown }[];
  continuity?: { entities?: { id?: unknown; invariants?: { attribute?: unknown; value?: unknown }[] }[] } } };

/** Shape check only (strict keys); admitStoryboardPopulationSupplement binds it to the book, its review, its draft and its manuscript. */
export function assertStoryboardPopulationSupplement(value: unknown): asserts value is StoryboardPopulationSupplement {
  const s = value as Partial<StoryboardPopulationSupplement> | null;
  const e = s?.evidence as Partial<StoryboardPopulationSupplement['evidence']> | undefined;
  if (!s || typeof s !== 'object' || Array.isArray(s) ||
      Object.keys(s).sort().join(',') !== 'addKinds,draftSha256,evidence,locationId,reviewDigest,storyboardDigest,version' ||
      s.version !== STORYBOARD_POPULATION_SUPPLEMENT || typeof s.storyboardDigest !== 'string' || !HASH.test(s.storyboardDigest) ||
      typeof s.reviewDigest !== 'string' || !HASH.test(s.reviewDigest) || typeof s.draftSha256 !== 'string' || !HASH.test(s.draftSha256) ||
      typeof s.locationId !== 'string' || !ID.test(s.locationId) ||
      !Array.isArray(s.addKinds) || s.addKinds.length < 1 || s.addKinds.length > 3 ||
      s.addKinds.some(k => typeof k !== 'string' || k !== k.trim().toLowerCase() || k.length > 40 || !isKindPhrase(k)) ||
      new Set(s.addKinds).size !== s.addKinds.length ||
      !e || typeof e !== 'object' || Array.isArray(e) || Object.keys(e).sort().join(',') !== 'citation,quote' ||
      typeof e.citation !== 'string' || !CITATION.test(e.citation) || typeof e.quote !== 'string' || !e.quote.length || e.quote.length > 3000)
    fail('policy');
}

/** The draft with exactly the record's kinds appended to its location's population (a new object; the input is untouched). */
export function applyStoryboardPopulationSupplement(draft: unknown, record: StoryboardPopulationSupplement) {
  const supplemented = structuredClone(draft) as DraftShape;
  const held = (supplemented.plan?.locations ?? []).filter(l => l?.id === record.locationId);
  if (held.length !== 1 || !Array.isArray(held[0].population)) fail('location');
  const population = held[0].population as unknown[];
  if (record.addKinds.some(k => population.map(norm).includes(k)) || population.length + record.addKinds.length > 8) fail('kinds');
  held[0].population = [...population, ...record.addKinds];
  return supplemented as unknown;
}

/**
 * Admits the record against the compiled held board, its raw review and the raw draft (which the ONLY caller compiled into that board; its
 * canonical digest must also equal the record's). Returns the supplemented raw draft, the canonical record and the held decision (kept held).
 */
export function admitStoryboardPopulationSupplement(book: PersonalStoryboard, rawReview: unknown, rawDraft: unknown, record: unknown) {
  assertStoryboardPopulationSupplement(record);
  if (canonicalHash(rawDraft) !== record.draftSha256) fail('draft_binding');
  const decision = storyboardReviewDisposition(book, rawReview);
  const impact = decision.impact;
  if (decision.disposition !== 'held_contradiction' || !impact || !impact.blocking.length) return fail('not_held');
  if (record.storyboardDigest !== book.storyboardDigest || record.reviewDigest !== decision.reviewDigest) fail('binding');
  const ref = `location:${record.locationId}`, d = rawDraft as DraftShape;
  const pages = Array.isArray(d?.plan?.pages) ? d.plan.pages : fail('location');
  const at = (n: number | undefined) => n !== undefined && pages[n]?.locationId === record.locationId &&
    book.plan.pages[n]?.locationId === record.locationId;
  for (const finding of impact.blocking)
    if (finding.reason !== 'blocking_impact' || finding.verdict !== 'contradiction' || !finding.issues.length ||
        finding.issues.some(i => i.ref !== ref || i.impact !== 'continuity') || (finding.scope === 'page' && !at(finding.pageNumber))) fail('finding_scope');
  // The manuscript evidence: exactly one canonical span of the book's own frozen texts, on a frame planned at this location.
  const page = Number(CITATION.exec(record.evidence.citation)![1]);
  const span = sourceSpans(storyboardBookTexts(book))[`p${page}`]?.find(s => s.id === record.evidence.citation);
  if (!span || span.text !== record.evidence.quote || !at(page)) fail('evidence');
  const entityKinds = new Set((d.plan?.continuity?.entities ?? []).flatMap(e => [norm(e.id),
    ...(e.invariants ?? []).filter(i => i.attribute === 'kind').map(i => norm(i.value))]));
  if (record.addKinds.some(k => entityKinds.has(k))) fail('kinds');
  return { draft: applyStoryboardPopulationSupplement(rawDraft, record), record: JSON.parse(canonicalJson(record)) as StoryboardPopulationSupplement,
    decision: { disposition: decision.disposition, reviewDigest: decision.reviewDigest } };
}
