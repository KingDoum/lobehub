import { unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { AskUserBridge, type AskUserBridgeOptions } from '@lobechat/heterogeneous-agents/askUser';
import type { LobeBuiltinMcpServer } from '@lobechat/heterogeneous-agents/builtinMcp';
import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';

export interface HeteroBrowserRunBinding {
  agentId?: string;
  topicId?: string;
}

export interface HeteroInterventionSlot {
  bridge: AskUserBridge;
  /** Resolves once bridge.events() iterator ends (after `cancelAll`). */
  pumpDone?: Promise<void>;
  /** Path to the per-op temp `mcp.json` written for `--mcp-config`. */
  tmpConfigPath?: string;
}

export const startLobeCcInterventionPump = (input: {
  bridge: AskUserBridge;
  onError: (error: unknown) => void;
  onEvent: (event: AgentStreamEvent) => void;
  pumpClaimed: boolean;
  waitForBroadcast: () => Promise<void>;
}) => {
  if (!input.pumpClaimed) return;
  return (async () => {
    for await (const event of input.bridge.events()) input.onEvent(event);
    await input.waitForBroadcast();
  })().catch(input.onError);
};

export const setupNativeAcpIntervention = (input: {
  broadcast: (event: AgentStreamEvent) => void;
  interventions: Map<string, HeteroInterventionSlot>;
  onError: (error: unknown) => void;
  operationId: string;
  provider: NonNullable<AskUserBridgeOptions['provider']>;
}) => {
  if (input.interventions.has(input.operationId)) {
    throw new Error(`AskUserQuestion intervention already exists for ${input.operationId}`);
  }
  const bridge = new AskUserBridge(input.operationId, {
    identifier: input.provider === 'cursor' ? 'claude-code' : input.provider,
    provider: input.provider,
  });
  const pumpDone = (async () => {
    for await (const event of bridge.events()) input.broadcast(event);
  })().catch(input.onError);
  const slot: HeteroInterventionSlot = { bridge, pumpDone };
  input.interventions.set(input.operationId, slot);

  return {
    bridge,
    cleanup: async () => {
      bridge.cancelAll('session_ended');
      await pumpDone;
      if (input.interventions.get(input.operationId) === slot) {
        input.interventions.delete(input.operationId);
      }
    },
  };
};

/**
 * Register the operation on the desktop's shared `lobe_cc` MCP server and prepare its temporary
 * JSON config for file-configured CLIs. Codex receives the same URL as request-scoped `-c`
 * configuration and does not need a temporary JSON file.
 */
export const setupLobeCcIntervention = async ({
  browserBindings,
  browserBinding,
  interventions,
  operationId,
  provider,
  server,
}: {
  browserBindings: Map<string, HeteroBrowserRunBinding>;
  browserBinding?: HeteroBrowserRunBinding;
  interventions: Map<string, HeteroInterventionSlot>;
  operationId: string;
  provider: 'claude-code' | 'codex' | 'qoder';
  server: LobeBuiltinMcpServer;
}) => {
  if (interventions.has(operationId)) {
    throw new Error(`Intervention "${operationId}" is already owned by another transport`);
  }

  const tmpConfigPath =
    provider === 'codex' ? undefined : path.join(os.tmpdir(), `lobe-cc-mcp-${operationId}.json`);
  const bridge = server.registerOperation(
    operationId,
    new AskUserBridge(operationId, { identifier: provider, provider }),
  );
  const slot: HeteroInterventionSlot = { bridge, tmpConfigPath };
  interventions.set(operationId, slot);
  if (browserBinding?.agentId || browserBinding?.topicId) {
    browserBindings.set(operationId, browserBinding);
  }

  const mcpUrl = server.urlForOperation(operationId);
  let cleanupPromise: Promise<void> | undefined;
  const cleanup = () => {
    cleanupPromise ??= (async () => {
      server.unregisterOperation(operationId);
      await slot.pumpDone?.catch(() => {});
      if (slot.tmpConfigPath) {
        await unlink(slot.tmpConfigPath).catch(() => {
          /* file may already be gone if app crashed mid-prompt */
        });
      }
      if (interventions.get(operationId) === slot) interventions.delete(operationId);
      browserBindings.delete(operationId);
    })();
    return cleanupPromise;
  };

  try {
    if (tmpConfigPath) {
      await writeFile(
        tmpConfigPath,
        JSON.stringify({
          mcpServers: {
            lobe_cc: { alwaysLoad: true, type: 'http', url: mcpUrl },
          },
        }),
        'utf8',
      );
    }
  } catch (error) {
    await cleanup();
    throw error;
  }

  return { bridge, cleanup, mcpUrl, pumpClaimed: true, tmpConfigPath };
};
