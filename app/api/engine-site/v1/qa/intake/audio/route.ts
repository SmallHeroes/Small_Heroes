/**
 * POST /api/engine-site/v1/qa/intake/audio: transcription + fact extraction of one parent recording inside the real
 * order Wizard, on the protected QA Preview only (gateEngineQaVoiceIntake). Raw audio body; `x-pw-job-id` and
 * `x-pw-draft-id` headers. The same engine as the dev preview: the body is read with a hard byte ceiling, the audio
 * exists in memory and in one private temporary file for the duration measurement (removed in `finally`), nothing is
 * persisted, and no transcript, fact, email or user id is logged.
 */
import { NextRequest, NextResponse } from 'next/server';

import { LIMITS } from '@/lib/personal-wizard/contract';
import { measureAudioDuration } from '@/lib/personal-wizard/audio-probe';
import { NO_STORE, readBodyWithLimit } from '@/lib/personal-wizard/intake-gate';
import { getIntakeLedger } from '@/lib/personal-wizard/intake-ledger';
import { createOpenAiIntakeProvider } from '@/lib/personal-wizard/intake-openai';
import { runAudioIntake } from '@/lib/personal-wizard/intake-service';
import { resolvePersonalWizardOptions } from '@/lib/personal-wizard/options';
import { gateEngineQaVoiceIntake } from '@/lib/engine-site/qa-voice-intake';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function POST(req: NextRequest) {
  const access = await gateEngineQaVoiceIntake(req);
  if (!access.ok) return access.response;

  const declaredLength = Number(req.headers.get('content-length') ?? 'NaN');
  if (Number.isFinite(declaredLength) && declaredLength > LIMITS.recordingMaxBytes) {
    return NextResponse.json({ error: 'too_large' }, { status: 413, headers: NO_STORE });
  }
  const bytes = await readBodyWithLimit(req, LIMITS.recordingMaxBytes);
  if (!bytes) return NextResponse.json({ error: 'too_large' }, { status: 413, headers: NO_STORE });

  const ledger = getIntakeLedger('engine_qa');
  const outcome = await runAudioIntake(
    {
      createProvider: () => createOpenAiIntakeProvider(access.config),
      ledger,
      config: access.config,
      measureAudio: (audio, container, maxDurationMs) => measureAudioDuration(audio, container, { maxDurationMs }),
      topics: resolvePersonalWizardOptions().topics,
    },
    {
      userId: access.userId,
      jobId: req.headers.get('x-pw-job-id') ?? '',
      draftId: req.headers.get('x-pw-draft-id') ?? '',
      declaredType: req.headers.get('content-type') ?? '',
      bytes,
      signal: req.signal,
    },
  );
  console.info(JSON.stringify({
    event: 'engine_qa_intake',
    kind: 'audio',
    outcome: outcome.ok ? 'ok' : outcome.code,
    reservedUsd: outcome.ok ? Number(outcome.reservedUsd.toFixed(6)) : undefined,
    estimatedUsd: outcome.ok && outcome.estimatedUsd !== null ? Number(outcome.estimatedUsd.toFixed(6)) : undefined,
    calls: outcome.calls,
    ledger: ledger.snapshot(),
  }));
  if (!outcome.ok) return NextResponse.json({ error: outcome.code }, { status: outcome.status, headers: NO_STORE });
  return NextResponse.json(outcome.result, { headers: NO_STORE });
}
