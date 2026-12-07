import 'server-only';
import { canonicalJson } from './request-acceptance';

/**
 * Opt-in REPAIR contract: one focused repair of a storyboard that its semantic review held, for the SAME final source and contracts.
 *
 * The held parent draft (bound by recompiling it to the parent's storyboard digest) and the parent's own raw review (bound to that digest,
 * and required to hold it) are supplied. The engine derives the findings from that review itself (every check it did not support), so a
 * finding can never be edited or chosen, and the planner returns the complete storyboard again with only what the findings implicate
 * changed. The same compiler and the same review then judge it as a new storyboard: nothing from the parent's review is carried over.
 * Absent, nothing changes: no source/digest/instruction/input byte differs.
 */
export const STORYBOARD_REPAIR_VERSION = 'storyboard-repair/v1' as const;
/** Opt-in contracts a repair may add on top of its parent's (the parent is then recompiled without them). */
export const REPAIR_ADDABLE_CONTRACTS = ['drawnInstantContract', 'visibleMomentContract', 'selfCheckContract', 'reviewImpactPolicy', 'claimBasisContract',
  'calibrationContract', 'presenceContract', 'stateParityContract', 'sourceConcurrency'] as const;
/**
 * An owner's explicit, bounded extension of the storyboard stage's attempt ceiling (storyboard-attempt-extension/v1): exactly one attempt
 * above the base ceiling, only once the base ceiling is spent, bound to the owner's approval record by digest. Never a reset.
 */
export const STORYBOARD_ATTEMPT_EXTENSION_VERSION = 'storyboard-attempt-extension/v1' as const;
/**
 * A further owner extension (storyboard-attempt-extension/v2): exactly one attempt above the previous extension, only once that extension is
 * spent, bound to its own owner record by digest and naming the previous extension exactly (the one the parent attempt used). A chain of
 * owner decisions, each +1; never a reset, never implied by an earlier one.
 */
export const STORYBOARD_ATTEMPT_EXTENSION_V2 = 'storyboard-attempt-extension/v2' as const;
export type StoryboardAttemptExtension = { version: typeof STORYBOARD_ATTEMPT_EXTENSION_VERSION; maxAttempts: number; approvalSha256: string }
  | { version: typeof STORYBOARD_ATTEMPT_EXTENSION_V2; maxAttempts: number; approvalSha256: string; previous: StoryboardAttemptExtension };
/**
 * A repair of a held parent. When the parent is itself a repaired storyboard, `parentRepair` is the parent's own repair input (recompiled
 * with it to the parent's digest); `addedContracts` names the opt-in contracts this repair adds; `parentCompile` the parent's own opt-in
 * compile options (a parent compiled under storyboard-self-check-names/v1, and also storyboard-claim-basis-staging-fields/v1, recompiles under
 * them); `extension` an owner's bounded attempt extension. All absent: exactly the original shape.
 */
export type StoryboardRepair = { parentStoryboardDigest: string; draft: unknown; review: unknown; parentRepair?: StoryboardRepair | StoryboardRefusalRepair;
  addedContracts?: (typeof REPAIR_ADDABLE_CONTRACTS)[number][]; parentCompile?: { selfCheckNames: true; stagingFields?: true; selfCheckSourceSpans?: true; materialEvidenceSpans?: true };
  extension?: StoryboardAttemptExtension; binding?: typeof STORYBOARD_BOUND_REPAIR_VERSION };
/**
 * Opt-in COMPILE-REFUSAL repair (storyboard-compile-refusal-repair/v1): one focused re-plan of the stage's FIRST planner answer when the
 * storyboard compiler refused it before any review. The input is the refused answer, the compiler's refusal code and the source link (the
 * digest of the source it was planned from). Nothing is trusted: the storyboard engine prepares that source again, requires its digest, and
 * recompiles the refused answer under it, which must refuse with exactly that code. The refused answer is a failed attempt of the stage (its
 * attempt chain records it; the attempt ceiling is never reset), and the returned storyboard gets the normal compile and the normal review.
 * It is always the first repair of a chain (no parent repair, added contract, extension or binding), at most one per chain; an ordinary
 * repair of its held result names it as `parentRepair`. Absent, nothing changes.
 */
export const STORYBOARD_REFUSAL_REPAIR_VERSION = 'storyboard-compile-refusal-repair/v1' as const;
export type StoryboardRefusalRepair = { refusal: typeof STORYBOARD_REFUSAL_REPAIR_VERSION; parentSourceDigest: string; draft: unknown; code: string;
  parentCompile?: StoryboardRepair['parentCompile'] };
