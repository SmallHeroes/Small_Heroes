import { createRequire } from 'node:module';
import React, { createElement, type ComponentProps } from 'react';
// The Wizard components compile with the classic JSX runtime under vitest.
(globalThis as { React?: typeof React }).React = React;
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syntheticEngineActivationEnv, syntheticEngineQaEnv, syntheticQaOrigin } from './synthetic-order';

/**
 * Codex VOICE-F1: a recording started under "stays on the device" must never become an upload without the external
 * processing notice and an explicit send choice, whether the live status arrives during the recording or after it.
 * A recording started with live processing already disclosed keeps the straightforward finish. The rule is checked on
 * the route state machine, the real StepTell / RecorderPanel markup, and the real QA audio route with a fake provider.
 */
const session = vi.hoisted(() => ({ current: { user: { id: 'synthetic_parent', email: 'parent@example.invalid' } } as null | { user: { id: string; email: string } } }));
const calls = vi.hoisted(() => ({ transcribe: 0, extract: 0 }));
vi.mock('@/lib/auth-session', () => ({ resolveUserFromRequest: vi.fn(async () => session.current) }));
vi.mock('@/lib/personal-wizard/intake-openai', () => ({
  createOpenAiIntakeProvider: () => ({
    async transcribe() { calls.transcribe += 1; return { text: 'היא אוהבת לצייר.' }; },
    async extract() {
      calls.extract += 1;
      return { status: 'completed', outputText: JSON.stringify({ understood: true, mentionedName: null, mentionedAge: null, mentionedAddress: null,
        residence: null, loves: ['ציור'], hard: [], bonus: [], storyPlace: null, explicitTopicId: null, hardTopicId: null }) };
    },
  }),
}));
vi.mock('@/lib/personal-wizard/audio-probe', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/personal-wizard/audio-probe')>()),
  measureAudioDuration: vi.fn(async () => ({ ok: true, durationMs: 9_000, decodedMs: 9_000, timelineMs: 9_010 })),
}));

const { StepTell } = await import('@/app/dev/personal-wizard/StepTell');
const { createDraft } = await import('@/lib/personal-wizard/draft');
const { RECORDER } = await import('@/lib/personal-wizard/copy');
const { nextStartedLive, recordingRoute } = await import('@/lib/personal-wizard/recording-route');
const { POST: audioPost } = await import('@/app/api/engine-site/v1/qa/intake/audio/route');
const { renderToStaticMarkup } = createRequire(import.meta.url)('react-dom/server') as { renderToStaticMarkup: (element: React.ReactElement) => string };
type Phase = import('@/lib/personal-wizard/recorder').RecorderPhase;

