import { CHANNEL_IDLE_REFRESH_MS } from '@lobechat/const';

import { fetchChannelRunTopics } from '@/business/client/channel/channelRunTopics';
import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useClientDataSWR } from '@/libs/swr';

/**
 * The Agent's Channel run topics the caller may read, read only while the 「Channel」 source is
 * picked. Members keep asking the Agent in its Channels without notifying this page, so the list
 * refreshes like the idle Channel list.
 */
export const useChannelRunTopics = (agentId: string | undefined, enabled: boolean) => {
  const workspaceId = useActiveWorkspaceId();
  const { data, error, isLoading, mutate } = useClientDataSWR(
    enabled && agentId ? ['agentTopicManager', 'channelRunTopics', workspaceId, agentId] : null,
    () => fetchChannelRunTopics(agentId!),
    { refreshInterval: CHANNEL_IDLE_REFRESH_MS },
  );
  return {
    error: enabled && !data ? error : undefined,
    loading: enabled && isLoading,
    retry: () => void mutate(),
    topics: enabled ? (data ?? []) : [],
  };
};
