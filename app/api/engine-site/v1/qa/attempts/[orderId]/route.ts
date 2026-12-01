/** GET: a QA order's page drawing attempts with their reviews (QA Preview, QA parent or operator only; 404 elsewhere). */
import { NextRequest } from 'next/server';
import { handleQaAttempts } from '@/lib/engine-site/qa-attempts';
import { qaAttemptsPorts } from '@/lib/engine-site/qa-attempts-production';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest, context: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await context.params;
  return handleQaAttempts(req, orderId, qaAttemptsPorts());
}
