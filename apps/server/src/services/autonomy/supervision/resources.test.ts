import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';

import { checkResource } from './resources';

const { queryDeviceList } = vi.hoisted(() => ({ queryDeviceList: vi.fn() }));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { queryDeviceList },
}));

const dbFor = (fileRows: Record<string, unknown>[], tasks: Record<string, unknown>[] = []) => {
  const where = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(fileRows)
    .mockResolvedValueOnce(tasks);
  const db = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        innerJoin: vi.fn(() => ({ where })),
        where,
      })),
    })),
  } as unknown as LobeChatDatabase;
  return { db, where };
};

const identity = {
  agentId: 'agent-1',
  operationId: 'operation-1',
  topicId: 'topic-1',
  userId: 'user-1',
  workspaceId: 'workspace-1',
};

describe('checkResource', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryDeviceList.mockResolvedValue([]);
  });

  it('waits for a referenced device to reconnect in the caller scope', async () => {
    const { db } = dbFor([]);
    queryDeviceList.mockResolvedValue([{ deviceId: 'device-1', online: true }]);

    await expect(checkResource(db, { ...identity, checkpoint: 'deviceId=device-1' })).resolves.toBe(
      'ready',
    );
    expect(queryDeviceList).toHaveBeenCalledWith(identity.userId, identity.workspaceId);
  });

  it('returns undefined when no resources or approval records are referenced', async () => {
    const { db } = dbFor([]);
    await expect(checkResource(db, { ...identity, checkpoint: 'Continue the task' })).resolves.toBe(
      undefined,
    );
  });

  it('waits for an owned file parsing task and reports its failure', async () => {
    const file = {
      chunkTaskId: '11111111-1111-4111-8111-111111111111',
      embeddingTaskId: null,
      id: 'file-1',
    };
    const waiting = dbFor([file], [{ id: file.chunkTaskId, status: 'processing' }]);
    await expect(
      checkResource(waiting.db, { ...identity, checkpoint: 'fileId=file-1' }),
    ).resolves.toBe('waiting');

    const failed = dbFor([file], [{ id: file.chunkTaskId, status: 'failed' }]);
    await expect(
      checkResource(failed.db, { ...identity, checkpoint: 'fileId=file-1' }),
    ).resolves.toBe('failed');
  });

  it('fails closed for missing files and malformed task IDs', async () => {
    const missing = dbFor([]);
    await expect(
      checkResource(missing.db, { ...identity, checkpoint: 'fileId=missing-file' }),
    ).resolves.toBe('failed');

    const malformed = dbFor([]);
    await expect(
      checkResource(malformed.db, { ...identity, checkpoint: 'taskId=not-a-uuid' }),
    ).resolves.toBe('failed');
    expect(malformed.where).toHaveBeenCalledTimes(1);
  });
});
it('fails closed when only one of multiple required files exists', async () => {
  const { db } = dbFor([{ id: 'file-1', chunkTaskId: null, embeddingTaskId: null }]);
  expect(await checkResource(db, { ...identity, checkpoint: 'fileId=file-1 fileId=file-2' })).toBe(
    'failed',
  );
});
