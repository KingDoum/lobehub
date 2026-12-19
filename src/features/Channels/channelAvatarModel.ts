import type { ChannelListItem } from '@lobechat/types';

export type ChannelAvatarSource =
  | { avatar: string; name: string; type: 'channel' }
  | { agentId: string; avatar?: string; name: string; type: 'agent' }
  | {
      avatar: string | null;
      backgroundColor: string | null;
      name: string;
      type: 'member';
    }
  | { type: 'icon' };

export const channelAvatarSource = (channel: ChannelListItem): ChannelAvatarSource => {
  const channelName = channel.remark || channel.displayTitle || channel.title;
  if (channel.avatar) return { avatar: channel.avatar, name: channelName, type: 'channel' };

  const member = channel.memberAvatars?.[0];
  if (channel.agentId) {
    const agent = member?.actorType === 'agent' ? member : undefined;
    return {
      agentId: channel.agentId,
      avatar: agent?.avatar ?? undefined,
      name: agent?.name || channelName,
      type: 'agent',
    };
  }

  if (member && (channel.peerUserId || channel.agentPairKey)) {
    if (member.actorType === 'agent') {
      return {
        agentId: member.id,
        avatar: member.avatar ?? undefined,
        name: member.name || channelName,
        type: 'agent',
      };
    }
    return {
      avatar: member.avatar,
      backgroundColor: member.backgroundColor,
      name: member.name || channelName,
      type: 'member',
    };
  }

  return { type: 'icon' };
};
