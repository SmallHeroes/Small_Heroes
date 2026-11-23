/**
 * Prospective, explicitly selected by the hosted QA spend policy at order creation. An ElevenLabs answer that is a received transient
 * HTTP status (below) with a read error body that is positively not audio, and without reported usage, settles as a FAILED call whose
 * usage stays unknown in its raw receipt. The order
 * meter carries a separate conservative debit for it: the claim's whole reservation (1,000,000 microUSD, at least the largest charge the
 * narration accounting contract admits for one page), never an estimate derived from the text. ONE exact-wire repeat of that page may then
 * use the book's single retry slot. A call whose outcome is unknown (a timeout or a transport error without a response) and any other
 * status keep the historical unknown-cost path and are never repeated.
 */
/** v2: v1 (never released) priced the failure from the text length; v2 keeps usage unknown and debits the whole reservation. */
export const NARRATION_RETRY_POLICY = 'narration-retry/v2' as const;
export const NARRATION_RETRY_SLOT = { id: 'narration_retry', maximumMicroUsd: 1_000_000 } as const;
export const ENGINE_NARRATION_TRANSIENT = 'engine_narration_transient_http' as const;
/** v2: the transport reads the bounded error body, so the receipt carries positive evidence that no media was returned (Codex F7). */
export const NARRATION_TRANSIENT_RECEIPT = 'narration-transient-receipt/v2' as const;
export const NARRATION_TRANSIENT_STATUSES: readonly number[] = [408, 425, 429, 500, 502, 503, 504];
export const isNarrationPageStep = (step: string) => /^narration_[0-8]$/.test(step);
/** An HTTP error body is read up to this many bytes. A longer, unreadable or interrupted body is ambiguous and is never retried. */
export const NARRATION_ERROR_BODY_LIMIT = 16_384;
const ERROR_DOCUMENT_TYPE = /^(application\/(problem\+)?json|text\/plain|text\/html)\s*(;|$)/i;
const AUDIO_TYPE = /^audio\//i;

/**
 * Positive evidence, from the received bytes, that an HTTP error body is a text error document rather than media: an empty body without
 * an audio type, or an error-document type whose bytes are strict UTF-8 text without NUL or other control characters (MP3 frames, ID3
 * tags and other binary media fail). The transport records the hash of any other body as returned media.
 */
export function narrationErrorDocument(contentType: string | null, body: Uint8Array) {
  if (AUDIO_TYPE.test(contentType ?? '')) return false;
  if (body.length === 0) return true;
  if (!ERROR_DOCUMENT_TYPE.test(contentType ?? '')) return false;
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(body); } catch { return false; }
  return !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text);
}

const RECEIPT_KEYS = ['audioSha256', 'bytes', 'characterCost', 'contentType', 'estimatedMicroUsd', 'requestId', 'status'];
const RAW_KEYS = ['failed', 'receipt', 'transientHttp', 'version', 'wireSha256'];
const exactKeys = (value: object, keys: readonly string[]) => JSON.stringify(Object.keys(value).sort()) === JSON.stringify(keys);

/**
 * Retry eligibility re-derived from the versioned raw receipt and the exact wire, never from a stored flag alone. Used at the original
 * failure, at every worker replay and at final readmission: a received transient status, no reported usage, the failure bound to this
 * wire, the provider result shape of an unknown-usage failure, and positive evidence that no audio came back: the error body was read
 * within the bound (`bytes` is its length), it is not media (`audioSha256` null, which the transport sets only for a verified text
 * error document or an empty body), and its type is an error document (or no audio type for an empty body).
 */
export function narrationTransientEvidence(result: { output?: unknown; usable?: boolean; estimatedMicroUsd: number | null; raw: unknown;
  narrationTransient?: true } | undefined, wireSha256: string | undefined) {
  if (!result || result.narrationTransient !== true || result.usable !== false || result.output !== null || result.estimatedMicroUsd !== null ||
      typeof wireSha256 !== 'string') return false;
  const raw = result.raw as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || !exactKeys(raw, RAW_KEYS) || raw.version !== NARRATION_TRANSIENT_RECEIPT || raw.failed !== true ||
      raw.transientHttp !== true || raw.wireSha256 !== wireSha256) return false;
  const receipt = raw.receipt as Record<string, unknown> | null;
  if (!receipt || typeof receipt !== 'object' || !exactKeys(receipt, RECEIPT_KEYS) || typeof receipt.status !== 'number' ||
      !NARRATION_TRANSIENT_STATUSES.includes(receipt.status) || receipt.characterCost !== null || receipt.estimatedMicroUsd !== null ||
      receipt.audioSha256 !== null || (receipt.requestId !== null && typeof receipt.requestId !== 'string')) return false;
  const contentType = receipt.contentType, bytes = receipt.bytes;
  if (contentType !== null && typeof contentType !== 'string') return false;
  if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes < 0 || bytes > NARRATION_ERROR_BODY_LIMIT) return false;
  return bytes === 0 ? !AUDIO_TYPE.test(contentType ?? '') : ERROR_DOCUMENT_TYPE.test(contentType ?? '');
}
