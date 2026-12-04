import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'crypto';
import { canonicalHash } from '@/lib/canonical-json';
import { QUALITY_CATEGORIES } from '@/lib/local-preview-quality';
import { assessAuditionReview } from '@/lib/personal-wizard/simple-book-reviewed-audition';
import { PAGE_DELIVERY_LADDER, PAGE_REDRAW_RECOVERY, SAVED_PAGE_RECOVERY } from '@/lib/personal-wizard/saved-page-recovery-policy';
import { STORY_COMPARISON_IMPACT_V1 } from '@/lib/personal-wizard/story-comparison-impact';
import { ENGINE_CURRENT_CUSTOMER_V9 } from '../current-engine-policy';
import { ENGINE_RESPONSES_OUTPUT_LIMIT, STORY_COMPARISON_OUTPUT_RETRY_POLICY, STORY_COMPARISON_RETRY_SLOT } from '../story-comparison-retry-policy';
import { narrationVoice, prepareNarrationWire, narrationCostMicroUsd } from '@/scripts/personal-book-narration';
import { auditionUsageCost } from '@/scripts/personal-simple-book-illustrator';
import { planPageChildResemblanceVisionRequest, evaluatePageChildResemblanceVision } from '@/lib/generation-pipeline/page-child-resemblance-vision';
// Only producer reconstruction is replaced. The real admission function below loads actual private bytes,
// claims/settlements, parses raw reviews, replays identity and admits all nine narration wires.
const producer = vi.hoisted(() => ({ observe: undefined as ((r: import('../durable-worker').EngineRuntime) => Promise<void>) | undefined }));
vi.mock('@/lib/engine-site/native-recipe', () => ({ createEngineNativeRecipe: () => async (r: import('../durable-worker').EngineRuntime) => {
  await producer.observe?.(r);
  await r.save('native_book', await r.load('native_book'));
} }));
import { admitEngineBookEvidence, replayEngineRecordedBook } from '../readmission';
import { ENGINE_IMAGE26_POLICY } from '../image-model-policy';
import { engineTestDb } from './engine-test-db';
import { startEnginePersonalJob } from '../personal-jobs';
import { syntheticEngineActivationEnv } from './synthetic-order';
import { parseEngineCheckpoint, type EngineProviderResult } from '../durable-worker';
import { persistEnginePrivateAsset, assetBytesSha256 } from '../private-assets';
import { reserveEngineCall, settleEngineCall } from '../order-meter';
import { authorityDigest } from '../contract';
import { hashOperationPayload } from '@/lib/generation-pipeline/atomic-operation';
import { storyContinuationLedgerPin } from '../story-continuation-record';
import { buildSameOrderContinuationAuthority } from '../same-order-continuation';
import { SAME_ORDER_CONTINUATION, SAME_ORDER_CONTINUATION_KIND, sameOrderContinuationGrantSchema, sameOrderContinuationKey } from '../same-order-continuation-policy';
import { prepareEngineNarration } from '../narration';
import { NARRATION_ERROR_BODY_LIMIT, NARRATION_RETRY_POLICY, NARRATION_RETRY_SLOT, NARRATION_TRANSIENT_RECEIPT } from '../narration-retry-policy';
/** Saved transient receipts the live transport would not emit for an error-only answer (Codex F7). */
type TransientReceiptVariant = 'unread' | 'oversized' | 'media' | 'json_media';
/** Saved success receipts the live transport would not emit (Codex F8 and its neighbours). */
type SuccessReceiptVariant = 'no_usage' | 'fractional_usage' | 'string_usage' | 'legacy_keys' | 'error_status' | 'bytes_mismatch' |
  'no_request_id' | 'wav_type' | 'estimate_mismatch';
