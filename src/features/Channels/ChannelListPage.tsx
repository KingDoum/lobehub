'use client';

import { CHANNEL_URL } from '@lobechat/const';
import type { ChannelListItem } from '@lobechat/types';
import { ActionIcon, Button, Center, Flexbox, Icon, Skeleton, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  Archive,
  Bot,
  ChevronDown,
  ChevronRight,
  Hash,
  type LucideIcon,
  MessagesSquare,
  Plus,
  Users,
} from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useSWR from 'swr';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import NotFound from '@/components/404';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { channelService } from '@/services/channel';
import { channelActions, channelSelectors, useChannelStore } from '@/store/channel';

import { openChannelProposal, openCreateChannel } from './CreateChannel';
import { threadTitle } from './threadTitle';
import { useChannelProposals } from './useChannelProposals';
import { useChannelsEnabled } from './useChannelsEnabled';

const styles = stylex.create({
  row: {
    cursor: 'pointer',
    paddingInline: 16,
    paddingBlock: 10,
  },
  threadRow: {
    cursor: 'pointer',
    paddingBlock: 8,
    paddingInline: 16,
    marginInlineStart: 26,
    borderInlineStartColor: cssVar.colorBorderSecondary,
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: 2,
  },
  groupHeader: {
    cursor: 'pointer',
    paddingBlock: 8,
    paddingInline: 16,
  },
  badge: {
    minWidth: 18,
    height: 18,
    paddingInline: 5,
    borderRadius: 999,
    fontSize: 11,
    fontWeight: 600,
    lineHeight: 1,
    color: cssVar.colorTextLightSolid,
    backgroundColor: cssVar.colorError,
  },
});

const channelName = (channel: ChannelListItem) =>
  channel.remark || channel.displayTitle || channel.title;

const byActivity = (a: ChannelListItem, b: ChannelListItem) =>
  (b.updatedAt?.getTime() ?? b.createdAt.getTime()) -
  (a.updatedAt?.getTime() ?? a.createdAt.getTime());

/** A Channel's threads, read on demand: only an expanded row mounts this. */
const ChannelThreads = memo(
  ({
    channel,
    onOpenThread,
  }: {
    channel: ChannelListItem;
    onOpenThread: (threadId: string) => void;
  }) => {
    const { t } = useTranslation('channel');
    const view = useMemo(() => ({ channelId: channel.id, threadId: null }), [channel.id]);
    channelActions.useFetchDetail(view);
    const detail = useChannelStore(channelSelectors.detail(view));
    if (!detail) return <Skeleton height={36} />;

    const threads = detail.threads.filter((thread) => thread.status !== 'archived');
    if (!threads.length) {
      return (
        <Flexbox paddingBlock={8} paddingInline={16}>
          <Text fontSize={12} type="secondary">
            {t('mobile.noThreads')}
          </Text>
        </Flexbox>
      );
    }

    return (
      <>
        {threads.map((thread) => {
          const root = detail.messages.find((message) => message.id === thread.rootMessageId);
          const label = threadTitle(root, thread) ?? `${t('thread')} ${thread.rootSequence}`;
          return (
            <Flexbox
              horizontal
              align="center"
              gap={8}
              key={thread.id}
              {...stylex.props(styles.threadRow)}
              onClick={(event) => {
                event.stopPropagation();
                onOpenThread(thread.id);
              }}
            >
              <Icon color={cssVar.colorTextTertiary} icon={MessagesSquare} />
              <Flexbox flex={1}>
                <Text ellipsis fontSize={13}>
                  {label}
                </Text>
              </Flexbox>
              {(thread.replyCount ?? 0) > 0 && (
                <Text fontSize={12} type="secondary">
                  {thread.replyCount}
                </Text>
              )}
            </Flexbox>
          );
        })}
      </>
    );
  },
);

ChannelThreads.displayName = 'ChannelThreads';

