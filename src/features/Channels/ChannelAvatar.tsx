import { ICON_SIZE } from '@lobechat/const/iconSize';
import type { ChannelListItem } from '@lobechat/types';
import { Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Archive, Bot, Hash, type LucideIcon, MessagesSquare, Users } from 'lucide-react';

import AgentAvatar from '@/components/AgentAvatar';
import Avatar from '@/components/Avatar';

import { channelAvatarSource } from './channelAvatarModel';
import { mobileChannelKind } from './channelListModel';

const styles = stylex.create({
  fallback: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: 40,
    height: 40,
    borderRadius: 999,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillSecondary,
  },
});

const icons: Record<ReturnType<typeof mobileChannelKind>, LucideIcon> = {
  archived: Archive,
  community: Hash,
  directs: Bot,
  pairs: MessagesSquare,
  people: Users,
};

export const ChannelAvatar = ({
  channel,
  kind = mobileChannelKind(channel),
}: {
  channel: ChannelListItem;
  kind?: ReturnType<typeof mobileChannelKind>;
}) => {
  const source = channelAvatarSource(channel);
  if (source.type === 'channel') {
    return (
      <Avatar
        avatar={source.avatar}
        name={source.name}
        shape={'circle'}
        size={40}
        title={source.name}
      />
    );
  }
  if (source.type === 'agent') {
    return (
      <AgentAvatar
        agentId={source.agentId}
        avatar={source.avatar}
        name={source.name}
        shape={'circle'}
        size={40}
        title={source.name}
      />
    );
  }
  if (source.type === 'member') {
    return (
      <Avatar
        avatar={source.avatar ?? undefined}
        background={source.backgroundColor ?? undefined}
        name={source.name}
        shape={'circle'}
        size={40}
        title={source.name}
      />
    );
  }

  return (
    <Flexbox aria-hidden {...stylex.props(styles.fallback)}>
      <Icon icon={icons[kind]} size={ICON_SIZE.lg} />
    </Flexbox>
  );
};