function successReceiptVariant(receipt: Record<string, unknown>, variant: SuccessReceiptVariant): Record<string, unknown> {
  const { status, contentType, bytes, ...legacy } = receipt;
  void status; void contentType; void bytes;
  return variant === 'legacy_keys' ? legacy : { ...receipt, ...{
    no_usage: { characterCost: null }, fractional_usage: { characterCost: (receipt.characterCost as number) + 0.5 },
    string_usage: { characterCost: String(receipt.characterCost) }, error_status: { status: 503 },
    bytes_mismatch: { bytes: (receipt.bytes as number) - 1 }, no_request_id: { requestId: null }, wav_type: { contentType: 'audio/wav' },
    estimate_mismatch: { estimatedMicroUsd: (receipt.estimatedMicroUsd as number) + 100 } }[variant] };
}
const stores: Awaited<ReturnType<typeof engineTestDb>>[] = [];
afterEach(async () => { producer.observe = undefined; for (const s of stores.splice(0)) await s.pg.close(); });
async function fixture(blocked: boolean | 'citation', whitespace: boolean, cutoff?: 'comparison' | 'page',
  narrationFailure?: { page: number; retried: boolean; status?: number; receipt?: 'other_wire' | 'malformed' | TransientReceiptVariant;
    retryReceipt?: SuccessReceiptVariant }, savedSuccess?: { page: number; receipt: SuccessReceiptVariant },
  /** Codex F9: page 2 = a reviewed first drawing, an unreviewed second drawing (identical or changed bytes), and a reviewed chosen third. */
  page2?: 'unchanged_second' | 'changed_second' | 'cover_reference_second' | 'cover_unrelated_second', currentEngine?: true | 'ladder') {
  const cover = page2 === 'cover_reference_second' || page2 === 'cover_unrelated_second';
  const companionPng = Buffer.from('synthetic companion reference bytes'), companionSha = assetBytesSha256(companionPng);
  const policy = JSON.parse(syntheticEngineActivationEnv().ENGINE_SITE_SPEND_POLICY!);
  if (currentEngine === 'ladder') policy.qaWorkerDispatch = 'vercel-qa-queue/v1';
  if (cutoff || narrationFailure || currentEngine) policy.engineProfile = { version: ENGINE_CURRENT_CUSTOMER_V9, savedPageRecoveryPolicy: SAVED_PAGE_RECOVERY,
    imageModelPolicy: { version: ENGINE_IMAGE26_POLICY, model: 'gpt-image-2.6-sunburst', complexity: 'medium' },
    storyComparisonPolicy: STORY_COMPARISON_IMPACT_V1, storyComparisonOutputRetryPolicy: STORY_COMPARISON_OUTPUT_RETRY_POLICY,
    ...(narrationFailure ? { narrationRetryPolicy: NARRATION_RETRY_POLICY } : {}),
    ...(currentEngine === 'ladder' ? { pageRedrawRecoveryPolicy: PAGE_REDRAW_RECOVERY, pageDeliveryPolicy: PAGE_DELIVERY_LADDER } : {}) };
  const s = await engineTestDb(); stores.push(s); await startEnginePersonalJob(s.db, 'synthetic_order', policy);
  const cp = parseEngineCheckpoint((await s.db.generationJob.findUnique({ where: { orderId: 'synthetic_order' } }))!.pipelineCache);
  const objects = new Map<string, Buffer>(), storage = { put: async (k: string,b: Buffer) => { objects.set(k,b); }, read: async (k: string) => objects.get(k)!, sign: async () => '' };
  const jsonRecords = new Map<string, any>(), resultRecords = new Map<string, EngineProviderResult>();
  const save = async (value: unknown) => { const id = (await persistEnginePrivateAsset(s.db, storage, { ownerId: cp.ownerId, draftId: cp.draftId,
    orderId: 'synthetic_order', kind: 'receipt', contentType: 'application/json' }, Buffer.from(JSON.stringify(value)))).assetId;
    jsonRecords.set(id,structuredClone(value));return id; };
  const record = async (step: string, result: EngineProviderResult, wire: unknown = { step }, stopped?: typeof cutoff | 'narration') => {
    resultRecords.set(step,structuredClone(result));
    const wireSha256 = canonicalHash(wire), call = { step, wireSha256, maximumMicroUsd: cp.authority.budget.steps.find(s => s.id === step)!.maximumMicroUsd };
    await reserveEngineCall(s.db, { authority: cp.authority, call });
    const saved = { wireSha256, completed: result.usable !== false, result }, id = await save(saved);
    await settleEngineCall(s.db, { authority: cp.authority, step, wireSha256, receiptSha256: canonicalHash(saved), completed: saved.completed,
      estimatedMicroUsd: result.estimatedMicroUsd, privateResultAssetId: id,
      ...(stopped === 'page' ? { pageReviewOutputLimit: true as const } : stopped === 'comparison' ? { comparisonOutputLimit: true as const }
        : stopped === 'narration' ? { narrationTransientFailure: true as const } : {}) });
    cp.calls[step] = { wireSha256, requestAssetId: await save({ authoritySha256: canonicalHash(cp.authority), call, wire }), resultAssetId: id, settled: true, polls: 0, deadlineAt: Date.now() + 60_000 };
  };
  const truncated = { usable: false, output: null, responsesOutputLimit: true as const,
    raw: { status: 'incomplete' }, estimatedMicroUsd: 101 };
  if (cutoff === 'comparison') {
    const step = 'story_comparison', wire = { step };
    await record(step, truncated, wire, 'comparison');
    await record(STORY_COMPARISON_RETRY_SLOT.id, { usable: true, output: { supported: true }, raw: {}, estimatedMicroUsd: 102 }, wire);
  }
  const png = Buffer.from('synthetic exact image bytes'), imageSha = assetBytesSha256(png), b64 = png.toString('base64'), childUrl = `data:image/png;base64,${b64}`;
  const text = 'סיפור סינתטי בלבד.', texts = Array(9).fill(text), pages: any[] = [], bookPages: any[] = [];
  const voice = narrationVoice(s.prepared.snapshot.request.bookOptions.voiceId!, s.prepared.snapshot.options.voices.map(v => v.id));
  const identityRaw = { model: 'gpt-4o', usage: { prompt_tokens: 100, completion_tokens: 100 }, choices: [{ message: { content: JSON.stringify({
    referenceChildVisible: true, candidateChildVisible: true, candidateChildCount: 1, comparisonUsable: true, sameChildDecision: 'same',
    faceStructure: 'match', eyesBrows: 'match', noseMouth: 'match', hairIdentity: 'match', distinctiveFeatures: 'match' }) } }] };
  const measured = await evaluatePageChildResemblanceVision({ referenceImageUrl: childUrl, candidateImageUrl: childUrl, model: 'gpt-4o', threshold: 0.70,
    maxRetries: 0, apiKey: 'SYNTHETIC_REPLAY', fetchImpl: async () => new Response(JSON.stringify(identityRaw)) });
  for (let n=0;n<9;n++) {
    const attempts: any[] = [];
    const variantPage = cover ? n === 0 : !!page2 && n === 2;
    for (let a=0;a<(blocked && n===0 ? 2 : variantPage ? (cover ? 2 : 3) : 1);a++) {
      const step = `page_${n}_${a}`, excluded = blocked && n===0 && a===0;
      if (variantPage && a === 1) {
        // The bound draw receipt returned bytes: identical to the first drawing or (cover camera) to a bound canonical reference
        // (the guard's cases), or changed / unrelated (must be refused).
        const bytes = page2 === 'unchanged_second' ? png : page2 === 'cover_reference_second' ? companionPng : Buffer.from('synthetic changed bytes');
        const sha = assetBytesSha256(bytes), u = { input_tokens: 100, output_tokens: 100 };
        await record(step, { usable: true, model: cp.authority.imageModelPolicy?.model ?? 'gpt-image-2', output: { b64: bytes.toString('base64'), imageSha: sha },
          raw: { data: [{ b64_json: bytes.toString('base64') }], usage: u }, estimatedMicroUsd: auditionUsageCost(u, 'image') });
        attempts.push({ attempt: 1, candidate: { imageName: `${step}.png`, imageSha: sha }, review: null, assessment: null,
          status: 'unavailable', error: cover ? 'audition_cover_redraw_unchanged' : 'audition_page_redraw_unchanged' });
        continue;
      }
      const rawReview = { candidateSha: imageSha, contextSha: canonicalHash(n), landmarkInventory: { objects: [], landmarks: [] },
        checks: QUALITY_CATEGORIES.map(category => ({ category, verdict: excluded && category === (blocked === 'citation' ? 'identity' : 'safety') ? 'defect' : 'pass',
          observation: whitespace ? ' pose ok ' : 'pose ok', correction: excluded ? 'Correct the marked synthetic issue' : '', issues: excluded && category === (blocked === 'citation' ? 'identity' : 'safety')
            ? [{ impact: blocked === 'citation' ? 'identity' : 'safety', requirement: 'unknown_requirement', note: 'Synthetic excluded first attempt' }] : [] })) };
      const { review, assessment } = assessAuditionReview(rawReview, imageSha, canonicalHash(n), [], []);
      const attempt = { ...(variantPage ? { attempt: a } : {}), candidate: { imageName: `${step}.png`, imageSha }, review, assessment,
        ...(excluded ? {} : { identity: measured }) }; attempts.push(attempt);
      const usage = { input_tokens: 100, output_tokens: 100 };
      await record(step, { usable: true, model: cp.authority.imageModelPolicy?.model ?? 'gpt-image-2', output: { b64, imageSha }, raw: { data: [{ b64_json: b64 }], usage }, estimatedMicroUsd: auditionUsageCost(usage, 'image') });
      const qaStep = `${step}_qa`;
      const qaWire = { version: 'engine-site-responses/v1', body: { input: [{ content: [{ type: 'input_text',
        text: JSON.stringify({ candidateSha: imageSha, contextSha: canonicalHash(n), context: { requirementIds: [], checks: { uniqueLandmarks: [] },
          ...(cover && n === 0 ? { references: [{ imageName: 'reference_child.png', imageSha }, { imageName: 'reference_companion.png', imageSha: companionSha }] } : {}) } }),
      }] }] } };
      const repaired = cutoff === 'page' && n === 2;
      if (repaired) {
        await record(qaStep, truncated, qaWire, 'page');
        Object.assign(attempt, { reviewReask: { firstError: 'audition_pixel_output_limit' } });
        cp.outputs.native_page_2 = await save({ pageNumber: 2, attempts });
      }
      await record(repaired ? qaStep + '2' : qaStep,
        { usable: true, output: rawReview, raw: { model: 'gpt-6.1-sol', service_tier: 'default', status: 'completed',
          output_text: JSON.stringify(rawReview), usage }, estimatedMicroUsd: auditionUsageCost(usage, 'sol') }, qaWire);
      if (!excluded) {
        const wire = { version: 'engine-site-identity/v1', step: `${step}_identity`, authoritySha256: canonicalHash(cp.authority), body: planPageChildResemblanceVisionRequest(childUrl, childUrl, 'gpt-4o'), maxRetries: 0 };
        await record(`${step}_identity`, { usable: true, raw: identityRaw, output: measured, estimatedMicroUsd: auditionUsageCost(usage, 'identity') }, wire);
      }
    }
    // A guarded cover keeps its first, fully reviewed drawing as the chosen image.
    pages.push({ pageNumber: n, context: {}, contextSha: canonicalHash(n), attempts, chosen: cover && n === 0 ? attempts[0] : attempts[attempts.length - 1] });
    const plan = prepareEngineNarration(cp.authority, prepareNarrationWire(n, texts[n], voice), { key: () => { throw Error('forbidden'); }, fetch: async () => { throw Error('forbidden'); } });
    // A live-shaped success: the transport's full receipt (2xx, reported usage, request id, MP3 type, the exact bytes and their price).
    const audio = Buffer.from('synthetic admitted audio bytes '.repeat(40)), audioSha256 = assetBytesSha256(audio), characters = (plan.wire as any).narration.body.text.length;
    const cost = narrationCostMicroUsd((plan.wire as any).narration, characters);
    const narrated = { output: { b64: audio.toString('base64'), audioSha256 }, raw: { wireSha256: canonicalHash(plan.wire),
      receipt: { status: 200, characterCost: characters, requestId: `synthetic_${n}`, contentType: 'audio/mpeg', bytes: audio.length, audioSha256,
        estimatedMicroUsd: cost } as Record<string, unknown> }, estimatedMicroUsd: cost };
    const success = (variant?: SuccessReceiptVariant) => variant
      ? { ...narrated, raw: { ...narrated.raw, receipt: successReceiptVariant(narrated.raw.receipt, variant) } } : narrated;
    if (narrationFailure?.page === n) {
      // The page's first narration received a transient status whose read error body is a JSON document, without usage (usage stays
      // unknown); the book's single retry slot repeated the exact wire. Every saved flag is coherent; only the raw receipt varies.
      const errorBody = Buffer.byteLength('{"detail":"synthetic status"}');
      const receipt = { status: narrationFailure.status ?? 503, characterCost: null, requestId: null, contentType: 'application/json', bytes: errorBody,
        audioSha256: null, estimatedMicroUsd: null, ...(narrationFailure.receipt === 'malformed' ? { characterCost: 12 } : {}),
        ...(narrationFailure.receipt === 'unread' ? { bytes: null } : {}),
        ...(narrationFailure.receipt === 'oversized' ? { bytes: NARRATION_ERROR_BODY_LIMIT + 1 } : {}),
        ...(narrationFailure.receipt === 'media' ? { contentType: 'audio/mpeg', bytes: 6628, audioSha256: 'a'.repeat(64) } : {}),
        ...(narrationFailure.receipt === 'json_media' ? { bytes: 6628, audioSha256: 'b'.repeat(64) } : {}) };
      await record(`narration_${n}`, { output: null, usable: false, narrationTransient: true, estimatedMicroUsd: null,
        raw: { version: NARRATION_TRANSIENT_RECEIPT, receipt, failed: true, transientHttp: true,
          wireSha256: narrationFailure.receipt === 'other_wire' ? canonicalHash({ other: true }) : canonicalHash(plan.wire) } }, plan.wire, 'narration');
      if (narrationFailure.retried) await record(NARRATION_RETRY_SLOT.id, success(narrationFailure.retryReceipt), plan.wire);
    } else await record(`narration_${n}`, success(savedSuccess?.page === n ? savedSuccess.receipt : undefined), plan.wire);
    bookPages.push({ text, image: { sha256: imageSha }, audio: { sha256: audioSha256 } });
  }
  cp.outputs.native_book = await save({ pages }); cp.outputs.prepared_source = await save({ childB64: b64, source: { manuscript: { title: text, pages: texts.slice(1).map(text => ({text})) } } });
  return { ...s, cp, storage, save, jsonRecords, resultRecords, context: { order: { id: 'synthetic_order' }, checkpoint: cp, snapshot: s.prepared.snapshot, book: { title: text, voiceId: voice.id, pages: bookPages } } as any };
}
describe('checkpointed raw evidence replay', () => {
  it('resumes a fresh invocation from the verified producer and page prefix', async () => {
    const s = await fixture(false, false, undefined, undefined, undefined, undefined, 'ladder');
    const pause = new Error('synthetic timeout');
    const completed = new Set<string>();
    const previous = s.jsonRecords.get(s.cp.outputs.native_book).pages[0];
    s.cp.outputs.native_page_0 = await s.save(previous);
    const producerRuns = vi.fn(async r => {
      if (!completed.has('preparation')) await r.save('prepared_source', s.jsonRecords.get(s.cp.outputs.prepared_source));
      if (!completed.has('native-frame-0')) await r.save('native_page_0', previous);
      else expect(await r.load('native_page_0')).toEqual(previous);
    });
    producer.observe = producerRuns;
    const result = vi.fn(async (step: string) => s.resultRecords.get(step)!);
    let stop = 'preparation';
    const evidence = { readJson: async (id: string) => s.jsonRecords.get(id), result,
      progress: { has: (step: string) => completed.has(step), save: async (step: string) => {
        completed.add(step);
        if (step === stop) throw pause;
      } } };
    await expect(replayEngineRecordedBook(s.context, evidence)).rejects.toBe(pause);
    expect([...completed]).toEqual(['preparation']);
    stop = 'native-frame-0';
    await expect(replayEngineRecordedBook(s.context, evidence)).rejects.toBe(pause);
    expect([...completed]).toEqual(['preparation', 'native-frame-0']);
    stop = 'page-0';
    await expect(replayEngineRecordedBook(s.context, evidence)).rejects.toBe(pause);
    expect([...completed]).toEqual(['preparation', 'native-frame-0', 'native', 'page-0']);
    expect(producerRuns).toHaveBeenCalledTimes(3);
    result.mockClear();
    stop = '';
    await expect(replayEngineRecordedBook(s.context, evidence)).resolves.toHaveLength(9);
    expect(producerRuns).toHaveBeenCalledTimes(3);
    expect(result.mock.calls.every(([step]) => !/^page_0_|^narration_0$/.test(step))).toBe(true);
    expect(completed.has('page-8')).toBe(true);
  }, 90_000);
});

