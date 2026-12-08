/**
 * book-record-continue/v1 (owner rule 2026-12-08, Guy): on the hosted QA queue a quality blocker does not stop the book. Each
 * blocker is recorded as a deferred finding with its evidence, the book continues with the best available artifact, and the
 * findings are fixed after the complete book exists. Opt-in per order through the QA spend policy (engineProfile), prospective:
 * an order created without it keeps every historical hold exactly.
 */
export const BOOK_RECORD_CONTINUE_V1 = 'book-record-continue/v1' as const;
export type BookContinuePolicy = typeof BOOK_RECORD_CONTINUE_V1;
