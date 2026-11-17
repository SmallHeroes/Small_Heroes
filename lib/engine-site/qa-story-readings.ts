import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { impactSourceCriticSchema, sourceCriticSchema } from '@/lib/personal-wizard/story-source-citations';
import { simpleStoryFindingIsMaterial } from '@/lib/personal-wizard/simple-story-source';
import type { FinishedStoryImpact } from '@/lib/personal-wizard/story-comparison-impact';
import { ENGINE_STORY_READING_HELD, ENGINE_STORY_READING_INVALID } from './contract';
import type { EnginePrivateStorage } from './private-storage';
import { qaHeldOperatorCheckpoint, readQaSettledOutput } from './qa-storyboard-reviews';

const STEPS = ['story_final_review', 'story_comparison'] as const;
type Reference = { startId: string; endId: string; anchor: string };
export type QaStoryReadingFinding = { severity: string; kind: string; criterion: string; explanation: string;
  finishedStoryImpact?: FinishedStoryImpact; blocks: boolean; original: Reference[]; revised: Reference[] };
export type QaStoryReading = { step: typeof STEPS[number]; summary: string | null; findings: QaStoryReadingFinding[] | null };

/**
 * The QA owner/operator's view of the two saved story readings of a text-held order. The decision flag is the same predicate
 * the engine applied. References are the reviewer's unit ids and anchors as saved; this view never reclassifies or approves.
 */
export async function readQaStoryReadings(db: PrismaClient, storage: () => EnginePrivateStorage,
  orderId: string, actorId: string, origin: string): Promise<QaStoryReading[] | undefined> {
  const cp = await qaHeldOperatorCheckpoint(db, orderId, actorId, origin, [ENGINE_STORY_READING_HELD, ENGINE_STORY_READING_INVALID]);
  if (!cp) return;
  return Promise.all(STEPS.filter(step => cp.calls[step]).map(async step => {
    const output = await readQaSettledOutput(db, storage, orderId, cp, step);
    // Both schemas are strict: a saved answer matches exactly one of them, or neither.
    const impact = impactSourceCriticSchema.safeParse(output), plain = sourceCriticSchema.safeParse(output);
    const parsed = output === null ? null : impact.success ? impact.data : plain.success ? plain.data : null;
    if (!parsed) return { step, summary: null, findings: null };
    return { step, summary: parsed.summary, findings: parsed.findings.map((finding: { severity: string; kind: string; criterion: string;
      explanation: string; finishedStoryImpact?: FinishedStoryImpact; original: Reference[]; revised: Reference[] }) => ({
      severity: finding.severity, kind: finding.kind, criterion: finding.criterion, explanation: finding.explanation,
      ...(finding.finishedStoryImpact === undefined ? {} : { finishedStoryImpact: finding.finishedStoryImpact }),
      blocks: simpleStoryFindingIsMaterial(finding),
      original: finding.original.map(({ startId, endId, anchor }) => ({ startId, endId, anchor })),
      revised: finding.revised.map(({ startId, endId, anchor }) => ({ startId, endId, anchor })),
    })) };
  }));
}
