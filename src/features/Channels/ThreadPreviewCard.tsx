import { ICON_SIZE } from '@lobechat/const/iconSize';
import type { ChannelPublicMessage, ChannelPublicThread } from '@lobechat/types';
import { Avatar, Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { ChevronDown, ChevronRight, ChevronUp, CornerDownRight } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import UserAvatar from '@/features/User/UserAvatar';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import { sx } from '@/styles/sx';

import { mobileThreadCardBodyTarget } from './channelMobileTargets';
import { authorAvatar, isCurrentUserAuthor } from './memberName';
import { threadReplyState } from './threadList';
import { threadReplyPreview } from './threadPreview';
import { threadTitle } from './threadTitle';

dayjs.extend(relativeTime);

const desktopStyles = stylex.create({
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    alignSelf: 'flex-start',
    width: '100%',
    maxWidth: 520,
    marginBlockStart: -6,
    marginBlockEnd: 0,
    marginInline: 0,
    paddingBlock: 6,
    paddingInline: 10,
    borderWidth: 0,
    borderStyle: 'none',
    borderRadius: cssVar.borderRadius,
    font: 'inherit',
    textAlign: 'start',
    backgroundColor: {
      'default': 'transparent',
      ':hover': cssVar.colorFillTertiary,
    },
    cursor: 'pointer',
  },
  row: {
    display: 'flex',
    gap: 6,
    alignItems: 'center',
    minWidth: 0,
  },
  replyRow: {
    paddingInlineStart: 22,
  },
  threadIcon: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: 16,
    color: cssVar.colorTextSecondary,
  },
  title: {
    overflow: 'hidden',
    minWidth: 0,
    fontSize: 13,
    fontWeight: 500,
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  count: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    fontSize: 12,
    color: cssVar.colorTextSecondary,
  },
  author: {
    flexShrink: 0,
    maxWidth: 160,
    overflow: 'hidden',
    fontSize: 12,
    fontWeight: 500,
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  preview: {
    overflow: 'hidden',
    flex: '1',
    minWidth: 0,
    fontSize: 12,
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  time: {
    flexShrink: 0,
    fontSize: 12,
    color: cssVar.colorTextTertiary,
    whiteSpace: 'nowrap',
    opacity: 1,
  },
});

const mobileStyles = stylex.create({
  card: {
    display: 'flex',
    alignSelf: 'flex-start',
    width: '100%',
    maxWidth: 520,
    alignItems: 'flex-start',
    marginBlockStart: -6,
    marginBlockEnd: 0,
    marginInline: 0,
    borderRadius: cssVar.borderRadiusLG,
  },
  body: {
    display: 'flex',
    flexGrow: 1,
    flexShrink: 1,
    flexDirection: 'column',
    gap: 4,
    minWidth: 0,
    minHeight: 44,
    margin: 0,
    paddingBlock: 6,
    paddingInlineStart: 10,
    paddingInlineEnd: 4,
    borderWidth: 0,
    borderStyle: 'none',
    borderRadius: cssVar.borderRadius,
    backgroundColor: {
      'default': 'transparent',
      ':hover': cssVar.colorFillTertiary,
      ':active': cssVar.colorFillSecondary,
    },
    color: cssVar.colorText,
    cursor: 'pointer',
    font: 'inherit',
    textAlign: 'start',
  },
  row: {
    display: 'flex',
    gap: 6,
    alignItems: 'center',
    minWidth: 0,
  },
  replyRow: {
    paddingInlineStart: 22,
  },
  threadIcon: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: 16,
    color: cssVar.colorTextSecondary,
  },
  title: {
    overflow: 'hidden',
    minWidth: 0,
    fontSize: 13,
    fontWeight: 500,
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  count: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    fontSize: 12,
    color: cssVar.colorTextSecondary,
  },
  author: {
    flexShrink: 1,
    maxWidth: 'min(160px, 25%)',
    minWidth: 0,
    overflow: 'hidden',
    fontSize: 12,
    fontWeight: 500,
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  preview: {
    overflow: 'hidden',
    flex: '1',
    minWidth: 0,
    fontSize: 12,
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  previewExpanded: {
    whiteSpace: 'normal',
    overflowWrap: 'anywhere',
    lineHeight: 1.45,
  },
  time: {
    flexShrink: 0,
    maxWidth: '38%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    fontSize: 12,
    color: cssVar.colorTextTertiary,
    whiteSpace: 'nowrap',
    opacity: 1,
  },
  expand: {
    display: 'flex',
    flexShrink: 0,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center',
    width: 44,
    height: 44,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderRadius: cssVar.borderRadius,
    backgroundColor: {
      'default': 'transparent',
      ':hover': cssVar.colorFillTertiary,
      ':active': cssVar.colorFillSecondary,
    },
    color: cssVar.colorTextTertiary,
    cursor: 'pointer',
  },
});

const ReplyCount = ({ replyCount }: { replyCount: number | undefined }) => {
  const { t } = useTranslation('channel');
  const state = threadReplyState(replyCount);
  return state === 'unknown'
    ? t('openThread')
    : state === 'none'
      ? t('mobile.threads.noReplies')
      : t('threadCard.messages', { count: replyCount ?? 0 });
};

const ReplyAvatar = ({
  isOwnReply,
  lastReply,
}: {
  isOwnReply: boolean;
  lastReply: NonNullable<ChannelPublicThread['lastReply']>;
}) => {
  return isOwnReply ? (
    <UserAvatar shape={'circle'} size={16} />
  ) : lastReply.author.type === 'agent' ? (
    <AgentAvatar
      agentId={lastReply.author.id}
      avatar={lastReply.author.avatar}
      name={lastReply.author.name}
      shape={'circle'}
      size={16}
    />
  ) : (
    <Avatar
      avatar={authorAvatar(lastReply.author)}
      shape={'circle'}
      size={16}
      title={lastReply.author.name ?? undefined}
    />
  );
};

const DesktopThreadPreviewCard = ({
  onOpen,
  root,
  thread,
}: {
  onOpen?: () => void;
  root: ChannelPublicMessage;
  thread: ChannelPublicThread;
}) => {
  const { t } = useTranslation('channel');
  const { lastReply, replyCount } = thread;
  const isOwnReply = useUserStore(
    (s) => !!lastReply && isCurrentUserAuthor(lastReply.author, userProfileSelectors.userId(s)),
  );

  return (
    <button type={'button'} {...stylex.props(desktopStyles.card)} onClick={onOpen}>
      <span {...stylex.props(desktopStyles.row)}>
        <span {...stylex.props(desktopStyles.threadIcon)}>
          <Icon icon={CornerDownRight} size={ICON_SIZE.sm} />
        </span>
        <span {...stylex.props(desktopStyles.title)}>
          {threadTitle(root, thread) ?? t('thread')}
        </span>
        <span {...stylex.props(desktopStyles.count)}>
          <ReplyCount replyCount={replyCount} />
          <Icon icon={ChevronRight} size={ICON_SIZE.xs} />
        </span>
      </span>
      {lastReply && (
        <span {...stylex.props(desktopStyles.row, desktopStyles.replyRow)}>
          <ReplyAvatar isOwnReply={isOwnReply} lastReply={lastReply} />
          <span {...stylex.props(desktopStyles.author)}>
            {lastReply.author.name || t('deletedMember')}
          </span>
          <span {...stylex.props(desktopStyles.preview)}>
            {lastReply.content.split('\n')[0] || t('reply.attachment')}
          </span>
          <time
            dateTime={new Date(lastReply.createdAt).toISOString()}
            {...stylex.props(desktopStyles.time)}
          >
            {dayjs(lastReply.createdAt).fromNow()}
          </time>
        </span>
      )}
    </button>
  );
};

const MobileThreadPreviewCard = ({
  onOpen,
  root,
  thread,
}: {
  onOpen?: () => void;
  root: ChannelPublicMessage;
  thread: ChannelPublicThread;
}) => {
  const { t } = useTranslation('channel');
  const [expanded, setExpanded] = useState(false);
  const { lastReply, replyCount } = thread;
  const label = threadTitle(root, thread) ?? t('thread');
  const preview = threadReplyPreview(lastReply?.content, t('reply.attachment'));
  const isOwnReply = useUserStore(
    (s) => !!lastReply && isCurrentUserAuthor(lastReply.author, userProfileSelectors.userId(s)),
  );

  return (
    <Flexbox horizontal align={'flex-start'} {...stylex.props(mobileStyles.card)}>
      <button
        disabled={!onOpen}
        type={'button'}
        {...sx(mobileStyles.body, mobileThreadCardBodyTarget())}
        onClick={onOpen}
      >
        <span {...stylex.props(mobileStyles.row)}>
          <span {...stylex.props(mobileStyles.threadIcon)}>
            <Icon icon={CornerDownRight} />
          </span>
          <span {...stylex.props(mobileStyles.title)}>{label}</span>
          <span {...stylex.props(mobileStyles.count)}>
            <ReplyCount replyCount={replyCount} />
          </span>
        </span>
        {lastReply && (
          <span {...stylex.props(mobileStyles.row, mobileStyles.replyRow)}>
            <ReplyAvatar isOwnReply={isOwnReply} lastReply={lastReply} />
            <span {...stylex.props(mobileStyles.author)}>
              {lastReply.author.name || t('deletedMember')}
            </span>
            <span
              {...stylex.props(mobileStyles.preview, expanded && mobileStyles.previewExpanded)}
              title={expanded ? undefined : preview}
            >
              {preview}
            </span>
            {!expanded && (
              <time
                dateTime={new Date(lastReply.createdAt).toISOString()}
                {...stylex.props(mobileStyles.time)}
              >
                {dayjs(lastReply.createdAt).fromNow()}
              </time>
            )}
          </span>
        )}
      </button>
      {lastReply && (
        <button
          aria-expanded={expanded}
          aria-label={`${label} · ${t(expanded ? 'threadCard.collapse' : 'threadCard.expand')}`}
          type={'button'}
          {...stylex.props(mobileStyles.expand)}
          onClick={() => setExpanded((current) => !current)}
        >
          <Icon icon={expanded ? ChevronUp : ChevronDown} size={ICON_SIZE.md} />
        </button>
      )}
    </Flexbox>
  );
};

/** A message's thread as a card under it: what it is about, how much was said, and the latest word. */
export const ThreadPreviewCard = ({
  mobile = false,
  onOpen,
  root,
  thread,
}: {
  mobile?: boolean;
  onOpen?: () => void;
  root: ChannelPublicMessage;
  thread: ChannelPublicThread;
}) => {
  return mobile ? (
    <MobileThreadPreviewCard root={root} thread={thread} onOpen={onOpen} />
  ) : (
    <DesktopThreadPreviewCard root={root} thread={thread} onOpen={onOpen} />
  );
};
