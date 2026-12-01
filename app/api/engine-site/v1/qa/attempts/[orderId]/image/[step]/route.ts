/** GET: one page drawing (page_N_k) of a QA order, re-verified from its bound receipt (QA Preview, QA parent or operator only). */
import { NextRequest } from 'next/server';
import { handleQaAttemptImage } from '@/lib/engine-site/qa-attempts';
import { qaAttemptsPorts } from '@/lib/engine-site/qa-attempts-production';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest, context: { params: Promise<{ orderId: string; step: string }> }) {
  const { orderId, step } = await context.params;
  return handleQaAttemptImage(req, orderId, step, qaAttemptsPorts());
}
