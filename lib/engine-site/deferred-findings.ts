import 'server-only';

/**
 * book-record-continue/v1: a quality blocker the book continued past. The evidence itself stays in the order's saved artifacts
 * (story evidence `continued`, saved readings, the prepared storyboard review, page delivery records); this line names it in the
 * runtime log so the deferred findings of a QA book can be listed after the book exists. Codes and step names only: never text,
 * child data or provider output.
 */
export function logDeferredFindings(orderId: string, stage: string, codes: readonly string[]) {
  const safe = codes.map(code => code.replace(/[^A-Za-z0-9_:./-]/g, '_').slice(0, 160)).slice(0, 40);
  console.warn(JSON.stringify({ event: 'engine_deferred_finding', policy: 'book-record-continue/v1', orderId, stage, codes: safe }));
}
