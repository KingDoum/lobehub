import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { HETERO_PERSONAL_MEMORY_TOOLS_TAG } from '@lobechat/const';
import { LobeBuiltinMcpServer } from '@lobechat/heterogeneous-agents/builtinMcp';
import type * as HeteroSpawn from '@lobechat/heterogeneous-agents/spawn';
import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getTrpcClient: vi.fn(),
  resolveCommand: vi.fn(),
  savePartial: vi.fn(),
  spawnAgent: vi.fn(),
}));

vi.mock('@lobechat/heterogeneous-agents/spawn', async (importOriginal) => ({
  ...(await importOriginal<typeof HeteroSpawn>()),
  spawnAgent: mocks.spawnAgent,
}));
vi.mock('@lobechat/heterogeneous-agents/resolveCliCommand', () => ({
  resolveHeteroSpawnCommand: mocks.resolveCommand,
}));
vi.mock('../../utils/traceStore', () => ({
  createLocalTraceStore: () => ({
    removePartial: vi.fn(async () => {}),
    savePartial: mocks.savePartial,
  }),
}));
vi.mock('../../api/client', () => ({ getTrpcClient: mocks.getTrpcClient }));

const { registerHeteroCommand } = await import('./index');

const createHandle = (text: string) => {
  const stderr = new PassThrough();
  stderr.end();
  return Promise.resolve({
    events: {
      [Symbol.asyncIterator]() {
        let sent = false;
        return {
          async next() {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return {
              done: false,
              value: {
                data: { chunkType: 'text', content: text },
                operationId: 'op-private-memory',
                stepIndex: 0,
                timestamp: 1,
                type: 'stream_chunk',
              },
            };
          },
        };
      },
    },
    exit: Promise.resolve({ code: 0, signal: null }),
    kill: vi.fn(),
    pid: 123,
    stderr,
  });
};

describe('hetero exec local diagnostics privacy', () => {
  const roots: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
  });

  it('does not persist unique memory text into traces, raw output or exports', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'lobe-hetero-privacy-'));
    roots.push(root);
    const rawDump = path.join(root, 'raw');
    const secret = 'SYNTHETIC_MEMORY_4f7c8567-1c0f-4ec2-bca4-c13a6ef1d354';
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`__exit__${code}`);
    }) as never);
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    mocks.resolveCommand.mockResolvedValue({ command: 'fake-agent' });
    mocks.spawnAgent.mockReturnValue(createHandle(secret));

    const program = new Command();
    program.exitOverride();
    registerHeteroCommand(program);
    await expect(
      program.parseAsync(
        [
          'hetero',
          'exec',
          '--type',
          'kimi-code',
          '--prompt',
          `${HETERO_PERSONAL_MEMORY_TOOLS_TAG}\nRead the private memory`,
          '--operation-id',
          'op-private-memory',
          '--resume',
          'stale-memory-thread',
          '--raw-dump',
          rawDump,
          '--render',
          'none',
        ],
        { from: 'user' },
      ),
    ).rejects.toThrow(/__exit__0/);

    expect(mocks.savePartial).not.toHaveBeenCalled();
    expect(mocks.spawnAgent.mock.calls.at(-1)?.[0].resumeSessionId).toBeUndefined();
    await expect(readdir(rawDump)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(exit).toHaveBeenCalledWith(0);
  });

  it.each(['private-session', 'different-session'])(
    'checks the server memory binding %s before Codex resume',
    async (binding) => {
      vi.stubEnv('LOBEHUB_JWT', 'test-operation-token');
      vi.spyOn(process, 'exit').mockImplementation((code) => {
        throw new Error(`__exit__${code}`);
      });
      vi.spyOn(process.stdout, 'write').mockReturnValue(true);
      mocks.resolveCommand.mockResolvedValue({ command: 'fake-agent' });
      mocks.spawnAgent.mockReturnValue(createHandle('private'));
      mocks.getTrpcClient.mockResolvedValue({
        aiAgent: {
          heteroFinish: { mutate: vi.fn(async () => ({ ack: true })) },
          heteroIngest: { mutate: vi.fn(async () => ({ accepted: true })) },
        },
      });
      const program = new Command();
      program.exitOverride();
      registerHeteroCommand(program);
      await expect(
        program.parseAsync(
          [
            'hetero',
            'exec',
            '--type',
            'codex',
            '--prompt',
            HETERO_PERSONAL_MEMORY_TOOLS_TAG,
            '--operation-id',
            'op-private-memory',
            '--topic',
            'tpc_private',
            '--resume',
            'private-session',
            '--memory-resume',
            binding,
            '--render',
            'none',
          ],
          { from: 'user' },
        ),
      ).rejects.toThrow(/__exit__0/);
      expect(mocks.spawnAgent.mock.calls.at(-1)?.[0].resumeSessionId).toBe(
        binding === 'private-session' ? binding : undefined,
      );
      expect(mocks.savePartial).not.toHaveBeenCalled();
    },
  );

  it('disposes a registered MCP bridge when spawning throws', async () => {
    const secret = 'not-persisted';
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`__exit__${code}`);
    }) as never);
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const stop = vi.spyOn(LobeBuiltinMcpServer.prototype, 'stop');
    mocks.resolveCommand.mockResolvedValue({ command: 'fake-agent' });
    mocks.spawnAgent.mockRejectedValue(new Error('spawn failed'));
    mocks.getTrpcClient.mockResolvedValue({
      aiAgent: {
        heteroFinish: { mutate: vi.fn(async () => ({ ack: true })) },
        heteroIngest: { mutate: vi.fn(async () => ({ accepted: true })) },
      },
    });

    const program = new Command();
    program.exitOverride();
    registerHeteroCommand(program);
    await expect(
      program.parseAsync(
        [
          'hetero',
          'exec',
          '--type',
          'claude-code',
          '--prompt',
          secret,
          '--topic',
          'tpc_lifecycle',
          '--operation-id',
          'op_mcp_failure',
          '--render',
          'none',
        ],
        { from: 'user' },
      ),
    ).rejects.toThrow(/__exit__1/);

    expect(stop).toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
  });
});
