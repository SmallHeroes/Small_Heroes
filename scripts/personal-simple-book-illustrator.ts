/** The local worker's explicit opt-in audition adapter. No work runs on import. */
import path from 'node:path';
import { mkdirSync, readFileSync, lstatSync, openSync, writeFileSync, fsyncSync, closeSync } from 'node:fs';
import sharp from 'sharp';
import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';
import { z } from 'zod';
import { generateGPTImage, planGPTImageRequest } from '../lib/generate-image';
import { getCompanionById } from '../lib/companions';
import { PREVIEW_JUDGE_INSTRUCTION, previewQualityReviewSchema } from '../lib/local-preview-quality';
import { previewSha } from '../lib/local-story-preview';
import { evaluatePageChildResemblanceVision } from '../lib/generation-pipeline/page-child-resemblance-vision';
import { illustrateSimpleBook, illustratedBookHTML, illustratedAuditionApprovalSchema, referenceRoleContextSchema, REFERENCE_DESIGN_JUDGE_INSTRUCTION, type AuditionImage, SimpleIllustrationError } from '../lib/personal-wizard/simple-book-illustrations';
import { SimpleBookBudget } from '../lib/personal-wizard/simple-book-budget';
import { simpleBookReviewPolicy, type SimpleBookConfig } from '../lib/personal-wizard/simple-book-bridge';
import type { runSimpleWizardBook } from '../lib/personal-wizard/simple-book-flow';
import type { PersonalWizardOptions } from '../lib/personal-wizard/options';
import { exclusiveJson, exclusiveText, fencedText, realDirectory } from './personal-causal-trial-journal';
import { CAUSAL_MODELS } from './personal-causal-trial-adapters';
import { REFERENCE_STATE_JUDGE_ADDITION, simpleReferenceStateSchema, assertReferenceRoleOwnership, REFERENCE_OWNERSHIP_JUDGE_ADDITION } from '../lib/personal-wizard/simple-reference-designs';

const fail = (code: string): never => { throw new SimpleIllustrationError(code); };
const tokens = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export function auditionUsageCost(raw: unknown, kind: 'image' | 'astra' | 'sol' | 'identity'): number | null {
  const u = z.object({ input_tokens: tokens, output_tokens: tokens }).passthrough().safeParse(raw);
  if (!u.success || u.data.input_tokens + u.data.output_tokens === 0) return null;
  // Image input is conservatively ALL priced at $8/M; no cache or lower text-input discount.
  const longSol = kind === 'sol' && u.data.input_tokens > 272000;
  // Standard Sol 6.1 and 6.2 rates coincide: >272K input =>2x input,1.5x output. No cache discount in the order meter.
  // https://developers.openai.com/api/docs/models/gpt-6.2-sol
  return Math.ceil(u.data.input_tokens * (kind === 'image' ? 8 : kind === 'astra' ? 10 : kind === 'sol' ? longSol ? 4 : 2 : 2.5) +
    u.data.output_tokens * (kind === 'image' ? 30 : kind === 'astra' ? 50 : longSol ? 15 : 10));
}
/**
 * The claim maximum of one Sol pixel review (this judge's and the reviewed audition's). Official Sol calculator does not yet give a multiplier.
 * An explicit conservative USD0.60 admission slot, not an invented tokenizer bound or invoice hard cap.
 */
