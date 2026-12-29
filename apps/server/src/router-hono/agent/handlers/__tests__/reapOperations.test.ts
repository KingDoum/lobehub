import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getServerDB, recoverBackground, recoverChannels, sweep } = vi.hoisted(() => ({
  getServerDB: vi.fn().mockResolvedValue({}),
  recoverBackground: vi.fn().mockResolvedValue({ topics: 1 }),
  recoverChannels: vi.fn().mockResolvedValue(undefined),
  sweep: vi.fn().mockResolvedValue({ examined: 0, failed: 0 }),
}));

vi.mock('@/business/server/channel/recover', () => ({ recoverChannels }));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB }));
vi.mock('@/server/services/agentRuntime', () => ({
  StaleOperationReaper: vi.fn(function () {
    return { sweep };
  }),
}));
vi.mock('@/server/services/aiAgent/backgroundSubAgentRecovery', () => ({
  recoverBackgroundSubAgentDeliveries: recoverBackground,
}));

const { reapOperations } = await import('../reapOperations');

describe('reapOperations', () => {
  beforeEach(() => vi.clearAllMocks());

  it('recovers background results on the scheduled path without a new agent step', async () => {
    const response = await reapOperations({
      json: (body: unknown, status: number) => ({ body, status }),
      req: { query: () => undefined },
    } as any);

    expect(recoverBackground).toHaveBeenCalledWith(expect.any(Object));
    expect(response).toMatchObject({ status: 200 });
  });
});
