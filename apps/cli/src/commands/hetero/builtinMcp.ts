import { unlinkSync } from 'node:fs';
import { unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { AskUserBridge } from '@lobechat/heterogeneous-agents/askUser';
import {
  buildHandMcpTools,
  buildLobeHubMcpTools,
  CallerToolBridge,
  LobeBuiltinMcpServer,
} from '@lobechat/heterogeneous-agents/builtinMcp';
import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';
import type { HeteroBuiltinTools, HeteroCallerTool, HeteroHandToolsMode } from '@lobechat/types';

import { getTrpcClient } from '../../api/client';

/**
 * Start the run's `lobe_cc` MCP server — `ask_user_question` plus `lobehub_search` /
 * `lobehub_exec`, the run's agent's LobeHub tools called on the server with this run's
 * operation token. File-configured harnesses receive a `--mcp-config` path; Codex receives
 * the same URL through its request-scoped `-c mcp_servers.lobe_cc.url` override.
 */
type CallerToolOptions = {
  builtinTools?: HeteroBuiltinTools;
  callerTools?: HeteroCallerTool[];
  emit: (event: AgentStreamEvent) => void;
  handTools?: HeteroHandToolsMode;
};

export const startLobeCcMcpServer = async (
  operationId: string,
  provider: 'claude-code' | 'codex' | 'qoder',
  callerToolOptions?: CallerToolOptions,
) => {
  const port = {
    exec: async (
      opId: string,
      input: { api: string; arguments?: Record<string, unknown>; identifier: string },
    ) => (await getTrpcClient()).aiAgent.heteroToolExec.mutate({ ...input, operationId: opId }),
    search: async (opId: string, input: { category?: string; limit?: number; query?: string }) =>
      (await getTrpcClient()).aiAgent.heteroToolSearch.mutate({ ...input, operationId: opId }),
  };
  const server = new LobeBuiltinMcpServer({
    extraTools: buildLobeHubMcpTools(port),
  });
  await server.start();
  const callerToolBridge = callerToolOptions?.callerTools?.length
    ? new CallerToolBridge(operationId, { emit: callerToolOptions.emit })
    : undefined;
  const bridge = new AskUserBridge(operationId, { identifier: provider, provider });
  const configPath =
    provider === 'codex' ? undefined : path.join(os.tmpdir(), `lobe-cc-mcp-${operationId}.json`);
  let registered = false;

  const onProcessExit = () => {
    if (registered) server.unregisterOperation(operationId);
    if (configPath) {
      try {
        unlinkSync(configPath);
      } catch {
        // The normal cleanup may already have removed it.
      }
    }
  };

  let cleanupPromise: Promise<void> | undefined;
  const cleanup = () => {
    cleanupPromise ??= (async () => {
      try {
        if (registered) {
          server.unregisterOperation(operationId);
          registered = false;
        }
        bridge.cancelAll('session_ended');
        await server.stop().catch(() => {});
        if (configPath) await unlink(configPath).catch(() => {});
      } finally {
        process.off('exit', onProcessExit);
      }
    })();
    return cleanupPromise;
  };

  try {
    server.registerOperation(operationId, bridge, {
      builtinTools: callerToolOptions?.builtinTools,
      callerToolBridge,
      callerTools: callerToolOptions?.callerTools,
      extraTools: callerToolOptions?.handTools
        ? buildHandMcpTools(port, callerToolOptions.handTools)
        : undefined,
    });
    registered = true;
    process.once('exit', onProcessExit);
    const mcpUrl = server.urlForOperation(operationId);
    if (configPath) {
      await writeFile(
        configPath,
        JSON.stringify({
          mcpServers: {
            lobe_cc: { alwaysLoad: true, type: 'http', url: mcpUrl },
          },
        }),
        'utf8',
      );
    }
    return { bridge, callerToolBridge, cleanup, configPath, mcpUrl, server };
  } catch (error) {
    await cleanup();
    throw error;
  }
};

/** Owns the current MCP registration so every CLI exit path releases the same instance once. */
export class AskUserMcpLifecycle {
  private readonly backgroundTasks = new Set<Promise<unknown>>();
  private cleanup?: () => Promise<void>;
  private disposal?: Promise<void>;
  private readonly pollingAbort = new AbortController();
  private signalCleanup?: () => void;
  private signal?: NodeJS.Signals;
  private starting?: Promise<Awaited<ReturnType<typeof startLobeCcMcpServer>>>;

  constructor(private readonly startServer = startLobeCcMcpServer) {}

  /**
   * Install cancellation before starting the HTTP server. A signal can then
   * wait for a registration that is still being created instead of exiting
   * through Node's default handler and leaving that registration behind.
   */
  listenForSignals = (onSignal?: (signal: NodeJS.Signals) => void) => {
    if (this.signalCleanup) {
      throw new Error('AskUserQuestion MCP lifecycle is already listening for signals');
    }
    const onSigint = () => this.cancel('SIGINT', onSignal);
    const onSigterm = () => this.cancel('SIGTERM', onSignal);
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);
    this.signalCleanup = () => {
      process.off('SIGINT', onSigint);
      process.off('SIGTERM', onSigterm);
    };
  };

  get cancellationSignal() {
    return this.signal;
  }

  get pollingSignal() {
    return this.pollingAbort.signal;
  }

  trackBackgroundTask = <T>(task: Promise<T>) => {
    this.backgroundTasks.add(task);
    const remove = () => void this.backgroundTasks.delete(task);
    void task.then(remove, remove);
    return task;
  };

  waitForPolling = (ms: number) =>
    new Promise<void>((resolve) => {
      if (this.pollingSignal.aborted) return resolve();
      const finish = () => {
        clearTimeout(timer);
        this.pollingSignal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      this.pollingSignal.addEventListener('abort', finish, { once: true });
    });

  private cancel = (signal: NodeJS.Signals, onSignal?: (signal: NodeJS.Signals) => void) => {
    this.signal ??= signal;
    onSignal?.(this.signal);
    void this.dispose().catch(() => {});
  };

  start = async (
    operationId: string,
    provider: 'claude-code' | 'codex' | 'qoder',
    callerToolOptions?: CallerToolOptions,
  ) => {
    if (this.cleanup || this.starting) {
      throw new Error('AskUserQuestion MCP lifecycle is already active');
    }
    const starting = this.startServer(operationId, provider, callerToolOptions);
    this.starting = starting;
    try {
      const started = await starting;
      this.cleanup = started.cleanup;
      return started;
    } finally {
      if (this.starting === starting) this.starting = undefined;
    }
  };

  dispose = () => {
    this.disposal ??= (async () => {
      this.pollingAbort.abort();
      // Cancellation can race server.start() and config creation. Wait for the
      // owned startup to settle so a registration that arrives late is removed.
      const started = await this.starting?.catch(() => undefined);
      try {
        const cleanup = this.cleanup ?? started?.cleanup;
        this.cleanup = undefined;
        await cleanup?.();
      } finally {
        this.signalCleanup?.();
        this.signalCleanup = undefined;
        await Promise.allSettled(this.backgroundTasks);
      }
    })();
    return this.disposal;
  };
}
