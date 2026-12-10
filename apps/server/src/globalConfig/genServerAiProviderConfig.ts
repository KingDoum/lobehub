import { type ProviderConfig } from '@lobechat/types';
import * as AiModels from 'model-bank';
import { type AiFullModelCard, type LobeDefaultAiModelListItem, ModelProvider } from 'model-bank';

import { loadModels } from '@/business/client/model-bank/loadModels';
import { getLLMConfig } from '@/envs/llm';
import { extractEnabledModels, transformToAiModelList } from '@/utils/server/parseModels';

import { getExtraImageModels } from './extraImageModels';

export interface ProviderSpecificConfig {
  enabled?: boolean;
  enabledKey?: string;
  fetchOnClient?: boolean;
  modelListKey?: string;
  withDeploymentName?: boolean;
}

const groupModelsByProvider = (models: LobeDefaultAiModelListItem[]) =>
  models.reduce<Record<string, AiFullModelCard[]>>((map, model) => {
    const providerModels = map[model.providerId] ?? [];
    providerModels.push(model);
    map[model.providerId] = providerModels;
    return map;
  }, {});

export const genServerAiProvidersConfig = async (
  specificConfig: Record<any, ProviderSpecificConfig>,
  providers: ModelProvider[] = Object.values(ModelProvider),
  models?: LobeDefaultAiModelListItem[],
) => {
  const llmConfig = getLLMConfig() as Record<string, any>;
  const allModels = models ?? (await loadModels());
  const builtinModels = groupModelsByProvider(allModels);
  const staticModels = AiModels as unknown as Record<string, AiFullModelCard[] | undefined>;

  // Process only the requested providers, sharing one catalog snapshot.
  const providerConfigs = await Promise.all(
    providers.map(async (provider) => {
      const providerUpperCase = provider.toUpperCase();
      const hasStaticModels = Object.hasOwn(staticModels, provider);
      const staticProviderModels = hasStaticModels ? staticModels[provider] : undefined;
      const aiModels = builtinModels[provider] ?? staticProviderModels ?? [];

      if (provider !== ModelProvider.LobeHub && !hasStaticModels)
        throw new Error(
          `Provider [${provider}] not found in aiModels, please make sure you have exported the provider in the \`aiModels/index.ts\``,
        );

      const providerConfig = specificConfig[provider as keyof typeof specificConfig] || {};
      const modelString =
        process.env[providerConfig.modelListKey ?? `${providerUpperCase}_MODEL_LIST`];

      // Process extractEnabledModels and transformToAiModelList concurrently
      const [enabledModels, serverModelLists] = await Promise.all([
        extractEnabledModels(
          provider,
          modelString,
          providerConfig.withDeploymentName || false,
          allModels,
        ),
        transformToAiModelList({
          builtinModels: allModels,
          defaultModels: aiModels || [],
          modelString,
          providerId: provider,
          withDeploymentName: providerConfig.withDeploymentName || false,
        }),
      ]);

      // P-19: append image cards declared through `LOBE_EXTRA_IMAGE_MODELS`. They are added to
      // `serverModelLists` (the list the creation page reads) and, only when an allowlist already
      // exists, to `enabledModels` — appending to an `undefined` allowlist would turn it into a
      // one-model allowlist.
      const extraImageModels = getExtraImageModels().filter(
        (model) => model.providerId === provider,
      );
      const mergedServerModelLists = extraImageModels.length
        ? [
            ...new Map(
              [...(serverModelLists ?? aiModels ?? []), ...extraImageModels].map((model) => [
                model.id,
                model,
              ]),
            ).values(),
          ]
        : serverModelLists;
      const mergedEnabledModels =
        enabledModels && extraImageModels.length
          ? [...new Set([...enabledModels, ...extraImageModels.map((model) => model.id)])]
          : enabledModels;

      return {
        config: {
          enabled:
            typeof providerConfig.enabled !== 'undefined'
              ? providerConfig.enabled
              : llmConfig[providerConfig.enabledKey || `ENABLED_${providerUpperCase}`],
          enabledModels: mergedEnabledModels,
          serverModelLists: mergedServerModelLists,
          ...(providerConfig.fetchOnClient !== undefined && {
            fetchOnClient: providerConfig.fetchOnClient,
          }),
        },
        provider,
      };
    }),
  );

  // Convert the results to an object
  const config = {} as Record<string, ProviderConfig>;
  for (const { provider, config: providerConfig } of providerConfigs) {
    config[provider] = providerConfig;
  }

  return config;
};
