'use client';

// lobe-design-ignore DETAIL-NO-EMPTY: the `empty` branch below covers every filtered group.
// lobe-design-ignore DETAIL-NO-RESULT-FEEDBACK: create and proposal dialogs own their results; this page keeps load-more progress and errors inline.

import { CHANNEL_URL } from '@lobechat/const';
import { ICON_SIZE } from '@lobechat/const/iconSize';
import type { ChannelListItem } from '@lobechat/types';
import { Button, Flexbox, Icon, Skeleton, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  BellOff,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  CornerDownRight,
  FolderKanban,
  Pin,
  Plus,
} from 'lucide-react';
import { memo, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import useSWR from 'swr';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import NotFound from '@/components/404';
import AsyncError from '@/components/AsyncError';
import NavHeader from '@/features/NavHeader';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { cacheScope } from '@/libs/replica';
import { channelService } from '@/services/channel';
import { channelActions, channelSelectors, useChannelStore } from '@/store/channel';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { visibleChannelDetail } from './channelAccess';
import { ChannelAvatar } from './ChannelAvatar';
import {
  groupMobileChannels,
  type MobileChannelGroup,
  type MobileChannelKind,
  mobileChannelKind,
} from './channelListModel';
import { channelReturnState } from './channelNavigation';
import { type ChannelPreviewPlaceholder, channelRowPreview } from './channelRowPreview';
import { ChannelThreadList } from './ChannelThreadList';
import {
  channelViewStateKey,
  readChannelViewState,
  rememberChannelViewState,
} from './channelViewState';
import { openChannelProposal, openCreateChannel } from './CreateChannel';
import { channelJobStatus, primaryChannelTaskJob } from './jobStatus';
import { useChannelProposals } from './useChannelProposals';
import { useChannelsEnabled } from './useChannelsEnabled';

const styles = stylex.create({
  page: {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    minHeight: 0,
    color: cssVar.colorText,
    backgroundColor: cssVar.colorBgLayout,
  },
  pageTitle: {
    fontSize: 22,
    fontWeight: 600,
    letterSpacing: '-0.02em',
  },
  headerActions: {
    paddingBlockEnd: 4,
    paddingBlockStart: 8,
    paddingInline: 16,
  },
  createButton: {
    width: '100%',
    minHeight: 48,
    borderRadius: cssVar.borderRadiusLG,
  },
  proposal: {
    minHeight: 48,
    justifyContent: 'flex-start',
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    textAlign: 'start',
  },
  requestHeader: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBlockStart: 4,
    paddingInline: 4,
  },
  requestTitle: {
    fontSize: 12,
    fontWeight: 600,
    color: cssVar.colorTextSecondary,
  },
  requestCount: {
    fontSize: 12,
    color: cssVar.colorTextTertiary,
    fontVariantNumeric: 'tabular-nums',
  },
  section: {
    marginBlockStart: 8,
  },
  sectionHeader: {
    display: 'flex',
    width: '100%',
    minHeight: 44,
    alignItems: 'center',
    gap: 8,
    marginInline: 0,
    paddingBlock: 8,
    paddingInline: 16,
    borderWidth: 0,
    borderStyle: 'none',
    backgroundColor: {
      'default': 'transparent',
      ':active': cssVar.colorFillTertiary,
    },
    cursor: 'pointer',
    color: cssVar.colorTextSecondary,
    font: 'inherit',
    textAlign: 'start',
  },
  sectionTitle: {
    flex: '1',
    fontSize: 13,
    fontWeight: 600,
    color: cssVar.colorTextSecondary,
  },
  sectionCount: {
    flexShrink: 0,
    fontSize: 12,
    color: cssVar.colorTextTertiary,
    fontVariantNumeric: 'tabular-nums',
  },
  sectionUnread: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 20,
    height: 20,
    paddingInline: 6,
    borderRadius: 999,
    fontSize: 11,
    fontWeight: 600,
    lineHeight: 1,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillSecondary,
  },
  row: {
    display: 'flex',
    flexDirection: 'column',
    width: '100%',
    minWidth: 0,
    backgroundColor: cssVar.colorBgContainer,
  },
  rowLine: {
    display: 'flex',
    width: '100%',
    minWidth: 0,
    alignItems: 'stretch',
  },
  rowMain: {
    display: 'flex',
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    minHeight: 72,
    alignItems: 'center',
    gap: 12,
    marginInline: 0,
    paddingBlock: 10,
    paddingInlineStart: 16,
    paddingInlineEnd: 8,
    borderWidth: 0,
    borderStyle: 'none',
    backgroundColor: {
      'default': 'transparent',
      ':active': cssVar.colorFillTertiary,
    },
    cursor: 'pointer',
    font: 'inherit',
    textAlign: 'start',
  },
  rowBody: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  titleRow: {
    display: 'flex',
    minWidth: 0,
    alignItems: 'center',
  },
  title: {
    overflow: 'hidden',
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    fontSize: 15,
    lineHeight: 1.35,
    fontWeight: 600,
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  preview: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    minWidth: 0,
    marginBlockStart: 4,
  },
  previewMeta: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    minWidth: 0,
    fontSize: 11,
    lineHeight: 1.3,
    color: cssVar.colorTextTertiary,
  },
  previewMetaItem: {
    overflow: 'hidden',
    flexShrink: 1,
    minWidth: 0,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  previewThread: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
    minWidth: 0,
  },
  previewLine: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    minWidth: 0,
    fontSize: 13,
    lineHeight: 1.4,
    color: cssVar.colorTextSecondary,
  },
  previewPrimary: {
    overflow: 'hidden',
    flexShrink: 0,
    maxWidth: '58%',
    fontWeight: 500,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  previewText: {
    overflow: 'hidden',
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  markers: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    gap: 2,
  },
  marker: {
    display: 'inline-flex',
    alignItems: 'center',
    color: cssVar.colorTextTertiary,
  },
  task: {
    display: 'flex',
    minWidth: 0,
    alignItems: 'center',
    gap: 4,
    marginBlockStart: 4,
    fontSize: 12,
    fontWeight: 500,
    color: cssVar.colorTextSecondary,
  },
  taskBlocked: { color: cssVar.colorWarning },
  taskRunning: { color: cssVar.colorPrimary },
  taskDot: {
    flexShrink: 0,
    width: 6,
    height: 6,
    borderRadius: 999,
    backgroundColor: cssVar.colorTextTertiary,
  },
  taskDotBlocked: { backgroundColor: cssVar.colorWarning },
  taskDotRunning: { backgroundColor: cssVar.colorPrimary },
  trailing: {
    flexShrink: 0,
    alignItems: 'flex-end',
    gap: 4,
    minWidth: 44,
  },
  time: {
    fontSize: 11,
    lineHeight: 1.25,
    color: cssVar.colorTextTertiary,
    whiteSpace: 'nowrap',
  },
  badges: {
    alignItems: 'center',
    justifyContent: 'flex-end',
    flexWrap: 'wrap',
    gap: 4,
  },
  badge: {
    minWidth: 20,
    height: 20,
    paddingInline: 6,
    borderRadius: 999,
    fontSize: 11,
    fontWeight: 600,
    lineHeight: 1,
    color: cssVar.colorTextLightSolid,
    backgroundColor: cssVar.colorError,
  },
  unread: {
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillSecondary,
  },
  expand: {
    display: 'flex',
    flexShrink: 0,
    width: 44,
    minHeight: 44,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    marginInlineEnd: 2,
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderRadius: 12,
    backgroundColor: {
      'default': 'transparent',
      ':active': cssVar.colorFillTertiary,
    },
    color: cssVar.colorTextTertiary,
    cursor: 'pointer',
  },
  empty: {
    paddingBlock: 48,
    paddingInline: 24,
    color: cssVar.colorTextSecondary,
    textAlign: 'center',
  },
});

