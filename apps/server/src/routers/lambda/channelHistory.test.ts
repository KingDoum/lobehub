import type { ChannelCliApi } from '@lobechat/types';
import { initTRPC } from '@trpc/server';
import { describe, expect, it, vi } from 'vitest';

import { HeteroOperationPrincipalError } from '@/server/services/heterogeneousAgent/operationPrincipal';

import { channelHistoryProcedures } from './channelHistory';

const { createThread, principal } = vi.hoisted(() => ({
  createThread: vi.fn(),
  principal: vi.fn(),
}));
vi.mock('@/libs/trpc/lambda', async () => ({
  heteroAuthedProcedure: (await import('@trpc/server')).initTRPC.create().procedure,
}));
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: ({ next }: { next: () => unknown }) => next(),
}));
vi.mock('@/server/services/heterogeneousAgent/operationPrincipal', () => ({
  HeteroOperationPrincipalError: class extends Error {
    status = 403;
  },
  resolveActiveHeteroOperationPrincipal: principal,
}));
vi.mock('@/server/services/channel/ChannelThreadService', () => ({
  ChannelThreadService: class {
    createThread = createThread;
  },
}));
vi.mock('@/server/services/channel/ChannelService', () => ({ ChannelService: class {} }));
vi.mock('@/server/services/channel/ChannelHistoryService', () => ({
  ChannelHistoryService: class {},
}));
vi.mock('@/server/services/channel/ChannelMessagingService', () => ({
  ChannelMessagingService: class {},
}));
vi.mock('@/server/services/channel/ChannelCardService', () => ({ ChannelCardService: class {} }));
vi.mock('@/server/services/channel/delegated', () => ({}));
vi.mock('@/database/repositories/channel/proposal', () => ({}));
vi.mock('@/database/repositories/channel', () => ({ ChannelError: class extends Error {} }));

const api = initTRPC.create().router({ channel: channelHistoryProcedures });
const run = { heteroAuthKind: 'operation', heteroOperation: { operation_id: 'op' } };
const input: Parameters<ChannelCliApi['startThread']['mutate']>[0] = {
  agentId: 'engineer',
  content: 'Implement',
  requestKey: 'repeat',
  title: 'Work',
};

describe('channel.startThread', () => {
  it('returns the CLI result under the active messaging operation with a stable retry key', async () => {
    principal.mockResolvedValue({ userId: 'u', operationId: 'op' });
    const result = {
      agent: { agentId: 'engineer', name: 'Engineer' },
      messageId: 'm',
      threadId: 't',
      title: 'Work',
    };
    createThread.mockResolvedValue(result);
    const caller = api.createCaller(run);
    const mutate: ChannelCliApi['startThread']['mutate'] = caller.channel.startThread;
    await expect(mutate(input)).resolves.toEqual(result);
    expect(principal).toHaveBeenCalledWith(
      expect.objectContaining({ capability: 'channel:message', operationId: 'op' }),
    );
    expect(createThread).toHaveBeenCalledWith(
      { agentId: 'engineer', content: 'Implement', title: 'Work' },
      'cli:repeat',
    );
  });
  it('does not start work when the current operation lacks messaging permission', async () => {
    createThread.mockClear();
    principal.mockRejectedValueOnce(new HeteroOperationPrincipalError('Read only', 403));
    await expect(api.createCaller(run).channel.startThread(input)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(createThread).not.toHaveBeenCalled();
  });
  it('rejects missing operation, foreign channel and empty key before posting', async () => {
    createThread.mockClear();
    await expect(api.createCaller({}).channel.startThread(input)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    principal.mockResolvedValue({ userId: 'u', operationId: 'op' });
    const caller = api.createCaller(run);
    for (const invalid of [
      { ...input, channelId: 'other' },
      { ...input, requestKey: ' ' },
      { ...input, title: 'a'.repeat(201) },
    ]) {
      await expect(caller.channel.startThread(invalid)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
    }
    expect(createThread).not.toHaveBeenCalled();
  });
});
