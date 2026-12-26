import type { ChannelDetail, ChannelListItem } from '@lobechat/types';

import { isTrpcErrorCode } from '@/utils/trpcError';

/** Retain content during transport failures, but hide it once access is revoked. */
export const visibleChannelDetail = (cached: ChannelDetail | undefined, error: unknown) =>
  isTrpcErrorCode(error, 'NOT_FOUND') ||
  isTrpcErrorCode(error, 'FORBIDDEN') ||
  isTrpcErrorCode(error, 'UNAUTHORIZED')
    ? undefined
    : cached;

/**
 * Reply availability in one conversation. Not being a member does not remove the composer:
 * sending from an open project Channel joins it, as it did before the phone thread view.
 */
export const canReplyInConversation = (detail: ChannelDetail, threadId?: string | null) => {
  const thread = threadId ? detail.threads.find((entry) => entry.id === threadId) : undefined;
  return (
    !detail.readOnly &&
    !detail.channel.agentPairKey &&
    detail.channel.status !== 'archived' &&
    thread?.status !== 'archived'
  );
};

/**
 * Inviting needs an admin of an open Channel; archived Channels take no new members until
 * reopened. Inviting from a direct conversation starts a new group instead of joining it.
 */
export const canInviteMembers = (channel: Pick<ChannelListItem, 'canDelete' | 'status'>) =>
  channel.canDelete && channel.status !== 'archived';
