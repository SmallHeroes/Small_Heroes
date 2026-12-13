import { NextRequest } from 'next/server';
import { engineReaderPorts } from '@/lib/engine-site/reader-production';
import { engineSiteOrigin } from '@/lib/engine-site/fulfillment';
import { handleEngineOperator } from '@/lib/engine-site/operator-http';
import { sendBookReadyEmail } from '@/backend/lib/email';
export const runtime = 'nodejs';
export const maxDuration = 300;
async function handle(req: NextRequest, context: { params: Promise<{ orderId: string }> }) {
  const ports = engineReaderPorts(); return handleEngineOperator(req, (await context.params).orderId,
    // sendBookEmail: an approved QA book sends its own email (qa-book-email-self-send/v1; reconcile gates it to the fake-payment Preview).
    { ...ports, fulfillment: () => ({ storage: ports.storage(), origin: engineSiteOrigin(), acceptanceBudgetMs: 180_000, sendBookEmail: sendBookReadyEmail }) });
}
export { handle as GET, handle as POST };
