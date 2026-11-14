const NARRATION_PLAYBACK_RATE = 1.12;
export const READER_NARRATION_DELAYS = { playMs: 500, advanceMs: 800 } as const;

export function applyNarrationPlayback(audio: Pick<HTMLMediaElement, 'defaultPlaybackRate' | 'playbackRate' | 'preservesPitch'>) {
  audio.defaultPlaybackRate = NARRATION_PLAYBACK_RATE;
  audio.playbackRate = NARRATION_PLAYBACK_RATE;
  audio.preservesPitch = true;
}