const channelName = (channel: ChannelListItem) =>
  channel.remark || channel.displayTitle || channel.title;

/** A Channel's threads, read on demand: only an expanded row mounts this. */
const ChannelThreads = memo(
  ({
    channel,
    onOpenThread,
  }: {
    channel: ChannelListItem;
    onOpenThread: (threadId: string) => void;
  }) => {
    const view = useMemo(() => ({ channelId: channel.id, threadId: null }), [channel.id]);
    const sync = channelActions.useFetchDetail(view);
    const cached = useChannelStore(channelSelectors.detail(view));
    const detail = visibleChannelDetail(cached, sync.error);
    if (!detail && sync.error) {
      return (
        <AsyncError
          align={'start'}
          error={sync.error}
          variant={'inline'}
          onRetry={() => void channelActions.refreshDetail(view)}
        />
      );
    }
    if (!detail) return <Skeleton height={36} />;

    return (
      <>
        {!!sync.error && (
          <AsyncError
            align={'start'}
            error={sync.error}
            variant={'inline'}
            onRetry={() => void channelActions.refreshDetail(view)}
          />
        )}
        <ChannelThreadList compact detail={detail} onOpenThread={onOpenThread} />
      </>
    );
  },
);

ChannelThreads.displayName = 'ChannelThreads';

