/**
 * POST /api/engine-site/v1/qa/intake/text: extraction only, no audio (the parent's corrected transcript, or a written
 * description instead of a recording), inside the real order Wizard on the protected QA Preview only. Same authority,
 * ledger and content-free logging as the QA audio route.
 */
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { NO_STORE, readBodyWithLimit } from '@/lib/personal-wizard/intake-gate';
import { getIntakeLedger } from '@/lib/personal-wizard/intake-ledger';
import { createOpenAiIntakeProvider } from '@/lib/personal-wizard/intake-openai';
import { runTextIntake } from '@/lib/personal-wizard/intake-service';
import { resolvePersonalWizardOptions } from '@/lib/personal-wizard/options';
import { measureAudioDuration } from '@/lib/personal-wizard/audio-probe';
import { gateEngineQaVoiceIntake } from '@/lib/engine-site/qa-voice-intake';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 90;

const MAX_BODY_BYTES = 24 * 1024;
const textBodySchema = z.object({ jobId: z.string(), draftId: z.string(), text: z.string() }).strict();

export async function POST(req: NextRequest) {
  const access = await gateEngineQaVoiceIntake(req);
  if (!access.ok) return access.response;

  const raw = await readBodyWithLimit(req, MAX_BODY_BYTES);
  if (!raw) return NextResponse.json({ error: 'too_large' }, { status: 413, headers: NO_STORE });
  let body: z.infer<typeof textBodySchema>;
  try {
    const parsed = textBodySchema.safeParse(JSON.parse(raw.toString('utf8')));
    if (!parsed.success) throw Error('bad_request');
    body = parsed.data;
  } catch {
    return NextResponse.json({ error: 'bad_request' }, { status: 400, headers: NO_STORE });
  }

  const ledger = getIntakeLedger('engine_qa');
  const outcome = await runTextIntake(
    {
      createProvider: () => createOpenAiIntakeProvider(access.config),
      ledger,
      config: access.config,
      measureAudio: (audio, container, maxDurationMs) => measureAudioDuration(audio, container, { maxDurationMs }),
      topics: resolvePersonalWizardOptions().topics,
    },
    { userId: access.userId, jobId: body.jobId, draftId: body.draftId, text: body.text, signal: req.signal },
  );
  console.info(JSON.stringify({
    event: 'engine_qa_intake',
    kind: 'text',
    outcome: outcome.ok ? 'ok' : outcome.code,
    reservedUsd: outcome.ok ? Number(outcome.reservedUsd.toFixed(6)) : undefined,
    estimatedUsd: outcome.ok && outcome.estimatedUsd !== null ? Number(outcome.estimatedUsd.toFixed(6)) : undefined,
    calls: outcome.calls,
    ledger: ledger.snapshot(),
  }));
  if (!outcome.ok) return NextResponse.json({ error: outcome.code }, { status: outcome.status, headers: NO_STORE });
  return NextResponse.json(outcome.result, { headers: NO_STORE });
}
