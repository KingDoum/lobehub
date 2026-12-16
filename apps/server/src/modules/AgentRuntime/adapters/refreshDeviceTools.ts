import type { AgentState } from '@lobechat/agent-runtime';
import { builtinTools } from '@lobechat/builtin-tools';
import {
  generateToolsFromManifest,
  type ResolvedToolSet,
  ToolNameResolver,
} from '@lobechat/context-engine';
import {
  DEVICE_TOOL_IDENTIFIERS,
  isBuiltinToolAllowed,
  REMOTE_DEVICE_TOOL_IDENTIFIERS,
} from '@lobechat/mecha';
import { getOptedInPluginIds, isDeviceLockedPlan, isDeviceSwitchablePlan } from '@lobechat/types';

import { runMayUseDevice } from '../executors/resolveRunActiveDeviceId';

/**
 * Rebuild device-tool availability from the device selected for this step.
 * Non-device tools and the operation's existing permission snapshot stay
 * untouched. A pinned tool omitted because the first device lacked it can
 * appear after switching; an unsupported tool is removed before the LLM call.
 */
export const refreshDeviceTools = (
  resolved: ResolvedToolSet,
  state: AgentState,
  allowedToolNames?: string[],
): ResolvedToolSet => {
  const plan = state.plan?.execution;
  if (state.forceFinish || !plan || !isDeviceSwitchablePlan(plan)) return resolved;

  const agentConfig = state.world?.agent;
  const activeDeviceId = state.binding?.device?.id;
  const supportedTools = (state.binding?.device?.systemInfo?.supportedTools ?? []) as string[];
  const optedIn = new Set(getOptedInPluginIds(agentConfig?.plugins));
  const disabled = new Set(state.world?.disabledPluginIds ?? []);
  const canUseDevice = runMayUseDevice(state);
  const deviceLocked = isDeviceLockedPlan(plan);
  const disableLocalSystem = state.principal?.policy?.disableLocalSystem === true;
  const allowed = new Set(
    [...DEVICE_TOOL_IDENTIFIERS].filter(
      (identifier) =>
        !disabled.has(identifier) &&
        (activeDeviceId
          ? isBuiltinToolAllowed(identifier, {
              canUseDevice,
              deviceLocked,
              disableLocalSystem,
              supportedDeviceTools: supportedTools,
            })
          : canUseDevice && !deviceLocked && REMOTE_DEVICE_TOOL_IDENTIFIERS.has(identifier)),
    ),
  );

  const tools = [...resolved.tools];
  const manifestMap = { ...resolved.manifestMap };
  const promptManifestMap = { ...resolved.promptManifestMap };
  const sourceMap = { ...resolved.sourceMap };
  const allowedNameSet = allowedToolNames ? new Set(allowedToolNames) : undefined;
  const nameResolver = new ToolNameResolver();
  const enabledToolIds = resolved.enabledToolIds.filter((identifier) => {
    if (!DEVICE_TOOL_IDENTIFIERS.has(identifier) || allowed.has(identifier)) return true;
    delete manifestMap[identifier];
    delete promptManifestMap[identifier];
    delete sourceMap[identifier];
    return false;
  });

  for (const identifier of allowed) {
    if (enabledToolIds.includes(identifier) || !optedIn.has(identifier)) continue;
    const manifest = builtinTools.find((tool) => tool.identifier === identifier)?.manifest;
    if (!manifest) continue;
    const generatedTools = generateToolsFromManifest(manifest).filter(
      (tool) => !allowedNameSet || allowedNameSet.has(tool.function.name),
    );
    if (generatedTools.length === 0) continue;
    const allowedApi = allowedNameSet
      ? (manifest.api ?? []).filter((api) =>
          allowedNameSet.has(nameResolver.generate(identifier, api.name, manifest.type)),
        )
      : manifest.api;
    const promptManifest =
      allowedApi && allowedApi.length < (manifest.api?.length ?? 0)
        ? { ...manifest, api: allowedApi, systemRole: undefined }
        : manifest;
    manifestMap[identifier] = manifest;
    promptManifestMap[identifier] = promptManifest;
    sourceMap[identifier] = 'builtin';
    enabledToolIds.push(identifier);
    tools.push(...generatedTools);
  }

  const allowedNames = new Set(tools.map((tool) => tool.function.name));
  for (const identifier of DEVICE_TOOL_IDENTIFIERS) {
    const manifest = resolved.manifestMap[identifier];
    if (!manifest || allowed.has(identifier)) continue;
    for (const api of manifest.api ?? []) {
      allowedNames.delete(nameResolver.generate(identifier, api.name, manifest.type));
    }
  }

  return {
    ...resolved,
    enabledToolIds: [...new Set(enabledToolIds)],
    manifestMap,
    promptManifestMap,
    sourceMap,
    tools: tools.filter(
      (tool) =>
        allowedNames.has(tool.function.name) &&
        (!allowedNameSet || allowedNameSet.has(tool.function.name)),
    ),
  };
};