const shortCount = (count: number) => (count > 99 ? '99+' : count);

const previewPlaceholderKeys: Record<ChannelPreviewPlaceholder, string> = {
  agentAccessRequest: 'mobile.preview.agentAccessRequest',
  agentCard: 'mobile.preview.agentCard',
  contactCard: 'mobile.preview.contactCard',
  deviceRequest: 'mobile.preview.deviceRequest',
  missedActivity: 'mobile.preview.missedActivity',
  question: 'mobile.preview.question',
  replyFailed: 'mobile.preview.replyFailed',
  voice: 'mobile.preview.voice',
};

const channelTime = (date: Date, locale: string) => {
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(date);
  }
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(date);
};

const ChannelRow = memo(
  ({
    channel,
    currentUserId,
    expanded,
    kind = mobileChannelKind(channel),
    onOpen,
    onOpenThread,
    onToggleThreads,
  }: {
    channel: ChannelListItem;
    currentUserId?: string;
    expanded: boolean;
    kind?: MobileChannelKind;
    onOpen: () => void;
    onOpenThread: (threadId: string) => void;
    onToggleThreads: () => void;
  }) => {
    const { t, i18n } = useTranslation('channel');
    const unread = Math.max(0, channel.unreadCount ?? 0);
    const mentions = Math.max(0, channel.mentionCount ?? 0);
    const preview = channel.lastMessage
      ? channelRowPreview(channel.lastMessage, currentUserId)
      : undefined;
    const task = primaryChannelTaskJob(channel.replyJobs);
    const taskState = task?.state;
    const taskJob = task?.job;
    const updatedAt = channel.updatedAt ?? channel.lastMessage?.createdAt ?? channel.createdAt;
    const author =
      preview?.author.kind === 'self'
        ? t('mobile.preview.you')
        : preview?.author.kind === 'named'
          ? preview.author.name
          : preview?.author.kind === 'unnamedAgent'
            ? t('unnamedAgent')
            : t('deletedMember');
    const attachmentOnly =
      preview?.hasAttachment && !preview.body && !preview.placeholder
        ? t('reply.attachment')
        : undefined;

    return (
      <Flexbox {...stylex.props(styles.row)} data-channel-row>
        <Flexbox horizontal {...stylex.props(styles.rowLine)}>
          <button type={'button'} {...stylex.props(styles.rowMain)} onClick={onOpen}>
            <ChannelAvatar channel={channel} kind={kind} />
            <span {...stylex.props(styles.rowBody)}>
              <span {...stylex.props(styles.titleRow)}>
                <span {...stylex.props(styles.title)}>{channelName(channel)}</span>
                {(channel.status !== 'archived' && channel.pinnedAt) ||
                channel.notificationsMuted ||
                channel.projectId ? (
                  <span {...stylex.props(styles.markers)}>
                    {channel.status !== 'archived' && channel.pinnedAt && (
                      <span
                        aria-label={t('mobile.groups.pinned')}
                        role={'img'}
                        title={t('mobile.groups.pinned')}
                        {...stylex.props(styles.marker)}
                      >
                        <Icon icon={Pin} size={ICON_SIZE.xs} />
                      </span>
                    )}
                    {channel.notificationsMuted && (
                      <span
                        aria-label={t('mobile.markers.muted')}
                        role={'img'}
                        title={t('mobile.markers.muted')}
                        {...stylex.props(styles.marker)}
                      >
                        <Icon icon={BellOff} size={ICON_SIZE.xs} />
                      </span>
                    )}
                    {channel.projectId && (
                      <span
                        aria-label={t('mobile.markers.project')}
                        role={'img'}
                        title={t('mobile.markers.project')}
                        {...stylex.props(styles.marker)}
                      >
                        <Icon icon={FolderKanban} size={ICON_SIZE.xs} />
                      </span>
                    )}
                  </span>
                ) : null}
              </span>
              {taskState ? (
                <span
                  title={taskJob ? t(channelJobStatus(taskJob)) : undefined}
                  {...stylex.props(
                    styles.task,
                    taskState === 'blocked' && styles.taskBlocked,
                    taskState === 'running' && styles.taskRunning,
                  )}
                >
                  <span
                    aria-hidden
                    {...stylex.props(
                      styles.taskDot,
                      taskState === 'blocked' && styles.taskDotBlocked,
                      taskState === 'running' && styles.taskDotRunning,
                    )}
                  />
                  {t(`mobile.tasks.${taskState}`)}
                </span>
              ) : (
                preview && (
                  <span {...stylex.props(styles.preview)}>
                    <span {...stylex.props(styles.previewMeta)}>
                      <span {...stylex.props(styles.previewMetaItem)}>{author}</span>
                      {preview.threadTitle !== undefined && (
                        <span
                          aria-label={t('mobile.preview.thread', {
                            title: preview.threadTitle || t('thread'),
                          })}
                          {...stylex.props(styles.previewMetaItem, styles.previewThread)}
                        >
                          <Icon icon={CornerDownRight} size={ICON_SIZE.xs} />
                          <span {...stylex.props(styles.previewMetaItem)}>
                            {preview.threadTitle || t('thread')}
                          </span>
                        </span>
                      )}
                    </span>
                    {(preview.placeholder ||
                      preview.body ||
                      attachmentOnly ||
                      preview.cardName) && (
                      <span {...stylex.props(styles.previewLine)}>
                        {preview.placeholder && (
                          <span {...stylex.props(styles.previewPrimary)}>
                            {t(previewPlaceholderKeys[preview.placeholder] as any)}
                          </span>
                        )}
                        {preview.value && (
                          <span {...stylex.props(styles.previewMetaItem)}>{preview.value}</span>
                        )}
                        {preview.cardName && (
                          <span {...stylex.props(styles.previewText)}>{preview.cardName}</span>
                        )}
                        {preview.body && (
                          <span {...stylex.props(styles.previewText)}>{preview.body}</span>
                        )}
                        {attachmentOnly && (
                          <span {...stylex.props(styles.previewText)}>{attachmentOnly}</span>
                        )}
                      </span>
                    )}
                  </span>
                )
              )}
            </span>
            <span {...stylex.props(styles.trailing)}>
              <time dateTime={updatedAt.toISOString()} {...stylex.props(styles.time)}>
                {channelTime(updatedAt, i18n.language)}
              </time>
              {(unread > 0 || mentions > 0) && (
                <span {...stylex.props(styles.badges)}>
                  {mentions > 0 && (
                    <span
                      aria-label={t('unreadMentions', { count: mentions })}
                      {...stylex.props(styles.badge)}
                    >
                      @{shortCount(mentions)}
                    </span>
                  )}
                  {unread > 0 && (
                    <span
                      aria-label={t('mobile.unreadMessages', { count: unread })}
                      {...stylex.props(styles.badge, styles.unread)}
                    >
                      {shortCount(unread)}
                    </span>
                  )}
                </span>
              )}
            </span>
          </button>
          <button
            aria-expanded={expanded}
            type={'button'}
            aria-label={t('mobile.toggleThreads', {
              action: t(expanded ? 'collapseThreads' : 'expandThreads'),
              name: channelName(channel),
            })}
            {...stylex.props(styles.expand)}
            onClick={onToggleThreads}
          >
            <Icon icon={expanded ? ChevronDown : ChevronRight} size={ICON_SIZE.lg} />
          </button>
        </Flexbox>
        {expanded && <ChannelThreads channel={channel} onOpenThread={onOpenThread} />}
      </Flexbox>
    );
  },
);