const ENV: Record<string, string> = {
  ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake', ENGINE_SITE_QA_VOICE_INTAKE: 'true',
  ENGINE_SITE_QA_INTAKE_TRANSCRIBE_MODEL: 'gpt-transcribe', ENGINE_SITE_QA_INTAKE_EXTRACT_MODEL: 'gpt-6-sol',
  ENGINE_SITE_QA_INTAKE_BUDGET_USD: '1', ENGINE_SITE_QA_INTAKE_MAX_JOBS: '10', OPENAI_API_KEY: 'test-value-not-a-key',
};
const saved: Record<string, string | undefined> = {};
beforeEach(() => { for (const k of Object.keys(ENV)) { saved[k] = process.env[k]; process.env[k] = ENV[k]; } calls.transcribe = 0; calls.extract = 0; });
afterEach(() => { for (const k of Object.keys(ENV)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(3000, 5)]);
const clip = { blob: new Blob([WEBM]), mimeType: 'audio/webm;codecs=opus', durationMs: 9000, reason: 'user_done', sendable: true } as never;
const noop = () => {};
/** The real StepTell (and its RecorderPanel) for a phase, the Wizard's live flag, and the started recording's route. */
function tell(phase: Phase, liveIntake: boolean, startedLive: boolean | null, opts: { view?: 'card'; clip?: unknown } = {}) {
  const route = recordingRoute(liveIntake, startedLive);
  const props: ComponentProps<typeof StepTell> = {
    customerMode: true, view: opts.view ?? (phase === 'idle' ? 'start' : 'recording'), mode: opts.view === 'card' ? 'chips' : 'voice', onMode: noop,
    draft: createDraft('d_000000000001'), update: noop, titleRef: { current: null },
    recorder: { snapshot: { phase, elapsedMs: phase === 'idle' ? 0 : 9000, warned: false, bytes: 0, error: null,
      clip: phase === 'recorded' ? (opts.clip ?? clip) : null, sendRequested: false, abandonedPermission: false }, stream: null, controller: () => null } as never,
    playback: { playingId: null, play: noop, stop: noop },
    liveIntake, recorderLive: route.recorderLive, offerLocalSend: route.offerLocalSend, signInRequired: false, intakeNotice: null,
    lateIgnored: false, onStartFixture: noop, onCancelIntake: noop, onSendClip: noop, clipSent: false,
    issues: [], showErrors: false, manualOpen: false, onToggleManual: noop, topics: [],
  };
  return renderToStaticMarkup(createElement(StepTell, props));
}
/** Drives the route state machine through recorder phases, with the live flag at each step (as the Wizard's effect does). */
function drive(steps: Array<[Phase, boolean]>) {
  let started: boolean | null = null;
  for (const [phase, live] of steps) started = nextStartedLive(started, phase, live);
  return started;
}
const LIVE_SEND = 'עיבוד ההקלטה והמשך';

describe('a recording keeps the route it started under (Codex VOICE-F1)', () => {
  it('late status DURING a local recording: no live finish, no auto send, no upload button; local finish stays', () => {
    const started = drive([['idle', false], ['requesting', false], ['recording', false], ['recording', true]]);
    expect(started).toBe(false);
    expect(recordingRoute(true, started)).toEqual({ recorderLive: false, offerLocalSend: true });
    const html = tell('recording', true, started);
    expect(html).toContain(RECORDER.finishLocal);
    expect(html).not.toContain(RECORDER.finishLive);
  });
  it('late status AFTER a local recording finished: only an explicit send offer, with the external notice beside it', () => {
    const started = drive([['requesting', false], ['recording', false], ['stopping', false], ['recorded', false], ['recorded', true]]);
    const html = tell('recorded', true, started);
    expect(html).toContain(RECORDER.sendLocalClip);
    expect(html).toContain(RECORDER.privacyLive);
    expect(html.indexOf(RECORDER.privacyLive)).toBeLessThan(html.indexOf(RECORDER.sendLocalClip));
    expect(html).not.toContain(LIVE_SEND);
  });
  it('still local (no live status): no send action of any kind', () => {
    const html = tell('recorded', false, false);
    expect(html).not.toContain(RECORDER.sendLocalClip);
    expect(html).not.toContain(LIVE_SEND);
  });
  it('a recording begun with live processing disclosed keeps the straightforward finish', () => {
    expect(tell('idle', true, null)).toContain(RECORDER.privacyLive);
    const started = drive([['idle', true], ['requesting', true], ['recording', true]]);
    expect(recordingRoute(true, started)).toEqual({ recorderLive: true, offerLocalSend: false });
    expect(tell('recording', true, started)).toContain(RECORDER.finishLive);
  });
  it('a new recording captures its route afresh (also straight from a finished clip); idle and error clear it', () => {
    expect(drive([['requesting', false], ['recording', false], ['recorded', true], ['requesting', true], ['recording', true]])).toBe(true);
    expect(drive([['requesting', true], ['recording', true], ['recorded', false], ['requesting', false]])).toBe(false);
    expect(drive([['requesting', false], ['error', true]])).toBeNull();
    expect(drive([['requesting', false], ['idle', true]])).toBeNull();
  });
  // Codex VOICE-F2: a replacement recording started from a card that still holds an unsendable local clip.
  const unsendable = { ...(clip as object), sendable: false };
  it('VOICE-F2: the card with an unsendable local clip shows the notice before its "record again" control once live is available', () => {
    const live = tell('recorded', true, false, { view: 'card', clip: unsendable });
    expect(live).toContain('data-notice="next-recording"');
    expect(live).toContain(RECORDER.privacyLive);
    expect(live).not.toContain(RECORDER.sendLocalClip);
    // Still local: no external notice is needed before a local re-recording.
    expect(tell('recorded', false, false, { view: 'card', clip: unsendable })).not.toContain(RECORDER.privacyLive);
  });
  it('VOICE-F2: the replacement recording, captured live, shows the notice beside its live finish however it was started', () => {
    const started = drive([['requesting', false], ['recording', false], ['recorded', false], ['recorded', true], ['requesting', true], ['recording', true]]);
    expect(started).toBe(true);
    const html = tell('recording', true, started);
    expect(html).toContain(RECORDER.finishLive);
    expect(html).toContain('data-notice="live-recording"');
    // A local recording shows no external notice while recording.
    expect(tell('recording', false, false)).not.toContain('data-notice="live-recording"');
  });
  it('the upload boundary: nothing reaches the QA audio route without the explicit choice; the explicit send is processed', async () => {
    // Without the explicit choice, a local recording never produces a send (no live finish, no auto send, no button).
    const route = recordingRoute(true, drive([['requesting', false], ['recording', false], ['recording', true]]));
    expect(route.recorderLive).toBe(false);
    expect(calls).toEqual({ transcribe: 0, extract: 0 });
    // The explicit "send this recording" (offered with the notice) goes through the real QA route to the fake provider.
    const response = await audioPost(new NextRequest(`${syntheticQaOrigin}/api/engine-site/v1/qa/intake/audio`, { method: 'POST',
      body: new Uint8Array(WEBM), headers: { origin: syntheticQaOrigin, 'content-type': 'audio/webm;codecs=opus',
        'x-pw-job-id': 'j_000000000901', 'x-pw-draft-id': 'd_000000000001', 'x-forwarded-for': '10.9.9.9' } }));
    expect(response.status).toBe(200);
    expect(calls).toEqual({ transcribe: 1, extract: 1 });
  });
});
