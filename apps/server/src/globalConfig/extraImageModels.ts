import type { AiFullModelCard, ModelParamsSchema, Pricing } from 'model-bank';
import {
  gptImage2Schema,
  nanoBanana2LiteParameters,
  nanoBanana2Parameters,
  nanoBananaParameters,
  nanoBananaProParameters,
} from 'model-bank';

/**
 * Fork patch P-19: image models declared by environment variable.
 *
 * Every new upstream image model used to need a code change plus a rebuild. This reads
 * `LOBE_EXTRA_IMAGE_MODELS` instead, so adding a model becomes "edit env + restart".
 *
 * Format is a JSON array:
 *
 * ```json
 * [{"provider":"aihubmix","id":"gemini-nano-banana-3","displayName":"Nano Banana 3",
 *   "preset":"nanoBanana2","resolution":["1K","2K","4K"],"releasedAt":"2026-12-08",
 *   "pricePerImage":0.0336}]
 * ```
 *
 * `id` is the upstream model id; the card is registered as `<id>:image`, the suffix image
 * runtimes strip before calling the provider.
 */
export const EXTRA_IMAGE_MODELS_ENV = 'LOBE_EXTRA_IMAGE_MODELS';

/**
 * Resolved lazily: `model-bank` gets fully mocked in some tests, so evaluating the preset table at
 * module load would crash on import for modules that never build a card.
 */
let presets: Record<string, ModelParamsSchema> | undefined;

const getPresets = (): Record<string, ModelParamsSchema> => {
  presets ??= {
    gptImage2: gptImage2Schema,
    nanoBanana: nanoBananaParameters,
    nanoBanana2: nanoBanana2Parameters,
    nanoBanana2Lite: nanoBanana2LiteParameters,
    nanoBananaPro: nanoBananaProParameters,
  };

  return presets;
};

export interface ExtraImageModelSpec {
  aspectRatio?: string[];
  displayName?: string;
  enabled?: boolean;
  id: string;
  parameters?: ModelParamsSchema;
  preset?: string;
  pricePerImage?: number;
  pricing?: Pricing;
  provider: string;
  releasedAt?: string;
  resolution?: string[];
}

/**
 * `AiFullModelCard` describes a card from inside a provider, so it carries no provider id.
 * These cards come from one flat env list and need it to be routed; it is stripped again before
 * the card joins `serverModelLists`.
 */
export interface ExtraImageModelCard extends AiFullModelCard {
  providerId: string;
}

const firstOrDefault = (list: string[]): string => list[0] ?? '';

const buildParameters = (spec: ExtraImageModelSpec): ModelParamsSchema => {
  const base =
    spec.parameters ??
    (spec.preset ? getPresets()[spec.preset] : undefined) ??
    nanoBanana2Parameters;

  return {
    ...base,
    ...(spec.aspectRatio?.length && {
      aspectRatio: {
        default: firstOrDefault(spec.aspectRatio),
        enum: spec.aspectRatio,
      },
    }),
    ...(spec.resolution?.length && {
      resolution: {
        default: firstOrDefault(spec.resolution),
        enum: spec.resolution,
      },
    }),
  };
};

const buildPricing = (spec: ExtraImageModelSpec): Pricing | undefined => {
  if (spec.pricing) return spec.pricing;

  if (typeof spec.pricePerImage === 'number')
    return { approximatePricePerImage: spec.pricePerImage, units: [] };

  return undefined;
};

const toModelCard = (raw: unknown): ExtraImageModelCard | undefined => {
  if (!raw || typeof raw !== 'object') return;

  const spec = raw as ExtraImageModelSpec;
  if (typeof spec.provider !== 'string' || !spec.provider.trim()) return;
  if (typeof spec.id !== 'string' || !spec.id.trim()) return;

  const baseId = spec.id.trim().replace(/:image$/, '');
  const pricing = buildPricing(spec);

  return {
    displayName: spec.displayName?.trim() || baseId,
    enabled: spec.enabled ?? true,
    id: `${baseId}:image`,
    parameters: buildParameters(spec),
    providerId: spec.provider.trim(),
    type: 'image',
    ...(spec.releasedAt && { releasedAt: spec.releasedAt }),
    ...(pricing && { pricing }),
  };
};

export const parseExtraImageModels = (raw?: string): ExtraImageModelCard[] => {
  if (!raw?.trim()) return [];

  try {
    const parsed: unknown = JSON.parse(raw);

    if (!Array.isArray(parsed)) {
      console.error(`[${EXTRA_IMAGE_MODELS_ENV}] expected a JSON array, got ${typeof parsed}`);
      return [];
    }

    const cards = parsed.map((item) => toModelCard(item)).filter(Boolean) as ExtraImageModelCard[];

    if (cards.length !== parsed.length)
      console.warn(`[${EXTRA_IMAGE_MODELS_ENV}] skipped ${parsed.length - cards.length} invalid entries`);

    return cards;
  } catch (error) {
    console.error(`[${EXTRA_IMAGE_MODELS_ENV}] invalid JSON, ignored`, error);
    return [];
  }
};

/** Parsed once per process, and re-parsed only when the raw value changes. */
let cache: { models: ExtraImageModelCard[]; raw: string | undefined } = {
  models: [],
  raw: undefined,
};

export const getExtraImageModels = (): ExtraImageModelCard[] => {
  const raw = process.env[EXTRA_IMAGE_MODELS_ENV];
  if (cache.raw === raw) return cache.models;

  const models = parseExtraImageModels(raw);
  cache = { models, raw };
  return models;
};
