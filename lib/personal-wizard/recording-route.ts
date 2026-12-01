/**
 * Where a recording may go (Codex VOICE-F1). The route of a recording is fixed when it STARTS, under the notice the
 * parent saw at that moment: "stays on the device" (local) or the external-processing notice (live). A live-intake
 * status that arrives later, during the recording or after it, never turns a local recording into an upload. It can
 * only make an explicit send offer, shown together with the external-processing notice.
 */
import type { RecorderPhase } from './recorder';

/** null = no recording in progress or kept; true/false = the started recording's route. */
export type StartedLive = boolean | null;

/**
 * The next started-route value for a recorder phase change. Every recording (also "new recording" straight from a
 * finished clip) begins in `requesting` (RecordingController.start), which captures the route afresh; idle and error
 * clear it; later phases keep it.
 */
export function nextStartedLive(previous: StartedLive, phase: RecorderPhase, liveIntakeNow: boolean): StartedLive {
  if (phase === 'idle' || phase === 'error') return null;
  if (phase === 'requesting') return liveIntakeNow;
  if (phase === 'recording') return previous ?? liveIntakeNow;
  return previous;
}

/**
 * - `recorderLive`: the recorder may offer the live finish ("done, organise the details") and the automatic send.
 * - `offerLocalSend`: a local recording may be sent only by an explicit choice beside the notice.
 */
export function recordingRoute(liveIntakeNow: boolean, startedLive: StartedLive) {
  return { recorderLive: liveIntakeNow && startedLive !== false, offerLocalSend: liveIntakeNow && startedLive === false };
}
