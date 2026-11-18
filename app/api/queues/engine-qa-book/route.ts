import { handleCallback } from '@vercel/queue';
import { prisma } from '@/lib/prisma';
import { ENGINE_QA_QUEUE_TOPIC, handleEngineQaQueueWake } from '@/lib/engine-site/qa-queue';

export const runtime = 'nodejs';
// ENGINE_QA_QUEUE_BUDGET_MS (720 s) + 80 s for the hold write, lease release and successor publish. The visibility timeout outlasts
// both this limit and the 840 s lease, so a killed invocation is redelivered only after its lease expired. Kept literal for Next.js.
export const maxDuration = 800;

export const POST = handleCallback(async (message, metadata) => {
  if (metadata.topicName === ENGINE_QA_QUEUE_TOPIC) await handleEngineQaQueueWake(prisma, message);
}, { visibilityTimeoutSeconds: 900, retry: () => ({ afterSeconds: 30 }) });
