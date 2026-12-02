import { afterEach, describe, expect, it, vi } from 'vitest';
import { STORYBOARD_REFUSAL_REPAIR_VERSION } from '@/lib/personal-wizard/storyboard-repair';
import { PREPARATION_SLOTS } from '@/lib/personal-wizard/source-preparation-policy';
import { ENGINE_CURRENT_CUSTOMER_V11 } from '../current-engine-policy';
import { LOCAL_INITIAL_REPAIR_RESERVE_MICRO_USD } from '../local-trial-recovery-policy';

const stage = vi.hoisted(() => ({ prepare: vi.fn(), refusal: vi.fn() }));
vi.mock('../story-preparation', () => ({
  prepareEngineStoryboard: stage.prepare, engineStoryboardRefusal: stage.refusal,
  engineStoryboardSupported: (status: string) => ['review_supported', 'review_supported_with_notes'].includes(status),
}));
import { prepareEngineInitialStoryboards } from '../storyboard-initial-stage';
import { engineRefusalRepairAvailable, chainHasRefusalRepair } from '../storyboard-refusal-repair-policy';

afterEach(() => { vi.resetAllMocks(); });
const COMPILE = { selfCheckNames: true, stagingFields: true, selfCheckSourceSpans: true };
const slots = [{ id: 'initial_storyboard_repair_1', maximumMicroUsd: LOCAL_INITIAL_REPAIR_RESERVE_MICRO_USD },
  { id: 'initial_storyboard_repair_1_review', maximumMicroUsd: PREPARATION_SLOTS[1] }];
const authority = (extra: Record<string, unknown> = {}) => ({ purpose: 'customer', currentEngine: ENGINE_CURRENT_CUSTOMER_V11,
  storyboardRefusalRepairPolicy: STORYBOARD_REFUSAL_REPAIR_VERSION, budget: { steps: slots }, ...extra });
const runtime = (a = authority()) => ({ checkpoint: { authority: a } }) as never;
const board = (status: string, n: number, ranged = false) => ({ diagnostic: { status, storyboardDigest: `${n}`.repeat(64), rawReview: { review: n },
  storyboard: ranged ? { materialEvidenceSpans: { version: 'material-evidence-span-range/v1', ranges: [{ id: 'kite', from: 'p4:s2', to: 'p4:s5' }] } } : {} }, draft: { draft: n } });
const refused = Object.assign(Error('engine_storyboard_preparation_refused'), { marker: 'refused' });
const refusal = { draft: { refusedDraft: true }, sourceDigest: 'a'.repeat(64), code: 'storyboard_claim_basis_requirement_shape' };
const refusalInput = { refusal: STORYBOARD_REFUSAL_REPAIR_VERSION, parentSourceDigest: refusal.sourceDigest, draft: refusal.draft, code: refusal.code, parentCompile: COMPILE };
const prefixes = () => stage.prepare.mock.calls.map(c => c[4]);

