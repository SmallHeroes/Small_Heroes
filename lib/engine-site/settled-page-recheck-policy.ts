import { z } from 'zod';
import { AUDITION_PIXEL_OUTPUT_LIMIT } from '@/lib/personal-wizard/saved-page-recovery-policy';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const nativePageRecheckStep = (step: string) => /^page_([0-8])_([012])_qa2$/.exec(step);
export const settledPageRecheckBindingSchema = z.object({
  step: z.string().refine(step => !!nativePageRecheckStep(step)),
  wireSha256: digest,
  resultAssetId: z.string().uuid(),
  pageAssetId: z.string().uuid(),
}).strict();
export type SettledPageRecheckBinding = z.infer<typeof settledPageRecheckBindingSchema>;

export const settledPageRecheckSchema = settledPageRecheckBindingSchema.extend({
  recoveryError: z.enum(['engine_worker_provider_result_unusable', 'engine_worker_saved_result_unusable', AUDITION_PIXEL_OUTPUT_LIMIT]),
}).strict();
export type SettledPageRecheck = z.infer<typeof settledPageRecheckSchema>;

type RecheckCheckpoint = {
  calls: Record<string, { settled: boolean; wireSha256: string; resultAssetId?: string } | undefined>;
  outputs: Record<string, string | undefined>;
};

export function pageRecheckMatchesCheckpoint(checkpoint: RecheckCheckpoint, binding: SettledPageRecheckBinding) {
  const frame = nativePageRecheckStep(binding.step)?.[1];
  const call = checkpoint.calls[binding.step];
  return frame !== undefined && checkpoint.outputs[`native_page_${frame}`] === binding.pageAssetId &&
    call?.settled === true && call.wireSha256 === binding.wireSha256 && call.resultAssetId === binding.resultAssetId;
}
