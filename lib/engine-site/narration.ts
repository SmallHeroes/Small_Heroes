import 'server-only';
import { nativePlanningAuthority } from './landmark-review-continuation-record';
import { mkdtemp, writeFile, unlink, rmdir } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { canonicalHash } from '@/lib/canonical-json';
import { BOOK_NARRATION, BookNarrationError, createNarrationTransport, narrationCostMicroUsd, narrationReserveMicroUsd,
  narrationSuccessReceipt, narrationWireSchema, probeNarrationAudio, type NarrationWire } from '@/scripts/personal-book-narration';
import { authorityDigest, engineOrderAuthoritySchema, engineSiteFail, EngineSiteError, type EngineOrderAuthority } from './contract';
import { assetBytesSha256 } from './private-assets';
import type { EngineRuntime, PreparedEngineCall } from './durable-worker';
import { ENGINE_NARRATION_TRANSIENT, NARRATION_RETRY_POLICY, NARRATION_RETRY_SLOT, NARRATION_TRANSIENT_RECEIPT, narrationTransientEvidence } from './narration-retry-policy';

export type EngineNarrationPorts = { key: () => string; fetch: typeof fetch; probe?: (bytes: Buffer) => Promise<number> };
/** Private, ephemeral file only. Both probe and full decode must succeed; no accepted silent placeholder. */
export async function decodeEngineAudio(bytes: Buffer) {
  const dir = await mkdtemp(join(tmpdir(), 'engine-audio-')), file = join(dir, 'clip.mp3');
  try { await writeFile(file, bytes, { flag: 'wx', mode: 0o600 }); return probeNarrationAudio(file); }
  finally { await unlink(file).catch(() => {}); await rmdir(dir).catch(() => {}); }
}
/** Tool/host outages are free retries. Only a positive invalid-media diagnosis authorizes a deterministic hold. */
export async function validateEngineNarrationAudio(bytes:Buffer,probe:((bytes:Buffer)=>Promise<number>)=decodeEngineAudio) {
  try {
    const duration=await probe(bytes);
    if(!Number.isFinite(duration)||duration<=0||duration>180)engineSiteFail('engine_narration_media_invalid');
    return duration;
  }catch(error){
    const e=(error&&typeof error==='object'?error:{}) as {code?:unknown;status?:unknown;stderr?:unknown};
    if(e.code==='engine_narration_media_invalid'||error instanceof BookNarrationError&&error.code==='narration_media_invalid'||
      typeof e.status==='number'&&e.status!==0&&/invalid data|invalid frame|failed to read frame|could not find codec parameters|error while decoding/i.test(String(e.stderr??'')))
      engineSiteFail('engine_narration_media_invalid');
    engineSiteFail('engine_narration_decode_unavailable');
  }
}
/** A settled (or replayed) known transient narration failure, the only error the retry slot may follow. */
export function engineNarrationTransientFailure(error: unknown) {
  const cause = error instanceof EngineSiteError ? (error as Error & { cause?: unknown }).cause : undefined;
  return error instanceof EngineSiteError && ['engine_worker_provider_result_unusable', 'engine_worker_saved_result_unusable'].includes(error.code) &&
    cause instanceof EngineSiteError && cause.code === ENGINE_NARRATION_TRANSIENT;
}
/**
 * One page's narration. Under narration-retry/v2, a known transient HTTP failure of the page is followed by the book's single
 * exact-wire repeat (replays settle both from their receipts). Every other error, and a failed repeat, propagates unchanged.
 */