describe('the current engine base storyboard stage with the bounded compile-refusal repair (storyboard-initial-stage)', () => {
  it('a refused first answer takes the first repair slot with the re-derivable input; a supported result ends the stage', async () => {
    stage.prepare.mockRejectedValueOnce(refused).mockResolvedValueOnce(board('review_supported', 1));
    stage.refusal.mockReturnValueOnce(refusal);
    const out = await prepareEngineInitialStoryboards(runtime(), {} as never, {} as never, {} as never);
    expect(prefixes()).toEqual(['initial', 'initial_repair_1']);
    expect(stage.refusal).toHaveBeenCalledWith(refused);
    expect(stage.prepare.mock.calls[1][6]).toEqual(refusalInput);
    expect(out).toEqual({ initial: board('review_supported', 1), initialRepair: refusalInput });
  });

  it('a held repair result gets the one remaining ordinary repair, chained to the refusal repair; never the first slot again', async () => {
    stage.prepare.mockRejectedValueOnce(refused).mockResolvedValueOnce(board('review_held', 1)).mockResolvedValueOnce(board('review_supported', 2));
    stage.refusal.mockReturnValueOnce(refusal);
    const out = await prepareEngineInitialStoryboards(runtime(), {} as never, {} as never, {} as never);
    expect(prefixes()).toEqual(['initial', 'initial_repair_1', 'initial_repair_2']);
    const ordinary = { parentStoryboardDigest: '1'.repeat(64), draft: { draft: 1 }, review: { review: 1 }, parentRepair: refusalInput, parentCompile: COMPILE };
    expect(stage.prepare.mock.calls[2][6]).toEqual(ordinary);
    expect(out.initialRepair).toEqual(ordinary);
    expect(chainHasRefusalRepair(out.initialRepair)).toBe(true);
    // Held again after that: the stage ends held (the caller's operator stop); no third repair, no reset.
    stage.prepare.mockReset();
    stage.prepare.mockRejectedValueOnce(refused).mockResolvedValueOnce(board('review_held', 1)).mockResolvedValueOnce(board('review_held', 2));
    stage.refusal.mockReturnValueOnce(refusal);
    expect((await prepareEngineInitialStoryboards(runtime(), {} as never, {} as never, {} as never)).initial.diagnostic.status).toBe('review_held');
    expect(prefixes()).toEqual(['initial', 'initial_repair_1', 'initial_repair_2']);
  });

  it('a refused repair result, a refusal it cannot name, or an order without the policy or its slots stops unchanged', async () => {
    const again = Error('engine_storyboard_preparation_refused');
    stage.prepare.mockRejectedValueOnce(refused).mockRejectedValueOnce(again);
    stage.refusal.mockReturnValueOnce(refusal);
    await expect(prepareEngineInitialStoryboards(runtime(), {} as never, {} as never, {} as never)).rejects.toBe(again);
    expect(prefixes()).toEqual(['initial', 'initial_repair_1']);
    expect(stage.refusal).toHaveBeenCalledTimes(1);
    for (const a of [authority({ storyboardRefusalRepairPolicy: undefined }), authority({ currentEngine: undefined }), authority({ purpose: 'test' }),
      authority({ budget: { steps: slots.slice(0, 1) } }), authority({ budget: { steps: [{ ...slots[0], maximumMicroUsd: 1 }, slots[1]] } })]) {
      stage.prepare.mockReset(); stage.refusal.mockReset();
      stage.prepare.mockRejectedValueOnce(refused); stage.refusal.mockReturnValue(refusal);
      expect(engineRefusalRepairAvailable(a as never)).toBe(false);
      await expect(prepareEngineInitialStoryboards(runtime(a as never), {} as never, {} as never, {} as never)).rejects.toBe(refused);
      expect(prefixes()).toEqual(['initial']);
      expect(stage.refusal).not.toHaveBeenCalled();
    }
    stage.prepare.mockReset(); stage.refusal.mockReset();
    stage.prepare.mockRejectedValueOnce(refused); stage.refusal.mockReturnValueOnce(undefined);
    await expect(prepareEngineInitialStoryboards(runtime(), {} as never, {} as never, {} as never)).rejects.toBe(refused);
    expect(prefixes()).toEqual(['initial']);
  });

  it('a held parent board that used a material evidence range is recompiled under that marker in the next repair; an unranged one is not', async () => {
    stage.prepare.mockResolvedValueOnce(board('review_held', 0, true)).mockResolvedValueOnce(board('review_held', 1)).mockResolvedValueOnce(board('review_supported', 2));
    await prepareEngineInitialStoryboards(runtime(authority({ storyboardRefusalRepairPolicy: undefined })), {} as never, {} as never, {} as never);
    const first = { parentStoryboardDigest: '0'.repeat(64), draft: { draft: 0 }, review: { review: 0 }, parentCompile: { ...COMPILE, materialEvidenceSpans: true } };
    expect(stage.prepare.mock.calls[1][6]).toEqual(first);
    expect(stage.prepare.mock.calls[2][6]).toEqual({ parentStoryboardDigest: '1'.repeat(64), draft: { draft: 1 }, review: { review: 1 }, parentRepair: first, parentCompile: COMPILE });
  });
  it('without a refusal: exactly the existing calls in the existing order (held plans get the two chained base repairs)', async () => {
    stage.prepare.mockResolvedValueOnce(board('review_held', 0)).mockResolvedValueOnce(board('review_held', 1)).mockResolvedValueOnce(board('review_supported', 2));
    const out = await prepareEngineInitialStoryboards(runtime(authority({ storyboardRefusalRepairPolicy: undefined })), {} as never, {} as never, {} as never);
    expect(prefixes()).toEqual(['initial', 'initial_repair_1', 'initial_repair_2']);
    const first = { parentStoryboardDigest: '0'.repeat(64), draft: { draft: 0 }, review: { review: 0 }, parentCompile: COMPILE };
    expect(stage.prepare.mock.calls[1][6]).toEqual(first);
    expect(stage.prepare.mock.calls[2][6]).toEqual({ parentStoryboardDigest: '1'.repeat(64), draft: { draft: 1 }, review: { review: 1 }, parentRepair: first, parentCompile: COMPILE });
    expect(out.initial.diagnostic.status).toBe('review_supported');
    expect(stage.refusal).not.toHaveBeenCalled();
    stage.prepare.mockReset();
    stage.prepare.mockResolvedValueOnce(board('review_supported', 0));
    expect(await prepareEngineInitialStoryboards(runtime(), {} as never, {} as never, {} as never)).toEqual({ initial: board('review_supported', 0), initialRepair: undefined });
    expect(prefixes()).toEqual(['initial']);
  });
});
