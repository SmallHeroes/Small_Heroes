/**
 * Display-only line breaking for reader prose: a short last word (a closing "האלון." or "ושתק.") is bound to the
 * word before it with a no-break space, so a line never ends with that word alone on the next line.
 * - Applied per stored line (a newline the author wrote stays a deliberate break; a one-word line such as "גול!"
 *   stays its own beat).
 * - Only lines of three words or more, and only a last word of at most eight characters, so a long last word can
 *   still wrap and a narrow column never overflows.
 * The narration text, the stored text and the PDF are untouched: this runs only where the reader renders.
 */
const MAX_BOUND_WORD = 8;

export function keepLastWordTogether(text: string): string {
  return text.split('\n').map((line) => {
    const words = line.trim().split(/\s+/).filter(Boolean);
    if (words.length < 3 || words[words.length - 1].length > MAX_BOUND_WORD) return line;
    const at = line.search(/\s+\S+\s*$/);
    if (at <= 0) return line;
    return line.slice(0, at) + line.slice(at).replace(/^\s+/, ' ');
  }).join('\n');
}
