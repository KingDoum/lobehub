import type { PendingChannelProposal } from '@lobechat/types';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useClientDataSWR } from '@/libs/swr';
import { channelService } from '@/services/channel';

import { CHANNEL_PROPOSALS_KEY, CHANNEL_PROPOSALS_REFRESH_INTERVAL } from './channelProposals';

interface UseChannelProposalsOptions {
  enabled?: boolean;
}

export const useChannelProposals = ({ enabled = true }: UseChannelProposalsOptions = {}) => {
  const workspaceId = useActiveWorkspaceId();
  const response = useClientDataSWR<PendingChannelProposal[]>(
    enabled ? CHANNEL_PROPOSALS_KEY : null,
    () => channelService.proposals(),
    {
      dedupingInterval: 1000,
      focusThrottleInterval: 0,
      refreshInterval: CHANNEL_PROPOSALS_REFRESH_INTERVAL,
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
    },
  );

  return {
    ...response,
    proposals: response.data ?? [],
    workspaceId,
  };
};
