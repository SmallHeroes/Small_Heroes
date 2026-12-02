import { describe, expect, it, vi } from 'vitest';
import { authority } from './fixtures';
import { authorityDigest, engineOrderAuthoritySchema } from '../contract';
import { ENGINE_RESPONSE_SCHEMA_POLICY } from '../response-schema';
import { ENGINE_SOURCE_CONCURRENCY_POLICY, engineCompanionScaleUnconfigured, enginePreparationContracts, engineStoryboardContracts } from '../storyboard-concurrency-policy';
import { companionScaleAuthority, companionScaleConfigured } from '@/lib/personal-wizard/companion-scale-authority';
import { resolvePersonalWizardOptions } from '@/lib/personal-wizard/options';
import { PREPARATION_CONTRACTS } from '@/lib/personal-wizard/source-preparation-contracts';
import { prepareEngineResponse } from '../provider-plans';

const prospective = () => ({ ...authority(), purpose: 'test' as const,
  responseSchemaPolicy: ENGINE_RESPONSE_SCHEMA_POLICY, storyboardConcurrencyPolicy: ENGINE_SOURCE_CONCURRENCY_POLICY });

describe('hosted companion scale: approved range strict, offered companion without a range continues unconfigured', () => {
  const offered = (id: string, menu: readonly string[] = [id]) => ({ request: { companion: { id } }, options: { companions: menu.map(c => ({ id: c })) } });
  it.each(['bunny_ometz', 'elephant_momo'])('%s has an approved range: the exact strict contract', id => {
    expect(companionScaleConfigured(id)).toBe(true);
    expect(engineStoryboardContracts(authority(), offered(id))).toBe(PREPARATION_CONTRACTS);
    expect(engineCompanionScaleUnconfigured(authority(), offered(id))).toBe(false);
  });
  it('an offered companion with no range drops only the scale contract on a customer order; nothing else changes', () => {
    expect(companionScaleConfigured('lion_shaket')).toBe(false);
    expect(() => companionScaleAuthority('lion_shaket')).toThrow('personal_storyboard_companion_scale_unavailable');
    const { companionScale: _dropped, ...rest } = PREPARATION_CONTRACTS.engineContinuity;
    expect(engineStoryboardContracts(authority(), offered('lion_shaket'))).toEqual({ ...PREPARATION_CONTRACTS, engineContinuity: rest });
    expect(engineCompanionScaleUnconfigured(authority(), offered('lion_shaket'))).toBe(true);
  });
  it('a companion the order menu did not offer, or no companion, keeps failing closed', () => {
    expect(engineStoryboardContracts(authority(), offered('lion_shaket', ['bunny_ometz']))).toBe(PREPARATION_CONTRACTS);
    expect(engineStoryboardContracts(authority(), { request: {}, options: { companions: [{ id: 'lion_shaket' }] } })).toBe(PREPARATION_CONTRACTS);
    expect(engineStoryboardContracts(authority(), { request: { companion: { id: 'lion_shaket' } } })).toBe(PREPARATION_CONTRACTS);
  });
  it('explicit test (local) authority stays strict even for an offered companion without a range', () => {
    expect(engineStoryboardContracts(prospective(), offered('lion_shaket')).engineContinuity).toHaveProperty('companionScale', true);
    expect(engineCompanionScaleUnconfigured(prospective(), offered('lion_shaket'))).toBe(false);
  });
  it('every companion the Wizard offers today resolves to a usable contract: an approved range, or explicitly unconfigured', () => {
    const menu = resolvePersonalWizardOptions().companions.map(c => c.id);
    expect(menu.length).toBeGreaterThan(0);
    for (const id of menu) {
      const contracts = engineStoryboardContracts(authority(), offered(id, menu));
      if (companionScaleConfigured(id)) { expect(contracts.engineContinuity).toHaveProperty('companionScale', true); expect(companionScaleAuthority(id).companionId).toBe(id); }
      else expect(contracts.engineContinuity).not.toHaveProperty('companionScale');
    }
  });
});

describe('explicit prospective engine concurrency authority, no spending', () => {
  it('returns the exact historical preparation object without opt-in', () => {
    expect(enginePreparationContracts(authority())).toBe(PREPARATION_CONTRACTS);
    expect(engineOrderAuthoritySchema.parse(authority())).toEqual(authority());
    expect(enginePreparationContracts(authority()).engineContinuity).not.toHaveProperty('sourceConcurrency');
  });
  it('adds only the declared contract under test authority and binds it in the authority digest', () => {
    const a = prospective(), before = { ...a, storyboardConcurrencyPolicy: undefined };
    expect(engineOrderAuthoritySchema.parse(a)).toEqual(a);
    expect(enginePreparationContracts(a)).toEqual({ ...PREPARATION_CONTRACTS,
      engineContinuity: { ...PREPARATION_CONTRACTS.engineContinuity, sourceConcurrency: true } });
    expect(authorityDigest(a)).not.toBe(authorityDigest(before));
    expect(enginePreparationContracts(a).engineContinuity.materialFunction).toBe(true);
    expect(enginePreparationContracts(a).engineContinuity.companionScale).toBe(true);
  });
  it.each(['customer', 'absent_schema_policy', 'unknown_policy'])('refuses %s rather than upgrading an old grant', kind => {
    const a: any = prospective();
    if (kind === 'customer') a.purpose = 'customer';
    if (kind === 'absent_schema_policy') delete a.responseSchemaPolicy;
    if (kind === 'unknown_policy') a.storyboardConcurrencyPolicy = 'future-policy';
    expect(() => engineOrderAuthoritySchema.parse(a)).toThrow();
  });
  it('rejects a wire changed during the dispatch await, before key or supplied transport access', async () => {
    const a = prospective(), fetch = vi.fn(), openAIKey = vi.fn(() => 'SYNTHETIC_ONLY');
    const plan = prepareEngineResponse(a, 'page_0_0_qa', { model: 'gpt-6.1-sol', store: false, service_tier: 'default',
      reasoning: { effort: 'medium' }, instructions: 'Synthetic', input: 'Synthetic', max_output_tokens: 1,
      text: { format: { type: 'json_schema', strict: true, name: 'synthetic', schema: { type: 'object', properties: {}, additionalProperties: false, required: [] } } } },
      x => x, { fetch, openAIKey, anthropicKey: vi.fn() } as any);
    await expect(plan.execute(undefined, new AbortController().signal, async () => {
      (plan.wire as any).authoritySha256 = authorityDigest({ ...a, storyboardConcurrencyPolicy: undefined });
    })).rejects.toThrow('engine_provider_plan_changed');
    expect(fetch).not.toHaveBeenCalled(); expect(openAIKey).not.toHaveBeenCalled();
  });
});