describe('Q5/Q11 actual raw-evidence admission (producer/compiler boundary isolated)', () => {
  it.each(['gpt-image-2.6-sunburst','gpt-image-2.6-flare'] as const)('admits all nine synthetic %s frames and Dad bindings only under the exact selected-model authority',async model=>{
    const s=await fixture(false,false),context=structuredClone(s.context),cp=context.checkpoint;
    cp.authority={...cp.authority,purpose:'test',imageModelPolicy:{version:ENGINE_IMAGE26_POLICY,model,complexity:'high'}};
    const authoritySha256=canonicalHash(cp.authority);
    // These are newly constructed synthetic records, never transformations of paid evidence.
    // The native producer is isolated by this spec; real provider planning/admission has its own tests.
    for(const [step,result] of s.resultRecords){
      const claim=cp.calls[step],request=s.jsonRecords.get(claim.requestAssetId);
      request.authoritySha256=authoritySha256;
      if(request.wire.authoritySha256)request.wire.authoritySha256=authoritySha256;
      claim.wireSha256=canonicalHash(request.wire);request.call.wireSha256=claim.wireSha256;
      if(/^page_[0-8]_0$/.test(step)){result.model=model;Object.assign(result.output as any,{requestedModel:model,reportedModel:null,modelEvidence:'request_bound_only'});}
      if(/^narration_/.test(step))(result.raw as any).wireSha256=claim.wireSha256;
    }
    const evidence={readJson:async(id:string)=>s.jsonRecords.get(id),result:async(step:string)=>s.resultRecords.get(step)!};
    await expect(replayEngineRecordedBook(context,evidence)).resolves.toHaveLength(9);
    s.resultRecords.get('page_0_0')!.model=model==='gpt-image-2.6-sunburst'?'gpt-image-2.6-flare':'gpt-image-2.6-sunburst';
    await expect(replayEngineRecordedBook(context,evidence)).rejects.toThrow('engine_readmission_image_changed');
  },120_000);
  it.each(['comparison', 'page'] as const)('readmits a successful exact-wire successor while replaying the original %s cutoff as a failure', async cutoff => {
    const s = await fixture(false, false, cutoff);
    const original = cutoff === 'comparison' ? 'story_comparison' : 'page_2_0_qa';
    const repaired = cutoff === 'comparison' ? STORY_COMPARISON_RETRY_SLOT.id : 'page_2_0_qa2';
    const execute = vi.fn(() => { throw Error('provider_forbidden'); });
    const admitSaved = vi.fn();
    const plan = (step: string) => {
      const { wire, call } = s.jsonRecords.get(s.cp.calls[step].requestAssetId);
      return { wire, call, execute, admitSaved, requiredMs: 20_000 };
    };
    producer.observe = async runtime => {
      if (cutoff === 'page') expect(await runtime.load('native_page_2')).toBeNull();
      await expect(runtime.call(plan(original))).rejects.toMatchObject({ code: 'engine_worker_saved_result_unusable',
        cause: { code: ENGINE_RESPONSES_OUTPUT_LIMIT } });
      await runtime.call(plan(repaired));
    };
    await expect(admitEngineBookEvidence(s.db, s.storage, s.context)).resolves.toHaveLength(9);
    expect(admitSaved).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
  });

  it('reads the retained original assessment after an unusable semantic recheck', async () => {
    const s = await fixture(false, false, 'page');
    const page = s.jsonRecords.get(s.cp.outputs.native_book).pages[0];
    page.attempts[0].reviewReask = { firstError: 'audition_review_uncertain',
      originalReviewSha: canonicalHash(page.attempts[0].review), recoveryError: 'audition_review_unusable' };
    const result = vi.fn(async (step: string) => {
      const saved = s.resultRecords.get(step);
      if (!saved) throw Error('synthetic call absent: ' + step);
      return saved;
    });
    await expect(replayEngineRecordedBook(s.context, { readJson: async id => s.jsonRecords.get(id), result })).resolves.toHaveLength(9);
    expect(result).toHaveBeenCalledWith('page_0_0_qa');
    expect(result).not.toHaveBeenCalledWith('page_0_0_qa2');
  });

  it('readmits a book whose page-4 narration failed transiently and was narrated by the single exact-wire retry', async () => {
    const s = await fixture(false, false, undefined, { page: 4, retried: true });
    await expect(admitEngineBookEvidence(s.db, s.storage, s.context)).resolves.toHaveLength(9);
    // Without the repeat the failure is uncovered: the real meter refuses every later page's claim.
    await expect(fixture(false, false, undefined, { page: 4, retried: false })).rejects.toThrow('engine_previous_call_unresolved_or_failed');
  }, 120_000);

  // Codex QA F6 reproducer and acceptance: eligibility is re-derived from the saved raw receipt and wire, never the coherent flags alone.
  it.each([
    ['a permanent 401', { status: 401 }],
    ['a permanent 403', { status: 403 }],
    ['a receipt bound to another wire', { receipt: 'other_wire' as const }],
    ['a receipt that reports usage', { receipt: 'malformed' as const }],
  ])('rejects %s even when both saved flags agree', async (_label, variant) => {
    const s = await fixture(false, false, undefined, { page: 4, retried: true, ...variant });
    const admitted = await admitEngineBookEvidence(s.db, s.storage, s.context).then(
      pages => ({ admittedPages: pages.length, errorCode: null }),
      (error: unknown) => ({ admittedPages: 0, errorCode: (error as { code?: string }).code ?? String(error) }));
    expect(admitted).toEqual({ admittedPages: 0, errorCode: 'engine_readmission_receipt_changed' });
  }, 120_000);

  const admission = (s: Awaited<ReturnType<typeof fixture>>) => admitEngineBookEvidence(s.db, s.storage, s.context).then(
    pages => ({ admittedPages: pages.length, errorCode: null as string | null }),
    (error: unknown) => ({ admittedPages: 0, errorCode: (error as { code?: string }).code ?? String(error) }));

  // Codex QA re-gate 2 F7, final readmission: a coherent flagged failure without positive no-audio evidence is not a retryable failure.
  it.each([
    ['an error body that was never read', 'unread'],
    ['an error body longer than the bound', 'oversized'],
    ['returned audio', 'media'],
    ['media bytes under a JSON type', 'json_media'],
  ] as const)('rejects %s as the evidence for the retry even when both saved flags agree', async (_label, receipt) => {
    const s = await fixture(false, false, undefined, { page: 4, retried: true, receipt });
    expect(await admission(s)).toEqual({ admittedPages: 0, errorCode: 'engine_readmission_receipt_changed' });
  }, 120_000);

  // Codex QA re-gate 2 F8: a saved success is admitted only as the live transport emits one, for the retry and for every other page.
  it.each([false, true])('requires reported usage on the successful retry (usage missing = %s)', async missing => {
    const s = await fixture(false, false, undefined, { page: 4, retried: true, ...(missing ? { retryReceipt: 'no_usage' as const } : {}) });
    expect((s.resultRecords.get(NARRATION_RETRY_SLOT.id)!.raw as any).receipt.characterCost).toEqual(missing ? null : expect.any(Number));
    expect(await admission(s)).toEqual(missing ? { admittedPages: 0, errorCode: 'engine_saved_narration_invalid' } : { admittedPages: 9, errorCode: null });
  }, 120_000);
  it.each(['no_usage', 'fractional_usage', 'string_usage', 'legacy_keys', 'error_status', 'bytes_mismatch', 'no_request_id', 'wav_type',
    'estimate_mismatch'] as const)('rejects a saved %s success receipt, on the retry and on an ordinary page', async receipt => {
    const retry = await fixture(false, false, undefined, { page: 4, retried: true, retryReceipt: receipt });
    expect(await admission(retry)).toEqual({ admittedPages: 0, errorCode: 'engine_saved_narration_invalid' });
    const page = await fixture(false, false, undefined, undefined, { page: 2, receipt });
    expect(await admission(page)).toEqual({ admittedPages: 0, errorCode: 'engine_saved_narration_invalid' });
  }, 120_000);

  // Codex QA F4 reproducer and its acceptance: a redrawn frame is re-derived even without a re-ask, keyed by its claim, and the
  // re-derived decision must match a recorded one (absent or changed fails).
  it.each(['identity', 'protected_finding'] as const)('forces reconstruction of a %s redraw without a re-ask and compares its decision', async reason => {
    const s = await fixture(false, false, 'page');
    const context = structuredClone(s.context), cp = context.checkpoint;
    cp.authority.pageRedrawRecoveryPolicy = PAGE_REDRAW_RECOVERY;
    const page = structuredClone(s.jsonRecords.get(cp.outputs.native_book).pages[0]);
    const picked = structuredClone(page.attempts[0]); picked.attempt = 1; picked.candidate.imageName = 'page_0_1.png';
    page.status = 'qa_supported'; page.attempts[0].attempt = 0; page.attempts.push(picked); page.chosen = picked;
    cp.outputs.native_page_0 = randomUUID(); s.jsonRecords.set(cp.outputs.native_page_0, page);
    const decision = { version: 'bound-page-retry/v1', contextSha: page.contextSha, parentImageSha: page.attempts[0].candidate.imageSha,
      decision: { action: 'hold', reason }, redraw: { version: PAGE_REDRAW_RECOVERY, reason } };
    cp.calls.page_0_1 = structuredClone(cp.calls.page_0_0);
    const evidence = { readJson: async (id: string) => s.jsonRecords.get(id), result: async (step: string) => s.resultRecords.get(step)! };
    const done = Error('synthetic runtime boundary captured');
    const probe = async (stored: unknown, rederived: unknown) => {
      if (stored === undefined) delete cp.outputs.page_retry_0;
      else { cp.outputs.page_retry_0 = randomUUID(); s.jsonRecords.set(cp.outputs.page_retry_0, stored); }
      let forwarded: unknown = 'unset';
      producer.observe = async r => { forwarded = await r.load('native_page_0'); await r.save('page_retry_0', rederived); throw done; };
      const outcome = await replayEngineRecordedBook(context, evidence).then(() => 'resolved', (e: Error & { code?: string }) => e === done ? 'compared' : e.code ?? e.message);
      return { forwarded, outcome };
    };
    // The saved derivative is never forwarded: the producer re-derives it, even once the stored label is removed.
    expect(await probe(decision, decision)).toEqual({ forwarded: null, outcome: 'compared' });
    const { redraw: _label, ...unlabelled } = decision;
    expect(await probe(unlabelled, decision)).toEqual({ forwarded: null, outcome: 'engine_readmission_output_changed' });
    expect(await probe({ ...decision, redraw: { ...decision.redraw, reason: reason === 'identity' ? 'protected_finding' : 'identity' } }, decision))
      .toEqual({ forwarded: null, outcome: 'engine_readmission_output_changed' });
    expect(await probe(undefined, decision)).toEqual({ forwarded: null, outcome: 'engine_readmission_page_retry_missing' });
    // Without the redraw authority the historical loader behavior is unchanged.
    delete cp.authority.pageRedrawRecoveryPolicy;
    expect((await probe(decision, decision)).forwarded).not.toBeNull();
  });

  // Codex F9: the engine's unchanged guard buys no review for a correction that returned bytes already drawn for the page.
  it('admits an unreviewed identical second drawing beside a fully reviewed chosen third; a changed unreviewed one is refused', async () => {
    const same = await fixture(false, false, undefined, undefined, undefined, 'unchanged_second');
    expect(same.cp.calls.page_2_1_qa).toBeUndefined();
    const admitted = await admitEngineBookEvidence(same.db, same.storage, same.context);
    expect(admitted).toHaveLength(9);
    expect(admitted[2].attempts).toHaveLength(3);
    const changed = await fixture(false, false, undefined, undefined, undefined, 'changed_second');
    await expect(admitEngineBookEvidence(changed.db, changed.storage, changed.context)).rejects.toThrow('engine_readmission_call_missing');
  }, 120_000);
  // Codex F14: the cover camera guard also refuses the bytes of a bound canonical reference (here the companion's).
  it('admits a cover redraw that returned a bound reference\'s bytes beside the reviewed first cover; unrelated bytes are refused', async () => {
    const reference = await fixture(false, false, undefined, undefined, undefined, 'cover_reference_second');
    expect(reference.cp.calls.page_0_1_qa).toBeUndefined();
    const admitted = await admitEngineBookEvidence(reference.db, reference.storage, reference.context);
    expect(admitted).toHaveLength(9);
    expect(admitted[0].chosen.candidate.imageName).toBe('page_0_0.png');
    const unrelated = await fixture(false, false, undefined, undefined, undefined, 'cover_unrelated_second');
    await expect(admitEngineBookEvidence(unrelated.db, unrelated.storage, unrelated.context)).rejects.toThrow('engine_readmission_call_missing');
  }, 120_000);
  it('R2 P3 derives the identity exception from verified raw review rather than a saved safety flag',async()=>{
    const s=await fixture(false,false),asset=await import('../private-assets').then(m=>m.loadEnginePrivateAsset(s.db,s.cp.outputs.native_book));
    const native=JSON.parse((await s.storage.read(asset.key)).toString('utf8'));native.pages[0].attempts[0].assessment.safetyBlocked=true;
    const replacement=await persistEnginePrivateAsset(s.db,s.storage,{ownerId:s.cp.ownerId,draftId:s.cp.draftId,orderId:'synthetic_order',kind:'receipt',contentType:'application/json'},Buffer.from(JSON.stringify(native)));
    s.cp.outputs.native_book=replacement.assetId;
    await expect(admitEngineBookEvidence(s.db,s.storage,s.context)).rejects.toThrow('engine_readmission_assessment_changed');
  },120_000);
  it('Q5 admits the same schema-parsed whitespace review saved by the engine', async () => {
    const s = await fixture(false,true); await expect(admitEngineBookEvidence(s.db, s.storage, s.context)).resolves.toHaveLength(9);
  },120_000);
  it.each([true,'citation'] as const)('Q11 skips identity only for a re-derived safety-blocked/miscited attempt %s; chosen attempts retain identity', async excluded => {
    const s = await fixture(excluded,false); await expect(admitEngineBookEvidence(s.db, s.storage, s.context)).resolves.toHaveLength(9);
  },120_000);
});

