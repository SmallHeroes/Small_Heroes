import { z } from 'zod';
import { STORYBOARD_POPULATION_SUPPLEMENT } from '@/lib/personal-wizard/storyboard-population-supplement-policy';

/**
 * Generic, append-only QA same-order successor (order cmx5bnkqc, 12/02 stop #3, after three bespoke successors). Each generation appends ONE
 * binding to the authority's `sameOrderContinuations` and ONE record under its own key; every earlier record and binding (fixed or chained)
 * stays exactly as it is. A binding names the held parent and the steps that parent bought itself (`ownedSteps`: its settled calls that no
 * earlier binding carries); those steps keep the parent's authority digest per receipt and are served only from their settled receipts. The
 * successor keeps the order, payment, profile and the original budget; it owns only slots nobody ever claimed.
 */
export const SAME_ORDER_CONTINUATION = 'engine-site-same-order-continuation/v1' as const;
export const SAME_ORDER_CONTINUATION_KIND = 'engine_site_same_order_continuation_v1';
export const sameOrderContinuationKey = (orderId: string, generation: number) => `engine-site/v1/${orderId}/same-order-continuation/${generation}`;
/** The deterministic storyboard stops such a successor may continue (named storyboard holds, operator phase). engine_storyboard_held only
 * with a typed population supplement (storyboard-population-supplement/v1) bound to that held board and review, never on its own. */
export const SAME_ORDER_PARENT_HOLDS = ['engine_storyboard_packet_limit', 'engine_storyboard_preparation_refused', 'engine_storyboard_held',
  /** Only with a typed bound departure correction (storyboard-terminal-departure/v1) bound to the spent, output-cut bound repair. */
  'engine_worker_saved_result_unusable'] as const;
export type SameOrderParentHold = (typeof SAME_ORDER_PARENT_HOLDS)[number];

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const step = z.string().regex(/^[a-z0-9_]{1,80}$/);
/** Shape only; the engine admits it against the compiled held board and its raw review (admitStoryboardPopulationSupplement). */
export const populationSupplementSchema = z.object({ version: z.literal(STORYBOARD_POPULATION_SUPPLEMENT), storyboardDigest: digest, reviewDigest: digest,
  draftSha256: digest, locationId: z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/), addKinds: z.array(z.string().regex(/^[a-z]+(?:[ -][a-z]+){0,2}$/).max(40)).min(1).max(3),
  evidence: z.object({ citation: z.string().regex(/^p[1-9]\d?:s[1-9]\d{0,2}$/), quote: z.string().min(1).max(3000) }).strict() }).strict();
/** Shape only; storyboard-binding admits it against the held bound board, its raw review and the spent bound repair. */
export const boundDepartureSchema = z.object({ version: z.literal('storyboard-terminal-departure/v1'), boundStoryboardDigest: digest, boundReviewDigest: digest,
  failedRepairWireSha256: digest, ref: z.string().regex(/^p[1-9]\d?:transition:[a-z][a-z0-9_]{0,49}$/), entityId: z.string().regex(/^[a-z][a-z0-9_]{0,49}$/),
  pageNumber: z.number().int().min(1).max(24), quote: z.string().min(1).max(400) }).strict()
  .refine(r => r.ref === `p${r.pageNumber}:transition:${r.entityId}`, 'bound_departure_ref');
const supplementMatchesHold = (b: { parentHold: string; populationSupplement?: unknown; boundDeparture?: unknown }) =>
  (b.parentHold === 'engine_storyboard_held') === (b.populationSupplement !== undefined) &&
  (b.parentHold === 'engine_worker_saved_result_unusable') === (b.boundDeparture !== undefined);
const sameOrderContinuationBindingObject = z.object({
  version: z.literal(SAME_ORDER_CONTINUATION), generation: z.number().int().min(1).max(20),
  parentAuthoritySha256: digest, parentCheckpointSha256: digest, parentLedgerSha256: digest, originalPaymentSha256: digest,
  parentHold: z.enum(SAME_ORDER_PARENT_HOLDS),
  // May be EMPTY: a generation whose deployment hit another deterministic pre-claim hold bought nothing; its successor then owns no new
  // step and pins exactly the same ledger (every prior paid call stays with its buyer).
  ownedSteps: z.array(step).max(40).refine(s => s.every((v, i) => i === 0 || s[i - 1] < v), 'sorted_unique'),
  activatedAt: z.number().int().positive(),
  populationSupplement: populationSupplementSchema.optional(),
  boundDeparture: boundDepartureSchema.optional(),
}).strict();
export const sameOrderContinuationBindingSchema = sameOrderContinuationBindingObject.refine(supplementMatchesHold, 'population_supplement_hold');
export type SameOrderContinuationBinding = z.infer<typeof sameOrderContinuationBindingSchema>;
/**
 * The one-order activation grant is specific: the observed hold, the generation, the exact immutable set of the parent's settled calls
 * (`parentSteps`) and the subset it owns, besides the checkpoint, ledger and payment pins. The chain code is reusable; a grant never is.
 */
export const sameOrderContinuationGrantSchema = sameOrderContinuationBindingObject.omit({ activatedAt: true, version: true }).extend({
  version: z.literal(SAME_ORDER_CONTINUATION),
  parentSteps: z.array(step).min(1).max(160).refine(s => s.every((v, i) => i === 0 || s[i - 1] < v), 'sorted_unique'),
  orderId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/), sourceRevision: z.string().regex(/^[a-f0-9]{40}$/),
  expectedDeliveryFence: z.number().int().nonnegative(), expiresAt: z.number().int().positive(),
}).strict().refine(supplementMatchesHold, 'population_supplement_hold');
export type SameOrderContinuationGrant = z.infer<typeof sameOrderContinuationGrantSchema>;
/** The binding that owns a step (generation order), if any. */
export const sameOrderOwner = (chain: readonly SameOrderContinuationBinding[] | undefined, stepId: string) =>
  chain?.find(binding => binding.ownedSteps.includes(stepId));
/**
 * storyboard-terminal-departure/v1: the exact wire of the one spent, output-cut bound repair (prep_child_bound_repair) a chain record names, or
 * undefined. Only that settled failure may replay as its own saved failure and stay covered in the meter; every other failure keeps its stop.
 */
export const sameOrderBoundDepartureFailedWire = (chain: readonly SameOrderContinuationBinding[] | undefined, step: string) =>
  step === 'prep_child_bound_repair' ? chain?.find(b => b.parentHold === 'engine_worker_saved_result_unusable' && b.boundDeparture)?.boundDeparture?.failedRepairWireSha256 : undefined;