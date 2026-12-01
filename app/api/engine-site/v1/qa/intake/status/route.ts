/**
 * GET /api/engine-site/v1/qa/intake/status: whether the order Wizard on the protected QA Preview may offer voice to
 * this signed-in caller. Informational only; the audio and text routes enforce authority themselves. 404 everywhere
 * the QA voice intake is not configured (production, a customer deployment, the switch off).
 */
import { NextRequest, NextResponse } from 'next/server';

import { NO_STORE } from '@/lib/personal-wizard/intake-gate';
import { engineQaVoiceIntakeStatus } from '@/lib/engine-site/qa-voice-intake';
import { enforceRateLimit } from '@/lib/request-security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const limited = enforceRateLimit(req, { namespace: 'engine-site-qa-intake-status', limit: 30, windowMs: 60_000 });
  if (limited) return limited;
  const status = await engineQaVoiceIntakeStatus(req);
  if (status.status === 404) return NextResponse.json({ error: 'not_found' }, { status: 404, headers: NO_STORE });
  return NextResponse.json(status.body, { headers: NO_STORE });
}
