import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syntheticEngineActivationEnv, syntheticEngineQaEnv, syntheticQaOrigin } from './synthetic-order';

/**
 * Voice intake in the real order Wizard, on the protected QA Preview only: the real QA routes and gate, with the
 * session lookup, provider factory and duration probe replaced (no database, network, key or spend).
 */
const session = vi.hoisted(() => ({ current: null as null | { user: { id: string; email: string } } }));
const providerCalls = vi.hoisted(() => ({ transcribe: 0, extract: 0 }));
vi.mock('@/lib/auth-session', () => ({ resolveUserFromRequest: vi.fn(async () => session.current) }));
vi.mock('@/lib/personal-wizard/intake-openai', () => ({
  createOpenAiIntakeProvider: () => ({
    async transcribe() { providerCalls.transcribe += 1; return { text: 'הוא אוהב לבנות מגדלים מקוביות.' }; },
    async extract() {
      providerCalls.extract += 1;
      return { status: 'completed', outputText: JSON.stringify({ understood: true, mentionedName: null, mentionedAge: null,
        mentionedAddress: null, residence: null, loves: ['בניית מגדלים'], hard: [], bonus: [], storyPlace: null,
        explicitTopicId: null, hardTopicId: null }) };
    },
  }),
}));
vi.mock('@/lib/personal-wizard/audio-probe', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/personal-wizard/audio-probe')>()),
  measureAudioDuration: vi.fn(async () => ({ ok: true, durationMs: 12_000, decodedMs: 12_000, timelineMs: 12_010 })),
}));

const { POST: audioPost } = await import('@/app/api/engine-site/v1/qa/intake/audio/route');
const { POST: textPost } = await import('@/app/api/engine-site/v1/qa/intake/text/route');
const { GET: statusGet } = await import('@/app/api/engine-site/v1/qa/intake/status/route');
const { engineQaVoiceIntakeSettings } = await import('@/lib/engine-site/qa-voice-intake');
const { getIntakeLedger } = await import('@/lib/personal-wizard/intake-ledger');
const { fetchLiveIntakeAvailability, submitAudioIntake, submitTextIntake, ENGINE_QA_INTAKE_BASE } = await import('@/lib/personal-wizard/intake-live-client');

