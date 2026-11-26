import { describe, expect, it } from 'vitest';
import { canonicalHash } from '@/lib/canonical-json';
import { admitLocationsOpeningState, locationsOpeningInput, projectLocationDesign, locationsOpeningAnswerSchema } from '../locations-opening-state';
import { auditionPageChecks, auditionSheetDesigns } from '../simple-book-reviewed-audition';
import { compilePersonalStoryboard, personalStoryboardFrame } from '../storyboard';
import { personalStoryboardFixture } from './personal-storyboard-fixture';
import type { z } from 'zod';

const wind = 'The wind rips the canvas cover.';
const opening = 'A blue canvas cover';
const later = 'torn by the wind';
const alreadyBroken = 'one chipped step';
type Answer = z.input<typeof locationsOpeningAnswerSchema>;

async function fixture() {
  const f = await personalStoryboardFixture('short', 'dragon_dini', undefined, [
    'נועה and Dini wait inside the wooden hut underneath its blue canvas cover.',
    `They look out from inside the hut. ${wind} נועה suggests going outside.`,
    'They leave the hut for the garden, carrying the ribbon.',
    'They walk down the lane, then pause at the oak tree.',
    'They turn back into the garden and stop beside the same hut.',
    'They climb inside the hut again, and the ribbon stays with נועה.',
  ]);
  f.draft.plan.locations[0].design += `, ${alreadyBroken} beside the door from the start.`;
  f.draft.plan.continuity.entities[0].invariants.push({ attribute: 'cover', value: `${opening}, ${later} during the story.` });
  const book = compilePersonalStoryboard(f.source, f.draft);
  const review = { ...f.review, storyboardDigest: book.storyboardDigest };
  const texts = f.result.manuscript.pages.map(p => p.text);
  const design = auditionSheetDesigns(book, texts).locations;
  const input = locationsOpeningInput(book, design, texts);
  const cover = input.fields.find(e => e.attribute === 'cover')!.field;
  const answer: Answer = { inputSha256: canonicalHash(input), fields: input.fields.map(e => ({ field: e.field, parts: e.field === cover ? [
    { quote: opening, phase: 'opening', pages: [0, 1], evidence: null },
    { quote: later, phase: 'later', pages: [2, 5], evidence: { pageNumber: 2, quote: wind } },
  ] : [{ quote: e.value, phase: 'fixed', pages: [], evidence: null }] })) };
  return { ...f, book, review, input, answer, design, cover };
}

describe('source-bound location state', () => {
  it('keeps opening details on the sheet and puts a story change in the exact render and judge frames', async () => {
    const f = await fixture();
    const state = admitLocationsOpeningState(f.input, f.answer);
    const sheet = projectLocationDesign(f.design, state);
    expect(JSON.stringify(sheet.landmarks)).toContain(opening);
    expect(JSON.stringify(sheet.landmarks)).not.toContain(later);
    expect(sheet.locations[0].design).toContain(alreadyBroken);
    const frame = (page: number) => personalStoryboardFrame(f.book, f.review, page, { ...f.current, locationsOpeningState: state });
    const before = frame(1), changed = frame(2), offstage = frame(4), returnVisit = frame(5);
    expect(before.render.prompt).toContain(opening);
    expect(before.render.prompt).not.toContain(later);
    expect(changed.render.prompt).toContain(later);
    expect(changed.render.prompt).not.toContain(opening);
    expect(offstage.render.prompt).not.toContain(later);
    expect(returnVisit.render.prompt).toContain(later);
    expect(changed.qa.context).toBe(changed.context);
    expect(changed.context.locationsOpeningState).toBe(state.sha256);
    expect(changed.qa.contextSha).toBe(changed.render.contextSha);
    expect(auditionPageChecks(f.book, 1, 'Dini', undefined, state).uniqueLandmarks[0].design).not.toContain(later);
    expect(auditionPageChecks(f.book, 2, 'Dini', undefined, state).uniqueLandmarks[0].design).toContain(later);
    expect(f.book.plan.continuity?.entities[0].invariants.find(i => i.attribute === 'cover')?.value).toBe(`${opening}, ${later} during the story.`);
    expect(() => personalStoryboardFrame(f.book, f.review, 2, { ...f.current, locationsOpeningState: { ...state, storyboardDigest: 'b'.repeat(64) } }))
      .toThrow('locations_opening_state_binding');
  });

  it('requires a complete unique set of fields and rejects rewritten quotes, unbound source and invalid visible frames', async () => {
    const f = await fixture();
    const mutations: ((answer: Answer) => void)[] = [
      answer => { answer.inputSha256 = 'a'.repeat(64); },
      answer => { answer.fields.pop(); },
      answer => { answer.fields[1].field = 0; },
      answer => { answer.fields[0].parts = []; },
      answer => { answer.fields[f.cover].parts[0].quote = 'A red canvas cover'; },
      answer => { answer.fields[f.cover].parts[0].quote = 'lue canvas cover'; },
      answer => { answer.fields[f.cover].parts[1].evidence!.quote = 'an unbound narrative line'; },
      answer => { answer.fields[f.cover].parts[1].pages = [1]; },
      answer => { answer.fields[f.cover].parts[1].pages = [4]; },
    ];
    for (const mutate of mutations) {
      const answer = structuredClone(f.answer);
      mutate(answer);
      expect(() => admitLocationsOpeningState(f.input, answer)).toThrow('engine_locations_opening_state_invalid');
    }
  });

  it('admits an empty field for a setting absent from every illustration', async () => {
    const f = await fixture();
    const unused = { id: 'offstage_port', design: 'A port described in the story but not drawn.' };
    const design = { ...f.design, locations: [...f.design.locations, unused] };
    const input = locationsOpeningInput(f.book, design, f.result.manuscript.pages.map(page => page.text));
    const fields = input.fields.map(entry => entry.id === unused.id ? { field: entry.field, parts: [] } :
      { ...f.answer.fields.find(row => row.field === f.input.fields.find(old => old.id === entry.id && old.attribute === entry.attribute)?.field)!, field: entry.field });
    const state = admitLocationsOpeningState(input, { inputSha256: canonicalHash(input), fields });
    expect(projectLocationDesign(design, state).locations.map(l => l.id)).toEqual(f.design.locations.map(l => l.id));
  });
});
