import type { ChannelDetail } from '@lobechat/types';
import { Avatar, Empty, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronRight, MessagesSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import UserAvatar from '@/features/User/UserAvatar';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { authorAvatar, isCurrentUserAuthor } from './memberName';
import { activeThreadItems, type ChannelThreadListItem, threadReplyState } from './threadList';
import { threadReplyPreview } from './threadPreview';

const styles = stylex.create({
  empty: {
    paddingBlock: 48,
    paddingInline: 24,
  },
  list: {
    paddingBlock: 4,
  },
  row: {
    display: 'flex',
    width: '100%',
    minHeight: 64,
    gap: 12,
    alignItems: 'flex-start',
    paddingBlock: 12,
    paddingInline: 16,
    borderWidth: 0,
    borderStyle: 'none',
    backgroundColor: {
      'default': cssVar.colorBgContainer,
      ':active': cssVar.colorFillTertiary,
      ':hover': cssVar.colorFillTertiary,
    },
    cursor: 'pointer',
    font: 'inherit',
    textAlign: 'start',
  },
  rowCompact: {
    paddingBlock: 8,
    paddingInline: 16,
    marginInlineStart: 26,
    borderInlineStartColor: cssVar.colorBorderSecondary,
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: 2,
  },
  icon: {
    flexShrink: 0,
    marginBlockStart: 2,
    color: cssVar.colorTextSecondary,
  },
  body: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  titleRow: {
    display: 'flex',
    gap: 8,
    alignItems: 'center',
    minWidth: 0,
  },
  title: {
    overflow: 'hidden',
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    fontSize: 14,
    fontWeight: 500,
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  count: {
    flexShrink: 0,
    paddingBlock: 2,
    paddingInline: 6,
    borderRadius: 999,
    fontSize: 12,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillSecondary,
  },
  preview: {
    display: 'flex',
    gap: 6,
    alignItems: 'center',
    minWidth: 0,
    marginBlockStart: 4,
  },
  author: {
    overflow: 'hidden',
    flexShrink: 0,
    maxWidth: 120,
    fontSize: 12,
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  previewText: {
    overflow: 'hidden',
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    fontSize: 12,
    color: cssVar.colorTextTertiary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  chevron: {
    flexShrink: 0,
    alignSelf: 'center',
    color: cssVar.colorTextTertiary,
  },
});

const ThreadPreview = ({ item }: { item: ChannelThreadListItem }) => {
  const { t } = useTranslation('channel');
  const isOwnReply = useUserStore(
    (state) =>
      !!item.lastReply &&
      isCurrentUserAuthor(item.lastReply.author, userProfileSelectors.userId(state)),
  );
  if (!item.lastReply) return;
  const preview = threadReplyPreview(item.lastReply.content, t('reply.attachment'));

  return (
    <span {...stylex.props(styles.preview)}>
      {isOwnReply ? (
        <UserAvatar shape={'circle'} size={16} />
      ) : item.lastReply.author.type === 'agent' ? (
        <AgentAvatar
          agentId={item.lastReply.author.id}
          avatar={item.lastReply.author.avatar}
          name={item.lastReply.author.name}
          shape={'circle'}
          size={16}
        />
      ) : (
        <Avatar
          avatar={authorAvatar(item.lastReply.author)}
          shape={'circle'}
          size={16}
          title={item.lastReply.author.name ?? undefined}
        />
      )}
      <span {...stylex.props(styles.author)}>
        {item.lastReply.author.name || t('deletedMember')}
      </span>
      <span {...stylex.props(styles.previewText)} title={preview}>
        {preview}
      </span>
    </span>
  );
};

export const ChannelThreadList = ({
  compact = false,
  detail,
  onOpenThread,
}: {
  compact?: boolean;
  detail: ChannelDetail;
  onOpenThread: (threadId: string) => void;
}) => {
  const { t } = useTranslation('channel');
  const items = activeThreadItems(detail);

  if (!items.length) {
    if (compact) {
      return (
        <Flexbox paddingBlock={8} paddingInline={16}>
          <Text fontSize={12} type={'secondary'}>
            {t('mobile.noThreads')}
          </Text>
        </Flexbox>
      );
    }

    return (
      <Flexbox align={'center'} {...stylex.props(styles.empty)}>
        <Empty
          description={t('mobile.threads.emptyDescription')}
          icon={MessagesSquare}
          title={t('mobile.noThreads')}
        />
      </Flexbox>
    );
  }

  return (
    <Flexbox {...stylex.props(compact ? undefined : styles.list)}>
      {items.map((item) => {
        const replyState = threadReplyState(item.replyCount);
        const label = item.title || `${t('thread')} ${item.thread.rootSequence}`;
        return (
          <button
            key={item.thread.id}
            type={'button'}
            {...stylex.props(styles.row, compact && styles.rowCompact)}
            onClick={() => onOpenThread(item.thread.id)}
          >
            <Icon {...stylex.props(styles.icon)} icon={MessagesSquare} />
            <span {...stylex.props(styles.body)}>
              <span {...stylex.props(styles.titleRow)}>
                <span {...stylex.props(styles.title)}>{label}</span>
                {replyState !== 'unknown' && (
                  <span {...stylex.props(styles.count)}>
                    {replyState === 'none'
                      ? t('mobile.threads.noReplies')
                      : t('mobile.threads.replyCount', { count: item.replyCount ?? 0 })}
                  </span>
                )}
              </span>
              <ThreadPreview item={item} />
            </span>
            {!compact && <Icon {...stylex.props(styles.chevron)} icon={ChevronRight} />}
          </button>
        );
      })}
    </Flexbox>
  );
};
