import type { ChannelDetail } from '@lobechat/types';
import { Button, Popover } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { sx } from '@/styles/sx';

import { activityLabel } from './activityLabel';
import { mobileReplyActivityTarget } from './channelMobileTargets';
import {
  channelJobStatus,
  conversationReplies,
  isChannelJobRunning,
  primaryChannelTaskJob,
  shouldAnimateReplyActivity,
} from './jobStatus';
import { replyEntries, type ReplyEntry, ReplyList } from './MessageReceipts';
import { activityStyles, styles } from './styles';
import { TypingDots } from './TypingDots';

const MAX_AVATARS = 3;

/**
 * Who is replying in this conversation, above the composer like a chat app's typing line.
 * One click lists each reply with its state and a stop action.
 */
export function ReplyActivity({
  detail,
  mobile = false,
  threadId,
}: {
  detail: ChannelDetail;
  mobile?: boolean;
  threadId: string | null;
}) {
  const { t, i18n } = useTranslation('channel');
  const { jobs, receiving } = conversationReplies(detail, threadId);
  const animate = shouldAnimateReplyActivity(jobs);
  if (!jobs.length)
    return receiving ? (
      <span role="status" {...stylex.props(activityStyles.line, styles.muted)}>
        {activityLabel(t('routing.receiving'))}
      </span>
    ) : null;

  const entries = replyEntries(detail, jobs, t('unnamedAgent'));
  const runningEntries = replyEntries(detail, jobs.filter(isChannelJobRunning), t('unnamedAgent'));
  // One Agent may have several requests queued; describe each Agent once.
  const uniqueMembers = (items: ReplyEntry[]) => [
    ...new Map(items.map((entry) => [entry.job.memberId, entry])).values(),
  ];
  const members = uniqueMembers(entries);
  const runningMembers = uniqueMembers(runningEntries);
  const names = runningMembers.map((entry) => entry.name);
  const primary = primaryChannelTaskJob(jobs);
  const label =
    runningMembers.length > 0
      ? runningMembers.length === 1
        ? t('activity.one', {
            name: names[0],
            status: t('status.running'),
          })
        : runningMembers.length === 2
          ? t('activity.two', {
              names: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(names),
            })
          : t('activity.many', { count: runningMembers.length })
      : primary
        ? t('activity.pending', {
            count: entries.length,
            status: t(channelJobStatus(primary.job)),
          })
        : t('activity.typing');
  const avatars = (runningMembers.length ? runningMembers : members).slice(0, MAX_AVATARS);

  return (
    <Popover
      content={<ReplyList channelId={detail.channel.id} entries={entries} />}
      placement="topLeft"
      trigger="click"
    >
      <Button
        size="small"
        variant="ghost"
        {...sx(activityStyles.line, activityStyles.button, mobile && mobileReplyActivityTarget())}
      >
        <span aria-hidden {...stylex.props(activityStyles.avatars)}>
          {avatars.map((entry) => (
            <AgentAvatar
              agentId={entry.agentId}
              avatar={entry.avatar}
              key={entry.job.id}
              name={entry.name}
              shape={'circle'}
              size={16}
              title={entry.name}
            />
          ))}
        </span>
        <span role="status" {...stylex.props(activityStyles.label)}>
          {activityLabel(label)}
        </span>
        {animate && <TypingDots />}
      </Button>
    </Popover>
  );
}