ChannelRow.displayName = 'ChannelRow';

const Group = ({
  children,
  group,
  onToggle,
  open,
  title,
}: {
  children: ReactNode;
  group: MobileChannelGroup;
  onToggle: () => void;
  open: boolean;
  title: string;
}) => {
  const { t } = useTranslation('channel');

  return (
    <Flexbox {...stylex.props(styles.section)}>
      <button
        aria-expanded={open}
        type={'button'}
        {...stylex.props(styles.sectionHeader)}
        onClick={onToggle}
      >
        <Icon color={cssVar.colorTextTertiary} icon={open ? ChevronDown : ChevronRight} />
        <span {...stylex.props(styles.sectionTitle)}>{title}</span>
        {!open && group.mentionCount > 0 && (
          <span
            aria-label={t('unreadMentions', { count: group.mentionCount })}
            {...stylex.props(styles.badge)}
          >
            @{shortCount(group.mentionCount)}
          </span>
        )}
        {!open && group.unreadCount > 0 && (
          <span
            aria-label={t('mobile.unreadMessages', { count: group.unreadCount })}
            {...stylex.props(styles.sectionUnread)}
          >
            {shortCount(group.unreadCount)}
          </span>
        )}
        <span {...stylex.props(styles.sectionCount)}>{group.channels.length}</span>
      </button>
      {open && children}
    </Flexbox>
  );
};

