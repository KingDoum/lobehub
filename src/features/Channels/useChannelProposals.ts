import type { PendingChannelProposalPage } from '@lobechat/types';
import { useState } from 'react';

import {
  getActiveWorkspaceId,
  useActiveWorkspaceId,
} from '@/business/client/hooks/useActiveWorkspaceId';
import { useClientDataSWR } from '@/libs/swr';
import { channelService } from '@/services/channel';

import { CHANNEL_PROPOSALS_KEY, CHANNEL_PROPOSALS_REFRESH_INTERVAL } from './channelProposals';

interface UseChannelProposalsOptions {
  enabled?: boolean;
}

const loadedPages = new Map<string | null, number>();

export const resetChannelProposalPagesForTests = () => loadedPages.clear();

const pageCount = (workspaceId: string | null) => loadedPages.get(workspaceId) ?? 1;

export const useChannelProposals = ({ enabled = true }: UseChannelProposalsOptions = {}) => {
  const workspaceId = useActiveWorkspaceId();
  const scope = workspaceId ?? 'personal';
  const response = useClientDataSWR<PendingChannelProposalPage>(
    enabled ? CHANNEL_PROPOSALS_KEY : null,
    async () => {
      const items: PendingChannelProposalPage['items'] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      let nextCursor: string | null = null;

      for (let page = 0; page < pageCount(workspaceId); page++) {
        const result = await channelService.proposalsPage(cursor ? { cursor } : undefined);
        for (const proposal of result.items) {
          if (seen.has(proposal.id)) continue;
          seen.add(proposal.id);
          items.push(proposal);
        }
        nextCursor = result.nextCursor;
        if (!nextCursor) break;
        cursor = nextCursor;
      }

      return { items, nextCursor };
    },
    {
      dedupingInterval: 1000,
      focusThrottleInterval: 0,
      refreshInterval: CHANNEL_PROPOSALS_REFRESH_INTERVAL,
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
    },
  );
  const [loadingMoreScope, setLoadingMoreScope] = useState<string | null>(null);
  const [loadMoreFailure, setLoadMoreFailure] = useState<{
    error: unknown;
    scope: string;
  } | null>(null);
  const nextCursor = response.data?.nextCursor ?? null;
  const isLoadingMore = loadingMoreScope === scope;

  const loadMore = async () => {
    if (!nextCursor || isLoadingMore) return;
    setLoadingMoreScope(scope);
    setLoadMoreFailure(null);
    try {
      loadedPages.set(workspaceId, pageCount(workspaceId) + 1);
      await response.mutate();
      if (getActiveWorkspaceId() !== workspaceId) return;
    } catch (error) {
      if (getActiveWorkspaceId() === workspaceId) setLoadMoreFailure({ error, scope });
    } finally {
      setLoadingMoreScope((current) => (current === scope ? null : current));
    }
  };

  return {
    ...response,
    hasMore: Boolean(nextCursor),
    isLoadingMore,
    loadMore,
    loadMoreError: loadMoreFailure?.scope === scope ? loadMoreFailure.error : undefined,
    proposals: response.data?.items ?? [],
    workspaceId,
  };
};