describe('storyboard-terminal-departure/v1: first-delivery admission of a chain successor (real admission; only the producer is isolated)', () => {
  it('replays the recorded carried output cut as its own saved failure, then admits the successor\'s repair review; tampering refuses', async () => {
    const s = await fixture(false, false, undefined, undefined, undefined, undefined, true), original = s.cp.authority;
    const slot = (id: string) => original.budget.steps.find(x => x.id === id)!;
    expect(slot('prep_child_bound_repair')).toBeTruthy();
    // The original generation's bound repair: charged and cut at its output limit (a known-cost incomplete receipt).
    const cutWire = { version: 'engine-site-responses/v1', step: 'prep_child_bound_repair', body: { synthetic: true } }, cutSha = canonicalHash(cutWire);
    const cutCall = { step: 'prep_child_bound_repair', wireSha256: cutSha, maximumMicroUsd: slot('prep_child_bound_repair').maximumMicroUsd };
    await reserveEngineCall(s.db, { authority: original, call: cutCall });
    const cut = { wireSha256: cutSha, completed: false, result: { usable: false, output: null, responsesOutputLimit: true as const,
      raw: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }, estimatedMicroUsd: 552 } };
    const cutId = await s.save(cut);
    await settleEngineCall(s.db, { authority: original, step: cutCall.step, wireSha256: cutSha, receiptSha256: canonicalHash(cut), completed: false,
      estimatedMicroUsd: 552, privateResultAssetId: cutId });
    s.cp.calls[cutCall.step] = { wireSha256: cutSha, requestAssetId: await s.save({ authoritySha256: canonicalHash(original), call: cutCall, wire: cutWire }),
      resultAssetId: cutId, settled: true, polls: 0, deadlineAt: Date.now() + 60_000 };
    // Generation 1 of the chain, registered exactly as activation records it, with the typed departure record naming that exact wire.
    const parent = parseEngineCheckpoint({ engineSite: { ...s.cp, phase: 'operator', waiting: null } }), steps = Object.keys(parent.calls).sort();
    const rows = await s.db.atomicOperationReceipt.findMany({ where: { orderId: 'synthetic_order', kind: { in: ['engine_site_call_claim_v1', 'engine_site_call_result_v1'] } } });
    const grant = sameOrderContinuationGrantSchema.parse({ version: SAME_ORDER_CONTINUATION, generation: 1, orderId: 'synthetic_order', sourceRevision: '6'.repeat(40),
      expectedDeliveryFence: 1, parentHold: 'engine_worker_saved_result_unusable', parentSteps: steps, ownedSteps: steps,
      parentAuthoritySha256: authorityDigest(original), parentCheckpointSha256: canonicalHash(parent), parentLedgerSha256: storyContinuationLedgerPin(rows),
      originalPaymentSha256: 'c'.repeat(64), expiresAt: Date.now() + 60_000, boundDeparture: { version: 'storyboard-terminal-departure/v1',
        boundStoryboardDigest: 'a'.repeat(64), boundReviewDigest: 'b'.repeat(64), failedRepairWireSha256: cutSha, ref: 'p8:transition:gull',
        entityId: 'gull', pageNumber: 8, quote: 'A synthetic departure sentence.' } });
    const dispatch = { version: 'vercel-qa-queue/v1' as const, deploymentId: 'dpl_syntheticSuccessor', policySha256: '5'.repeat(64) };
    const successor = buildSameOrderContinuationAuthority(original, grant, dispatch, Date.now(), {});
    const record = { authority: successor, parentCheckpoint: parent, actorId: 'synthetic_parent', grantSha256: canonicalHash(grant), deliveryFence: 2, dispatch };
    await s.db.atomicOperationReceipt.create({ data: { operationKey: sameOrderContinuationKey('synthetic_order', 1), orderId: 'synthetic_order',
      kind: SAME_ORDER_CONTINUATION_KIND, payloadHash: hashOperationPayload(record), result: { value: record } as any } });
    // The successor's own claim: the existing repair-review slot, only reservable because its record covers the spent cut.
    const reviewWire = { version: 'engine-site-responses/v1', step: 'prep_child_bound_repair_review', body: { synthetic: true } };
    const reviewCall = { step: reviewWire.step, wireSha256: canonicalHash(reviewWire), maximumMicroUsd: slot(reviewWire.step).maximumMicroUsd };
    await reserveEngineCall(s.db, { authority: successor, call: reviewCall });
    const reviewed = { wireSha256: reviewCall.wireSha256, completed: true, result: { usable: true, output: { supported: true }, raw: {}, estimatedMicroUsd: 99 } };
    const reviewId = await s.save(reviewed);
    await settleEngineCall(s.db, { authority: successor, step: reviewCall.step, wireSha256: reviewCall.wireSha256, receiptSha256: canonicalHash(reviewed),
      completed: true, estimatedMicroUsd: 99, privateResultAssetId: reviewId });
    const cp = parseEngineCheckpoint({ engineSite: { ...s.cp, authority: successor, sameOrderParentAuthorities: [original], calls: { ...s.cp.calls,
      [reviewCall.step]: { wireSha256: reviewCall.wireSha256, requestAssetId: await s.save({ authoritySha256: canonicalHash(successor), call: reviewCall, wire: reviewWire }),
        resultAssetId: reviewId, settled: true, polls: 0, deadlineAt: Date.now() + 60_000 } } } });
    const execute = vi.fn(() => { throw Error('provider_forbidden'); }), admitSaved = vi.fn();
    const plan = (step: string) => { const { wire, call } = s.jsonRecords.get(cp.calls[step].requestAssetId); return { wire, call, execute, admitSaved, requiredMs: 20_000 }; };
    producer.observe = async runtime => {
      await expect(runtime.call(plan('prep_child_bound_repair'))).rejects.toMatchObject({ code: 'engine_worker_saved_result_unusable', cause: { code: ENGINE_RESPONSES_OUTPUT_LIMIT } });
      await runtime.call(plan('prep_child_bound_repair_review'));
    };
    const context = { ...s.context, checkpoint: cp };
    await expect(admitEngineBookEvidence(s.db, s.storage, context)).resolves.toHaveLength(9);
    expect(admitSaved).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
    // Changed cut bytes (the typed flag removed under the same key) and the parent authority without the record both refuse.
    const tampered = { ...cut, result: { ...cut.result, responsesOutputLimit: undefined } };
    const tamperedId = await s.save(tampered);
    await expect(admitEngineBookEvidence(s.db, s.storage, { ...context, checkpoint: parseEngineCheckpoint({ engineSite: { ...cp,
      calls: { ...cp.calls, prep_child_bound_repair: { ...cp.calls.prep_child_bound_repair, resultAssetId: tamperedId } } } }) }))
      .rejects.toThrow('engine_readmission');
    await expect(admitEngineBookEvidence(s.db, s.storage, { ...context, checkpoint: parseEngineCheckpoint({ engineSite: { ...s.cp } }) }))
      .rejects.toThrow('engine_readmission');
  }, 120_000);
});