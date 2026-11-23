/**
 * Prospective, explicitly selected by the hosted QA spend policy at order creation. An ElevenLabs answer that is a received transient
 * HTTP status (below) without audio or reported usage settles as a FAILED call whose usage stays unknown in its raw receipt. The order
 * meter carries a separate conservative debit for it: the claim's whole reservation (1,000,000 microUSD, at least the largest charge the
 * narration accounting contract admits for one page), never an estimate derived from the text. ONE exact-wire repeat of that page may then
 * use the book's single retry slot. A call whose outcome is unknown (a timeout or a transport error without a response) and any other
 * status keep the historical unknown-cost path and are never repeated.
 */
/** v2: v1 (never released) priced the failure from the text length; v2 keeps usage unknown and debits the whole reservation. */
export const NARRATION_RETRY_POLICY = 'narration-retry/v2' as const;
export const NARRATION_RETRY_SLOT = { id: 'narration_retry', maximumMicroUsd: 1_000_000 } as const;
export const ENGINE_NARRATION_TRANSIENT = 'engine_narration_transient_http' as const;
export const NARRATION_TRANSIENT_RECEIPT = 'narration-transient-receipt/v1' as const;
export const NARRATION_TRANSIENT_STATUSES: readonly number[] = [408, 425, 429, 500, 502, 503, 504];
export const isNarrationPageStep = (step: string) => /^narration_[0-8]$/.test(step);

const RECEIPT_KEYS = ['audioSha256', 'bytes', 'characterCost', 'contentType', 'estimatedMicroUsd', 'requestId', 'status'];
const RAW_KEYS = ['failed', 'receipt', 'transientHttp', 'version', 'wireSha256'];
const exactKeys = (value: object, keys: readonly string[]) => JSON.stringify(Object.keys(value).sort()) === JSON.stringify(keys);

/**
 * Retry eligibility re-derived from the versioned raw receipt and the exact wire, never from a stored flag alone. Used at the original
 * failure, at every worker replay and at final readmission: a received transient status, no audio, no reported usage, the failure bound
 * to this wire, and the provider result shape of an unknown-usage failure.
 */
export function narrationTransientEvidence(result: { output?: unknown; usable?: boolean; estimatedMicroUsd: number | null; raw: unknown;
  narrationTransient?: true } | undefined, wireSha256: string | undefined) {
  if (!result || result.narrationTransient !== true || result.usable !== false || result.output !== null || result.estimatedMicroUsd !== null ||
      typeof wireSha256 !== 'string') return false;
  const raw = result.raw as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || !exactKeys(raw, RAW_KEYS) || raw.version !== NARRATION_TRANSIENT_RECEIPT || raw.failed !== true ||
      raw.transientHttp !== true || raw.wireSha256 !== wireSha256) return false;
  const receipt = raw.receipt as Record<string, unknown> | null;
  return !!receipt && typeof receipt === 'object' && exactKeys(receipt, RECEIPT_KEYS) && typeof receipt.status === 'number' &&
    NARRATION_TRANSIENT_STATUSES.includes(receipt.status) && receipt.characterCost === null && receipt.audioSha256 === null &&
    receipt.bytes === null && receipt.estimatedMicroUsd === null &&
    (receipt.requestId === null || typeof receipt.requestId === 'string') && (receipt.contentType === null || typeof receipt.contentType === 'string');
}
