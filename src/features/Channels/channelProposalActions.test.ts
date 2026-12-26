import { afterEach, describe, expect, it, vi } from 'vitest';

import { runChannelProposalAction } from './channelProposalActions';

const markResolved = vi.hoisted(() => vi.fn());

vi.mock('@/services/channel', () => ({
  channelService: { rejectProposal: vi.fn() },
}));
vi.mock('./channelProposals', () => ({
  markChannelProposalResolved: markResolved,
}));

describe('runChannelProposalAction', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('joins concurrent copies of the same approval into one mutation', async () => {
    let finish: (value: string) => void = () => {};
    const execute = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const request = {
      action: 'approve' as const,
      execute,
      proposalId: 'proposal-1',
      workspaceId: 'workspace-a',
    };

    const first = runChannelProposalAction(request);
    const second = runChannelProposalAction(request);
    finish('channel-1');

    await expect(Promise.all([first, second])).resolves.toEqual(['channel-1', 'channel-1']);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(markResolved).toHaveBeenCalledWith('workspace-a', 'proposal-1');
  });

  it('allows a retry after the first mutation rejects', async () => {
    const execute = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce('channel-2');
    const request = {
      action: 'approve' as const,
      execute,
      proposalId: 'proposal-2',
      workspaceId: null,
    };

    await expect(runChannelProposalAction(request)).rejects.toThrow('offline');
    await expect(runChannelProposalAction(request)).resolves.toBe('channel-2');
    expect(execute).toHaveBeenCalledTimes(2);
    expect(markResolved).toHaveBeenCalledTimes(1);
  });

  it('keeps the same proposal id independent across workspaces', async () => {
    const execute = vi.fn(async () => 'channel-3');
    const base = {
      action: 'approve' as const,
      execute,
      proposalId: 'proposal-3',
    };

    await Promise.all([
      runChannelProposalAction({ ...base, workspaceId: 'workspace-a' }),
      runChannelProposalAction({ ...base, workspaceId: 'workspace-b' }),
    ]);

    expect(execute).toHaveBeenCalledTimes(2);
    expect(markResolved).toHaveBeenCalledWith('workspace-a', 'proposal-3');
    expect(markResolved).toHaveBeenCalledWith('workspace-b', 'proposal-3');
  });
});
