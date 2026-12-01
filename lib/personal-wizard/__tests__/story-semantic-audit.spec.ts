import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../request-acceptance';
import { fixtureEditorOutput, personalStoryboardFixture } from './personal-storyboard-fixture';
import { preparePersonalStory } from '../story-writer';
import { resolvePersonalWizardOptions } from '../options';
import { prepareStoryEdit, compileStoryEdit, editorNeedsWork, assertStoryEditBinding, admitCurrentStoryEdit } from '../story-editor';
import { editedStoryResultSchema } from '../story-editor-contract';
import { assertSemanticEditEvidence, SEMANTIC_EDIT_CATEGORIES } from '../story-semantic-audit';
import { prepareOriginalStoryTextReview, prepareStoryTextReview } from '../story-text-review';
import { readTextBookPreview, readBookPreview, readBookPartialPreview } from '../book-preview';
import { prepareCurrentPersonalStoryboard, preparePersonalStoryboard, compilePersonalStoryboard, currentPersonalStoryboardFrame, authorPersonalStoryboard } from '../storyboard';
const options = resolvePersonalWizardOptions();
const accounting = { reservedUsd: 1, estimatedUsd: null, knownUsageEstimateUsd: 0,
  providerAttempts: 3, kind: 'usage_estimate_not_invoice' };
