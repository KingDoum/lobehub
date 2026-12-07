'use client';

import type { ChannelPublicJob, ChannelPublicMember, ChannelPublicThread } from '@lobechat/types';
import { Button, Flexbox, Icon, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Square, UsersRound } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { channelActions } from '@/store/channel';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { isCurrentUserMember, memberName } from '../memberName';

const styles = stylex.create({
  strip: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    minHeight: 48,
    paddingBlock: 8,
    paddingInline: 12,
    borderBlockEndWidth: 1,
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
  },
  label: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
});

const activeStatus = new Set(['discussing', 'synthesizing']);
const answeredStatus = new Set(['completed', 'merged']);

export function RoundtableStatus({
  channelId,
  jobs,
  members,
  thread,
}: {
  channelId: string;
  jobs: ChannelPublicJob[];
  members: ChannelPublicMember[];
  thread: ChannelPublicThread;
}) {
  const { t } = useTranslation('channel');
  const [stopping, setStopping] = useState(false);
  const userId = useUserStore((s) => userProfileSelectors.userId(s));
  const state = thread.roundtable;
  if (!state) return null;
  const host = members.find((member) => member.id === state.hostMemberId);
  const self = members.find((member) => isCurrentUserMember(member, userId));
  const canStop =
    !!self &&
    (self.role === 'owner' || self.role === 'admin' || self.id === state.requesterMemberId);
  const active = activeStatus.has(state.status);
  const roundJobs = state.currentRequestMessageId
    ? jobs.filter((job) => job.messageId === state.currentRequestMessageId)
    : [];
  const answered = roundJobs.filter((job) => answeredStatus.has(job.status)).length;
  const queued = roundJobs.filter((job) => job.status === 'queued').length;
  const working = roundJobs.filter((job) => job.status === 'running').length;
  const failed = roundJobs.filter((job) => job.status === 'failed').length;
  const cancelled = roundJobs.filter((job) => job.status === 'cancelled').length;
  const stop = async () => {
    setStopping(true);
    try {
      await channelActions.stopRoundtable(channelId, thread.id);
    } catch (cause) {
      console.error('Failed to stop Channel roundtable', cause);
      toast.error(t('actionFailed'));
    } finally {
      setStopping(false);
    }
  };

  return (
    <div {...stylex.props(styles.strip)}>
      <Flexbox gap={2} style={{ minWidth: 0 }}>
        <div {...stylex.props(styles.label)}>
          <UsersRound size={16} />
          <Text ellipsis weight={500}>
            {t(`roundtable.status.${state.status}`)}
            {' · '}
            {t('roundtable.round', { current: state.currentRound, max: state.maxRounds })}
          </Text>
        </div>
        <Text ellipsis fontSize={12} type="secondary">
          {t(`roundtable.mode.${state.mode}`)}
          {' · '}
          {t('roundtable.host')}: {host ? memberName(host, t('deletedMember')) : '—'}
          {' · '}${state.spentCostUsd.toFixed(4)}
          {state.maxCostUsd === null ? '' : ` / $${state.maxCostUsd.toFixed(2)}`}
        </Text>
        {roundJobs.length > 0 && (
          <Text fontSize={12} type="secondary">
            {t('roundtable.progress', {
              answered,
              cancelled,
              failed,
              queued,
              total: roundJobs.length,
              working,
            })}
          </Text>
        )}
      </Flexbox>
      {active && canStop && (
        <Button
          icon={<Icon icon={Square} size={12} />}
          loading={stopping}
          size="small"
          onClick={stop}
        >
          {t('roundtable.stop')}
        </Button>
      )}
    </div>
  );
}
