import { canonicalJson } from './request-acceptance';
import { STYLE_01_SHARED } from '../style01-prompt-core';
import { locationExclusionDescriptions } from './location-sheet-projection';
import { materialFunctionFromContext, materialRenderPolicy } from './storyboard-material-function';
import type { auditionSheetDesigns } from './simple-book-reviewed-audition';
import { LOCATIONS_SHEET_DIRECTION_VERSION } from './locations-sheet-direction-policy';

export const PICTURE_BOOK_REVIEW = 'picture-book-materiality/v1' as const;
export const PICTURE_BOOK_SCALE_REVIEW = 'picture-book-materiality/v2' as const;
export const PICTURE_BOOK_SPARSE_LANDMARK_REVIEW = 'picture-book-materiality/v3' as const;
export type PictureBookReview = typeof PICTURE_BOOK_REVIEW | typeof PICTURE_BOOK_SCALE_REVIEW | typeof PICTURE_BOOK_SPARSE_LANDMARK_REVIEW;

export const PICTURE_BOOK_SCALE_REPORTING = 'Standing-scale coverage is recorded separately in scaleEvidence. On a non-comparable frame, when there is no actionable scale issue, report the coverage limitation as an observation with an empty issues list and empty correction. Continue to report any visible action-scale defect or unresolved action-scale evidence as an issue.';

export const PICTURE_BOOK_CONCISE_REVIEW = 'Complete every required field. Use one short visual observation per evidence or note field, without repeating the same observation or reasoning. Keep the precise part, location, state and finding needed for each decision.';

export const PICTURE_BOOK_LANDMARK_REPORTING = 'If the supplied catalogue gives a planned landmark exactly one decisive feature and that feature is a kind unique to that landmark, the whole visible object can be identified by kind alone. In this case a second decisive aspect is unnecessary. Account for every competing body with a visibly contradicted kind and complete all four scans. If any competing body could be another instance, report the uncertainty. A landmark with the same kind elsewhere in the catalogue still needs distinguishing evidence. Never use a neighbouring object, component, imagined feature or an absence of evidence as a match.';

export const PICTURE_BOOK_VISIBLE_LANDMARK_REPORTING =
  'For an actually visible whole, including incidental background, a unique decisive kind can support identification when it is the only decisive feature. Require complete scans and visible exclusion of that kind for every competing body. Continue to cite forbidden appearances and other material scene deviations. Unreadable, missing, shared-kind or duplicate evidence retains its own verdict.';

export const PICTURE_BOOK_SPATIAL_STAGING = `Use one coherent view of the drawn instant. If an opening reveals an existing object in an adjacent space, position its one visible instance within the sightline and connect it to its own surroundings. Keep the framing around the opening simple and avoid a second copy or a separate overview above the scene.
Trace every required separate route with its own boundaries and surface. For liquids that have not yet joined, leave a visible continuous bank or strip of ground between the flows. Carry the divider through their closest point and around bends. Use visible connections only at the source-specified place and moment. Give small props room to read: for an object partly inside a pocket or container, show only the specified exposed end and place the rest behind its opening.`;

/** Prospective composition only; scene facts and state come from the verified frame. */
export const PICTURE_BOOK_READABLE_INSTANT = `One readable scene at the exact story instant. Prioritize the child's choice, gaze and physical cause and effect. Show a proposed action through attention and readiness only. Keep limbs and tools away from the target and show no spray, trail, disturbance or other effect until the source says the action happens. Keep unaffected materials and colors in their current state. Show a blocked path in visibly separate supply, barrier and dry downstream sections when that is the written state. Trace distinct flows to the moment of joining. Focus the camera on the active region and simplify incidental background or secondary areas. Keep cast, anatomy, clothing, body size and canonical set design consistent. One scene, no split panel, labels or inset.`;

export const PICTURE_BOOK_DRAWING_DIRECTION = `PICTURE BOOK ART DIRECTION
Make the main action and its result easy to see at a glance. Place the child and companion so their gaze, gesture and points of contact tell the same story. Keep unrelated detail away from the action. Use silhouette, spacing, colour and texture to distinguish neighbouring parts. For a change in state, draw the specified moment and make the visible before/after boundary clear. Keep the same recognisable designs as the camera moves. Choose a natural angle and composition that make the required action readable.`;

export const PICTURE_BOOK_REVIEW_DIRECTION = `PICTURE BOOK REVIEW STANDARD
Judge whether a child can follow the action and recognise the characters and important places or objects at normal reading size. Record ordinary artistic variation as detail. This includes palette and texture variation, background decoration, approximate framing and natural changes in appearance from perspective, posture or partial overlap, provided the required design and action remain readable. Crops clarify evidence but small differences visible only when magnified rarely affect the story.
Reserve story, identity and continuity findings for material problems. Cite the exact requirement and the visible contradiction, or explain why a required cue cannot be read. Check whether a cause and its effect are both understandable at the depicted instant. A different camera angle or a softly drawn edge alone is detail. Preserve the existing safety, visible anatomy, child identity, scale evidence and topology checks. Record uncertainty about incidental presentation as detail and keep uncertainty about required action, identity or physical state actionable.`;