export const SOL_PIXEL_REVIEW_SLOT_MICRO_USD = 600000;
export function readAuditionApproval(config: SimpleBookConfig) {
  if (!config.illustratedAudition) return null;
  const raw = fencedText(config.illustratedAudition.approvalFile, 32000);
  if (previewSha(raw) !== config.illustratedAudition.approvalSha256) fail('simple_visual_approval_changed');
  return illustratedAuditionApprovalSchema.parse(JSON.parse(raw));
}
export function readAuditionImage(directory: string, image: AuditionImage) {
  if (!/^[a-z0-9_]+\.png$/.test(image.imageName)) fail('simple_image_path');
  realDirectory(directory); const file = path.join(directory, image.imageName), stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 20000000) fail('simple_image_file');
  const bytes = readFileSync(file); if (previewSha(bytes) !== image.imageSha) fail('simple_image_changed'); return bytes;
}
/** Same source-bound real-pixel adapter for book pages and the explicit diagnostic control. */
export function createSimpleBookPixelJudge(args: {
  config: Pick<SimpleBookConfig, 'reviewModel'>; directory: string; budget: Pick<SimpleBookBudget, 'run'>; key: () => string;
  assertCurrent: () => void; signal: AbortSignal; save: (name: string, value: unknown) => void;
}): Parameters<typeof illustrateSimpleBook>[0]['judge'] {
  const reviewPolicy = simpleBookReviewPolicy(args.config), selectedModel = args.config.reviewModel;
  const check = () => { if (args.signal.aborted) fail('simple_illustration_cancelled');
    if (args.config.reviewModel !== selectedModel) fail('simple_review_model_changed'); args.assertCurrent(); };
  const data = (image: AuditionImage) => `data:image/png;base64,${readAuditionImage(args.directory, image).toString('base64')}`;
  return async (step, candidate, context, contextSha, refs, predecessor) => {
    check(); const buffer = readAuditionImage(args.directory, candidate), meta = await sharp(buffer).metadata();
    const width = meta.width!, height = meta.height!, cw = Math.ceil(width * .7), ch = Math.ceil(height * .7);
    const crops = await Promise.all([[0, 0], [width - cw, 0], [0, height - ch], [width - cw, height - ch]].map(async ([left, top]) =>
      `data:image/png;base64,${(await sharp(buffer).extract({ left, top, width: cw, height: ch }).png().toBuffer()).toString('base64')}`));
    const imageURLs = [data(candidate), ...crops, ...refs.map(data), ...(predecessor ? [data(predecessor)] : [])];
    const roleScoped = context && typeof context === 'object' && 'version' in context && context.version === 'simple-reference-role-context/v1';
    const roleContext = roleScoped ? referenceRoleContextSchema.parse(context) : null;
    if (roleContext) assertReferenceRoleOwnership(roleContext.role, roleContext.design);
    const split = !!roleContext && !!roleContext.design && typeof roleContext.design === 'object' && 'referenceOwnership' in roleContext.design;
    if (roleContext?.inspectionReferenceRoles && (!split || predecessor || roleContext.inspectionReferenceRoles.length !== refs.length ||
        JSON.stringify(roleContext.inspectionReferenceRoles) !== JSON.stringify(['canonical_child', 'canonical_companion',
          ...(roleContext.role === 'locations' ? ['canonical_entities'] : []),
          ...(roleContext.role === 'locations' && refs.length === 4 ? ['supported_landmark_subset_not_complete_locations'] : [])]))) fail('simple_reference_inspection_roles');
    if (split && !roleContext?.inspectionReferenceRoles) fail('simple_reference_inspection_roles');
    const text = JSON.stringify({ candidateSha: candidate.imageSha, contextSha, context,
      imageRoles: ['candidate_complete', 'candidate_crop_top_left', 'candidate_crop_top_right', 'candidate_crop_bottom_left', 'candidate_crop_bottom_right',
        ...(roleContext?.inspectionReferenceRoles ?? refs.map((_, i) => `canonical_${['child', 'companion', 'entities', 'locations'][i]}`)), ...(predecessor ? ['prior_same_scene_comparison_not_authority'] : [])] });
    const stateAware = roleScoped && 'design' in context && context.design && typeof context.design === 'object' &&
      'referenceState' in context.design;
    if (stateAware) {
      if (!('role' in context) || context.role !== 'entities' && !(split && context.role === 'locations')) fail('simple_reference_state_scope');
      simpleReferenceStateSchema.parse((context.design as { referenceState: unknown }).referenceState);
    }
    const instructions = roleScoped ? REFERENCE_DESIGN_JUDGE_INSTRUCTION + (stateAware ? '\n' + REFERENCE_STATE_JUDGE_ADDITION : '') +
      (split ? '\n' + REFERENCE_OWNERSHIP_JUDGE_ADDITION : '') : PREVIEW_JUDGE_INSTRUCTION;
    const payload = { model: reviewPolicy.model, store: false, service_tier: 'default' as const, reasoning: { effort: 'medium' as const },
      instructions,
      input: [{ role: 'user' as const, content: [{ type: 'input_text' as const, text },
        ...imageURLs.map(image_url => ({ type: 'input_image' as const, image_url, detail: 'high' as const }))] }],
      max_output_tokens: 12000, text: { format: zodTextFormat(previewQualityReviewSchema, 'personal_audition_pixels') } };
    if (selectedModel && (imageURLs.length > 10 || Buffer.byteLength(text + instructions, 'utf8') > 104000)) fail('simple_pixel_input_limit');
    const maximumMicroUsd = selectedModel ? SOL_PIXEL_REVIEW_SLOT_MICRO_USD
      : (Buffer.byteLength(text + instructions, 'utf8') + imageURLs.length * 3001) * 10 + 12000 * 50;
    // The image and crops were prepared asynchronously: re-check before the claim, so nothing is claimed after a change during preparation.
    check();
    return args.budget.run(step, payload, maximumMicroUsd, async () => {
      check(); const client = new OpenAI({ apiKey: args.key(), baseURL: 'https://api.openai.com/v1', maxRetries: 0, logLevel: 'off' });
      const raw = await client.responses.create(payload, { signal: args.signal, timeout: 300000 });
      const estimatedMicroUsd = raw.model === reviewPolicy.model && raw.service_tier === 'default' ? auditionUsageCost(raw.usage, selectedModel ? 'sol' : 'astra') : null;
      const receipt = { raw, estimatedMicroUsd }; args.save(`${step}_provider`, receipt);
      if (raw.status !== 'completed' || raw.model !== reviewPolicy.model || raw.service_tier !== 'default' || !raw.output_text || !raw.usage || raw.usage.output_tokens > 12000)
        throw Object.assign(new SimpleIllustrationError('simple_pixel_provider_invalid'), { receipt });
      let value: ReturnType<typeof previewQualityReviewSchema.parse>;
      try { value = previewQualityReviewSchema.parse(JSON.parse(raw.output_text)); }
      catch { throw Object.assign(new SimpleIllustrationError('simple_pixel_schema'), { receipt }); }
      // Unchanged rule (the judgment is not used after a change during the call), now reported with its own cause; the receipt keeps the cost.
      try { check(); } catch (error) { throw Object.assign(error as object, { receipt }); }
      return { value, estimatedMicroUsd, receipt };
    });
  };
}
export async function runSimpleBookIllustrator(args: {
  config: SimpleBookConfig; directory: string; budget: SimpleBookBudget; key: () => string; assertCurrent: () => void;
  signal: AbortSignal; result: Awaited<ReturnType<typeof runSimpleWizardBook>>; request: unknown; options: PersonalWizardOptions;
  progress: Parameters<typeof illustrateSimpleBook>[0]['progress'];
  referenceRecovery?: { name: 'child' | 'entities' | 'locations'; bytes: Buffer; imageSha: string; context: unknown; review: unknown };
  referenceCheckpoint?: { child: { bytes: Buffer; imageSha: string; context: unknown; review: unknown }; entities: { bytes: Buffer; imageSha: string } };
  explicitReferenceTransport?: true;
  rebuildEntitiesFromDesign?: true;
  entityDesignAuthority?: { bytes: Buffer; imageSha: string; context: unknown; review: unknown };
  entityRepairReview?: unknown;
  stateAwareReferences?: true;
  splitReferenceRoles?: true;
}) {
  const approval = readAuditionApproval(args.config); if (!approval) fail('simple_visual_approval_missing');
  const directory = path.join(args.directory, 'illustrations'); mkdirSync(directory); realDirectory(directory);
  const check = () => { if (args.signal.aborted) fail('simple_illustration_cancelled'); args.assertCurrent(); readAuditionApproval(args.config); };
  const writeImage = async (name: string, bytes: Buffer) => {
    if (!/^[a-z0-9_]+\.png$/.test(name)) fail('simple_image_path');
    const meta = await sharp(bytes).metadata();
    if (meta.format !== 'png' || !meta.width || !meta.height || meta.width > 1536 || meta.height > 1536) fail('simple_image_dimensions');
    const fd = openSync(path.join(directory, name), 'wx'); try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
    return { imageName: name, imageSha: previewSha(bytes) };
  };
  check();
  const companion = getCompanionById((args.request as { companion: { id: string } }).companion.id);
  const cardImage = companion?.cardImage;
  if (!cardImage || !/^\/companions\/[a-z0-9_]+\/style01-sheets\/front\.png$/.test(cardImage)) return fail('simple_companion_reference');
  const companionImage = await writeImage('companion_reference.png', readFileSync(path.join(args.config.workspace, 'public', cardImage.slice(1))));
  const seed = args.referenceRecovery;
  if (seed && previewSha(seed.bytes) !== seed.imageSha) fail('simple_reference_recovery_image');
  const referenceRecovery = seed ? { name: seed.name, context: seed.context, review: seed.review,
    candidate: await writeImage('rejected_edit_input.png', seed.bytes) } : undefined;
  const checkpoint = args.referenceCheckpoint;
  if (checkpoint && (previewSha(checkpoint.child.bytes) !== checkpoint.child.imageSha || previewSha(checkpoint.entities.bytes) !== checkpoint.entities.imageSha))
    fail('simple_reference_checkpoint_image');
  const referenceCheckpoint = checkpoint ? {
    child: { name: 'child' as const, context: checkpoint.child.context, review: checkpoint.child.review,
      candidate: await writeImage('reference_child_checkpoint.png', checkpoint.child.bytes) },
    entities: await writeImage(args.entityRepairReview ? 'reference_entities_rejected.png' : args.rebuildEntitiesFromDesign ? 'reference_entities_discarded.png' : 'reference_entities_checkpoint.png', checkpoint.entities.bytes),
  } : undefined;
  const subset = args.entityDesignAuthority;
  if (subset && previewSha(subset.bytes) !== subset.imageSha) fail('simple_entity_authority_image');
  const entityDesignAuthority = subset ? { context: subset.context, review: subset.review,
    candidate: await writeImage('reference_entity_authority.png', subset.bytes) } : undefined;
  const data = (image: AuditionImage) => `data:image/png;base64,${readAuditionImage(directory, image).toString('base64')}`;
  const save = (name: string, value: unknown) => exclusiveJson(path.join(args.directory, `${name}.json`), value);
  const render: Parameters<typeof illustrateSimpleBook>[0]['render'] = async (step, prompt, refs, mode, roles) => {
    check(); const bytes = refs.map(r => readAuditionImage(directory, r));
    const input = { finalPrompt: prompt, referenceImages: refs.map(r => path.join(directory, r.imageName)), referenceMode: mode,
      ...(roles ? { referenceRoles: roles } : {}),
      requireReferenceEdit: refs.length > 0, quality: 'low' as const, size: '1024x1024' as const, modelOverride: 'gpt-image-2',
      signal: args.signal, requestTimeoutMs: 180000 };
    const plan = planGPTImageRequest(input, { defaultQuality: 'low', defaultModel: 'gpt-image-2', maxReferences: 4 });
    if (plan.referenceCountPassed !== refs.length) fail('simple_reference_truncated');
    const owned = args.config.actorOwnedAppearance === true;
    if (owned && (plan.bodyWithoutBinaryImage.model !== 'gpt-image-2' || plan.bodyWithoutBinaryImage.quality !== 'low' ||
        plan.bodyWithoutBinaryImage.size !== '1024x1024' || plan.bodyWithoutBinaryImage.n !== 1)) fail('simple_image_price_contract');
    const wire = { body: plan.bodyWithoutBinaryImage, mode: plan.apiMode, references: refs,
      ...(plan.referenceRoles ? { referenceRoles: plan.referenceRoles } : {}),
      retries: 0, deadlineMs: 180000, pricing: 'image_input_8_output_30_conservative_no_cache',
      ...(owned ? { outputReservationTokens: 8192, policy: 'one_low_1024_owned_audition' } : {}) };
    // Legacy reservation unchanged. For the explicitly owned ONE LOW1024 image:
    // official output costs LOW$0.006, even HIGH$0.211 (=~7033 tokens at$30/M).
    // Reserve8192 output tokens, retaining the conservative8192 input/reference.
    // Real usage is still enforced; no model/quality/output/USD12 ceiling change.
    // https://developers.openai.com/api/docs/guides/image-generation#calculating-costs
    const maximumMicroUsd = Buffer.byteLength(plan.finalPrompt, 'utf8') * 8 + refs.length * 8192 * 8 + (owned ? 8192 : 32768) * 30;
    return args.budget.run(step, wire, maximumMicroUsd, async () => {
      let raw: unknown = null;
      try {
        const image = await generateGPTImage({ ...input, apiKey: args.key(), exactReferenceBytes: bytes,
          observeProviderResponse: response => { raw = response; save(`${step}_provider`, response); } });
        const cost = auditionUsageCost(image.usage, 'image');
        if (owned && (image.model !== 'gpt-image-2' || image.fallbackUsed)) throw Object.assign(new SimpleIllustrationError('simple_image_model'), { receipt: { raw, estimatedMicroUsd: null } });
        if (owned) { const metadata = await sharp(image.buffer).metadata();
          if (metadata.width !== 1024 || metadata.height !== 1024) throw Object.assign(new SimpleIllustrationError('simple_image_dimensions'), { receipt: { raw, estimatedMicroUsd: cost } }); }
        const candidate = await writeImage(`${step}.png`, image.buffer); check();
        return { value: candidate, estimatedMicroUsd: cost,
          receipt: { raw, estimatedMicroUsd: cost, model: image.model, refsRequested: image.referenceCountRequested, refsPassed: image.referenceCountPassed, candidate } };
      } catch (error) {
        const usage = raw && typeof raw === 'object' && 'usage' in raw ? raw.usage : null;
        throw Object.assign(new SimpleIllustrationError('simple_image_provider_failed'), {
          receipt: error && typeof error === 'object' && 'receipt' in error ? error.receipt : { raw, estimatedMicroUsd: auditionUsageCost(usage, 'image') } });
      }
    });
  };
  const judge = createSimpleBookPixelJudge({ config: args.config, directory, budget: args.budget, key: args.key,
    assertCurrent: check, signal: args.signal, save });
  const identity: Parameters<typeof illustrateSimpleBook>[0]['identity'] = async (step, child, candidate) => {
    check();
    let transportError: unknown = null;
    const result = await evaluatePageChildResemblanceVision({ referenceImageUrl: data(child), candidateImageUrl: data(candidate), threshold: .7,
      model: 'gpt-4o', apiKey: 'credential-is-injected-only-after-claim', maxRetries: 0, shouldStartAttempt: () => !args.signal.aborted,
      fetchImpl: async (url, init) => {
        check(); const wire = JSON.parse(String(init!.body));
        return args.budget.run(step, wire, 50000, async () => {
          const response = await fetch(url, { ...init, signal: AbortSignal.any([args.signal, init!.signal!]),
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${args.key()}` } });
          const raw = await response.clone().json() as { model?: string; usage?: { prompt_tokens: number; completion_tokens: number } };
          const knownModel = ['gpt-4o', 'gpt-4o-2024-08-06', 'gpt-4o-2024-11-20'].includes(raw.model ?? '');
          const estimatedMicroUsd = auditionUsageCost(knownModel && raw.usage ? { input_tokens: raw.usage.prompt_tokens, output_tokens: raw.usage.completion_tokens } : null, 'identity');
          const receipt = { raw, estimatedMicroUsd, status: response.status }; save(`${step}_provider`, receipt);
          if (!response.ok || !knownModel || !raw.usage || raw.usage.completion_tokens > 180) throw Object.assign(new SimpleIllustrationError('simple_identity_provider_failed'), { receipt });
          return { value: response, estimatedMicroUsd, receipt };
        }).catch(error => { transportError = error; throw error; });
      } });
    if (transportError) throw transportError;
    return result;
  };
  const manifest = await illustrateSimpleBook({ result: args.result, request: args.request, options: args.options, seed: args.config.seed,
    approval, childDesign: args.config.illustratedAudition!.childDesign, companion: companionImage, signal: args.signal,
    actorOwnedAppearance: args.config.actorOwnedAppearance,
    referenceRecovery,
    ...(referenceCheckpoint ? { roleScopedReferences: true as const, referenceCheckpoint } : {}),
    ...(args.explicitReferenceTransport ? { explicitReferenceTransport: true as const } : {}),
    ...(args.rebuildEntitiesFromDesign ? { rebuildEntitiesFromDesign: true as const } : {}),
    ...(entityDesignAuthority ? { entityDesignAuthority } : {}),
    ...(args.entityRepairReview ? { entityRepairReview: args.entityRepairReview } : {}),
    ...(args.stateAwareReferences ? { stateAwareReferences: true } : {}),
    ...(args.splitReferenceRoles ? { splitReferenceRoles: true } : {}),
    render, judge, identity, save, progress: args.progress });
  exclusiveText(path.join(args.directory, 'book.html'), illustratedBookHTML(manifest, (imageName, imageSha) => data({ imageName, imageSha })));
  return manifest;
}
