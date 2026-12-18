import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as BuiltinMcpModule from './builtinMcp';
import { registerHeteroCommand } from './index';

const { mockGetTrpcClient, mockCleanup, mockResolveCommand, mockSpawnAgent, mockStartServer } =
  vi.hoisted(() => ({
    mockGetTrpcClient: vi.fn(),
    mockCleanup: vi.fn(),
    mockResolveCommand: vi.fn(),
    mockSpawnAgent: vi.fn(),
    mockStartServer: vi.fn(),
  }));

vi.mock('@lobechat/heterogeneous-agents/spawn', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnAgent: mockSpawnAgent,
}));
vi.mock('@lobechat/heterogeneous-agents/resolveCliCommand', () => ({
  resolveHeteroSpawnCommand: mockResolveCommand,
}));
vi.mock('../../api/client', () => ({ getTrpcClient: mockGetTrpcClient }));
vi.mock('./builtinMcp', async (importOriginal) => {
  const actual = await importOriginal<typeof BuiltinMcpModule>();
  return {
    AskUserMcpLifecycle: class extends actual.AskUserMcpLifecycle {
      constructor() {
        super(mockStartServer);
      }
    },
  };
});

const started = () => ({
  bridge: {
    cancelAll: vi.fn(),
    events: async function* () {},
    pendingCount: 0,
  },
  cleanup: vi.fn(),
  configPath: undefined,
  mcpUrl: 'http://127.0.0.1/mcp',
  server: { hasOperation: () => false },
});

describe('hetero exec MCP lifecycle', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockCleanup.mockResolvedValue(undefined);
    mockStartServer.mockResolvedValue({ ...started(), cleanup: mockCleanup });
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`__exit__${code}`);
    }) as never);
    mockGetTrpcClient.mockResolvedValue({
      aiAgent: {
        heteroFinish: { mutate: vi.fn().mockResolvedValue({ ack: true }) },
        heteroIngest: { mutate: vi.fn().mockResolvedValue({ ack: true }) },
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    exitSpy.mockRestore();
    vi.restoreAllMocks();
  });

  const runCommand = async (operationId: string) => {
    const program = new Command();
    program.exitOverride();
    registerHeteroCommand(program);
    try {
      await program.parseAsync(
        [
          'hetero',
          'exec',
          '--type',
          'codex',
          '--prompt',
          'hi',
          '--topic',
          'topic-1',
          '--operation-id',
          operationId,
        ],
        { from: 'user' },
      );
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('__exit__')) return;
      throw error;
    }
  };

  const waitForPendingPollTimer = async (pendingPollTimers: Set<ReturnType<typeof setTimeout>>) => {
    for (let attempt = 0; attempt < 50 && pendingPollTimers.size === 0; attempt++) {
      await Promise.resolve();
    }
    expect(pendingPollTimers.size).toBe(1);
  };

  it('cleans up CLI MCP registration when SIGTERM arrives during startup', async () => {
    let resolveStart: ((value: ReturnType<typeof started>) => void) | undefined;
    mockStartServer.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStart = resolve;
        }),
    );
    const signalHandlers = new Map<string, () => void>();
    vi.spyOn(process, 'on').mockImplementation(((event: string, listener: () => void) => {
      signalHandlers.set(event, listener);
      return process;
    }) as typeof process.on);

    const running = runCommand('op-startup-cancel');
    await vi.waitFor(() => expect(mockStartServer).toHaveBeenCalledOnce());

    const onSignal = signalHandlers.get('SIGTERM');
    expect(onSignal).toBeTypeOf('function');
    onSignal?.();
    resolveStart?.({ ...started(), cleanup: mockCleanup });
    await running;

    expect(mockCleanup).toHaveBeenCalledOnce();
    expect(mockSpawnAgent).not.toHaveBeenCalled();
    expect(exitSpy).toHaveBeenCalledWith(143);
  });

  it('cleans up CLI MCP registration when startup fails after registration', async () => {
    vi.useFakeTimers();
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    const pendingPollTimers = new Set<ReturnType<typeof setTimeout>>();
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, ms?: number) => {
      const timer = originalSetTimeout(callback, ms);
      if (ms === 200) pendingPollTimers.add(timer);
      return timer;
    }) as typeof setTimeout);
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((
      timer: ReturnType<typeof setTimeout>,
    ) => {
      pendingPollTimers.delete(timer);
      originalClearTimeout(timer);
    }) as typeof clearTimeout);
    let rejectResolve: ((error: Error) => void) | undefined;
    mockResolveCommand.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectResolve = reject;
        }),
    );

    const running = runCommand('op-startup-error');
    await waitForPendingPollTimer(pendingPollTimers);
    rejectResolve?.(new Error('resolve failed'));

    await expect(running).rejects.toThrow('resolve failed');

    expect(mockCleanup).toHaveBeenCalledOnce();
    expect(pendingPollTimers.size).toBe(0);
  });

  it('cancels the answer poll and clears its timer when SIGTERM arrives during a run', async () => {
    vi.useFakeTimers();
    const originalSetTimeout = globalThis.setTimeout;
    const originalClearTimeout = globalThis.clearTimeout;
    const pendingPollTimers = new Set<ReturnType<typeof setTimeout>>();
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, ms?: number) => {
      const timer = originalSetTimeout(callback, ms);
      if (ms === 200) pendingPollTimers.add(timer);
      return timer;
    }) as typeof setTimeout);
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((
      timer: ReturnType<typeof setTimeout>,
    ) => {
      pendingPollTimers.delete(timer);
      originalClearTimeout(timer);
    }) as typeof clearTimeout);
    const signalHandlers = new Map<string, () => void>();
    vi.spyOn(process, 'on').mockImplementation(((event: string, listener: () => void) => {
      signalHandlers.set(event, listener);
      return process;
    }) as typeof process.on);
    let rejectResolve: ((error: Error) => void) | undefined;
    mockResolveCommand.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectResolve = reject;
        }),
    );

    const running = runCommand('op-running-cancel');
    await waitForPendingPollTimer(pendingPollTimers);
    signalHandlers.get('SIGTERM')?.();
    rejectResolve?.(new Error('resolve stopped after cancellation'));

    await expect(running).rejects.toThrow('resolve stopped after cancellation');

    expect(mockCleanup).toHaveBeenCalledOnce();
    expect(pendingPollTimers.size).toBe(0);
    expect(mockSpawnAgent).not.toHaveBeenCalled();
  });
});