function MobileChannelListContent({
  scope,
  workspaceId,
}: {
  scope: string;
  workspaceId: string | null;
}) {
  const { t } = useTranslation('channel');
  const navigate = useWorkspaceAwareNavigate();
  const location = useLocation();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const viewStateKey = channelViewStateKey({
    historyKey: location.key,
    scope,
    surface: 'channel-list',
  });
  const sync = channelActions.useFetchList();
  const proposals = useChannelProposals();
  const all = useChannelStore(channelSelectors.list);
  const currentUserId = useUserStore(userProfileSelectors.userId);
  // The list leaves Agent-to-Agent conversations out; ask for them explicitly. The workspace is
  // part of the key, or switching workspace would keep showing the previous one's pairs.
  const { data: withPairs, error: pairsError } = useSWR(
    ['channel/list', 'agent-pairs', workspaceId],
    () => channelService.list({ includeAgentPairs: true }),
  );
  const savedView = readChannelViewState(viewStateKey);
  const savedScroll = savedView?.scrollTop;
  const savedScrollTop = useRef(savedScroll);
  const restoredScroll = useRef(savedScroll === undefined);
  const lastScrollTop = useRef(savedScroll ?? 0);
  const [expandedId, setExpandedId] = useState<string | null>(savedView?.expandedChannelId ?? null);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(
    savedView?.openGroups ?? {},
  );

  const groups = useMemo(() => groupMobileChannels(all, withPairs), [all, withPairs]);

  useEffect(() => {
    const target = savedScrollTop.current;
    if (
      restoredScroll.current ||
      target === undefined ||
      all === undefined ||
      (withPairs === undefined && !pairsError)
    ) {
      return;
    }

    const scroller = scrollerRef.current;
    if (!scroller) return;

    const frame = window.requestAnimationFrame(() => {
      scroller.scrollTop = Math.min(
        target,
        Math.max(0, scroller.scrollHeight - scroller.clientHeight),
      );
      lastScrollTop.current = scroller.scrollTop;
      rememberChannelViewState(viewStateKey, {
        expandedChannelId: expandedId,
        openGroups,
        scrollTop: scroller.scrollTop,
      });
      restoredScroll.current = true;
      savedScrollTop.current = undefined;
    });

    return () => window.cancelAnimationFrame(frame);
  }, [all, expandedId, openGroups, pairsError, viewStateKey, withPairs]);

  const persistView = (patch: Parameters<typeof rememberChannelViewState>[1] = {}) => {
    const scrollTop = scrollerRef.current?.scrollTop ?? lastScrollTop.current;
    rememberChannelViewState(viewStateKey, {
      expandedChannelId: expandedId,
      openGroups,
      scrollTop,
      ...patch,
    });
  };

  const groupIsOpen = (key: string, defaultOpen: boolean) => openGroups[key] ?? defaultOpen;
  const toggleGroup = (key: string, defaultOpen: boolean) => {
    const next = { ...openGroups, [key]: !groupIsOpen(key, defaultOpen) };
    setOpenGroups(next);
    persistView({ openGroups: next });
  };
  const toggleThreads = (channelId: string) => {
    const next = expandedId === channelId ? null : channelId;
    setExpandedId(next);
    persistView({ expandedChannelId: next });
  };

  const open = (channel: ChannelListItem) => {
    persistView();
    navigate(CHANNEL_URL(channel.id, null, channel.projectId));
  };
  const openThread = (channel: ChannelListItem, threadId: string) => {
    persistView();
    navigate(CHANNEL_URL(channel.id, threadId, channel.projectId), {
      state: channelReturnState('channel-list', location.key),
    });
  };
  const renderRows = (group: MobileChannelGroup, kind?: MobileChannelKind) =>
    group.channels.map((channel) => (
      <ChannelRow
        channel={channel}
        currentUserId={currentUserId}
        expanded={expandedId === channel.id}
        key={channel.id}
        kind={kind}
        onOpen={() => open(channel)}
        onOpenThread={(threadId) => openThread(channel, threadId)}
        onToggleThreads={() => toggleThreads(channel.id)}
      />
    ));
  const renderGroup = (
    key: keyof typeof groups,
    title: string,
    defaultOpen: boolean,
    kind?: MobileChannelKind,
  ) => {
    const group = groups[key];
    if (!group.channels.length) return null;
    const open = groupIsOpen(key, defaultOpen);
    return (
      <Group group={group} open={open} title={title} onToggle={() => toggleGroup(key, defaultOpen)}>
        {open ? renderRows(group, kind) : null}
      </Group>
    );
  };

  if (!all && !sync.error) {
    return (
      <Flexbox gap={16} padding={16}>
        <Skeleton height={56} />
        <Skeleton height={56} />
        <Skeleton height={56} />
      </Flexbox>
    );
  }

  const empty = Object.values(groups).every((group) => !group.channels.length);

  return (
    <Flexbox {...stylex.props(styles.page)}>
      <NavHeader
        left={<span {...stylex.props(styles.pageTitle)}>{t('title')}</span>}
        showTogglePanelButton={false}
      />
      <Flexbox
        data-channel-list-scroller
        flex={1}
        ref={scrollerRef}
        style={{
          minHeight: 0,
          overflowY: 'auto',
          paddingBottom: 'calc(20px + env(safe-area-inset-bottom))',
        }}
        onScroll={(event) => {
          const scrollTop = event.currentTarget.scrollTop;
          lastScrollTop.current = scrollTop;
          rememberChannelViewState(viewStateKey, {
            expandedChannelId: expandedId,
            openGroups,
            scrollTop,
          });
        }}
      >
        <Flexbox gap={8} {...stylex.props(styles.headerActions)}>
          <Button
            className={stylex.props(styles.createButton).className}
            icon={Plus}
            size={'large'}
            onClick={() => openCreateChannel((id) => navigate(CHANNEL_URL(id)))}
          >
            {t('create')}
          </Button>
          {(proposals.error || proposals.proposals.length > 0) && (
            <Flexbox horizontal {...stylex.props(styles.requestHeader)}>
              <span {...stylex.props(styles.requestTitle)}>{t('mobile.pendingRequests')}</span>
              {proposals.proposals.length > 0 && (
                <span {...stylex.props(styles.requestCount)}>{proposals.proposals.length}</span>
              )}
            </Flexbox>
          )}
          {proposals.error && (
            <Button size={'large'} variant={'outline'} onClick={() => void proposals.mutate()}>
              {t('proposal.retry')}
            </Button>
          )}
          {proposals.proposals.map((proposal) => (
            <Button
              className={stylex.props(styles.proposal).className}
              icon={ClipboardCheck}
              key={proposal.id}
              size={'large'}
              variant={'outline'}
              onClick={() =>
                openChannelProposal(proposal, (id) => {
                  if (id) navigate(CHANNEL_URL(id));
                })
              }
            >
              <Text ellipsis>
                {t('proposal.review', {
                  name: proposal.proposer,
                  title: proposal.title,
                })}
              </Text>
            </Button>
          ))}
          {proposals.hasMore && (
            <Button
              loading={proposals.isLoadingMore}
              size={'large'}
              variant={'outline'}
              onClick={() => void proposals.loadMore()}
            >
              {t('proposal.loadMore')}
            </Button>
          )}
        </Flexbox>
        {renderGroup('pinned', t('mobile.groups.pinned'), true)}
        {renderGroup('community', t('mobile.groups.channels'), true, 'community')}
        {renderGroup('people', t('mobile.groups.people'), false, 'people')}
        {renderGroup('pairs', t('mobile.groups.agentPairs'), false, 'pairs')}
        {renderGroup('directs', t('mobile.groups.directs'), false, 'directs')}
        {renderGroup('archived', t('mobile.groups.archived'), false, 'archived')}
        {empty && (
          <Flexbox {...stylex.props(styles.empty)}>
            <Text type={'secondary'}>{t('mobile.empty')}</Text>
          </Flexbox>
        )}
      </Flexbox>
    </Flexbox>
  );
}

function MobileChannelList() {
  const location = useLocation();
  const scope = cacheScope.use();
  const workspaceId = useActiveWorkspaceId();

  return (
    <MobileChannelListContent
      key={`${scope}:${location.key}`}
      scope={scope}
      workspaceId={workspaceId}
    />
  );
}

/** Mobile Channels list: what the desktop keeps in its home sidebar. */
export default function ChannelListPage() {
  // A deep link to a surface this build does not ship should read as missing, not as blank.
  return useChannelsEnabled() ? <MobileChannelList /> : <NotFound />;
}
