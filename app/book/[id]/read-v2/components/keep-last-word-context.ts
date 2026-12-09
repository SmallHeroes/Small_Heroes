'use client';

import { createContext, useContext } from 'react';
import { keepLastWordTogether } from '@/lib/book-layout';

/**
 * Only the full-page-art presentation (engine books) binds a short last word to the one before it. Every other presentation,
 * the legacy reader and the dev viewer render the sentence exactly as before (Codex HOLD 6F43607C P2).
 */
export const KeepLastWordContext = createContext(false);

export function useReaderSentence() {
  const keep = useContext(KeepLastWordContext);
  return (sentence: string) => (keep ? keepLastWordTogether(sentence) : sentence);
}