const ChannelRow = memo(
  ({
    channel,
    expandable,
    expanded,
    icon,
    onOpen,
    onOpenThread,
    onToggleThreads,
  }: {
    channel: ChannelListItem;
    expandable: boolean;
    expanded: boolean;
    /** Left icon for this row; the kind of Channel decides it when omitted. */
    icon?: LucideIcon;
    onOpen: () => void;
    onOpenThread: (threadId: string) => void;
    onToggleThreads: () => void;
  }) => {
    const unread = channel.unreadCount ?? 0;
    const preview = channel.lastMessage?.content;

    return (
      <Flexbox gap={1}>
        <Flexbox horizontal align="center" gap={10} {...stylex.props(styles.row)} onClick={onOpen}>
          <Icon color={cssVar.colorTextSecondary} icon={icon ?? (channel.agentId ? Bot : Hash)} />
          <Flexbox flex={1} gap={2}>
            <Flexbox horizontal align="center" gap={6}>
              <Flexbox flex={1}>
                <Text ellipsis weight={500}>
                  {channelName(channel)}
                </Text>
              </Flexbox>
              {unread > 0 && (
                <Center {...stylex.props(styles.badge)}>{unread > 99 ? '99+' : unread}</Center>
              )}
            </Flexbox>
            {preview && (
              <Text ellipsis fontSize={12} type="secondary">
                {preview}
              </Text>
            )}
          </Flexbox>
          {expandable && (
            <ActionIcon
              aria-expanded={expanded}
              aria-label={channelName(channel)}
              icon={expanded ? ChevronDown : ChevronRight}
              size="small"
              onClick={(event) => {
                event.stopPropagation();
                onToggleThreads();
              }}
            />
          )}
        </Flexbox>
        {expanded && <ChannelThreads channel={channel} onOpenThread={onOpenThread} />}
      </Flexbox>
    );
  },
);

ChannelRow.displayName = 'ChannelRow';

const Group = ({
  children,
  count,
  defaultOpen,
  title,
}: {
  children: React.ReactNode;
  count: number;
  defaultOpen: boolean;
  title: string;
}) => {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <Flexbox>
      <Flexbox
        horizontal
        align="center"
        gap={6}
        {...stylex.props(styles.groupHeader)}
        onClick={() => setOpen(!open)}
      >
        <Icon color={cssVar.colorTextTertiary} icon={open ? ChevronDown : ChevronRight} />
        <Text fontSize={13} type="secondary" weight={600}>
          {title}
        </Text>
        <Text fontSize={12} type="secondary">
          {count}
        </Text>
      </Flexbox>
      {open && children}
    </Flexbox>
  );
};

