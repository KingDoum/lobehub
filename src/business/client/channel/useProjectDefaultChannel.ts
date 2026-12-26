import type { ChannelListItem } from '@lobechat/types';

import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';
import { channelActions, channelSelectors, useChannelStore } from '@/store/channel';

export const projectDefaultChannel = (
  channels:
    | Pick<
        ChannelListItem,
        | 'id'
        | 'status'
        | 'agentIds'
        | 'hidden'
        | 'joined'
        | 'projectDefault'
        | 'projectId'
        | 'lastMessage'
      >[]
    | undefined,
  projectId: string,
  mainAgentId: string,
) =>
  channels?.find(
    (c) =>
      c.projectId === projectId &&
      c.projectDefault &&
      !c.hidden &&
      c.joined !== false &&
      c.status === 'active' &&
      c.agentIds?.includes(mainAgentId),
  );

export const useProjectDefaultChannel = (projectId: string, mainAgentId: string) => {
  const enabled = useChannelsEnabled() && !!projectId && !!mainAgentId;
  const sync = channelActions.useFetchList(enabled);
  const channels = useChannelStore(channelSelectors.list);
  const channel =
    enabled && !sync.error ? projectDefaultChannel(channels, projectId, mainAgentId) : undefined;
  return {
    channelId: channel?.id,
    hasMessages: !!channel?.lastMessage,
    loading: enabled && !channels && !sync.error,
  };
};
