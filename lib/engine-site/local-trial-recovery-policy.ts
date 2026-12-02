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
/**
 * storyboard-span-capacity/v1 (opt-in, hosted customer current engine): ONE rule for every storyboard-stage request (first planner, refusal
 * repair, repairs 1-2, bound repair and every storyboard review), measured on the compact payload actually transmitted. Text caps are the
 * existing ones (104 KB planner/repair, 208 KB review). The complete transmitted wire is bounded by the hosted storyboard wire capacity the
 * full-board reviews already use (storyboard-review-input-capacity/v1, 240 KB), and every request must fit its own slot's reserve. Live
 * cmx5bnkqc repair 2: 95,181 B text, 127,982 B transmitted (135,201 B only before schema compaction), 831,561 of 1,200,000 µUSD.
 */
export const STORYBOARD_SPAN_CAPACITY='storyboard-span-capacity/v1' as const;
export const STORYBOARD_SPAN_WIRE_BYTES=240_000;
/** Whether this authority measures its storyboard-stage requests by the span capacity (hosted customer orders that opted in). */
export const engineStoryboardSpan=(authority:{storyboardSpanCapacityPolicy?:string;purpose:string})=>
  authority.storyboardSpanCapacityPolicy===STORYBOARD_SPAN_CAPACITY&&authority.purpose==='customer';
/** The storyboard stage's provider steps: first planner and its review, repairs 1-4 and their reviews, prep planner, bound review/repair. */
export const isStoryboardStageStep=(step:string)=>/^(?:initial_storyboard(?:_repair_[1-4])?|prep_storyboard_0|prep_child_bound_repair)(?:_review)?$/.test(step)||
  step==='prep_child_bound_review';
/**
 * The whole-span preflight (DIAGNOSTIC ONLY, never a stop: the authoritative guards are the size and reserve checks of each actually
 * assembled request): for every storyboard-stage slot, the worst case its own rule admits (transmitted wire at the bound, output at its cap)
 * against the slot's reserve. First planners keep the Sol writing route's 104 KB wire; every other request the span wire capacity. Returns
 * the slots whose worst case would not fit (empty: every admissible request is affordable end to end).
 */
export function storyboardSpanPreflight(slots:readonly {id:string;maximumMicroUsd:number}[],caps:{storyboardOutputTokens:number;reviewOutputTokens:number}){
  return slots.filter(s=>isStoryboardStageStep(s.id)).flatMap(s=>{
    const review=/_review$/.test(s.id),firstPlanner=s.id==='initial_storyboard'||s.id==='prep_storyboard_0';
    const need=storyboardRepairReserveMicroUsd(firstPlanner?104_000:STORYBOARD_SPAN_WIRE_BYTES,review?caps.reviewOutputTokens:caps.storyboardOutputTokens);
    return need>s.maximumMicroUsd?[{id:s.id,need,slot:s.maximumMicroUsd}]:[];
  });
}
/** gpt-6.1-sol list prices in micro-USD per token (2 input, 10 output), with the platform reserve's 10% margin. */
export function storyboardRepairReserveMicroUsd(wireBytes:number,maxOutputTokens:number){
  if(!Number.isSafeInteger(wireBytes)||wireBytes<0||!Number.isSafeInteger(maxOutputTokens)||maxOutputTokens<1)throw Error('engine_initial_repair_wire_limit');
  return Math.ceil((wireBytes*2+maxOutputTokens*10)*1.1);
}