export type AnyStoryboardRepair = StoryboardRepair | StoryboardRefusalRepair;
export const isRefusalRepair = (repair: unknown): repair is StoryboardRefusalRepair =>
  !!repair && typeof repair === 'object' && !Array.isArray(repair) && 'refusal' in repair;
/**
 * A storyboard compiler refusal of a planner answer: an identifier of the storyboard compilers' own `fail` helpers. The planner callback's
 * failure and a cancellation are control flow, never a compile refusal; the driver's own codes are a different family.
 */
export const COMPILE_REFUSAL_CODE = /^(?:personal_storyboard|storyboard)_[a-z0-9_]{1,100}$/;
const CONTROL_CODES = new Set(['personal_storyboard_cancelled', 'personal_storyboard_author_failed']);
export const isCompileRefusalCode = (code: unknown): code is string => typeof code === 'string' && COMPILE_REFUSAL_CODE.test(code) && !CONTROL_CODES.has(code);
/**
 * A BOUND repair (storyboard-bound-repair/v1): one focused repair of a BOUND storyboard (an accepted parent draft recompiled, unchanged, with
 * the admitted existing child appearance) that its own new bound review held. The parent is recompiled with that same appearance, so the child
 * (identity, design and clothing) stays pinned by the existing-appearance schema and compile; only the findings of the bound review are
 * repaired. Outermost only: no parent repair, added contracts or extension. Absent: exactly the original shape.
 */
export const STORYBOARD_BOUND_REPAIR_VERSION = 'storyboard-bound-repair/v1' as const;
/** At most this many repairs above the first held storyboard. */
const MAX_REPAIR_DEPTH = 3;
/**
 * The change scope of a bound repair is TYPED (storyboard-bound-repair-target/v1, storyboard-bound-repair-scope.ts): each blocking issue ref of
 * the held bound review resolves to its exact entry or field and the same entity's dependent entries; everything else stays byte-identical.
 */
/** storyboard-localized-finding/v1 only: one picture, one state (appended after the bound repair scope; absent, the instruction is unchanged). */
export const BOUND_REPAIR_FRAME_PROPS_RULE = `ONE PICTURE, ONE STATE (storyboard-localized-finding/v1): when a frame's change scope lists props[id=X].{state} of that frame, the finding is about object X, and the frame's composition, shot, scene, actions and drawn instant and X's state describe ONE picture. Correct them together: after correcting the target, X's state must say exactly what the corrected direction shows (held, supported, in place, released, falling or elsewhere) and agree with the text's timing. Rewrite X's state when it disagrees; keep it as it is when it already agrees (never reword it for its own sake). Change only that state text; keep every prop entry and id, and leave every other prop and frame as it is.`;
export const BOUND_REPAIR_SCOPE_ADDENDUM =`BOUND REPAIR SCOPE (${STORYBOARD_BOUND_REPAIR_VERSION}, typed targets storyboard-bound-repair-target/v1): priorReviewedStoryboard.changeScope lists each held finding's exact target (ref, kind) and the ONLY draft paths this repair may change for it (may: a path with [key=value] selects those entries of an array). Every other field must come back byte-identical: other entities' entries on the same page, other locations and objects, every other frame's camera, composition and actions, and the child's identity, design and clothing. For each target either correct exactly that entry or, when the final manuscript does not state it, withdraw it (remove that entry) and make only the matching change in the listed dependent entries of the same entity. Never add an entry (no new transition, change, relation or event) and never introduce a new id. Re-citing the held quote, or a part of it (re-spaced or not), repairs nothing, even for a changed claim (another destination, relation or value): a kept claim needs a different quote whose own words state it; otherwise withdraw it. When a location's change scope lists {population} first, correct that population; its design may change only together with it.`;

export const REPAIR_STORYBOARD_ADDENDUM = `REPAIR CONTRACT (one focused repair of a reviewed storyboard): priorReviewedStoryboard.storyboard is your previous storyboard for this exact final manuscript, and priorReviewedStoryboard.reviewFindings lists every check an independent review did not support: a book-level finding, or a page finding with its pageNumber (0 is the cover), each with the reviewer's category, verdict and observation.
Return the complete storyboard again. Keep every part that no finding implicates exactly as it was: the same ids, designs, invariants, clothing, locations, props, page plans, cameras, compositions, cast, states, transitions, moments and sequence entries, with the same wording, values and order.
Change only what each finding needs so that it no longer applies, within the final manuscript and every rule above: depict only what the text establishes by the drawn instant, never add a state or transformation the text does not state, and cite as evidence only text that supports the depicted state itself. Where resolving a finding changes a state that later pages inherit, make exactly the matching change on those pages too.`;

