import type { ChannelListItem } from '@lobechat/types';
import { useCallback } from 'react';

import { channelActions, channelSelectors, useChannelStore } from '@/store/channel';

export interface ChannelListState {
  /** `undefined` until the first read settles. */
  channels: ChannelListItem[] | undefined;
  error: unknown;
  refresh: () => Promise<unknown>;
}

/**
 * The caller's channel list, read while `enabled`.
 *
 * Fork note: upstream replaced this with a default that always has no channels
 * (lobehub/lobehub#24256); this build reads the restored Channel store instead.
 */
export const useChannelList = (enabled: boolean): ChannelListState => {
  const all = useChannelStore(channelSelectors.list);
  const channels = enabled ? (all as ChannelListItem[] | undefined) : undefined;
  const refresh = useCallback(async () => {
    await channelActions.refreshList();
  }, []);

  return { channels, error: undefined, refresh };
};
