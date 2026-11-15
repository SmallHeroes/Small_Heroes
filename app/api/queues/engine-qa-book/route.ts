import { handleCallback } from '@vercel/queue';
import { prisma } from '@/lib/prisma';
import { ENGINE_QA_QUEUE_TOPIC, handleEngineQaQueueWake } from '@/lib/engine-site/qa-queue';

export const runtime = 'nodejs';
export const maxDuration = 300;

export const POST = handleCallback(async (message, metadata) => {
  if (metadata.topicName === ENGINE_QA_QUEUE_TOPIC) await handleEngineQaQueueWake(prisma, message);
}, { visibilityTimeoutSeconds: 420, retry: () => ({ afterSeconds: 30 }) });
