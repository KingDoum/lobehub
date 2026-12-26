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
  refreshChannelProposals,
} from './channelProposals';
import {
  resetChannelProposalPagesForTests,
  useChannelProposals,
} from './useChannelProposals';

const workspace = vi.hoisted(() => ({ current: 'workspace-a' as string | null }));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  getActiveWorkspaceId: () => workspace.current,
  useActiveWorkspaceId: () => workspace.current,
}));
vi.mock('@/services/channel', () => ({
  channelService: { proposalsPage: vi.fn() },
}));

const proposal = (id: string): PendingChannelProposal => ({
  agents: [{ agentId: 'agent-1' }],
  id,
  opening: 'Start',
  proposer: 'Agent One',
  title: `Channel ${id}`,
});

const page = (items: PendingChannelProposal[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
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
    resetChannelProposalPagesForTests();
    vi.mocked(channelService.proposalsPage).mockReset();
    workspace.current = 'workspace-a';
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('shares one pending list between the home and sidebar entries', async () => {
    const pending = proposal('proposal-1');
    vi.mocked(channelService.proposalsPage).mockResolvedValue(page([pending]));
    const wrapper = createWrapper();

    const home = renderHook(() => useChannelProposals(), { wrapper });
    const sidebar = renderHook(() => useChannelProposals(), { wrapper });
    await settle();

    expect(home.result.current.proposals).toEqual([pending]);
    expect(sidebar.result.current.proposals).toEqual([pending]);
    expect(channelService.proposalsPage).toHaveBeenCalledTimes(1);

    // The server has committed the decision when the cache update runs.
    vi.mocked(channelService.proposalsPage).mockResolvedValue(page([]));
    await act(async () => {
      await markChannelProposalResolved(workspace.current, pending.id);
    });

    expect(home.result.current.proposals).toEqual([]);
    expect(sidebar.result.current.proposals).toEqual([]);
  });

  it('settles as an empty list and exposes request failures with a retry', async () => {
    vi.mocked(channelService.proposalsPage)
      .mockResolvedValueOnce(page([]))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(page([proposal('proposal-2')]));
    const wrapper = createWrapper();
    const first = renderHook(() => useChannelProposals(), { wrapper });
    await settle();
    expect(first.result.current.proposals).toEqual([]);
    expect(first.result.current.data).toEqual(page([]));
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
    vi.mocked(channelService.proposalsPage)
      .mockResolvedValueOnce(page([pending]))
      .mockResolvedValueOnce(page([]));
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
    vi.mocked(channelService.proposalsPage)
      .mockResolvedValueOnce(page([first]))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerSecond = () => resolve(page([]));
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
    expect(hook.result.current.data).toEqual(page([]));
  });

  it('loads later pages into the shared cache without duplicating proposals', async () => {
    const first = proposal('proposal-page-1');
    const second = proposal('proposal-page-2');
    vi.mocked(channelService.proposalsPage)
      .mockResolvedValueOnce(page([first], 'cursor-1'))
      .mockResolvedValueOnce(page([first], 'cursor-1'))
      .mockResolvedValueOnce(page([second, first]));
    const wrapper = createWrapper();
    const home = renderHook(() => useChannelProposals(), { wrapper });
    const sidebar = renderHook(() => useChannelProposals(), { wrapper });
    await settle();

    expect(home.result.current.hasMore).toBe(true);
    await act(async () => {
      await home.result.current.loadMore();
    });

    expect(channelService.proposalsPage).toHaveBeenLastCalledWith({ cursor: 'cursor-1' });
    expect(home.result.current.proposals).toEqual([first, second]);
    expect(sidebar.result.current.proposals).toEqual([first, second]);
    expect(home.result.current.hasMore).toBe(false);
  });

  it('keeps loaded pages through polling, revalidation and approval refreshes', async () => {
    const first = Array.from({ length: 50 }, (_, index) => proposal(`loaded-page-${index + 1}`));
    const second = proposal('loaded-page-51');
    const expectedIds = [...first.map(({ id }) => id), second.id];
    vi.mocked(channelService.proposalsPage).mockImplementation((options) =>
      Promise.resolve(options?.cursor ? page([second]) : page(first, 'cursor-1')),
    );
    const wrapper = createWrapper();
    const hook = renderHook(() => useChannelProposals(), { wrapper });
    await settle();

    await act(async () => {
      await hook.result.current.loadMore();
    });
    expect(hook.result.current.proposals.map(({ id }) => id)).toEqual(expectedIds);

    const callsBeforePoll = vi.mocked(channelService.proposalsPage).mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHANNEL_PROPOSALS_REFRESH_INTERVAL);
    });
    expect(vi.mocked(channelService.proposalsPage).mock.calls.length).toBe(
      callsBeforePoll + 2,
    );
    expect(hook.result.current.proposals.map(({ id }) => id)).toEqual(expectedIds);

    // Window focus and manual revalidation both invoke this same SWR fetcher.
    const callsBeforeRevalidation = vi.mocked(channelService.proposalsPage).mock.calls.length;
    await act(async () => {
      await hook.result.current.mutate();
    });
    expect(vi.mocked(channelService.proposalsPage).mock.calls.length).toBe(
      callsBeforeRevalidation + 2,
    );
    expect(hook.result.current.proposals.map(({ id }) => id)).toEqual(expectedIds);

    const callsBeforeApprovalRefresh = vi.mocked(channelService.proposalsPage).mock.calls.length;
    await act(async () => {
      await refreshChannelProposals();
    });
    expect(vi.mocked(channelService.proposalsPage).mock.calls.length).toBe(
      callsBeforeApprovalRefresh + 2,
    );
    expect(hook.result.current.proposals.map(({ id }) => id)).toEqual(expectedIds);
  });

  it('does not clear a new workspace when an old approval settles after switching', async () => {
    const oldWorkspace = proposal('proposal-old-workspace');
    const newWorkspace = proposal('proposal-new-workspace');
    vi.mocked(channelService.proposalsPage)
      .mockResolvedValueOnce(page([oldWorkspace]))
      .mockResolvedValueOnce(page([newWorkspace]));
    const wrapper = createWrapper();
    const hook = renderHook(() => useChannelProposals(), { wrapper });
    await settle();

    workspace.current = 'workspace-b';
    hook.rerender();
    await settle();
    expect(hook.result.current.proposals).toEqual([newWorkspace]);

    await act(async () => {
      await markChannelProposalResolved('workspace-a', oldWorkspace.id);
    });
    expect(hook.result.current.proposals).toEqual([newWorkspace]);
  });
});