/** Under storyboard-compile-refusal-repair/v1 only: the re-plan of a planner answer the compiler refused before any review. */
export const REFUSAL_REPAIR_STORYBOARD_ADDENDUM = `COMPILE REFUSAL REPAIR (${STORYBOARD_REFUSAL_REPAIR_VERSION}): priorRefusedStoryboard.storyboard is your previous storyboard for this exact final manuscript. The storyboard compiler refused it before any review: priorRefusedStoryboard.refusal.code names the compiler rule it broke, one of the rules above.
Return the complete storyboard again. Keep every part the refusal does not concern exactly as it was: the same ids, designs, invariants, clothing, locations, props, page plans, cameras, compositions, cast, states, transitions, moments and sequence entries, with the same wording, values and order.
Change only what that rule needs, everywhere in the storyboard where it applies, within the final manuscript and every rule above. Never change what the text establishes to satisfy it. The storyboard is then compiled and reviewed as a new plan: its self-check is a complete plan's self-check, with no resolutions.`;

const HASH = /^[a-f0-9]{64}$/;
const fail = (code: string): never => { throw Error(`personal_storyboard_${code}`); };

/** An extension's own shape: v1 exactly its three fields; v2 also the previous extension it names, exactly one attempt above it. */
function extensionShape(value: unknown): value is StoryboardAttemptExtension {
  const e = value as Partial<StoryboardAttemptExtension> & { previous?: unknown } | null | undefined;
  if (!e || typeof e !== 'object' || Array.isArray(e) || !Number.isSafeInteger(e.maxAttempts) || typeof e.approvalSha256 !== 'string' ||
      !HASH.test(e.approvalSha256)) return false;
  const keys = Object.keys(e).sort().join(',');
  if (e.version === STORYBOARD_ATTEMPT_EXTENSION_VERSION) return keys === 'approvalSha256,maxAttempts,version';
  return e.version === STORYBOARD_ATTEMPT_EXTENSION_V2 && keys === 'approvalSha256,maxAttempts,previous,version' && extensionShape(e.previous) &&
    e.maxAttempts === (e.previous as StoryboardAttemptExtension).maxAttempts + 1;
}

/**
 * Shape check only (nested repairs included); the storyboard engine binds the draft and the review to the parent digest. `ancestorExtension`:
 * the extension a v2 extension above names as its previous, which this ancestor must carry exactly (otherwise an ancestor carries none).
 * `maxDepth`: the nesting bound, set by the outermost repair. An attempt k stands on a chain of k-2 nested repairs (the first plan and the first
 * repair need none), so an owner's extension, which raises the stage ceiling one attempt at a time, raises the bound with it to its ceiling
 * minus two (never below MAX_REPAIR_DEPTH); without one the bound is exactly MAX_REPAIR_DEPTH, as before.
 */