function MobileChannelList() {
  const { t } = useTranslation('channel');
  const navigate = useWorkspaceAwareNavigate();
  const workspaceId = useActiveWorkspaceId();
  const sync = channelActions.useFetchList();
  const proposals = useChannelProposals();
  const all = useChannelStore(channelSelectors.list);
  // The list leaves Agent-to-Agent conversations out; ask for them explicitly. The workspace is
  // part of the key, or switching workspace would keep showing the previous one's pairs.
  const { data: withPairs } = useSWR(['channel/list', 'agent-pairs', workspaceId], () =>
    channelService.list({ includeAgentPairs: true }),
  );
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const { archived, community, directs, pairs, people } = useMemo(() => {
    const archived: ChannelListItem[] = [];
    const community: ChannelListItem[] = [];
    const directs: ChannelListItem[] = [];
    const pairs: ChannelListItem[] = [];
    const people: ChannelListItem[] = [];
    const pairRows = (withPairs ?? []).filter((channel) => channel.agentPairKey);

    for (const channel of all ?? []) {
      // A Channel the reader hid from their own sidebar stays hidden on the phone too.
      if (channel.hidden) continue;
      if (channel.status === 'archived') {
        archived.push(channel);
        continue;
      }
      // Agent-to-Agent conversations come with the pairs request, not this one.
      if (channel.agentPairKey) continue;
      // A conversation with another person is not a group Channel; it only shares the storage
      // kind. Filing it under "Channels" would put a private chat behind a `#`.
      if (channel.peerUserId) people.push(channel);
      // A direct Channel that never held a message is a row the system opened on its own; it
      // stays out until something is said in it.
      else if (channel.agentId) {
        if (channel.lastMessage) directs.push(channel);
      } else community.push(channel);
    }
    for (const channel of pairRows) {
      if (channel.status !== 'archived' && !channel.hidden) pairs.push(channel);
    }

    for (const list of [archived, community, directs, pairs, people]) list.sort(byActivity);
    return { archived, community, directs, pairs, people };
  }, [all, withPairs]);

  const open = (channel: ChannelListItem) =>
    navigate(CHANNEL_URL(channel.id, null, channel.projectId));
  const openThread = (channel: ChannelListItem, threadId: string) =>
    navigate(CHANNEL_URL(channel.id, threadId, channel.projectId));

  if (!all && !sync.error) {
    return (
      <Flexbox gap={16} padding={16}>
        <Skeleton height={56} />
        <Skeleton height={56} />
        <Skeleton height={56} />
      </Flexbox>
    );
  }

  return (
    <Flexbox gap={8} paddingBlock={8}>
      <Flexbox gap={8} paddingInline={16}>
        <Button
          icon={Plus}
          size="large"
          onClick={() => openCreateChannel((id) => navigate(CHANNEL_URL(id)))}
        >
          {t('create')}
        </Button>
        {proposals.error && (
          <Button onClick={() => void proposals.mutate()}>{t('proposal.retry')}</Button>
        )}
        {proposals.proposals.map((p) => (
          <Button
            key={p.id}
            size="large"
            onClick={() =>
              openChannelProposal(p, (id) => {
                if (id) navigate(CHANNEL_URL(id));
              })
            }
          >
            <Text ellipsis>{t('proposal.review', { name: p.proposer, title: p.title })}</Text>
          </Button>
        ))}
        {proposals.hasMore && (
          <Button loading={proposals.isLoadingMore} onClick={() => void proposals.loadMore()}>
            {t('proposal.loadMore')}
          </Button>
        )}
      </Flexbox>
      {community.length > 0 && (
        <Group defaultOpen count={community.length} title={t('mobile.groups.channels')}>
          {community.map((channel) => (
            <ChannelRow
              expandable
              channel={channel}
              expanded={expandedId === channel.id}
              key={channel.id}
              onOpen={() => open(channel)}
              onOpenThread={(threadId) => openThread(channel, threadId)}
              onToggleThreads={() => setExpandedId(expandedId === channel.id ? null : channel.id)}
            />
          ))}
        </Group>
      )}

      {people.length > 0 && (
        <Group count={people.length} defaultOpen={false} title={t('mobile.groups.people')}>
          {people.map((channel) => (
            <ChannelRow
              expandable
              channel={channel}
              expanded={expandedId === channel.id}
              icon={Users}
              key={channel.id}
              onOpen={() => open(channel)}
              onOpenThread={(threadId) => openThread(channel, threadId)}
              onToggleThreads={() => setExpandedId(expandedId === channel.id ? null : channel.id)}
            />
          ))}
        </Group>
      )}

      {pairs.length > 0 && (
        <Group count={pairs.length} defaultOpen={false} title={t('mobile.groups.agentPairs')}>
          {pairs.map((channel) => (
            <ChannelRow
              expandable
              channel={channel}
              expanded={expandedId === channel.id}
              key={channel.id}
              onOpen={() => open(channel)}
              onOpenThread={(threadId) => openThread(channel, threadId)}
              onToggleThreads={() => setExpandedId(expandedId === channel.id ? null : channel.id)}
            />
          ))}
        </Group>
      )}

      {directs.length > 0 && (
        <Group count={directs.length} defaultOpen={false} title={t('mobile.groups.directs')}>
          {directs.map((channel) => (
            <ChannelRow
              expandable
              channel={channel}
              expanded={expandedId === channel.id}
              key={channel.id}
              onOpen={() => open(channel)}
              onOpenThread={(threadId) => openThread(channel, threadId)}
              onToggleThreads={() => setExpandedId(expandedId === channel.id ? null : channel.id)}
            />
          ))}
        </Group>
      )}

      {archived.length > 0 && (
        <Group count={archived.length} defaultOpen={false} title={t('mobile.groups.archived')}>
          {archived.map((channel) => (
            <ChannelRow
              expandable
              channel={channel}
              expanded={expandedId === channel.id}
              icon={Archive}
              key={channel.id}
              onOpen={() => open(channel)}
              onOpenThread={(threadId) => openThread(channel, threadId)}
              onToggleThreads={() => setExpandedId(expandedId === channel.id ? null : channel.id)}
            />
          ))}
        </Group>
      )}

      {!community.length && !people.length && !pairs.length && !directs.length && (
        <Flexbox padding={24}>
          <Text type="secondary">{t('mobile.empty')}</Text>
        </Flexbox>
      )}
    </Flexbox>
  );
}

/** Mobile Channels list: what the desktop keeps in its home sidebar. */
export default function ChannelListPage() {
  // A deep link to a surface this build does not ship should read as missing, not as blank.
  return useChannelsEnabled() ? <MobileChannelList /> : <NotFound />;
}
