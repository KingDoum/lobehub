import { afterEach, describe, expect, it, vi } from 'vitest';

import { AskUserMcpLifecycle, startLobeCcMcpServer } from './builtinMcp';

afterEach(() => vi.restoreAllMocks());

describe('startLobeCcMcpServer', () => {
  it('gives Codex the same authenticated MCP endpoint without a file-only CLI flag', async () => {
    const started = await startLobeCcMcpServer('op_codex', 'codex');

    try {
      expect(started.configPath).toBeUndefined();
      expect(started.mcpUrl).toBe(started.server.urlForOperation('op_codex'));
      expect(started.server.hasOperation('op_codex')).toBe(true);
    } finally {
      await started.cleanup();
      await started.cleanup();
    }
    expect(started.server.hasOperation('op_codex')).toBe(false);
  });

  it('tears down registration when the temporary config cannot be written', async () => {
    await expect(startLobeCcMcpServer('nested/op', 'claude-code')).rejects.toThrow();
  });

  it('removes a registration that completes after cancellation began during startup', async () => {
    const lifecycle = new AskUserMcpLifecycle();
    const starting = lifecycle.start('op_cancel_during_start', 'codex');
    const disposing = lifecycle.dispose();

    const started = await starting;
    await disposing;

    expect(started.server.hasOperation('op_cancel_during_start')).toBe(false);
  });

  it('handles SIGTERM while the MCP server is still starting and releases its late registration', async () => {
    const listeners = new Map<string, () => void>();
    vi.spyOn(process, 'on').mockImplementation(((event: string, listener: () => void) => {
      listeners.set(event, listener);
      return process;
    }) as typeof process.on);
    vi.spyOn(process, 'off').mockImplementation(((event: string) => {
      listeners.delete(event);
      return process;
    }) as typeof process.off);
    let resolveStart:
      ((value: Awaited<ReturnType<typeof startLobeCcMcpServer>>) => void) | undefined;
    const cleanup = vi.fn().mockResolvedValue(undefined);
    const lifecycle = new AskUserMcpLifecycle(
      () =>
        new Promise((resolve) => {
          resolveStart = resolve;
        }),
    );
    lifecycle.listenForSignals();

    const starting = lifecycle.start('op_signal_during_start', 'codex');
    listeners.get('SIGTERM')?.();
    resolveStart?.({
      bridge: {
        cancelAll: vi.fn(),
        events: async function* () {},
        pendingCount: 0,
      } as never,
      cleanup,
      configPath: undefined,
      mcpUrl: 'http://127.0.0.1/mcp',
      server: { hasOperation: () => false } as never,
    });

    await starting;
    await lifecycle.dispose();

    expect(cleanup).toHaveBeenCalledOnce();
    expect(listeners.size).toBe(0);
  });
});
