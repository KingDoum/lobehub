import type * as ModelBankModule from 'model-bank';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { genServerAiProvidersConfig } from '../genServerAiProviderConfig';

vi.mock('model-bank', async (importOriginal) => {
  const actual = await importOriginal<typeof ModelBankModule>();
  return { ...actual };
});

vi.mock('@/envs/llm', () => ({
  getLLMConfig: vi.fn(() => ({ ENABLED_AIHUBMIX: true })),
}));

vi.mock('@/utils/server/parseModels', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    extractEnabledModels: vi.fn(async (providerId: string, modelString?: string) => {
      if (!modelString) return;
      return [`${providerId}-model-1`];
    }),
    // Real implementation returns `undefined` when no model string is configured.
    transformToAiModelList: vi.fn(async (params: { defaultModels?: unknown }) => params.defaultModels),
  };
});

const EXTRA_SPEC = {
  displayName: 'Nano Banana 3',
  id: 'gemini-nano-banana-3',
  preset: 'nanoBanana2',
  pricePerImage: 0.0336,
  provider: 'aihubmix',
  resolution: ['1K', '2K', '4K'],
};

const clearEnv = () => {
  delete process.env.AIHUBMIX_MODEL_LIST;
  delete process.env.LOBE_EXTRA_IMAGE_MODELS;
};

// P-19: the env-declared card has to land in the list the creation page reads.
describe('genServerAiProvidersConfig P-19 extra image models', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearEnv();
  });

  afterEach(() => {
    clearEnv();
  });

  it('appends the env card to serverModelLists and leaves an absent allowlist absent', async () => {
    const { ModelProvider } = await import('model-bank');
    process.env.LOBE_EXTRA_IMAGE_MODELS = JSON.stringify([EXTRA_SPEC]);

    const result = await genServerAiProvidersConfig({}, [ModelProvider.AiHubMix]);
    const lists = result.aihubmix.serverModelLists ?? [];

    const card = lists.find((model) => model.id === 'gemini-nano-banana-3:image');
    expect(card).toBeDefined();
    expect(card?.type).toBe('image');
    expect(card?.providerId).toBe('aihubmix');
    // `undefined` means "no allowlist": turning it into an array would enable only this model.
    expect(result.aihubmix.enabledModels).toBeUndefined();
  });

  it('appends the card id when an allowlist already exists', async () => {
    const { ModelProvider } = await import('model-bank');
    process.env.AIHUBMIX_MODEL_LIST = 'some-other-model';
    process.env.LOBE_EXTRA_IMAGE_MODELS = JSON.stringify([EXTRA_SPEC]);

    const result = await genServerAiProvidersConfig({}, [ModelProvider.AiHubMix]);

    // The existing allowlist entries survive untouched; the env card is appended.
    expect(result.aihubmix.enabledModels).toEqual([
      'aihubmix-model-1',
      'gemini-nano-banana-3:image',
    ]);
  });

  it('keeps the env card when the model string makes serverModelLists undefined', async () => {
    const { ModelProvider } = await import('model-bank');
    const parseModels = await import('@/utils/server/parseModels');
    vi.mocked(parseModels.transformToAiModelList).mockResolvedValueOnce(undefined);

    process.env.LOBE_EXTRA_IMAGE_MODELS = JSON.stringify([EXTRA_SPEC]);

    const result = await genServerAiProvidersConfig({}, [ModelProvider.AiHubMix]);

    expect(
      (result.aihubmix.serverModelLists ?? []).some(
        (model) => model.id === 'gemini-nano-banana-3:image',
      ),
    ).toBe(true);
  });

  it('does not duplicate an id that a built-in card already registers', async () => {
    const { ModelProvider } = await import('model-bank');
    process.env.LOBE_EXTRA_IMAGE_MODELS = JSON.stringify([
      { id: 'gemini-3.1-flash-lite-image', provider: 'aihubmix' },
    ]);

    const result = await genServerAiProvidersConfig({}, [ModelProvider.AiHubMix]);

    const ids = (result.aihubmix.serverModelLists ?? []).map((model) => model.id);
    expect(ids.filter((id) => id === 'gemini-3.1-flash-lite-image:image')).toHaveLength(1);
  });

  it('ignores a malformed env value', async () => {
    const { ModelProvider } = await import('model-bank');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.LOBE_EXTRA_IMAGE_MODELS = '{broken';

    const result = await genServerAiProvidersConfig({}, [ModelProvider.AiHubMix]);

    expect(
      result.aihubmix.serverModelLists?.some((model) => model.id === 'gemini-nano-banana-3:image'),
    ).toBe(false);
    expect(result.aihubmix.enabledModels).toBeUndefined();
  });
});