export function assertStoryboardRepair(repair: unknown, depth = 0, ancestorExtension?: StoryboardAttemptExtension, maxDepth?: number): asserts repair is AnyStoryboardRepair {
  // A compile-refusal repair is the innermost repair of its chain: exactly its own fields, never an extension (also not a named previous one).
  if (isRefusalRepair(repair)) {
    const r = repair as Partial<StoryboardRefusalRepair>, keys = Object.keys(r).sort();
    if (depth > (maxDepth ?? MAX_REPAIR_DEPTH) || ancestorExtension !== undefined || r.refusal !== STORYBOARD_REFUSAL_REPAIR_VERSION ||
        keys.filter(k => k !== 'parentCompile').join(',') !== 'code,draft,parentSourceDigest,refusal' ||
        typeof r.parentSourceDigest !== 'string' || !HASH.test(r.parentSourceDigest) || !isCompileRefusalCode(r.code) ||
        !r.draft || typeof r.draft !== 'object' || Array.isArray(r.draft)) fail('repair_policy');
    if ('parentCompile' in r && (!r.parentCompile || r.parentCompile.selfCheckNames !== true ||
        Object.entries(r.parentCompile).some(([k, v]) => !['selfCheckNames', 'stagingFields', 'selfCheckSourceSpans', 'materialEvidenceSpans'].includes(k) || v !== true))) fail('repair_policy');
    return;
  }
  const r = repair as Partial<StoryboardRepair> | null;
  const keys = r && typeof r === 'object' && !Array.isArray(r) ? Object.keys(r).sort() : [];
  const optional: string[] = keys.filter(k => k === 'parentRepair' || k === 'addedContracts' || k === 'parentCompile' || k === 'extension' || k === 'binding');
  const outer = depth === 0 && r && typeof r === 'object' && !Array.isArray(r) && 'extension' in r && extensionShape(r.extension) ? r.extension.maxAttempts - 2 : 0;
  const bound = maxDepth ?? Math.max(MAX_REPAIR_DEPTH, outer);
  if (!r || typeof r !== 'object' || Array.isArray(r) || depth > bound ||
      keys.filter(k => !optional.includes(k)).join(',') !== 'draft,parentStoryboardDigest,review' ||
      typeof r.parentStoryboardDigest !== 'string' || !HASH.test(r.parentStoryboardDigest) ||
      !r.draft || typeof r.draft !== 'object' || Array.isArray(r.draft) || !r.review || typeof r.review !== 'object' || Array.isArray(r.review)) fail('repair_policy');
  if ('addedContracts' in r! && (!Array.isArray(r!.addedContracts) || !r!.addedContracts.length ||
      new Set(r!.addedContracts).size !== r!.addedContracts.length || r!.addedContracts.some(c => !(REPAIR_ADDABLE_CONTRACTS as readonly string[]).includes(c)))) fail('repair_policy');
  if ('parentCompile' in r! && (!r!.parentCompile || r!.parentCompile.selfCheckNames !== true ||
      Object.entries(r!.parentCompile).some(([k, v]) => !['selfCheckNames', 'stagingFields', 'selfCheckSourceSpans', 'materialEvidenceSpans'].includes(k) || v !== true))) fail('repair_policy');
  // A bound repair is outermost and alone: its parent is the unchanged bound board, compiled with no repair of its own.
  if ('binding' in r! && (r!.binding !== STORYBOARD_BOUND_REPAIR_VERSION || depth !== 0 || 'parentRepair' in r! || 'addedContracts' in r! ||
      'extension' in r!)) fail('repair_policy');
  // The extension is the outermost repair's; an ancestor carries one only as the previous extension a v2 extension above names (exactly that
  // one), and a v2 extension's parent is itself a repair carrying it.
  const extension = 'extension' in r! ? r!.extension : undefined;
  if ('extension' in r! && !extensionShape(extension)) fail('repair_policy');
  if (depth !== 0 && canonicalJson(extension ?? null) !== canonicalJson(ancestorExtension ?? null)) fail('repair_policy');
  const named = extension?.version === STORYBOARD_ATTEMPT_EXTENSION_V2 ? extension.previous : undefined;
  if ('parentRepair' in r!) assertStoryboardRepair(r!.parentRepair, depth + 1, named, bound);
  else if (named) fail('repair_policy');
}

type Check = { category: string; verdict: 'supported' | 'contradiction' | 'uncertain'; observation: string };
export type StoryboardRepairFinding = { scope: 'book'; category: string; verdict: Check['verdict']; observation: string }
  | { scope: 'page'; pageNumber: number; category: string; verdict: Check['verdict']; observation: string };
/** Every check the (already validated) review did not support, in the review's own order: book checks, then pages. */
export function storyboardRepairFindings(review: { bookChecks: Check[]; frames: { pageNumber: number; checks: Check[] }[] }): StoryboardRepairFinding[] {
  return [
    ...review.bookChecks.filter(c => c.verdict !== 'supported')
      .map(c => ({ scope: 'book' as const, category: c.category, verdict: c.verdict, observation: c.observation })),
    ...review.frames.flatMap(f => f.checks.filter(c => c.verdict !== 'supported')
      .map(c => ({ scope: 'page' as const, pageNumber: f.pageNumber, category: c.category, verdict: c.verdict, observation: c.observation }))),
  ];
}

/** What a repair changed, for review only (never a gate): every leaf path of the draft whose value differs from the parent's. */
export function storyboardRepairChanges(parentDraft: unknown, repairedDraft: unknown): string[] {
  const changed: string[] = [];
  const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const walk = (before: unknown, after: unknown, at: string) => {
    if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) { before.forEach((v, i) => walk(v, after[i], `${at}[${i}]`)); return; }
    if (object(before) && object(after)) {
      for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) walk(before[key], after[key], at ? `${at}.${key}` : key);
      return;
    }
    if (JSON.stringify(before) !== JSON.stringify(after)) changed.push(at || '(whole draft)');
  };
  walk(JSON.parse(JSON.stringify(parentDraft ?? null)), JSON.parse(JSON.stringify(repairedDraft ?? null)), '');
  return changed;
}
