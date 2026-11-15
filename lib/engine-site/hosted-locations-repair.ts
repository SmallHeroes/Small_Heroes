import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { attemptStatus, type AuditionAttempt, type AuditionFinding } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import type { AuditionImage } from '@/lib/personal-wizard/simple-book-illustrations';
import { EngineSiteError, engineSiteFail } from './contract';
import type { EngineRuntime } from './durable-worker';
import { inspectEngineOrderMeter } from './order-meter';
import { ENGINE_HOSTED_LOCATIONS_REPAIR, HOSTED_LOCATIONS_EDIT, HOSTED_LOCATIONS_HELD,
  HOSTED_LOCATIONS_REPAIR_PARENT, HOSTED_LOCATIONS_REPAIR_STEPS, hostedLocationsHoldSchema, type HostedLocationsHold } from './hosted-locations-policy';

export function holdHostedLocations(runtime: EngineRuntime, attempt: 0 | 1, reason: HostedLocationsHold['reason'],
  findings: readonly AuditionFinding[] = []): never {
  runtime.checkpoint.locationsSheetHold = hostedLocationsHoldSchema.parse({ attempt, reason,
    findings: findings.filter(f => f.bound && f.impact !== 'detail').slice(0, 48)
      .map(f => ({ requirement: f.requirement, note: f.note })) });
  engineSiteFail(HOSTED_LOCATIONS_HELD);
}

function holdReason(assessment: AuditionAttempt['assessment'], findings: readonly AuditionFinding[]): HostedLocationsHold['reason'] {
  if (assessment?.safetyBlocked) return 'safety';
  if (!assessment || assessment.invalidCitations || !findings.length || findings.some(f => !f.bound)) return 'invalid_review';
  return findings.some(f => f.verdict === 'uncertain') ? 'uncertain' : 'material';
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
  const { runtime, first } = args;
  const { authority } = runtime.checkpoint;
  if (authority.hostedLocationsRepairPolicy !== ENGINE_HOSTED_LOCATIONS_REPAIR || first.attempt !== 0 ||
      first.status !== attemptStatus('sheet', first)) engineSiteFail('engine_hosted_locations_repair_scope');

  const findings = first.assessment?.findings.filter(f => f.impact !== 'detail') ?? [];
  const reason = holdReason(first.assessment, findings);
  if (first.status !== 'held' || !first.review || !first.candidate || reason !== 'material')
    holdHostedLocations(runtime, 0, reason, findings);
  // A paid edit is useful only with room for its review. Subsequent invocations replay the same
  // claim and result, so they must not count the already-spent edit reserve again.
  if (!runtime.checkpoint.calls[HOSTED_LOCATIONS_EDIT]) {
    const meter = await inspectEngineOrderMeter(args.db, authority);
    if (meter.blocked) engineSiteFail('engine_previous_call_unresolved_or_failed');
    const reserve = HOSTED_LOCATIONS_REPAIR_STEPS.reduce((total, step) => total + step.maximumMicroUsd, 0);
    if (meter.logicalCalls + HOSTED_LOCATIONS_REPAIR_STEPS.length > authority.budget.maximumCalls ||
        meter.accountedMicroUsd + reserve > authority.budget.maximumMicroUsd)
      holdHostedLocations(runtime, 0, 'budget', findings);
  }
  const requirements = [...new Set(findings.map(f => f.requirement))];
  await runtime.save(HOSTED_LOCATIONS_REPAIR_PARENT, {
    version: ENGINE_HOSTED_LOCATIONS_REPAIR, contextSha: args.contextSha,
    sourceDigest: args.sourceDigest, storyboardDigest: args.storyboardDigest,
    rejectedSha: first.candidate.imageSha, firstReviewSha: canonicalHash(first.review), requirements,
    childSha: args.child.imageSha, companionSha: args.companion.imageSha, acceptedEntitiesSha: args.acceptedEntities.imageSha,
  });
  let edited: AuditionImage;
  try {
    edited = await args.edit(requirements);
  } catch (error) {
    if (error instanceof EngineSiteError && error.code === 'engine_image_reserve_insufficient')
      holdHostedLocations(runtime, 0, 'budget', findings);
    throw error;
  }
  if (edited.imageSha === first.candidate.imageSha) holdHostedLocations(runtime, 1, 'unchanged_image', findings);
  const second = await args.review(edited);
  if (second.status !== 'qa_supported') {
    const remaining = second.assessment?.findings.filter(f => f.impact !== 'detail') ?? [];
    holdHostedLocations(runtime, 1, holdReason(second.assessment, remaining), remaining);
  }
  return second;
}