export async function callEngineNarration(runtime: EngineRuntime, authority: EngineOrderAuthority, wire: NarrationWire, ports: EngineNarrationPorts) {
  // A narration step a same-order generation's parent bought stays on that parent's authority (nativePlanningAuthority); otherwise unchanged.
  const own = authorityDigest(authority) === authorityDigest(runtime.checkpoint.authority);
  const planning = (step: string) => own ? nativePlanningAuthority(runtime.checkpoint, step) : authority;
  try { return await runtime.call(prepareEngineNarration(planning(`narration_${wire.page}`), wire, ports)); }
  catch (error) {
    if (authority.narrationRetryPolicy !== NARRATION_RETRY_POLICY || runtime.signal.aborted || !engineNarrationTransientFailure(error)) throw error;
    return runtime.call(prepareEngineNarration(planning(NARRATION_RETRY_SLOT.id), wire, ports, { retry: true }));
  }
}
export function prepareEngineNarration(a: EngineOrderAuthority, input: NarrationWire, ports: EngineNarrationPorts,
  options?: { retry?: true }): PreparedEngineCall {
  const authority = engineOrderAuthoritySchema.parse(a), narration = narrationWireSchema.parse(input);
  if (options?.retry && authority.narrationRetryPolicy !== NARRATION_RETRY_POLICY) engineSiteFail('engine_narration_retry_scope');
  // The retry repeats the identical wire under the book's single retry slot; the meter binds it to the one failed page.
  const step = options?.retry ? NARRATION_RETRY_SLOT.id : `narration_${narration.page}`;
  const wire = { version: 'engine-site-narration/v1', authoritySha256: authorityDigest(authority), narration };
  const slot = authority.budget.steps.find(s => s.id === step), reserve = narrationReserveMicroUsd(narration);
  if (!authority.entitlements.narration || !slot || reserve > slot.maximumMicroUsd) engineSiteFail('engine_narration_reservation');
  return { wire, call: { step, wireSha256: canonicalHash(wire), maximumMicroUsd: slot.maximumMicroUsd }, requiredMs: 185_000,
    admitSaved(answer) {
      // Admitted only as the live transport and execute() below emit a success (Codex F8): this wire, the exact MP3 bytes, the transport's
      // full success receipt with REPORTED usage (never a null coerced to 0), usage within the page's reservation, and the settled estimate.
      const raw = answer.raw as any, output = answer.output as any;
      const audio = typeof output?.b64 === 'string' ? Buffer.from(output.b64, 'base64') : null;
      if (!raw || typeof raw !== 'object' || JSON.stringify(Object.keys(raw).sort()) !== '["receipt","wireSha256"]' ||
          raw.wireSha256 !== canonicalHash(wire) || !audio || audio.toString('base64') !== output.b64 ||
          assetBytesSha256(audio) !== output.audioSha256 || !narrationSuccessReceipt(narration, raw.receipt, audio) ||
          raw.receipt.characterCost > narration.body.text.length * BOOK_NARRATION.reserveFactor ||
          raw.receipt.estimatedMicroUsd !== answer.estimatedMicroUsd) engineSiteFail('engine_saved_narration_invalid');
    },
    revalidate() { if (canonicalHash({ ...wire, narration: narrationWireSchema.parse(input) }) !== canonicalHash(wire)) engineSiteFail('engine_narration_wire_changed'); },
    async execute(pending, signal, assertDispatch) {
      if (pending) engineSiteFail('engine_narration_pending_invalid');
      await assertDispatch();
      let receipt: any = null;
      try {
        const result = await createNarrationTransport(ports)(narration, signal); receipt = result.receipt;
        if (receipt.characterCost === null || receipt.characterCost > narration.body.text.length * BOOK_NARRATION.reserveFactor)
          engineSiteFail('engine_narration_usage_over_reservation');
        if (assetBytesSha256(result.audio) !== receipt.audioSha256)
          engineSiteFail('engine_narration_media_invalid');
        // Return billed bytes to the durable runtime BEFORE local decoding. Its private result receipt settles the one TTS claim.
        return { kind: 'completed', result: { output: { b64: result.audio.toString('base64'), audioSha256: receipt.audioSha256 },
          raw: { receipt, wireSha256: canonicalHash(wire) }, estimatedMicroUsd: narrationCostMicroUsd(narration, receipt.characterCost) } };
      } catch (error) {
        if (error instanceof BookNarrationError) receipt = error.receipt;
        // A received transient HTTP status whose read error body is positively not audio, without usage: under the opt-in the raw values
        // are kept (usage unknown) in a versioned receipt bound to this wire. Eligibility is re-derived from it (narrationTransientEvidence);
        // the meter carries the conservative debit. Returned media, an unread or oversized body and every other case keep the unknown hold.
        const transient = { output: null, usable: false as const, estimatedMicroUsd: null, narrationTransient: true as const,
          raw: { version: NARRATION_TRANSIENT_RECEIPT, receipt, failed: true, transientHttp: true, wireSha256: canonicalHash(wire) } };
        if (authority.narrationRetryPolicy === NARRATION_RETRY_POLICY && error instanceof BookNarrationError &&
            error.code === 'narration_http' && narrationTransientEvidence(transient, canonicalHash(wire)))
          return { kind: 'completed', result: transient };
        return { kind: 'completed', result: { output: null, usable: false, raw: { receipt, failed: true },
          estimatedMicroUsd: typeof receipt?.estimatedMicroUsd === 'number' ? receipt.estimatedMicroUsd : null } };
      }
    } };
}