type SheetDesigns = ReturnType<typeof auditionSheetDesigns>;
type Placement = { entityId: string; relation: string; targetId: string };

/** How one view's own description relates to a landmark another view owns. */
type ViewRelation = 'required_view' | 'off_frame' | 'unresolved' | 'unstated' | 'unmentioned';
type SheetLandmark = { id: string; invariants?: readonly { attribute: string; value: unknown }[] };

// Each sentence is read as tokens after its mentions are replaced by markers: the landmark (an unambiguous mention), an ambiguous mention
// of it (plural, by a head noun another landmark shares, or by its kind alone), another landmark's label, and an off-frame phrase.
const LANDMARK = '\u0001l', AMBIGUOUS = '\u0001a', OTHER = '\u0001o', OFF = '\u0001f';
const OFF_FRAME = /\b(?:out of (?:view|sight|frame|shot|the (?:picture|frame|view))|off[- ]?(?:screen|frame|camera)|outside (?:the )?(?:frame|view|picture)|not (?:visible|seen|shown|in view)|unseen|hidden from view)\b/gi;
const set = (text: string) => new Set(text.split(' '));
const NEGATION = set("not never no without cannot can't isn't aren't doesn't don't won't neither nor none nothing");
const DET = set('the a an this that its their his her our your one same only single very');
const POSSESSIVE_DET = set('its their his her');
const JOINT = set('both either neither each every any another other all several some many few two three');
const PRONOUN = set('it itself they them themselves theirs these those which there');
const PART = set('opening openings entrance entrances entry entries exit exits doorway doorways gateway gateways archway archways endpoint endpoints end ends mouth mouths');
const AUX = set('is are was were be been being must should can could will would may might has have had to need needs stays stay remains remain appears appear keeps keep kept also still just clearly fully partly partially always plainly easily directly right well');
const VIS = set('visible seen shown showing glimpsed framed viewable revealed');
const IN_VIEW = set('view sight frame shot picture');
const BACKDROP = set('background distance foreground middle centre center');
const REQ_GOV = set('through via under beneath underneath below above over atop across inside within into onto enter enters entering entered cross crosses crossing crossed see sees seeing saw show shows showing reveal reveals revealing glimpse glimpses toward towards reach reaches reaching reached');
const REQ_GOV2 = new Set(['reached by', 'reached via', 'view of', 'views of', 'glimpse of', 'framed by']);
const ADJ_GOV = set('behind beside near nearby beyond past opposite outside alongside');
const ADJ_GOV2 = new Set(['next to', 'close to', 'away from', 'apart from', 'across from', 'far from']);
const ADJACENT = new Set([...ADJ_GOV, ...set('separates separate separated separating')]);
const PRESENCE_GOV = set('with has have having holds holding contains containing features featuring includes including around among amid amidst between at on upon in');
const PRESENCE_VERB = set('stands stand standing sits sit sitting rises rise rising looms loom looming towers tower towering dominates dominating fills filling occupies occupying grows grow growing rests rest resting lies lie lying sprawls sprawling');
const PRESENCE_LOC = set('in at on upon among amid amidst inside within here there');
const REQ_SUBJ = set('leads lead leading opens open spans span spanning crosses crossing arches arching overhangs overhanging connects connecting links linking enters entering frames framing passes passing');
const CLAUSE = set('but while whereas although though yet because so where when which whose');
// Prepositions whose phrase modifies a subject or the viewpoint ("the stone bridge at the bend", "from this angle"); `with` is not one: it
// introduces its own subject ("with the mill gate out of view").
export const MODIFIER_PREP: ReadonlySet<string> = set('at from in on near by of beside behind under over above below along across around inside within through toward towards beyond past opposite outside into onto upon among amid between alongside');
// Words that end a noun phrase: one boundary for every scan. Every modifier preposition is one, so a scan never absorbs it (or the
// possessive inside its phrase) into a subject. The subject verbs (`REQ_SUBJ`) stay readable as modifiers ("the open sky").
const STOP = new Set([...NEGATION, ...PRONOUN, ...AUX, ...VIS, ...REQ_GOV, ...ADJACENT, ...PRESENCE_GOV, ...PRESENCE_VERB, ...CLAUSE,
  ...MODIFIER_PREP, ...set('and or of to from by for as than then')]);
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A term as written: words joined by spaces or hyphens, with an optional possessive or plural ending. */
const termPattern = (term: string) => new RegExp(`\\b${term.split(/[\s_]+/).map(escapeRegExp).join('[\\s-]+')}(?<suffix>['’]s|s['’]|es|s)?\\b`, 'gi');
const plural = (suffix?: string) => !!suffix && !/^['’]s$/.test(suffix);
const isWord = (token?: string) => !!token && /^[a-z]/.test(token);
const possessive = (token?: string) => !!token && /['’]s$/.test(token);
const landmarkKind = (landmark: SheetLandmark) => {
  const value = landmark.invariants?.find(row => row.attribute === 'kind')?.value;
  return typeof value === 'string' && /^[a-z]+(?: [a-z]+){0,2}$/i.test(value.trim()) ? value.trim().toLowerCase() : null;
};

/** The sentence's tokens with the landmark's mentions, the other landmarks' labels and off-frame phrases replaced by markers. */
function markedTokens(sentence: string, landmark: SheetLandmark, landmarks: readonly SheetLandmark[]): string[] {
  const words = landmark.id.split('_'), head = words[words.length - 1];
  const headShared = landmarks.some(other => other.id !== landmark.id && (other.id.split('_').includes(head) || landmarkKind(other) === head));
  let text = sentence;
  // Longest labels first, so a label inside another landmark's label is never read as a mention of the shorter one.
  for (const row of [...landmarks].sort((a, b) => b.id.length - a.id.length)) {
    text = text.replace(termPattern(row.id), (...match) => {
      const suffix = (match[match.length - 1] as { suffix?: string }).suffix;
      return ` ${row.id !== landmark.id ? OTHER : plural(suffix) ? AMBIGUOUS : LANDMARK} `;
    });
  }
  if (head.length >= 3) text = text.replace(termPattern(head), (...match) =>
    ` ${plural((match[match.length - 1] as { suffix?: string }).suffix) || headShared ? AMBIGUOUS : LANDMARK} `);
  const kind = landmarkKind(landmark);
  // A mention by kind alone ("a shrub") cannot tell this landmark from a look-alike the view itself describes.
  if (kind && kind !== head && kind !== words.join(' ')) text = text.replace(termPattern(kind), ` ${AMBIGUOUS} `);
  return text.replace(OFF_FRAME, ` ${OFF} `).toLowerCase().match(/\u0001[laof]|[a-z]+(?:['’][a-z]+)?|[,;:]/g) ?? [];
}

type Referent = 'contested' | 'foreign';
/** An opening whose owner is named: "the mill yard's doorway", "the rope bridge opening", "the doorway of the mill". */
function ownedPart(t: readonly string[], j: number): boolean {
  return possessive(t[j - 1]) || t[j - 1] === OTHER || (t[j + 1] === 'of' && governedRef(t, j + 2) === 'foreign');
}
/** The noun phrase a cue governs, from `j`: `foreign` when it names something else, `contested` when it could be the landmark. */
function governedRef(t: readonly string[], j: number): Referent {
  let k = j, own = false;
  for (; k < j + 3 && DET.has(t[k]); k += 1) own = own || POSSESSIVE_DET.has(t[k]);
  const start = k;
  while (k < t.length && k - start < 4 && isWord(t[k]) && !STOP.has(t[k])) k += 1;
  if (k === start) return t[k] === OTHER ? 'foreign' : 'contested';
  if (own || t[k] === LANDMARK || t[k] === AMBIGUOUS) return 'contested';
  if (!PART.has(t[k - 1]) || t.slice(start, k - 1).some(possessive)) return 'foreign';
  // An opening is foreign only when its owner is named: "the doorway of the mill", not "the opening" or "the opening of it".
  return t[k] === 'of' ? governedRef(t, k + 1) : 'contested';
}
/** The subject of a predicate at `j`, read back over auxiliaries. */
function subjectRef(t: readonly string[], j: number): Referent {
  let k = j - 1; while (k >= 0 && AUX.has(t[k])) k -= 1;
  const s = t[k];
  if (s === OTHER || s === OFF) return 'foreign';
  if (!isWord(s) || PRONOUN.has(s) || DET.has(s) || STOP.has(s)) return 'contested';
  return PART.has(s) && !ownedPart(t, k) ? 'contested' : 'foreign';
}
/**
 * Who a camera cue at `j` (an off-frame phrase or a visibility predicate) is about, read back over auxiliaries and negations to its
 * subject, skipping prepositional modifiers on the way ("the stone bridge at the bend", "which from this angle"):
 * - `landmark`: its marker, an ambiguous mention, an opening attached to it, or a token of its bound noun phrase;
 * - `foreign`: only on affirmative evidence of another subject: another landmark's label, or a noun phrase that opens with a determiner or
 *   carries a possessive owner ("the mill gate", "the mill yard's doorway"), with no possessive pronoun and no bare opening;
 * - `contested`: anything else (a pronoun, "which", no stated object, a bare word).
 * `effective` is the direction the cue asks for once a crossed negation is applied: an off-frame phrase under negation asks for
 * visibility ("make sure it is not out of frame") and a negated visibility asks for off-frame ("it is never visible").
 */
function cameraReferent(t: readonly string[], j: number, bound: ReadonlySet<number> = new Set()) {
  let k = j - 1, negated = false;
  while (k >= 0 && (AUX.has(t[k]) || NEGATION.has(t[k]))) { negated = negated || NEGATION.has(t[k]); k -= 1; }
  const effective: 'off' | 'visible' = (t[j] === OFF) !== negated ? 'off' : 'visible';
  let ref: 'landmark' | Referent = 'contested';
  for (let hops = 0; hops < 4; hops += 1) {
    const s = t[k];
    if (s === LANDMARK || s === AMBIGUOUS || bound.has(k) || (PART.has(s) && (t[k - 1] === LANDMARK || t[k - 1] === AMBIGUOUS))) { ref = 'landmark'; break; }
    if (s !== OTHER && (!isWord(s) || PRONOUN.has(s) || DET.has(s) || STOP.has(s))) break;
    // The noun phrase ending at `k`: its determiners and modifiers.
    let a = k;
    for (let n = 0; n < 4 && a > 0 && (DET.has(t[a - 1]) || (isWord(t[a - 1]) && !STOP.has(t[a - 1]))); n += 1) a -= 1;
    if (MODIFIER_PREP.has(t[a - 1])) { k = a - 2; continue; }
    const phrase = t.slice(a, k + 1);
    const affirmative = s === OTHER || DET.has(t[a]) || phrase.some(possessive);
    if (affirmative && !phrase.some(word => POSSESSIVE_DET.has(word)) && !(PART.has(s) && !ownedPart(t, k))) ref = 'foreign';
    break;
  }
  return { ref, negated, effective };
}
/** A visibility predicate at `j` ("is visible", "in view"); an attributive use after a determiner ("the visible doorway") is not one. */
const visibilityAt = (t: readonly string[], j: number) => (VIS.has(t[j]) && !DET.has(t[j - 1])) || (t[j] === 'in' && IN_VIEW.has(t[j + 1]));

/**
 * One sentence's relation to the landmark. Only cues bound to the landmark's own mention count: a preposition or verb governing it
 * ("through the stone bridge", "near the nest"), an opening or endpoint attached to it ("the stone bridge opening", "the endpoints of
 * the stone bridge"), or a predicate it is the subject of ("the stone bridge opening must be visible", "the stone bridge leads into").
 * - `required_view`: a bound required-view cue, with no off-frame or adjacency cue anywhere in the sentence.
 * - `off_frame`: adjacency or an off-frame phrase, no bound required view, and no required-view cue that could refer to the landmark
 *   (a pronoun, a bare opening without an owner) or that stands in the landmark's own clause.
 * - `unresolved`: an ambiguous or joint mention, a negation, the landmark present in the view ("with the stone bridge", "the stone bridge
 *   stands in"), a bound required view next to an off-frame or adjacency cue, or a competing required-view cue as above.
 * - `unstated`: a mention with no cue at all (a back-reference such as "the nest and bush relationship").
 */
function sentenceRelation(t: readonly string[]): ViewRelation | null {
  if (!t.includes(AMBIGUOUS) && !t.includes(LANDMARK)) return null;
  if (t.includes(AMBIGUOUS) || t.some(token => NEGATION.has(token))) return 'unresolved';
  const clauseOf: number[] = [];
  t.forEach((token, i) => { clauseOf[i] = (clauseOf[i - 1] ?? 0) + (/^[,;:]$/.test(token) || CLAUSE.has(token) ? 1 : 0); });
  const consumed = new Set<number>(), landmarkClauses = new Set<number>();
  let required = false, unresolved = false, boundOff = false;
  t.forEach((token, i) => {
    if (token !== LANDMARK) return;
    landmarkClauses.add(clauseOf[i]);
    // The noun phrase: determiners and modifiers before the mention, "the <opening> of" before them, and an attached opening after it.
    let a = i;
    const walk = () => { for (let n = 0; n < 4 && a > 0 && (DET.has(t[a - 1]) || (isWord(t[a - 1]) && !STOP.has(t[a - 1]))); n += 1) a -= 1; };
    walk();
    let part = false;
    if (t[a - 1] === 'of' && PART.has(t[a - 2])) { a -= 2; part = true; walk(); }
    if (t.slice(a, i).some(word => JOINT.has(word))) unresolved = true;
    let b = i + 1;
    if (PART.has(t[b])) { part = true; b += 1; }
    for (let k = a; k < b; k += 1) consumed.add(k);
    const pair = a >= 2 ? `${t[a - 2]} ${t[a - 1]}` : '';
    if (ADJ_GOV2.has(pair) || REQ_GOV2.has(pair)) { consumed.add(a - 2); consumed.add(a - 1); }
    else if (ADJ_GOV.has(t[a - 1]) || REQ_GOV.has(t[a - 1]) || PRESENCE_GOV.has(t[a - 1])) consumed.add(a - 1);
    const governor = ADJ_GOV2.has(pair) || ADJ_GOV.has(t[a - 1]) ? 'adjacent' : REQ_GOV2.has(pair) || REQ_GOV.has(t[a - 1]) ? 'required'
      : PRESENCE_GOV.has(t[a - 1]) ? 'presence' : null;
    // The predicate the landmark is the subject of.
    let k = b; const verbStart = k;
    while (k < t.length && k - verbStart < 6 && AUX.has(t[k])) consumed.add(k++);
    const linked = k > verbStart, w = t[k];
    let after: 'required' | 'presence' | 'off' | null = null;
    if (VIS.has(w) || (w === 'in' && (IN_VIEW.has(t[k + 1]) || (t[k + 1] === 'the' && IN_VIEW.has(t[k + 2]))))) after = 'required';
    else if (w === 'in' && t[k + 1] === 'the' && BACKDROP.has(t[k + 2])) after = 'presence';
    else if (w === OFF) after = 'off';
    else if (REQ_SUBJ.has(w)) after = 'required';
    else if (PRESENCE_VERB.has(w)) {
      let m = k + 1; while (AUX.has(t[m])) m += 1;
      after = ADJ_GOV.has(t[m]) || ADJ_GOV2.has(`${t[m]} ${t[m + 1]}`) || t[m] === OFF ? 'off' : 'presence';
    } else if (linked && (PRESENCE_LOC.has(w) || REQ_GOV.has(w))) after = 'presence';
    if (after) consumed.add(k);
    if (after === 'presence' || (governor === 'presence' && !part)) unresolved = true;
    if (part || governor === 'required' || after === 'required') required = true;
    if (after === 'off' || governor === 'adjacent') boundOff = true;
  });
  const offFrame = t.some((token, i) => token === OFF || ADJACENT.has(token) || ADJ_GOV2.has(`${token} ${t[i + 1]}`));
  if (unresolved) return 'unresolved';
  if (required) {
    // A bound required view conflicts with an off-frame or adjacency cue that is about the landmark or could be; a cue that names another
    // object ("keep the mill gate out of frame", "beside the mill gate") leaves the landmark's decision alone.
    const conflict = boundOff || t.some((token, j) => !consumed.has(j) && (
      (token === OFF && (cue => cue.ref !== 'foreign' && cue.effective === 'off')(cameraReferent(t, j, consumed))) ||
      (ADJ_GOV2.has(`${token} ${t[j + 1]}`) && governedRef(t, j + 2) !== 'foreign') ||
      (ADJ_GOV.has(token) && !consumed.has(j + 1) && governedRef(t, j + 1) !== 'foreign') ||
      (ADJACENT.has(token) && !ADJ_GOV.has(token))));
    return conflict ? 'unresolved' : 'required_view';
  }
  // Required-view cues not bound to the landmark: `contested` when they could refer to it, `foreign` when they name something else.
  const owned = (j: number) => ownedPart(t, j);
  const governed = (j: number) => governedRef(t, j);
  const subject = (j: number) => subjectRef(t, j);
  for (let j = 0; j < t.length; j += 1) {
    if (consumed.has(j)) continue;
    const token = t[j], cues: ('contested' | 'foreign')[] = [];
    if (REQ_GOV2.has(`${token} ${t[j + 1]}`)) cues.push(governed(j + 2));
    else if (REQ_GOV.has(token) && !ADJ_GOV2.has(`${token} ${t[j + 1]}`)) cues.push(governed(j + 1));
    // After a determiner the cue modifies the noun that follows ("the visible opening", "the open sky"); otherwise it has a subject.
    if (VIS.has(token) || REQ_SUBJ.has(token)) cues.push(DET.has(t[j - 1]) ? governed(j + 1) : subject(j));
    else if (token === 'in' && IN_VIEW.has(t[j + 1])) cues.push(subject(j));
    if (PART.has(token)) cues.push(owned(j) ? 'foreign' : 'contested');
    if (cues.includes('contested') || (cues.includes('foreign') && landmarkClauses.has(clauseOf[j]))) return 'unresolved';
  }
  return offFrame ? 'off_frame' : 'unstated';
}

/**
 * The view's relation to the landmark, from its sentences that mention it (by its label, its head noun or its kind; the other landmarks'
 * labels are read as theirs, longest first). An unresolved sentence, or a required view in one sentence and an off-frame placement in
 * another, leaves the view unresolved; an `unstated` mention takes the relation another sentence of the same view states.
 */
function viewRelation(viewDesign: string, landmark: SheetLandmark, landmarks: readonly SheetLandmark[]): ViewRelation {
  const sentences = viewDesign.split(/(?<=[.;!?])\s+/).map(sentence => markedTokens(sentence, landmark, landmarks));
  const classes = sentences.map(sentenceRelation).filter((value): value is ViewRelation => value !== null);
  if (!classes.length) return 'unmentioned';
  // A camera cue in a sentence that does not name the landmark ("Keep it out of frame in this view") may refer back to it. Unless it names
  // another object, it leaves the view unresolved; only a back-reference whose effective direction is off-frame, in a view that already
  // frames the landmark out, agrees whichever object it means ("Make sure it is not out of frame" asks for visibility and does not).
  const backReferences = sentences.filter(t => !t.includes(LANDMARK) && !t.includes(AMBIGUOUS)).flatMap(t => t.flatMap((token, j) => {
    if (token !== OFF && !visibilityAt(t, j)) return [];
    const cue = cameraReferent(t, j);
    return cue.ref === 'foreign' ? [] : [cue.effective];
  }));
  if (backReferences.length && !(backReferences.every(cue => cue === 'off') && classes.every(value => value === 'off_frame'))) return 'unresolved';
  if (classes.includes('unresolved') || (classes.includes('required_view') && classes.includes('off_frame'))) return 'unresolved';
  if (classes.includes('required_view')) return 'required_view';
  return classes.includes('off_frame') ? 'off_frame' : 'unstated';
}

/**
 * Whether a view's own description puts the landmark out of the picture: an off-frame phrase, or a negated visibility ("can never be
 * seen"), about the landmark or about a pronoun or unstated object that may be it ("keep it out of frame"), in any of its sentences. A cue
 * that names another object ("but the mill gate is out of view") does not; nor does adjacency, since the placed location of a landmark often
 * describes it beside or separating its own features.
 */
function statesOffFrame(viewDesign: string, landmark: SheetLandmark, landmarks: readonly SheetLandmark[]) {
  return viewDesign.split(/(?<=[.;!?])\s+/).map(sentence => markedTokens(sentence, landmark, landmarks)).some(t => t.some((token, j) => {
    if (token !== OFF && !visibilityAt(t, j)) return false;
    const cue = cameraReferent(t, j);
    return cue.ref !== 'foreign' && cue.effective === 'off';
  }));
}

/**
 * One ownership decision per unique landmark, used by the first draw and by the focused edit alike. Every view that would show the landmark
 * is checked against its own description first:
 * - The candidate owner is the placed location (source-bound placements), or the single other view the design says is reached by/via the
 *   landmark. A reached view qualifies only when its own description requires a view of the landmark (`required_view`): a negated route
 *   ("cannot be reached via") or a route whose view keeps the landmark out of frame does not. The placed location qualifies unless its
 *   own description puts the landmark out of the picture (`statesOffFrame`).
 * - `partial`: the placed location when the reached view owns the landmark, and every other view whose description requires a view of it.
 *   These keep only the small required opening or endpoint.
 * - `absent`: views that do not mention the landmark, or name it only as adjacent or out of view. These frame it just outside the picture.
 * A view that fails its check, or whose relation is ambiguous, negated, contested, present in full or never stated, leaves the whole
 * landmark unresolved: no owner, so the first draw omits it. The focused edit then keeps the historical instruction and names `main`, the
 * view the decision supports for the main depiction (the qualified route, else the qualified placed location, else none), never a view
 * that failed its check.
 */
export function locationLandmarkOwnership(design: SheetDesigns['locations'], placements: readonly Placement[]) {
  return design.landmarks.map(landmark => {
    const base = placements.find(row => row.entityId === landmark.id && (row.relation === 'at' || row.relation === 'inside') &&
      design.locations.some(l => l.id === row.targetId))?.targetId;
    if (!base) return { landmarkId: landmark.id, owner: base, partial: [], absent: [] };
    const label = landmark.id.replace(/_/g, ' ');
    const connector = new RegExp(`\\breached (?:by|via) the ${label}\\b`, 'i');
    const reached = design.locations.filter(row => row.id !== base && connector.test(row.design)).map(row => row.id);
    const relation = new Map(design.locations.map(row => [row.id, row.id === base
      ? (statesOffFrame(row.design, landmark, design.landmarks) ? 'unresolved' as const : 'required_view' as const)
      : viewRelation(row.design, landmark, design.landmarks)]));
    const owner = reached.length === 1 ? reached[0] : base;
    const route = reached.length === 1 && relation.get(reached[0]) === 'required_view' ? reached[0] : undefined;
    const main = route ?? (relation.get(base) === 'required_view' ? base : undefined);
    const views = design.locations.map(row => row.id);
    const unresolved = views.filter(id => relation.get(id) === 'unresolved' || relation.get(id) === 'unstated' ||
      (reached.includes(id) && relation.get(id) !== 'required_view'));
    if (unresolved.length) return { landmarkId: landmark.id, owner: undefined, partial: [], absent: [], unresolved, main };
    const others = views.filter(id => id !== owner);
    const partial = others.filter(id => relation.get(id) === 'required_view');
    const absent = others.filter(id => !partial.includes(id));
    return { landmarkId: landmark.id, owner, partial, absent };
  });
}

/** The ownership block of the first draw (locations-sheet-direction/v1). */
export function locationLandmarkOwnershipDirection(design: SheetDesigns['locations'], placements: readonly Placement[]) {
  const rows = locationLandmarkOwnership(design, placements).filter(row => row.owner);
  if (!rows.length) return '';
  return '\nLANDMARK OWNERSHIP\nEach listed landmark belongs to one view. Draw it there once, complete and readable. Leave it out of every other view: no second copy, ' +
    'no cropped, partial or background copy and no look-alike of the same kind. When another view\'s description places it nearby (behind, beside or ' +
    'near that view\'s own feature), frame that view so the landmark stays just outside the picture and keep that view\'s own features and terrain.\n' +
    rows.map(row => `- ${row.landmarkId}: only in ${row.owner}` +
      (row.absent.length ? `; not in ${row.absent.join(', ')}` : '') +
      (row.partial.length ? `; in ${row.partial.join(', ')} only the small opening or endpoint its description requires` : '') + '.').join('\n');
}

const NEUTRAL_CONSTRUCTION = 'strands, twigs, weave, braid, planks, bricks, stitches or other construction lines';
/** This sheet's landmarks and props whose material and makeup the source leaves open (entity-material-function/v2 `unspecified`). */
export function locationNeutralSurfaceIds(design: SheetDesigns['locations']) {
  const material = materialFunctionFromContext(design);
  // Only the v2 contract names source-unspecified makeup; v1 (and no contract) leaves every material to the drawing data.
  if (!material || !('unspecified' in material)) return [];
  const owned = new Set([...design.landmarks, ...design.props].map(row => row.id));
  return material.unspecified.filter((id: string) => owned.has(id));
}

/** The neutral-surface block of the first draw (locations-sheet-direction/v1); empty when the source specifies every material. */
export function locationNeutralSurfaceDirection(design: SheetDesigns['locations']) {
  const ids = locationNeutralSurfaceIds(design);
  if (!ids.length) return '';
  return '\nNEUTRAL SURFACES\nThe source leaves the material and makeup of these open. Draw each with its specified shape, size and placement, ' +
    `as a smooth plain form with soft even shading only: no visible ${NEUTRAL_CONSTRUCTION}.\n` + ids.map((id: string) => `- ${id}`).join('\n');
}

/** The first-draw blocks of locations-sheet-direction/v1: landmark ownership and neutral surfaces. */
export function locationsSheetDirection(design: SheetDesigns['locations'], placements: readonly Placement[]) {
  return locationLandmarkOwnershipDirection(design, placements) + locationNeutralSurfaceDirection(design);
}

/** Source-owned landmarks and page-zero attributes are the drawing inventory. The full design remains with the reviewer. */
export function pictureBookLocationPrompt(
  design: SheetDesigns['locations'],
  entityDesign: SheetDesigns['entities'],
  repairRequirements?: readonly string[],
  locationRender?: 'draw' | 'edit' | 'redraw',
  openingProjection = false,
) {
  const { locations, landmarks, props, referenceState } = design;
  const materialFunction = materialFunctionFromContext(design);
  const initialAttributes = referenceState.mutableAttributes.map(({ entityId, attribute, initialValue }) => ({
    entityId, attribute, initialValue,
  }));
  const exclusions = openingProjection ? '' : '\nEXCLUSIONS FOR RECOGNITION ONLY: ' +
    canonicalJson(locationExclusionDescriptions(design, entityDesign).map(({ deferredDescriptions: _later, ...initial }) => initial));
  const style = locationRender ? 'Use the watercolor technique described above for the terrain and fixed landmarks.'
    : 'Use the approved character references for illustration style.';
  const repair = locationRender === 'redraw' ? 'Draw a new sheet from the initial location data. Establish the fixed terrain and landmarks with empty space for anything that enters or changes later.'
    : 'The first reference is the image to edit. Preserve its readable layout, labels, unaffected landmarks and watercolor style.';
  return `${STYLE_01_SHARED}
Draw exactly ${locations.length} distinct establishing views in the initial story state, one for each location ID: ${locations.map(l => l.id).join(', ')}. Label each view only with its exact short location ID. Show the owned landmarks once in their proper view, with their source-defined material, parts, count and placement. Treat mentions of excluded entities in location descriptions as placement cues. ${style} Keep the surroundings free of live actors, excluded entities, their effects and later events.
Make the physical relationships legible. Give nearby or touching features separate outlines, textures or negative space so the viewer can tell where one ends and the next begins. Show what is above, below, inside, attached, open or blocked with visible spatial cues. For a blocked route, show the obstacle between its two sides, what stops against it, and the distinct route beyond it in its specified state. If a path is recessed, show its edges and floor in the terrain. Give adjacent raised or projecting structures their own silhouette and contact points. Use a view that reveals the important relationship, with a simple background and room around it.
${repairRequirements?.length ? `${repair} Correct these requirements using the initial design data below: ${repairRequirements.join(', ')}. Make the corrected relationship easy to read without explanatory text.${locationRender ? '' : ' The other references establish style only.'}\n` : ''}
INITIAL DRAWING DATA: ${canonicalJson({ locations, landmarks, props, initialAttributes, stableAttachments: referenceState.stableAttachments,
    ...(materialFunction ? { materialFunction } : {}) })}${materialRenderPolicy(materialFunction)}${exclusions}`;
}

/** The main view of the historical (no-policy) instruction: the single view reached by/via the landmark, else its placed location. */
function historicalMainView(design: SheetDesigns['locations'], placements: readonly Placement[], landmarkId: string) {
  const bases = placements.filter(row => row.entityId === landmarkId &&
    (row.relation === 'at' || row.relation === 'inside') && design.locations.some(l => l.id === row.targetId));
  const base = bases[0]?.targetId;
  const label = landmarkId.replace(/_/g, ' ');
  const connector = new RegExp(`\\breached (?:by|via) the ${label}\\b`, 'i');
  const views = design.locations.filter(row => base && row.id !== base && connector.test(row.design));
  return views.length === 1 ? views[0].id : base;
}

/** Convert known review targets into drawing obligations from the original scoped design. */
export function pictureBookLocationCorrection(
  design: SheetDesigns['locations'],
  entityDesign: SheetDesigns['entities'],
  requirements: readonly string[],
  placements: readonly { entityId: string; relation: string; targetId: string }[],
  ownership?: typeof LOCATIONS_SHEET_DIRECTION_VERSION,
  redraw = false,
  openingProjection = false,
) {
  const ids = [...new Set(requirements)];
  const owned = ownership === LOCATIONS_SHEET_DIRECTION_VERSION ? locationLandmarkOwnership(design, placements) : null;
  const neutral = new Set(ownership === LOCATIONS_SHEET_DIRECTION_VERSION ? locationNeutralSurfaceIds(design) : []);
  const exclusions = openingProjection ? [] : locationExclusionDescriptions(design, entityDesign);
  const lines = ids.map(id => {
    if (id === 'sheet_scope') {
      if (openingProjection) return 'Limit every view to the fixed geography and opening-state facts in the drawing data. Keep the environment unoccupied.';
      if (redraw) return `Draw only fixed geography in its initial state. Leave space where the child, companion, and entity-owned designs belong later. Exclude ${exclusions.map(e => e.entityId).join(', ') || 'all entity-owned content'} and all later states, events and effects.`;
      return `Clear entity-owned content from both views. Remove these excluded designs wherever they appear: ${exclusions.map(e => e.entityId).join(', ')}. Keep their existing surrounding terrain and empty space. Clear any revealed event, track or effect that is absent from the initial design.`;
    }
    const [kind, name] = id.split(':');
    const location = design.locations.find(row => row.id === name);
    if (kind === 'design' && location) {
      return `In ${location.id}, ${redraw ? 'include the fixed spatial cues' : 'restore the missing fixed spatial cues'} in this location description: ${location.design} When the design calls for a view through an opening, show the prescribed visible feature inside the opening in its initial form. Use the same existing feature seen through the opening.`;
    }
    if (kind === 'design' && neutral.has(name)) {
      // The source leaves its makeup open: the correction removes drawn construction instead of a generic re-check.
      return redraw ? `Draw ${name} as a smooth plain form with soft even shading. Omit visible ${NEUTRAL_CONSTRUCTION} and preserve its specified shape, size and placement.`
        : `Repaint ${name} as a smooth plain form with soft even shading only. Remove every visible ${NEUTRAL_CONSTRUCTION}; keep its shape, size and placement.`;
    }
    const landmark = design.landmarks.find(row => row.id === name);
    // Under the policy the edit uses the same ownership decision as the first draw; it never re-derives an owner of its own.
    const decision = kind === 'landmark_unique' && landmark ? owned?.find(row => row.landmarkId === landmark.id) : undefined;
    if (decision?.owner) {
      // Ownership: the partial view is granted only where the design connects the view to this landmark, never in general terms.
      return `Draw ${decision.landmarkId} only in ${decision.owner}, once and complete.` +
        (decision.absent.length ? ` Remove every other depiction of it from ${decision.absent.join(', ')}, including cropped, partial and background copies and look-alikes of the same kind; reframe each of those views so it stays just outside the picture and paint that view's own terrain there.` : '') +
        (decision.partial.length ? ` In ${decision.partial.join(', ')} keep only the small opening or endpoint of this same feature that its description requires.` : '');
    }
    if (kind === 'landmark_unique' && landmark) {
      const keep = owned ? (decision && 'main' in decision ? decision.main : undefined) : historicalMainView(design, placements, landmark.id);
      return `Show one readable main depiction of ${landmark.id}${keep ? ` in ${keep}` : ''}. Remove other full depictions from the other tiles. Preserve a source-required opening or endpoint as a small partial view of this same connected feature.`;
    }
    return `Correct ${id} against the fixed drawing data. Preserve all other designs.`;
  });
  if (redraw) return 'FOCUSED LOCATIONS REDRAW\n' + lines.join('\n') +
    '\nKeep the source-defined view count, labels and spatial relationships. Use the specified watercolor technique throughout the new sheet.';
  return 'FOCUSED SHEET EDIT\n' + lines.join('\n') +
    '\nKeep the watercolor rendering and every readable spatial relationship already present, including the supply, obstruction, and continuation where specified. Keep the view count and labels. Repaint only what these instructions require.';
}
