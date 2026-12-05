import { useChannelStore } from '@/store/channel';

/**
 * Fork note: upstream replaced these with no-ops (lobehub/lobehub#24256); this build restores the
 * behaviour of the removed OSS client.
 */
export { refreshChannelListIfEnabled } from '@/store/channel/refreshIfEnabled';

/** Lets restored threads show again after the store hid them as removed. */
export const forgetThreadRemovals = (threadIds: string[]): void => {
  useChannelStore.getState().forgetThreadRemovals(threadIds);
};

/** Drops the signed-in user's channel data. */
export const resetChannelUserData = (): void => {
  useChannelStore.getState().reset();
};
