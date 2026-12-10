import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  EXTRA_IMAGE_MODELS_ENV,
  getExtraImageModels,
  parseExtraImageModels,
} from '../extraImageModels';

const validSpec = {
  displayName: 'Nano Banana 3',
  id: 'gemini-nano-banana-3',
  preset: 'nanoBanana2',
  pricePerImage: 0.0336,
  provider: 'aihubmix',
  releasedAt: '2026-12-08',
  resolution: ['1K', '2K', '4K'],
};

describe('parseExtraImageModels', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env[EXTRA_IMAGE_MODELS_ENV];
  });

  it('returns an empty list when the variable is unset or blank', () => {
    expect(parseExtraImageModels()).toEqual([]);
    expect(parseExtraImageModels('   ')).toEqual([]);
  });

  it('turns a spec into a `:image` card with preset parameters and pricing', () => {
    const cards = parseExtraImageModels(JSON.stringify([validSpec]));

    expect(cards).toHaveLength(1);

    const [card] = cards;
    expect(card.id).toBe('gemini-nano-banana-3:image');
    expect(card.type).toBe('image');
    expect(card.providerId).toBe('aihubmix');
    expect(card.displayName).toBe('Nano Banana 3');
    expect(card.enabled).toBe(true);
    expect(card.releasedAt).toBe('2026-12-08');

    // Preset supplies the aspect ratios, the explicit list overrides the resolution.
    expect((card.parameters as Record<string, unknown>).aspectRatio).toBeDefined();
    expect((card.parameters as Record<string, unknown>).resolution).toEqual({
      default: '1K',
      enum: ['1K', '2K', '4K'],
    });

    expect(card.pricing?.approximatePricePerImage).toBe(0.0336);
    expect(card.pricing?.units).toEqual([]);
  });

  it('does not double the suffix when the id already ends with `:image`', () => {
    const [card] = parseExtraImageModels(
      JSON.stringify([{ ...validSpec, id: 'gemini-nano-banana-2.1:image' }]),
    );

    expect(card.id).toBe('gemini-nano-banana-2.1:image');
  });

  it('skips entries without provider or id', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cards = parseExtraImageModels(
      JSON.stringify([validSpec, { id: 'no-provider' }, { provider: 'aihubmix' }, 42]),
    );

    expect(cards).toHaveLength(1);
    expect(cards[0].id).toBe('gemini-nano-banana-3:image');
  });

  it('falls back to the default parameter preset for an unknown preset name', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const [card] = parseExtraImageModels(
      JSON.stringify([{ ...validSpec, preset: 'not-a-preset' }]),
    );

    expect((card.parameters as Record<string, unknown>).prompt).toBeDefined();
  });

  it('ignores invalid JSON instead of throwing', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(parseExtraImageModels('{not json')).toEqual([]);
    expect(parseExtraImageModels(JSON.stringify({ provider: 'aihubmix' }))).toEqual([]);
  });
});

describe('getExtraImageModels', () => {
  afterEach(() => {
    delete process.env[EXTRA_IMAGE_MODELS_ENV];
  });

  it('reads and caches the value from the environment', () => {
    process.env[EXTRA_IMAGE_MODELS_ENV] = JSON.stringify([validSpec]);

    const first = getExtraImageModels();
    const second = getExtraImageModels();

    expect(first).toHaveLength(1);
    // Same array instance proves the parse result is cached, not re-read per call.
    expect(second).toBe(first);
  });
});
