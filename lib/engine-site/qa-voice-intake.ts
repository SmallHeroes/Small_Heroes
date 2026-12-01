import 'server-only';

import { NextResponse, type NextRequest } from 'next/server';

import { enforceRateLimit, enforceSameOrigin } from '@/lib/request-security';
import { readIntakeApiKey, resolveIntakeModelLimits, type LiveIntakeConfig } from '@/lib/personal-wizard/intake-config';
import { NO_STORE } from '@/lib/personal-wizard/intake-gate';
import { engineQaScope } from './qa-order-policy';

/**
 * Voice intake inside the REAL order Wizard (/wizard/personal), on the protected engine QA Preview ONLY.
 *
 * It reuses the live intake engine unchanged (transcription + fact extraction, nothing stored, content-free logs). Only
 * the authority differs from the dev preview: instead of an operator email list behind /api/dev, it is the engine QA
 * scope (protected staging Preview, staging DB, fake/sandbox payment, no production resource) plus the QA parent's own
 * signed-in session. Everything is explicit server env; nothing the browser sends grants access:
 *
 *   ENGINE_SITE_QA_VOICE_INTAKE=true                 explicit switch, default off
 *   ENGINE_SITE_QA_INTAKE_TRANSCRIBE_MODEL           a priced transcription model
 *   ENGINE_SITE_QA_INTAKE_EXTRACT_MODEL              a priced extraction model
 *   ENGINE_SITE_QA_INTAKE_BUDGET_USD                 per server process, > 0 and <= the hard ceiling
 *   ENGINE_SITE_QA_INTAKE_MAX_JOBS                   per server process, within the hard ceiling
 *   (engineQaScope)                                  the protected QA Preview; never production
 *   OPENAI_API_KEY                                   read only after the QA parent's session is confirmed
 *
 * The order itself is unchanged: it still carries only the facts the parent reviewed, never audio or the transcript.
 */
type Env = Readonly<Record<string, string | undefined>>;
type SessionResolver = (req: NextRequest) => Promise<{ user: { id: string; email: string } } | null>;

export type EngineQaVoiceIntakeOff =
  | 'production' | 'voice_flag_off' | 'qa_scope_off' | 'order_intake_off'
  | 'transcribe_model_unpriced' | 'extract_model_unpriced' | 'budget_invalid' | 'max_jobs_invalid';

export function engineQaVoiceIntakeSettings(env: Env = process.env):
  | { enabled: true; parentId: string; origin: string; config: Omit<LiveIntakeConfig, 'apiKey'> }
  | { enabled: false; reason: EngineQaVoiceIntakeOff } {
  if (env.VERCEL_ENV === 'production' || env.ENGINE_SITE_ENVIRONMENT === 'production') return { enabled: false, reason: 'production' };
  if (env.ENGINE_SITE_QA_VOICE_INTAKE !== 'true') return { enabled: false, reason: 'voice_flag_off' };
  if (env.ENGINE_SITE_ORDER_INTAKE_ENABLED !== 'true') return { enabled: false, reason: 'order_intake_off' };
  const qa = engineQaScope(env);
  if (!qa) return { enabled: false, reason: 'qa_scope_off' };
  const limits = resolveIntakeModelLimits({
    transcribeModel: env.ENGINE_SITE_QA_INTAKE_TRANSCRIBE_MODEL,
    extractModel: env.ENGINE_SITE_QA_INTAKE_EXTRACT_MODEL,
    budgetUsd: env.ENGINE_SITE_QA_INTAKE_BUDGET_USD,
    maxJobs: env.ENGINE_SITE_QA_INTAKE_MAX_JOBS,
  });
  if (!limits.ok) return { enabled: false, reason: limits.reason };
  return { enabled: true, parentId: qa.parentId, origin: qa.origin, config: { ...limits.settings, operators: new Set<string>() } };
}

const resolveSession: SessionResolver = async req => {
  const { resolveUserFromRequest } = await import('@/lib/auth-session');
  return resolveUserFromRequest(req);
};
const json = (body: object, status: number) => NextResponse.json(body, { status, headers: NO_STORE });

async function qaParent(req: NextRequest, parentId: string, resolve: SessionResolver):
  Promise<{ ok: true; userId: string } | { ok: false; status: number; error: string }> {
  let session: Awaited<ReturnType<SessionResolver>>;
  try { session = await resolve(req); } catch { return { ok: false, status: 503, error: 'session_unavailable' }; }
  if (!session) return { ok: false, status: 401, error: 'not_signed_in' };
  if (session.user.id !== parentId) return { ok: false, status: 403, error: 'not_qa_parent' };
  return { ok: true, userId: session.user.id };
}

/**
 * Authority for one QA voice intake call. Refused before the body is read: off or not the QA Preview (404, as if the
 * route did not exist), another origin (404), cross-site (403), rate limit (429), no session (401), another account
 * than the QA parent (403). The provider credential is read only after all of that.
 */
export async function gateEngineQaVoiceIntake(req: NextRequest, resolve: SessionResolver = resolveSession, env: Env = process.env):
  Promise<{ ok: true; userId: string; config: LiveIntakeConfig } | { ok: false; response: NextResponse }> {
  const settings = engineQaVoiceIntakeSettings(env);
  if (!settings.enabled || req.nextUrl.origin !== settings.origin) return { ok: false, response: json({ error: 'not_found' }, 404) };
  const originError = enforceSameOrigin(req);
  if (originError) return { ok: false, response: originError };
  const limited = enforceRateLimit(req, { namespace: 'engine-site-qa-intake', limit: 12, windowMs: 60_000 });
  if (limited) return { ok: false, response: limited };
  const parent = await qaParent(req, settings.parentId, resolve);
  if (!parent.ok) return { ok: false, response: json({ error: parent.error }, parent.status) };
  const apiKey = readIntakeApiKey(env);
  if (!apiKey) return { ok: false, response: json({ error: 'live_unavailable' }, 503) };
  return { ok: true, userId: parent.userId, config: { ...settings.config, apiKey } };
}

/** Status for the order Wizard: whether to offer voice. It grants nothing; the audio and text routes enforce authority. */
export async function engineQaVoiceIntakeStatus(req: NextRequest, resolve: SessionResolver = resolveSession, env: Env = process.env):
  Promise<{ status: 404 } | { status: 200; body: { live: boolean; reason: string | null } }> {
  const settings = engineQaVoiceIntakeSettings(env);
  if (!settings.enabled || req.nextUrl.origin !== settings.origin) return { status: 404 };
  const parent = await qaParent(req, settings.parentId, resolve);
  if (!parent.ok) return { status: 200, body: { live: false, reason: parent.error } };
  if (!readIntakeApiKey(env)) return { status: 200, body: { live: false, reason: 'api_key_missing' } };
  return { status: 200, body: { live: true, reason: null } };
}
