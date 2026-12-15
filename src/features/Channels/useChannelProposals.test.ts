import type { PendingChannelProposal } from '@lobechat/types';
import { act, cleanup, renderHook } from '@testing-library/react';
import { createElement, type PropsWithChildren, useEffect } from 'react';
import { SWRConfig, useSWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setScopedMutate } from '@/libs/swr/mutate';
import { channelService } from '@/services/channel';

import {
  CHANNEL_PROPOSALS_REFRESH_INTERVAL,
  markChannelProposalResolved,
} from './channelProposals';
import { useChannelProposals } from './useChannelProposals';

const workspace = vi.hoisted(() => ({ current: 'workspace-a' as string | null }));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  getActiveWorkspaceId: () => workspace.current,
  useActiveWorkspaceId: () => workspace.current,
}));
vi.mock('@/services/channel', () => ({
  channelService: { proposals: vi.fn() },
}));

const proposal = (id: string): PendingChannelProposal => ({
  agents: [{ agentId: 'agent-1' }],
  id,
  opening: 'Start',
  proposer: 'Agent One',
  title: `Channel ${id}`,
});

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });

const createWrapper = () => {
  const cache = new Map();
  const ScopedMutate = ({ children }: PropsWithChildren) => {
    const { mutate } = useSWRConfig();
    useEffect(() => setScopedMutate(mutate), [mutate]);
    return children;
  };

  return ({ children }: PropsWithChildren) =>
    createElement(
      SWRConfig,
      {
        value: {
          dedupingInterval: 0,
          provider: () => cache,
          shouldRetryOnError: false,
        },
      },
      createElement(ScopedMutate, null, children),
    );
};

describe('useChannelProposals', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(channelService.proposals).mockReset();
    workspace.current = 'workspace-a';
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('shares one pending list between the home and sidebar entries', async () => {
    const pending = proposal('proposal-1');
    vi.mocked(channelService.proposals).mockResolvedValue([pending]);
    const wrapper = createWrapper();

    const home = renderHook(() => useChannelProposals(), { wrapper });
    const sidebar = renderHook(() => useChannelProposals(), { wrapper });
    await settle();

    expect(home.result.current.proposals).toEqual([pending]);
    expect(sidebar.result.current.proposals).toEqual([pending]);
    expect(channelService.proposals).toHaveBeenCalledTimes(1);

    // The server has committed the decision when the cache update runs.
    vi.mocked(channelService.proposals).mockResolvedValue([]);
    await act(async () => {
      await markChannelProposalResolved(workspace.current, pending.id);
    });

    expect(home.result.current.proposals).toEqual([]);
    expect(sidebar.result.current.proposals).toEqual([]);
  });

  it('settles as an empty list and exposes request failures with a retry', async () => {
    vi.mocked(channelService.proposals)
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([proposal('proposal-2')]);
    const wrapper = createWrapper();
    const first = renderHook(() => useChannelProposals(), { wrapper });
    await settle();
    expect(first.result.current.proposals).toEqual([]);
    expect(first.result.current.data).toEqual([]);
    first.unmount();

    const second = renderHook(() => useChannelProposals(), { wrapper: createWrapper() });
    await settle();
    expect(second.result.current.error).toEqual(new Error('offline'));

    await act(async () => {
      await second.result.current.mutate();
    });
    expect(second.result.current.proposals.map(({ id }) => id)).toEqual(['proposal-2']);
  });

  it('picks up a decision made on another client on the next poll', async () => {
    const pending = proposal('proposal-3');
    vi.mocked(channelService.proposals).mockResolvedValueOnce([pending]).mockResolvedValueOnce([]);
    const wrapper = createWrapper();
    const first = renderHook(() => useChannelProposals(), { wrapper });
    const second = renderHook(() => useChannelProposals(), { wrapper });
    await settle();

    expect(first.result.current.proposals).toHaveLength(1);
    expect(second.result.current.proposals).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHANNEL_PROPOSALS_REFRESH_INTERVAL);
    });

    expect(first.result.current.proposals).toEqual([]);
    expect(second.result.current.proposals).toEqual([]);
  });

  it('does not paint the previous workspace while the next workspace loads', async () => {
    const first = proposal('workspace-a-proposal');
    let answerSecond = () => {};
    vi.mocked(channelService.proposals)
      .mockResolvedValueOnce([first])
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerSecond = () => resolve([]);
          }),
      );
    const wrapper = createWrapper();
    const hook = renderHook(() => useChannelProposals(), { wrapper });
    await settle();
    expect(hook.result.current.proposals).toEqual([first]);

    workspace.current = 'workspace-b';
    hook.rerender();
    expect(hook.result.current.proposals).toEqual([]);

    await act(async () => answerSecond());
    expect(hook.result.current.data).toEqual([]);
  });
});
