import 'server-only';
import { resolveUserFromRequest } from '@/lib/auth-session';
import { prisma } from '@/lib/prisma';
import { productionEnginePrivateStorage } from './private-storage';
import type { QaAttemptsPorts } from './qa-attempts';

export function qaAttemptsPorts(): QaAttemptsPorts {
  return { db: prisma, storage: productionEnginePrivateStorage, parent: async request => (await resolveUserFromRequest(request))?.user ?? null };
}
