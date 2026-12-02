/** Explicit local-test recovery only. Existing Sol and production defaults retain their104000-byte wire limit. */
export const LOCAL_INITIAL_REPAIR_WIRE_BYTES=120_000;
export const LOCAL_INITIAL_REPAIR_RESERVE_MICRO_USD=1_200_000;
/** A plan-only third attempt. No image, reference, narration, publication or old paid slot. */
export const LOCAL_PLAN_RECOVERY_STEPS=Object.freeze(['initial_storyboard_repair_2','initial_storyboard_repair_2_review'] as const);
/**
 * storyboard-repair-capacity/v1 (opt-in, current engine): a storyboard repair request (refusal, base or bound repair) is measured by what
 * actually bounds it instead of the local whole-wire constant above, which also counts the response schema and the JSON escaping of the
 * input string (live order cmx5bnkqc: 120,287 B whole wire, 88,026 B provider text). The request stays complete and byte-identical (full
 * source, full draft, refusal code or findings, response schema). Bounds: the provider-plan text fence of every Sol request (unchanged, in
 * prepareEngineResponse) and the slot's own reserve, at one input token per wire byte (the platform reserve assumption).
 */
export const STORYBOARD_REPAIR_CAPACITY='storyboard-repair-capacity/v1' as const;
/**
 * The hosted envelope's hard bound on the complete escaped wire: the existing provider-body fence of the request builder (book-openai
 * BOOK_LIMITS.inputBytesPerCall, 128 KB, checked there on the uncompacted body). Hosted customer orders only; local/test trials keep the
 * 120 KB constant above. Live cmx5bnkqc: 120,287 B.
 */
export const HOSTED_STORYBOARD_REPAIR_WIRE_BYTES=128_000;
/** gpt-6.1-sol list prices in micro-USD per token (2 input, 10 output), with the platform reserve's 10% margin. */
export function storyboardRepairReserveMicroUsd(wireBytes:number,maxOutputTokens:number){
  if(!Number.isSafeInteger(wireBytes)||wireBytes<0||!Number.isSafeInteger(maxOutputTokens)||maxOutputTokens<1)throw Error('engine_initial_repair_wire_limit');
  return Math.ceil((wireBytes*2+maxOutputTokens*10)*1.1);
}
