/**
 * Prospective, explicitly selected by the hosted QA spend policy at order creation. An ElevenLabs answer that is a definitive
 * transient HTTP error (a received status below, no audio, so nothing was narrated) settles as a known, conservatively priced
 * failure of that page, and ONE exact-wire repeat of that page's narration may use the book's single retry slot. A call whose
 * outcome is unknown (a timeout or a transport error without a response) keeps its full reserve and is never repeated.
 */
export const NARRATION_RETRY_POLICY = 'narration-retry/v1' as const;
export const NARRATION_RETRY_SLOT = { id: 'narration_retry', maximumMicroUsd: 1_000_000 } as const;
export const ENGINE_NARRATION_TRANSIENT = 'engine_narration_transient_http' as const;
export const NARRATION_TRANSIENT_STATUSES: readonly number[] = [408, 425, 429, 500, 502, 503, 504];
export const isNarrationPageStep = (step: string) => /^narration_[0-8]$/.test(step);
