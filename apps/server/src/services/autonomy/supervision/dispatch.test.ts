import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';

import { dispatch } from './dispatch';

const { constructAgentService, execAgent } = vi.hoisted(() => ({
  constructAgentService: vi.fn(),
  execAgent: vi.fn(),
}));

vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: class {
    constructor(...args: unknown[]) {
      constructAgentService(...args);
    }

    execAgent(...args: unknown[]) {
      return execAgent(...args);
    }
  },
}));

const createDb = ({
  execution = {
    agentId: 'agent-1',
    id: 'execution-1',
    operationId: 'operation-1',
    state: { status: 'running', pending: 'watch' },
    topicId: 'topic-1',
    userId: 'user-1',
    workspaceId: 'workspace-1',
  },
  reservation = {
    agentId: 'agent-1',
    status: 'idle',
    topicId: 'topic-1',
    userId: 'user-1',
    workspaceId: 'workspace-1',
  },
}: {
  execution?: Record<string, unknown> | undefined;
  reservation?: Record<string, unknown> | undefined;
} = {}) => {
  const where = vi.fn().mockResolvedValueOnce([execution]).mockResolvedValueOnce([reservation]);
  return {
    insert: vi.fn(() => ({
      values: vi.fn(() => ({ onConflictDoNothing: vi.fn(async () => undefined) })),
    })),
    select: vi.fn(() => ({
      from: vi.fn(() => ({ where })),
    })),
  } as unknown as LobeChatDatabase;
};

describe('dispatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const input = {
    userId: 'user-1',
    workspaceId: 'workspace-1',
    agentId: 'agent-1',
    topicId: 'topic-1',
    prompt: 'Continue the assigned task.',
    operationId: 'operation-1',
  };

  it('continues via the standard runtime using the reserved operation identity', async () => {
    execAgent.mockResolvedValue({
      success: true,
      operationId: input.operationId,
    });
    const db = createDb();

    await dispatch(db, input);

    expect(constructAgentService).toHaveBeenCalledWith(db, input.userId, {
      workspaceId: input.workspaceId,
    });
    expect(execAgent).toHaveBeenCalledWith({
      agentId: input.agentId,
      additionalContexts: [
        {
          content: { text: input.prompt, type: 'text' },
          placement: 'virtual_tail',
          presentation: 'tool_result',
          wrapper: { tag: 'autonomy_checkpoint' },
        },
      ],
      appContext: { topicId: input.topicId },
      maxSteps: 20,
      prompt: 'Continue the original task within the approved scope.',
      reservedOperationId: input.operationId,
      trigger: 'chat',
      userInterventionConfig: { approvalMode: 'manual' },
    });
  });

  it('surfaces a refused dispatch and rejects a mismatched operation id', async () => {
    const db = createDb();

    execAgent.mockResolvedValue({ success: false, error: 'refused' });
    await expect(dispatch(db, input)).rejects.toThrow('refused');

    execAgent.mockResolvedValue({ success: true, operationId: 'other-operation' });
    await expect(dispatch(createDb(), input)).rejects.toThrow('started a different operation');
  });

  it('does not dispatch when the reserved operation belongs to a different execution', async () => {
    const db = createDb({
      reservation: {
        agentId: input.agentId,
        status: 'running',
        topicId: input.topicId,
        userId: input.userId,
        workspaceId: input.workspaceId,
      },
    });

    await expect(dispatch(db, input)).rejects.toThrow('reservation is no longer available');
    expect(execAgent).not.toHaveBeenCalled();
  });

  it('does not reserve or start a stale execution claim', async () => {
    const db = createDb({
      execution: {
        agentId: input.agentId,
        id: 'execution-1',
        operationId: input.operationId,
        state: { status: 'completed', pending: undefined },
        topicId: input.topicId,
        userId: input.userId,
        workspaceId: input.workspaceId,
      },
    });

    await expect(dispatch(db, input)).rejects.toThrow('execution claim is no longer current');
    expect(db.insert).not.toHaveBeenCalled();
    expect(execAgent).not.toHaveBeenCalled();
  });
});
