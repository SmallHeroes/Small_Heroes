/**
 * Browser client for live intake (P2). Every server answer is validated against the shared
 * contract, and an answer for a different job id is rejected. A 2xx without a valid body is an
 * error, never a partial success.
 */
import { intakeResultSchema, type IntakeResult } from './contract';
import type { AvailabilityFetch } from './availability-client';

export type LiveIntakeError =
  | 'not_signed_in'
  | 'not_operator'
  | 'disabled'
  | 'rejected_audio'
  | 'busy'
  | 'budget'
  | 'rate_limited'
  | 'failed'
  | 'network'
  | 'malformed_response'
  | 'aborted';

export type LiveIntakeResponse = { ok: true; result: IntakeResult } | { ok: false; error: LiveIntakeError };

type FetchLike = AvailabilityFetch;

/** Where live intake is served: the dev preview, or the real order Wizard on the protected QA Preview. */
export const DEV_INTAKE_BASE = '/api/dev/personal-wizard/intake';
export const ENGINE_QA_INTAKE_BASE = '/api/engine-site/v1/qa/intake';
export type IntakeBase = typeof DEV_INTAKE_BASE | typeof ENGINE_QA_INTAKE_BASE;

const REJECTED_AUDIO = new Set([
  'unsupported_format',
  'format_mismatch',
  'too_large',
  'too_short',
  'too_long',
  'duration_unreadable',
  'unexpected_streams',
  'timeline_invalid',
  'timeline_mismatch',
]);

export function mapIntakeError(status: number, code: string | undefined): LiveIntakeError {
  if (status === 401) return 'not_signed_in';
  if (status === 403 && (code === 'not_operator' || code === 'not_qa_parent')) return 'not_operator';
  if (status === 404 || code === 'live_unavailable') return 'disabled';
  if (status === 402) return 'budget';
  if (status === 409) return 'busy';
  if (status === 429) return code === 'job_limit' ? 'budget' : 'rate_limited';
  if (code && REJECTED_AUDIO.has(code)) return 'rejected_audio';
  return 'failed';
}

async function parse(response: Response, jobId: string): Promise<LiveIntakeResponse> {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code = body && typeof body === 'object' && 'error' in body ? String((body as { error: unknown }).error) : undefined;
    return { ok: false, error: mapIntakeError(response.status, code) };
  }
  const parsed = intakeResultSchema.safeParse(body);
  if (!parsed.success || parsed.data.jobId !== jobId || parsed.data.source !== 'transcript') {
    return { ok: false, error: 'malformed_response' };
  }
  return { ok: true, result: parsed.data };
}

async function send(run: () => Promise<Response>, jobId: string, signal: AbortSignal): Promise<LiveIntakeResponse> {
  try {
    return await parse(await run(), jobId);
  } catch {
    return { ok: false, error: signal.aborted ? 'aborted' : 'network' };
  }
}

export async function fetchLiveIntakeAvailability(fetchImpl: FetchLike = fetch, base: IntakeBase = DEV_INTAKE_BASE): Promise<{ live: boolean; signInRequired: boolean; audioOnly?: boolean } | undefined> {
  const unavailable = { live: false, signInRequired: false };
  try {
    const response = await fetchImpl(`${base}/status`,{ cache: 'no-store' });
    if ([401, 403, 404].includes(response.status)) return unavailable;
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    if (!body || typeof body !== 'object') return undefined;
    const status = body as { live?: unknown; reason?: unknown; audioOnly?: unknown };
    if (typeof status.live !== 'boolean') return undefined;
    return { live: status.live === true, signInRequired: status.live === false && status.reason === 'not_signed_in',
      ...(status.audioOnly === true ? { audioOnly: true } : {}) };
  } catch {
    return undefined;
  }
}

/** Compatibility for consumers which need only the non-authoritative live flag. */
export async function fetchLiveIntakeStatus(fetchImpl: FetchLike = fetch): Promise<boolean> {
  return (await fetchLiveIntakeAvailability(fetchImpl))?.live === true;
}

export function submitAudioIntake(input: {
  jobId: string;
  draftId: string;
  audio: Blob;
  mimeType: string;
  signal: AbortSignal;
  fetchImpl?: FetchLike;
  base?: IntakeBase;
}): Promise<LiveIntakeResponse> {
  const fetchImpl = input.fetchImpl ?? fetch;
  return send(
    () =>
      fetchImpl(`${input.base ?? DEV_INTAKE_BASE}/audio`, {
        method: 'POST',
        body: input.audio,
        headers: { 'Content-Type': input.mimeType, 'x-pw-job-id': input.jobId, 'x-pw-draft-id': input.draftId },
        signal: input.signal,
        cache: 'no-store',
      }),
    input.jobId,
    input.signal,
  );
}

export function submitTextIntake(input: {
  jobId: string;
  draftId: string;
  text: string;
  signal: AbortSignal;
  fetchImpl?: FetchLike;
  base?: IntakeBase;
}): Promise<LiveIntakeResponse> {
  const fetchImpl = input.fetchImpl ?? fetch;
  return send(
    () =>
      fetchImpl(`${input.base ?? DEV_INTAKE_BASE}/text`, {
        method: 'POST',
        body: JSON.stringify({ jobId: input.jobId, draftId: input.draftId, text: input.text }),
        headers: { 'Content-Type': 'application/json' },
        signal: input.signal,
        cache: 'no-store',
      }),
    input.jobId,
    input.signal,
  );
}
