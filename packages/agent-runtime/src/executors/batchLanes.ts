import type { ChatToolPayload } from '@lobechat/types';

import type { ToolRunExecution } from '../transport';
import type { AgentState } from '../types';
import { isTodoMutationCall } from '../utils';
import { selectEffectiveToolManifestMap } from '../utils/operationToolSet';

type BatchApi = {
  changesExecutionBinding?: boolean;
  name?: string;
  ordered?: boolean;
  serializeBy?: string;
};

const manifestApi = (state: AgentState, tool: ChatToolPayload): BatchApi | undefined => {
  const manifest = selectEffectiveToolManifestMap(state)[tool.identifier];
  return (manifest?.api as BatchApi[] | undefined)?.find((api) => api.name === tool.apiName);
};

export const changesExecutionBinding = (state: AgentState, tool: ChatToolPayload): boolean =>
  manifestApi(state, tool)?.changesExecutionBinding === true;

/**
 * A device switch is a step boundary, not a batch operation. Run every call
 * in emission order and block the calls after it: otherwise siblings run
 * concurrently against the old device while the model believes it already
 * switched, or a failed switch silently falls through to the old machine.
 */
export const planBatchLanes = (
  state: AgentState,
  toolsCalling: ChatToolPayload[],
): ChatToolPayload[][] => {
  if (toolsCalling.some((tool) => changesExecutionBinding(state, tool))) return [toolsCalling];

  const ordered: ChatToolPayload[] = [];
  const serialized = new Map<string, ChatToolPayload[]>();
  const lanes: ChatToolPayload[][] = [ordered];

  for (const tool of toolsCalling) {
    const api = manifestApi(state, tool);
    if (api?.ordered === true || isTodoMutationCall(tool.identifier, tool.apiName)) {
      ordered.push(tool);
      continue;
    }

    const resource = api?.serializeBy ? readSerializeKey(tool, api.serializeBy) : undefined;
    if (resource === undefined) {
      lanes.push([tool]);
      continue;
    }

    const key = `${tool.identifier}\u0000${resource}`;
    const lane = serialized.get(key);
    if (lane) lane.push(tool);
    else {
      const created = [tool];
      serialized.set(key, created);
      lanes.push(created);
    }
  }

  return lanes.filter((lane) => lane.length > 0);
};

const readSerializeKey = (tool: ChatToolPayload, argName: string): string | undefined => {
  try {
    const value = JSON.parse(tool.arguments || '{}')?.[argName];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  } catch {
    return undefined;
  }
};

export const blockedByExecutionBindingChange = (): ToolRunExecution => ({
  attempts: 0,
  resultBlocked: true,
  result: {
    content:
      'Not executed. A device selection earlier in this response takes effect on the next model step, so this call was not sent to the previous or new device. Call it again in your next response after the device context has refreshed.',
    resultBlocked: true,
    success: false,
  },
});
