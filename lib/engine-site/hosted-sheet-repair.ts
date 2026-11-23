import 'server-only';
import type { PrismaClient } from '@prisma/client';
import { canonicalHash } from '@/lib/canonical-json';
import { attemptStatus, type AuditionAttempt, type AuditionFinding } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import type { AuditionImage } from '@/lib/personal-wizard/simple-book-illustrations';
import { EngineSiteError, engineSiteFail, type EngineOrderAuthority } from './contract';
import type { EngineRuntime } from './durable-worker';
import { inspectEngineOrderMeter } from './order-meter';
import { hostedLocationsHoldSchema, type HostedLocationsHold } from './hosted-locations-policy';

export type HostedSheetHold = HostedLocationsHold;
/** One reference sheet's bounded hosted repair: its two slots, its parent record, its hold field and the reasons it may edit. */
export type HostedSheetRepairSpec = {
  role: 'entities' | 'locations';
  enabled: (authority: EngineOrderAuthority) => boolean;
  version: string;
  edit: string;
  review: string;
  parent: string;
  held: string;
  steps: readonly { id: string; maximumMicroUsd: number }[];
  holdField: 'locationsSheetHold' | 'entitiesSheetHold';
  /** Reasons that receive the one edit under this order's authority. Safety, an invalid review and a budget shortfall always hold. */
  repairable: (authority: EngineOrderAuthority) => readonly HostedSheetHold['reason'][];
};

export function holdHostedSheet(spec: HostedSheetRepairSpec, runtime: EngineRuntime, attempt: 0 | 1, reason: HostedSheetHold['reason'],
  findings: readonly AuditionFinding[] = []): never {
  runtime.checkpoint[spec.holdField] = hostedLocationsHoldSchema.parse({ attempt, reason,
    findings: findings.filter(f => f.bound && f.impact !== 'detail').slice(0, 48)
      .map(f => ({ requirement: f.requirement, note: f.note })) });
  engineSiteFail(spec.held);
}

export function hostedSheetHoldReason(assessment: AuditionAttempt['assessment'], findings: readonly AuditionFinding[]): HostedSheetHold['reason'] {
  if (assessment?.safetyBlocked) return 'safety';
  if (!assessment || assessment.invalidCitations || !findings.length || findings.some(f => !f.bound)) return 'invalid_review';
  return findings.some(f => f.verdict === 'uncertain') ? 'uncertain' : 'material';
}

/** The native recipe supplies the verified first attempt and the original sheet's drawing/review functions. */
export async function repairHostedSheet(spec: HostedSheetRepairSpec, args: {
  db: PrismaClient;
  runtime: EngineRuntime;
  first: AuditionAttempt;
  contextSha: string;
  sourceDigest: string;
  storyboardDigest: string;
  child: AuditionImage;
  companion: AuditionImage;
  /** Additional exact image bindings recorded in the parent (the locations repair records the accepted entities sheet). */
  boundImages?: Record<string, AuditionImage>;
  edit: (requirements: readonly string[], findings: readonly AuditionFinding[]) => Promise<AuditionImage>;
  review: (candidate: AuditionImage) => Promise<AuditionAttempt>;
}): Promise<AuditionAttempt> {
  const { runtime, first } = args;
  const { authority } = runtime.checkpoint;
  if (!spec.enabled(authority) || first.attempt !== 0 || first.status !== attemptStatus('sheet', first))
    engineSiteFail(`engine_hosted_${spec.role}_repair_scope`);

  const findings = first.assessment?.findings.filter(f => f.impact !== 'detail') ?? [];
  const reason = hostedSheetHoldReason(first.assessment, findings);
  if (first.status !== 'held' || !first.review || !first.candidate || !spec.repairable(authority).includes(reason))
    holdHostedSheet(spec, runtime, 0, reason, findings);
  // A paid edit is useful only with room for its review. Subsequent invocations replay the same
  // claim and result, so they must not count the already-spent edit reserve again.
  if (!runtime.checkpoint.calls[spec.edit]) {
    const meter = await inspectEngineOrderMeter(args.db, authority);
    if (meter.blocked) engineSiteFail('engine_previous_call_unresolved_or_failed');
    const reserve = spec.steps.reduce((total, step) => total + step.maximumMicroUsd, 0);
    if (meter.logicalCalls + spec.steps.length > authority.budget.maximumCalls ||
        meter.accountedMicroUsd + reserve > authority.budget.maximumMicroUsd)
      holdHostedSheet(spec, runtime, 0, 'budget', findings);
  }
  const requirements = [...new Set(findings.map(f => f.requirement))];
  await runtime.save(spec.parent, {
    version: spec.version, contextSha: args.contextSha,
    sourceDigest: args.sourceDigest, storyboardDigest: args.storyboardDigest,
    rejectedSha: first.candidate.imageSha, firstReviewSha: canonicalHash(first.review), requirements,
    childSha: args.child.imageSha, companionSha: args.companion.imageSha,
    ...Object.fromEntries(Object.entries(args.boundImages ?? {}).map(([name, image]) => [name, image.imageSha])),
  });
  let edited: AuditionImage;
  try {
    edited = await args.edit(requirements, findings);
  } catch (error) {
    if (error instanceof EngineSiteError && error.code === 'engine_image_reserve_insufficient')
      holdHostedSheet(spec, runtime, 0, 'budget', findings);
    throw error;
  }
  if (edited.imageSha === first.candidate.imageSha) holdHostedSheet(spec, runtime, 1, 'unchanged_image', findings);
  const second = await args.review(edited);
  if (second.status !== 'qa_supported') {
    const remaining = second.assessment?.findings.filter(f => f.impact !== 'detail') ?? [];
    holdHostedSheet(spec, runtime, 1, hostedSheetHoldReason(second.assessment, remaining), remaining);
  }
  return second;
}
