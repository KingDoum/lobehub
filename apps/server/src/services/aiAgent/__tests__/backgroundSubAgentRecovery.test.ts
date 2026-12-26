import { beforeEach, describe, expect, it, vi } from 'vitest';

const { deliverBackgroundSubAgentResults, service } = vi.hoisted(() => {
  const deliverBackgroundSubAgentResults = vi.fn();
  const service = vi.fn(function () {
    return { deliverBackgroundSubAgentResults };
  });
  return { deliverBackgroundSubAgentResults, service };
});

vi.mock('../index', () => ({ AiAgentService: service }));

const { recoverBackgroundSubAgentDeliveries } = await import('../backgroundSubAgentRecovery');

const dbWithScopes = (scopes: unknown[]) => {
  const limit = vi.fn().mockResolvedValue(scopes);
  const where = vi.fn(() => ({ limit }));
  const innerJoin = vi.fn(() => ({ where }));
  const from = vi.fn(() => ({ innerJoin }));
  const selectDistinct = vi.fn(() => ({ from }));
  return { db: { selectDistinct } as any, selectDistinct };
};

describe('recoverBackgroundSubAgentDeliveries', () => {
  beforeEach(() => vi.clearAllMocks());

  it('re-enters each due topic under its own owner and workspace', async () => {
    const { db, selectDistinct } = dbWithScopes([
      { topicId: 'topic-1', userId: 'user-1', workspaceId: 'workspace-1' },
      { topicId: 'topic-2', userId: 'user-2', workspaceId: null },
    ]);

    await expect(recoverBackgroundSubAgentDeliveries(db)).resolves.toEqual({ topics: 2 });

    expect(selectDistinct).toHaveBeenCalledTimes(1);
    expect(service).toHaveBeenNthCalledWith(1, db, 'user-1', {
      workspaceId: 'workspace-1',
    });
    expect(service).toHaveBeenNthCalledWith(2, db, 'user-2', {
      workspaceId: undefined,
    });
    expect(deliverBackgroundSubAgentResults).toHaveBeenNthCalledWith(1, {
      topicId: 'topic-1',
    });
    expect(deliverBackgroundSubAgentResults).toHaveBeenNthCalledWith(2, {
      topicId: 'topic-2',
    });
  });
});