function previews(f: Awaited<ReturnType<typeof personalStoryboardFixture>>, writerResult: unknown) {
  return {
    text: { version: 'personal-book-text/diagnostic-v1', status: 'story_ready_for_reading', writerResult, runtimeEligible: false, accounting },
    book: { version: 'personal-book-runner/diagnostic-v2', status: 'review_supported', writerResult, storyboard: f.book,
      review: { disposition: 'review_supported', runtimeEligible: false, review: f.review }, runtimeEligible: false, accounting },
  };
}
async function setup(length = 'short') {
  const f = await personalStoryboardFixture(length); const p = preparePersonalStory(f.request, options);
  return { f, p, output: fixtureEditorOutput(prepareStoryEdit(p, f.draftResult)) };
}
describe('semantic edit accountability, not semantic truth', () => {
  it.each(['short', 'medium', 'long'])('admits valid CURRENT %s while all capabilities stay diagnostic', async length => {
    const { f } = await setup(length);
    expect(admitCurrentStoryEdit(f.result)).toEqual(f.result);
    expect(prepareCurrentPersonalStoryboard(f.request, f.result, options).sourceDigest).toBe(f.source.sourceDigest);
    const packet = currentPersonalStoryboardFrame(f.book, f.review, 1, f.current);
    expect(packet.runtimeEligible).toBe(false);
    const view = previews(f, f.result);
    expect(readTextBookPreview(view.text, f.result.requestId)).not.toBeNull();
    expect(readBookPreview(view.book, f.result.requestId)).not.toBeNull();
  });
  it.each(SEMANTIC_EDIT_CATEGORIES)('blocks CURRENT %s HOLD and its v2 downgrade, preserving archival reads', async category => {
    const { f, p, output } = await setup(); output.semanticAudit[category].outcome = 'unresolved';
    const held = compileStoryEdit(p, f.draftResult, output, null);
    expect(() => admitCurrentStoryEdit(held)).toThrow('editorial_held');
    for (const raw of [held, (() => {
      const archived = structuredClone(held); archived.editing.version = 'personal-story-editor/diagnostic-v2';
      delete archived.editing.semanticAudit; delete archived.editing.auditDigest; return archived;
    })()]) {
      const view = previews(f, raw);
      expect(readTextBookPreview(view.text, held.requestId)).toBeNull();
      expect(readBookPreview(view.book, held.requestId)).toBeNull();
      expect(() => prepareCurrentPersonalStoryboard(f.request, raw, options)).toThrow();
      expect(() => currentPersonalStoryboardFrame(f.book, f.review, 1, { ...f.current, writerResult: raw })).toThrow();
    }
    const archived = structuredClone(held); archived.editing.version = 'personal-story-editor/diagnostic-v2';
    delete archived.editing.semanticAudit; delete archived.editing.auditDigest;
    expect(() => assertStoryEditBinding(archived)).not.toThrow();
    expect(readBookPartialPreview({ error: 'book_editorial_held', writerResult: archived, accounting }, held.requestId)).not.toBeNull();
    const archiveSource = preparePersonalStoryboard(f.request, archived, options);
    const archiveBook = compilePersonalStoryboard(archiveSource, f.draft);
    expect(() => currentPersonalStoryboardFrame(archiveBook, f.review, 1, { ...f.current, writerResult: archived })).toThrow('current_edit_required');
  });
  it('rejects stripping the entire receipt at CURRENT admission, not at archival draft reading', async () => {
    const { f } = await setup();
    expect(() => admitCurrentStoryEdit(f.draftResult)).toThrow('current_edit_required');
    expect(() => prepareCurrentPersonalStoryboard(f.request, f.draftResult, options)).toThrow('current_edit_required');
    expect(() => preparePersonalStoryboard(f.request, f.draftResult, options)).not.toThrow();
    const view = previews(f, f.draftResult);
    expect(readTextBookPreview(view.text, f.result.requestId)).toBeNull();
    expect(readBookPreview(view.book, f.result.requestId)).toBeNull();
    expect(readBookPartialPreview({ error: 'book_editor_invalid', writerResult: f.draftResult, accounting }, f.result.requestId)).not.toBeNull();
  });
  it('blocks ordinary editorial HOLD in the complete storyboard display too', async () => {
    const { f } = await setup(); const held = structuredClone(f.result);
    held.editing.checks.hebrew_and_age.outcome = 'needs_work';
    expect(() => admitCurrentStoryEdit(held)).toThrow('editorial_held');
    expect(readBookPreview(previews(f, held).book, f.result.requestId)).toBeNull();
  });
  it('refuses CURRENT downgrade before an injectable storyboard author can run', async () => {
    const { f } = await setup(); const archived = structuredClone(f.result);
    archived.editing.version = 'personal-story-editor/diagnostic-v2'; delete archived.editing.semanticAudit; delete archived.editing.auditDigest;
    let calls = 0;
    const invoke = async () => authorPersonalStoryboard(prepareCurrentPersonalStoryboard(f.request, archived, options),
      async () => { calls++; return f.draft; }, new AbortController().signal);
    await expect(invoke()).rejects.toThrow('current_edit_required'); expect(calls).toBe(0);
  });
  it('rechecks current source citations even when a forged audit digest is self-consistent', async () => {
    const { f } = await setup(); const forged = structuredClone(f.result);
    forged.editing.semanticAudit!.child_agency.revised[0].quote = 'NOT_IN_THE_MANUSCRIPT';
    forged.editing.auditDigest = createHash('sha256').update(canonicalJson(forged.editing.semanticAudit)).digest('hex');
    expect(() => admitCurrentStoryEdit(forged)).toThrow('semantic_audit_evidence');
  });
  it.each(['short', 'medium', 'long'])('binds a current %s audit and separate private-free QA packets', async length => {
    const { f, p, output } = await setup(length); const result = compileStoryEdit(p, f.draftResult, output, null);
    expect(result.editing.version).toBe('personal-story-editor/diagnostic-v3'); assertStoryEditBinding(result);
    const packets = prepareStoryTextReview(p, result.editing.original, { plan: result.plan, manuscript: result.manuscript, characterDigest: result.characterDigest });
    expect(packets.final.manuscript.pages).toHaveLength(p.brief.beats);
    expect(JSON.stringify(packets.final)).not.toContain('semanticAudit');
    expect(JSON.stringify(packets.final)).not.toContain('synthetic editor fixture');
    expect(packets.final).not.toHaveProperty('original'); expect(packets.comparison.original).toEqual(packets.final.manuscript);
  });
  it.each(['missing', 'category', 'version', 'spread', 'quote', 'duplicate', 'empty', 'applicability'])('rejects %s audit evidence in real compilation', async kind => {
    const { f, p, output } = await setup(); const raw: any = structuredClone(output);
    if (kind === 'missing') delete raw.semanticAudit;
    if (kind === 'category') delete raw.semanticAudit.world_rules;
    if (kind === 'version') raw.semanticAudit.version = 'foreign';
    if (kind === 'spread') raw.semanticAudit.child_agency.revised[0].pageNumber = 16;
    if (kind === 'quote') raw.semanticAudit.child_agency.revised[0].quote = 'INVENTED_QUOTATION';
    if (kind === 'duplicate') raw.semanticAudit.child_agency.revised.push(raw.semanticAudit.child_agency.revised[0]);
    if (kind === 'empty') raw.semanticAudit.child_agency.original = [];
    if (kind === 'applicability') raw.semanticAudit.child_agency.outcome = 'not_applicable';
    expect(() => compileStoryEdit(p, f.draftResult, raw, null)).toThrow();
  });
  it.each(SEMANTIC_EDIT_CATEGORIES)('preserves %s unresolved HOLD through preview', async category => {
    const { f, p, output } = await setup(); output.semanticAudit[category].outcome = 'unresolved';
    const result = compileStoryEdit(p, f.draftResult, output, null); expect(editorNeedsWork(result)).toBe(true);
    expect(readTextBookPreview({ version: 'personal-book-text/diagnostic-v1', status: 'story_ready_for_reading', writerResult: result, runtimeEligible: false,
      accounting: { model: 'gpt-6.1-sol', reservedUsd: 1, estimatedUsd: null, knownUsageEstimateUsd: 0, providerAttempts: 3, stages: [], kind: 'usage_estimate_not_invoice' } }, p.brief.requestId)).toBeNull();
  });
  it.each(['setup_payoff', 'child_agency', 'companion_contribution'] as const)('rejects empty not_applicable for required %s independently of citation rules', async category => {
    const { f, p, output } = await setup();
    output.semanticAudit[category] = { outcome: 'not_applicable', original: [], revised: [], explanation: 'No citations are supplied in this isolated applicability probe.' };
    expect(() => assertSemanticEditEvidence(output.semanticAudit, f.draftResult.manuscript, output.manuscript)).toThrow('semantic_audit_applicability');
    expect(() => compileStoryEdit(p, f.draftResult, output, null)).toThrow('semantic_audit_evidence');
  });
  it('allows genuinely absent world and threat rules without requiring fabricated citations', async () => {
    const { f, p, output } = await setup();
    for (const category of ['world_rules', 'threat_tone'] as const) {
      output.semanticAudit[category] = { outcome: 'not_applicable', original: [], revised: [], explanation: 'The structural fixture has no applicable rule in this category.' };
    }
    expect(() => compileStoryEdit(p, f.draftResult, output, null)).not.toThrow();
  });
  it.each(['v3_no_audit', 'v3_no_digest', 'v2_with_audit'] as const)('rejects persisted %s specifically at the schema version coupling', async mode => {
    const { f } = await setup(); const result = structuredClone(f.result);
    expect(editedStoryResultSchema.safeParse(result).success).toBe(true);
    if (mode === 'v3_no_audit') delete result.editing.semanticAudit;
    if (mode === 'v3_no_digest') delete result.editing.auditDigest;
    if (mode === 'v2_with_audit') result.editing.version = 'personal-story-editor/diagnostic-v2';
    const parsed = editedStoryResultSchema.safeParse(result);
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues.map(issue => issue.message)).toContain('edited_story_semantic_audit_version');
  });
  it('rechecks persisted quotations even after a forged quote receives a matching audit digest', async () => {
    const { f } = await setup(); const result = structuredClone(f.result);
    result.editing.semanticAudit!.child_agency.revised[0].quote = 'FABRICATED_EXACT_QUOTATION';
    result.editing.auditDigest = createHash('sha256').update(canonicalJson(result.editing.semanticAudit)).digest('hex');
    expect(editedStoryResultSchema.safeParse(result).success).toBe(true);
    expect(() => assertStoryEditBinding(result)).toThrow('semantic_audit_evidence');
  });
  it.each(['original', 'revised'] as const)('rejects an independently foreign %s companion digest before producing critic packets', async side => {
    const { f, p } = await setup();
    const original = structuredClone(f.result.editing.original);
    const revised = { plan: f.result.plan, manuscript: f.result.manuscript, characterDigest: f.result.characterDigest };
    expect(() => prepareStoryTextReview(p, original, revised)).not.toThrow();
    if (side === 'original') original.characterDigest = 'f'.repeat(64);
    else revised.characterDigest = 'f'.repeat(64);
    expect(() => prepareStoryTextReview(p, original, revised)).toThrow('source_binding');
  });
  // Order cmx5bnkqc (12/02): the author's draft cited a fact id with a stray space, the draft check flagged unknown_fact, the editor
  // corrected it, and building the review packets then threw on the DRAFT's plan ids (an "infrastructure" stop, three retries).
  it('the author draft may cite an unapproved fact id the editor corrected; the edited document must cite approved facts', async () => {
    const { f, p } = await setup();
    const reDigest = (doc: any) => { doc.manuscript.planDigest = createHash('sha256').update(canonicalJson(doc.plan)).digest('hex'); return doc; };
    const withSlip = (doc: any) => {
      const beat = doc.plan.beats.find((b: any) => b.factIds.length) ?? doc.plan.beats[0];
      const real = p.brief.facts[0].id;
      beat.factIds = [real.slice(0, 5) + ' ' + real.slice(5)];
      return reDigest(doc);
    };
    const draft = withSlip(structuredClone(f.result.editing.original));
    const edited = { plan: f.result.plan, manuscript: f.result.manuscript, characterDigest: f.result.characterDigest };
    // Legacy callers stay strict: the draft is the only or current candidate there.
    expect(() => prepareStoryTextReview(p, draft, edited)).toThrow('story_text_review_source_binding');
    expect(() => prepareOriginalStoryTextReview(p, draft)).toThrow('story_text_review_source_binding');
    // The simple-story comparison projection (edited_facts): the draft's flagged id is not required, and never shown to the reviewer.
    const packets = prepareStoryTextReview(p, draft, edited, undefined, 'edited_facts');
    expect(JSON.stringify(packets)).not.toContain(p.brief.facts[0].id.slice(0, 5) + ' ');
    expect(prepareOriginalStoryTextReview(p, draft, undefined, 'edited_facts').version).toBe('personal-story-text-review/original-v1');
    // Clean pair: the projection's packets are byte-identical to the strict ones.
    const cleanDraft = structuredClone(f.result.editing.original);
    expect(prepareStoryTextReview(p, cleanDraft, edited, undefined, 'edited_facts')).toEqual(prepareStoryTextReview(p, cleanDraft, edited));
    // The same slip in the EDITED (current) document is still refused, and every other draft binding still holds.
    expect(() => prepareStoryTextReview(p, draft, withSlip(structuredClone(edited)), undefined, 'edited_facts')).toThrow('story_text_review_source_binding');
    const foreign = structuredClone(draft); foreign.plan.requestId = 'other'; reDigest(foreign);
    expect(() => prepareStoryTextReview(p, foreign, edited, undefined, 'edited_facts')).toThrow('story_text_review_source_binding');
    const stale = structuredClone(draft); stale.manuscript.planDigest = 'a'.repeat(64);
    expect(() => prepareStoryTextReview(p, stale, edited, undefined, 'edited_facts')).toThrow('story_text_review_source_binding');
    expect(() => prepareStoryTextReview(p, draft, edited, undefined, 'loose' as never)).toThrow('story_text_review_source_binding');
  });
  it('retains archived v2 without inventing an audit', async () => {
    const { f } = await setup(); const archived = structuredClone(f.result);
    archived.editing.version = 'personal-story-editor/diagnostic-v2'; delete archived.editing.semanticAudit; delete archived.editing.auditDigest;
    expect(editedStoryResultSchema.safeParse(archived).success).toBe(true); expect(() => assertStoryEditBinding(archived)).not.toThrow();
  });
  it('allows an accountable intentional revision without claiming its quotes prove improvement', async () => {
    const { f, p, output } = await setup(); output.semanticAudit.world_rules.outcome = 'intentional_revision';
    output.semanticAudit.world_rules.explanation = 'The exact quotation exists but could still be unrelated to this claimed rule.';
    assertSemanticEditEvidence(output.semanticAudit, f.draftResult.manuscript, output.manuscript);
    expect(() => compileStoryEdit(p, f.draftResult, output, null)).not.toThrow();
  });
  it('detects persisted audit tampering without exposing it to final-only reviewer', async () => {
    const { f, p, output } = await setup(); const result = compileStoryEdit(p, f.draftResult, output, null);
    const final = { plan: result.plan, manuscript: result.manuscript, characterDigest: result.characterDigest };
    const before = prepareStoryTextReview(p, result.editing.original, final);
    result.editing.semanticAudit!.world_rules.explanation = 'PRIVATE_EDITOR_SENTINEL';
    expect(() => assertStoryEditBinding(result)).toThrow('revision_binding');
    expect(prepareStoryTextReview(p, result.editing.original, final)).toEqual(before);
    expect(JSON.stringify(before)).not.toContain('PRIVATE_EDITOR_SENTINEL');
    const altered = structuredClone(final); altered.manuscript.pages[0].text += ' fabricated change';
    // Prose changes require a new packet identity even when plan is unchanged.
    expect(prepareStoryTextReview(p, result.editing.original, altered).final.sourceDigest).not.toBe(before.final.sourceDigest);
    const foreign = structuredClone(final); foreign.plan.requestId = 'other';
    expect(() => prepareStoryTextReview(p, result.editing.original, foreign)).toThrow('source_binding');
    const stale = structuredClone(final); stale.manuscript.planDigest = 'a'.repeat(64);
    expect(() => prepareStoryTextReview(p, result.editing.original, stale)).toThrow('source_binding');
    expect(createHash('sha256').update(canonicalJson(output.semanticAudit)).digest('hex')).toBe(result.editing.auditDigest);
  });
});
