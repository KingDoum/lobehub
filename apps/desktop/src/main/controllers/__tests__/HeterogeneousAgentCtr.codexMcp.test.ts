import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { HETERO_PERSONAL_MEMORY_TOOLS_TAG } from '@lobechat/const';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import HeterogeneousAgentCtr from '../HeterogeneousAgentImpl';
import type { AgentSession, SendPromptParams } from '../heterogeneousAgentSession';

const createMcpServer = () => {
  const operations = new Set<string>();
  return {
    hasOperation: vi.fn((operationId: string) => operations.has(operationId)),
    registerOperation: vi.fn((operationId: string, bridge: unknown) => {
      operations.add(operationId);
      return bridge;
    }),
    unregisterOperation: vi.fn((operationId: string) => {
      operations.delete(operationId);
    }),
    urlForOperation: vi.fn(
      (operationId: string) => `http://127.0.0.1:1/mcp?operationId=${operationId}`,
    ),
  };
};

describe('HeterogeneousAgentCtr Codex MCP lifecycle', () => {
  let appStoragePath: string;

  beforeEach(async () => {
    appStoragePath = await mkdtemp(path.join(os.tmpdir(), 'lobehub-codex-mcp-'));
  });

  afterEach(async () => {
    await rm(appStoragePath, { force: true, recursive: true });
  });

  const setupController = async (operationId: string) => {
    const server = createMcpServer();
    const ctr = new HeterogeneousAgentCtr({
      appStoragePath,
      storeManager: { get: vi.fn() },
    } as unknown as App);
    (ctr as any).ensureBuiltinMcpServerStarted = vi.fn(async () => server);
    const { sessionId } = await ctr.startSession({
      agentType: 'codex',
      command: 'codex',
      cwd: appStoragePath,
    });
    return { ctr, operationId, server, sessionId };
  };

  it.each(['resolved', 'rejected'] as const)(
    'releases lobe_cc registration when the Codex runtime dispatcher %s',
    async (outcome) => {
      const operationId = `op-dispatch-${outcome}`;
      const { ctr, server, sessionId } = await setupController(operationId);
      (ctr as any).runtimeDispatchers.codex = vi.fn(async () => {
        if (outcome === 'rejected') throw new Error('runtime dispatcher failed');
        return true;
      });

      const sending = ctr.sendPrompt({
        agentId: 'agent-1',
        operationId,
        prompt: 'hello',
        sessionId,
        topicId: 'topic-1',
      });
      if (outcome === 'rejected') {
        await expect(sending).rejects.toThrow('runtime dispatcher failed');
      } else {
        await sending;
      }

      expect((ctr as any).opIdToIntervention.has(operationId)).toBe(false);
      expect((ctr as any).opIdToBrowserBinding.has(operationId)).toBe(false);
      expect(server.hasOperation(operationId)).toBe(false);
    },
  );

  it('releases MCP registration and browser binding while a cancelled dispatch is still pending', async () => {
    const operationId = 'op-dispatch-cancelled';
    const { ctr, server, sessionId } = await setupController(operationId);
    let finishDispatch!: () => void;
    (ctr as any).runtimeDispatchers.codex = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishDispatch = () => resolve(true);
        }),
    );

    const sending = ctr.sendPrompt({
      agentId: 'agent-1',
      operationId,
      prompt: 'hello',
      sessionId,
      topicId: 'topic-1',
    });
    await vi.waitFor(() => expect((ctr as any).runtimeDispatchers.codex).toHaveBeenCalled());
    await ctr.cancelSession({ sessionId });

    expect((ctr as any).opIdToIntervention.has(operationId)).toBe(false);
    expect((ctr as any).opIdToBrowserBinding.has(operationId)).toBe(false);
    expect(server.hasOperation(operationId)).toBe(false);

    finishDispatch();
    await sending;
  });

  it('retires a Codex conversation before resuming it without personal-memory tools', async () => {
    const firstOperationId = 'op-memory-enabled';
    const { ctr, sessionId } = await setupController(firstOperationId);
    const close = vi.fn();
    const observedSessions: Array<{
      agentSessionId?: string;
      codexAppServerFallback?: boolean;
      hasAppServerSession: boolean;
    }> = [];
    let firstDispatch = true;
    (ctr as any).runtimeDispatchers.codex = vi.fn(
      async (_params: SendPromptParams, session: AgentSession) => {
        observedSessions.push({
          agentSessionId: session.agentSessionId,
          codexAppServerFallback: session.codexAppServerFallback,
          hasAppServerSession: Boolean(session.appServerSession),
        });
        if (firstDispatch) {
          firstDispatch = false;
          session.agentSessionId = 'codex-thread-that-saw-memory';
          session.appServerSession = { close } as never;
          session.codexAppServerFallback = true;
        }
        return true;
      },
    );

    await ctr.sendPrompt({
      operationId: firstOperationId,
      prompt: 'Use my saved formatting preference',
      sessionId,
      systemContext: `${HETERO_PERSONAL_MEMORY_TOOLS_TAG}\nRead-only memory`,
    });
    await expect(ctr.getSessionInfo({ sessionId })).resolves.toEqual({
      agentSessionId: undefined,
    });
    await ctr.sendPrompt({
      operationId: 'op-memory-revoked',
      prompt: 'Continue',
      sessionId,
    });

    expect(close).toHaveBeenCalledOnce();
    expect(observedSessions[1]).toEqual({
      agentSessionId: undefined,
      codexAppServerFallback: undefined,
      hasAppServerSession: false,
    });
  });

  it('keeps resuming a restored Codex thread when memory was never exposed', async () => {
    const server = createMcpServer();
    const ctr = new HeterogeneousAgentCtr({
      appStoragePath,
      storeManager: { get: vi.fn() },
    } as unknown as App);
    (ctr as any).ensureBuiltinMcpServerStarted = vi.fn(async () => server);
    const { sessionId } = await ctr.startSession({
      agentType: 'codex',
      command: 'codex',
      cwd: appStoragePath,
      resumeSessionId: 'persisted-thread',
    });
    const seenSessionIds: Array<string | undefined> = [];
    (ctr as any).runtimeDispatchers.codex = vi.fn(
      async (_params: SendPromptParams, session: AgentSession) => {
        seenSessionIds.push(session.agentSessionId);
        return true;
      },
    );

    await ctr.sendPrompt({
      operationId: 'op-restored-without-memory',
      prompt: 'Continue',
      sessionId,
    });

    expect(seenSessionIds).toEqual(['persisted-thread']);
  });

  it('never writes transcript-bearing trace content for a run that offered memory tools', async () => {
    const secret = 'SYNTHETIC_MEMORY_92f7f2d9-4b75-4b1c-b6b1-c5e07b4a67c0';
    const ctr = new HeterogeneousAgentCtr({
      appStoragePath,
      storeManager: { get: vi.fn() },
    } as unknown as App);
    const trace = {
      dir: appStoragePath,
      redactContent: true,
      writeQueue: Promise.resolve(),
    };

    await (ctr as any).writeCliTraceFile(
      trace,
      'stdin.txt',
      `${HETERO_PERSONAL_MEMORY_TOOLS_TAG}\n${secret}`,
    );
    await (ctr as any).appendCliTraceFile(trace, 'stdout.jsonl', `${secret}\n`);

    await expect(readFile(path.join(appStoragePath, 'stdin.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(readFile(path.join(appStoragePath, 'stdout.jsonl'), 'utf8')).rejects.toMatchObject(
      { code: 'ENOENT' },
    );
  });
});
