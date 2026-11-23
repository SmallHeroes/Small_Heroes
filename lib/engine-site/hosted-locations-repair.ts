import 'server-only';
import type { PrismaClient } from '@prisma/client';
import type { AuditionAttempt, AuditionFinding } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import type { AuditionImage } from '@/lib/personal-wizard/simple-book-illustrations';
import type { EngineRuntime } from './durable-worker';
import { ENGINE_HOSTED_LOCATIONS_REPAIR, HOSTED_LOCATIONS_EDIT, HOSTED_LOCATIONS_HELD, HOSTED_LOCATIONS_REVIEW,
  HOSTED_LOCATIONS_REPAIR_PARENT, HOSTED_LOCATIONS_REPAIR_STEPS, type HostedLocationsHold } from './hosted-locations-policy';
import { ENGINE_HOSTED_SHEET_REPAIR } from './hosted-entities-policy';
import { holdHostedSheet, repairHostedSheet, type HostedSheetRepairSpec } from './hosted-sheet-repair';

/**
 * hosted-locations-repair/v1: a material, bound first review receives the one edit. With hosted-sheet-repair/v2 also selected,
 * unresolved (uncertain) bound findings receive the same one edit and fresh review.
 */
export const HOSTED_LOCATIONS_SPEC: HostedSheetRepairSpec = {
  role: 'locations', version: ENGINE_HOSTED_LOCATIONS_REPAIR,
  enabled: authority => authority.hostedLocationsRepairPolicy === ENGINE_HOSTED_LOCATIONS_REPAIR,
  edit: HOSTED_LOCATIONS_EDIT, review: HOSTED_LOCATIONS_REVIEW, parent: HOSTED_LOCATIONS_REPAIR_PARENT, held: HOSTED_LOCATIONS_HELD,
  steps: HOSTED_LOCATIONS_REPAIR_STEPS, holdField: 'locationsSheetHold',
  repairable: authority => authority.hostedSheetRepairPolicy === ENGINE_HOSTED_SHEET_REPAIR ? ['material', 'uncertain'] : ['material'],
};

export function holdHostedLocations(runtime: EngineRuntime, attempt: 0 | 1, reason: HostedLocationsHold['reason'],
  findings: readonly AuditionFinding[] = []): never {
  return holdHostedSheet(HOSTED_LOCATIONS_SPEC, runtime, attempt, reason, findings);
}

/** The native recipe supplies the verified first attempt and the original sheet's drawing/review functions. */
export async function repairHostedLocations(args: {
  db: PrismaClient;
  runtime: EngineRuntime;
  first: AuditionAttempt;
  contextSha: string;
  sourceDigest: string;
  storyboardDigest: string;
  child: AuditionImage;
  companion: AuditionImage;
  acceptedEntities: AuditionImage;
  edit: (requirements: readonly string[]) => Promise<AuditionImage>;
  review: (candidate: AuditionImage) => Promise<AuditionAttempt>;
}): Promise<AuditionAttempt> {
  const { acceptedEntities, edit, ...rest } = args;
  return repairHostedSheet(HOSTED_LOCATIONS_SPEC, { ...rest, boundImages: { acceptedEntitiesSha: acceptedEntities },
    edit: requirements => edit(requirements) });
}