const QA_VOICE_ENV: Record<string, string> = {
  ...syntheticEngineActivationEnv(), ...syntheticEngineQaEnv(), ENGINE_SITE_QA_PAYMENT: 'fake',
  ENGINE_SITE_QA_VOICE_INTAKE: 'true', ENGINE_SITE_QA_INTAKE_TRANSCRIBE_MODEL: 'gpt-transcribe',
  ENGINE_SITE_QA_INTAKE_EXTRACT_MODEL: 'gpt-6-sol', ENGINE_SITE_QA_INTAKE_BUDGET_USD: '2', ENGINE_SITE_QA_INTAKE_MAX_JOBS: '20',
  OPENAI_API_KEY: 'test-value-not-a-key',
};
const PARENT = { user: { id: 'synthetic_parent', email: 'parent@example.invalid' } };
const saved: Record<string, string | undefined> = {};
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(3000, 5)]);
let job = 0;
const nextJob = () => `j_${String((job += 1)).padStart(12, '0')}`;
const ip = () => `10.2.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const url = (path: string, origin = syntheticQaOrigin) => `${origin}${ENGINE_QA_INTAKE_BASE}/${path}`;
const audio = (o: { origin?: string; host?: string } = {}) => new NextRequest(url('audio', o.host), { method: 'POST', body: new Uint8Array(WEBM),
  headers: { origin: o.origin ?? o.host ?? syntheticQaOrigin, 'content-type': 'audio/webm;codecs=opus', 'x-pw-job-id': nextJob(),
    'x-pw-draft-id': 'd_000000000001', 'x-forwarded-for': ip() } });
const text = () => new NextRequest(url('text'), { method: 'POST', body: JSON.stringify({ jobId: nextJob(), draftId: 'd_000000000001', text: 'היא אוהבת לצייר' }),
  headers: { origin: syntheticQaOrigin, 'content-type': 'application/json', 'x-forwarded-for': ip() } });
const status = () => new NextRequest(url('status'), { headers: { 'x-forwarded-for': ip() } });

beforeEach(() => {
  for (const key of Object.keys(QA_VOICE_ENV)) { saved[key] = process.env[key]; process.env[key] = QA_VOICE_ENV[key]; }
  session.current = PARENT;
  providerCalls.transcribe = 0; providerCalls.extract = 0;
});
afterEach(() => {
  for (const key of Object.keys(QA_VOICE_ENV)) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
});

describe('QA voice intake settings: the protected QA Preview, an explicit switch and priced models, never production', () => {
  it('is on with the full QA configuration', () => {
    expect(engineQaVoiceIntakeSettings(QA_VOICE_ENV)).toMatchObject({ enabled: true, parentId: 'synthetic_parent', origin: syntheticQaOrigin,
      config: { transcribeModel: 'gpt-transcribe', extractModel: 'gpt-6-sol', budgetUsd: 2, maxJobs: 20 } });
  });
  it.each([
    ['production', { VERCEL_ENV: 'production' }],
    ['production engine environment', { ENGINE_SITE_ENVIRONMENT: 'production' }],
    ['voice_flag_off', { ENGINE_SITE_QA_VOICE_INTAKE: 'false' }],
    ['order_intake_off', { ENGINE_SITE_ORDER_INTAKE_ENABLED: 'false' }],
    ['qa_scope_off', { ENGINE_SITE_QA_PARENT_USER_ID: '' }],
    ['qa_scope_off', { ENGINE_SITE_STAGING_ACCESS_ENABLED: 'false' }],
    ['transcribe_model_unpriced', { ENGINE_SITE_QA_INTAKE_TRANSCRIBE_MODEL: 'whisper-1' }],
    ['extract_model_unpriced', { ENGINE_SITE_QA_INTAKE_EXTRACT_MODEL: '' }],
    ['budget_invalid', { ENGINE_SITE_QA_INTAKE_BUDGET_USD: '6' }],
    ['max_jobs_invalid', { ENGINE_SITE_QA_INTAKE_MAX_JOBS: '0' }],
  ])('is off: %s', (_label, change) => {
    expect(engineQaVoiceIntakeSettings({ ...QA_VOICE_ENV, ...change }).enabled).toBe(false);
  });
});

describe('QA voice intake routes', () => {
  it('the QA parent gets a contract-valid result; the dev ledger is untouched', async () => {
    const dev = getIntakeLedger('dev').snapshot();
    const response = await audioPost(audio());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ source: 'transcript', transcript: expect.any(String), extraction: { understood: true } });
    expect(providerCalls).toEqual({ transcribe: 1, extract: 1 });
    expect(getIntakeLedger('dev').snapshot()).toEqual(dev);
    expect(getIntakeLedger('engine_qa').snapshot().jobs).toBeGreaterThan(0);
    const written = await textPost(text());
    expect(written.status).toBe(200);
    expect(providerCalls).toEqual({ transcribe: 1, extract: 2 });
  });
  it('is invisible (404) when off, in production or on another host, before any session, body or provider', async () => {
    for (const change of [{ ENGINE_SITE_QA_VOICE_INTAKE: 'false' }, { VERCEL_ENV: 'production' }, { ENGINE_SITE_QA_PARENT_USER_ID: '' }]) {
      Object.assign(process.env, change);
      expect((await audioPost(audio())).status).toBe(404);
      expect((await textPost(text())).status).toBe(404);
      expect((await statusGet(status())).status).toBe(404);
      Object.assign(process.env, QA_VOICE_ENV);
    }
    expect((await audioPost(audio({ host: 'https://other.example.invalid' }))).status).toBe(404);
    expect(providerCalls).toEqual({ transcribe: 0, extract: 0 });
  });
  it('refuses a cross-site caller, no session, and any account other than the QA parent', async () => {
    expect((await audioPost(audio({ origin: 'https://evil.example.invalid' }))).status).toBe(403);
    session.current = null;
    const anonymous = await audioPost(audio());
    expect([anonymous.status, await anonymous.json()]).toEqual([401, { error: 'not_signed_in' }]);
    session.current = { user: { id: 'someone_else', email: 'parent@example.invalid' } };
    const other = await audioPost(audio());
    expect([other.status, await other.json()]).toEqual([403, { error: 'not_qa_parent' }]);
    expect(providerCalls).toEqual({ transcribe: 0, extract: 0 });
  });
  it('a missing provider key is found only for the confirmed QA parent, and refused', async () => {
    process.env.OPENAI_API_KEY = '';
    const keyless = await audioPost(audio());
    expect([keyless.status, await keyless.json()]).toEqual([503, { error: 'live_unavailable' }]);
  });
  it('status tells the Wizard live / sign in / not the parent, and grants nothing', async () => {
    expect(await (await statusGet(status())).json()).toEqual({ live: true, reason: null });
    session.current = null;
    expect(await (await statusGet(status())).json()).toEqual({ live: false, reason: 'not_signed_in' });
    session.current = { user: { id: 'someone_else', email: 'x@example.invalid' } };
    expect(await (await statusGet(status())).json()).toEqual({ live: false, reason: 'not_qa_parent' });
  });
});

describe('the Wizard client calls the QA routes when given the QA base', () => {
  it('status, audio and text go to /api/engine-site/v1/qa/intake/*; a non-parent account is "not_operator"', async () => {
    const seen: string[] = [];
    const fetchImpl = async (input: string) => {
      seen.push(input);
      if (input.endsWith('/status')) return new Response(JSON.stringify({ live: false, reason: 'not_signed_in' }), { status: 200 });
      return new Response(JSON.stringify({ error: 'not_qa_parent' }), { status: 403 });
    };
    expect(await fetchLiveIntakeAvailability(fetchImpl, ENGINE_QA_INTAKE_BASE)).toEqual({ live: false, signInRequired: true });
    const signal = new AbortController().signal;
    expect(await submitAudioIntake({ jobId: 'j_1', draftId: 'd_1', audio: new Blob([WEBM]), mimeType: 'audio/webm', signal, fetchImpl, base: ENGINE_QA_INTAKE_BASE }))
      .toEqual({ ok: false, error: 'not_operator' });
    await submitTextIntake({ jobId: 'j_2', draftId: 'd_1', text: 'x', signal, fetchImpl, base: ENGINE_QA_INTAKE_BASE });
    expect(seen).toEqual([`${ENGINE_QA_INTAKE_BASE}/status`, `${ENGINE_QA_INTAKE_BASE}/audio`, `${ENGINE_QA_INTAKE_BASE}/text`]);
  });
});
