import type { ChannelPublicJob } from '@lobechat/types';
import { Button, Flexbox, Text } from '@lobehub/ui';
import { RotateCcw, Send, Square } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { channelActions } from '@/store/channel';

const RECOVERY_LABEL_KEYS = {
  active: 'recovery.active',
  exhausted: 'recovery.exhausted',
  pending: 'recovery.pending',
  scheduled: 'recovery.scheduled',
  stopped: 'recovery.stopped',
  succeeded: 'recovery.succeeded',
} as const;

type RecoveryAction = 'continue' | 'notify' | 'stop';

/**
 * Persisted recovery state and its controls. Actions write through the Channel service, then
 * refresh the view; the popover and the inline failure card share the same component.
 */
export const RecoveryStatus = ({
  channelId,
  job,
}: {
  channelId: string;
  job: ChannelPublicJob;
}) => {
  const { t, i18n } = useTranslation('channel');
  const [busy, setBusy] = useState<RecoveryAction>();
  const [error, setError] = useState<unknown>();
  const recovery = job.recovery;
  if (!recovery) return null;

  const formatTime = (value: Date | string | null) =>
    value
      ? new Intl.DateTimeFormat(i18n.language, {
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          month: 'short',
        }).format(new Date(value))
      : '';
  const run = async (action: RecoveryAction, write: () => Promise<void>) => {
    setBusy(action);
    setError(undefined);
    try {
      await write();
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(undefined);
    }
  };
  const canContinue =
    job.canManageRecovery &&
    ['exhausted', 'scheduled', 'stopped'].includes(recovery.state) &&
    job.status !== 'completed';
  const canStop =
    job.canManageRecovery && recovery.state === 'scheduled' && !!recovery.nextAttemptAt;
  const canNotify =
    job.canManageRecovery &&
    ['active', 'exhausted', 'scheduled', 'stopped'].includes(recovery.state) &&
    !recovery.commanderNotifiedAt &&
    job.status !== 'completed';

  return (
    <Flexbox gap={4}>
      <Flexbox horizontal align="center" gap={8} wrap="wrap">
        <Text fontSize={12} weight={500}>
          {t(RECOVERY_LABEL_KEYS[recovery.state])}
        </Text>
        <Text fontSize={12} type="secondary">
          {t('recovery.attemptProgress', {
            attempt: Math.max(recovery.attempt, 0),
            max: recovery.maxAttempts,
          })}
        </Text>
        {recovery.nextAttemptAt && (
          <Text fontSize={12} type="secondary">
            {t('recovery.nextAttempt', { time: formatTime(recovery.nextAttemptAt) })}
          </Text>
        )}
        {recovery.commanderNotifiedAt && (
          <Text fontSize={12} type="secondary">
            {t('recovery.commanderNotified', {
              time: formatTime(recovery.commanderNotifiedAt),
            })}
          </Text>
        )}
      </Flexbox>
      {(canContinue || canStop || canNotify) && (
        <Flexbox horizontal gap={4} wrap="wrap">
          {canContinue && (
            <Button
              icon={RotateCcw}
              loading={busy === 'continue'}
              size="small"
              variant="ghost"
              onClick={() =>
                void run('continue', () => channelActions.continueRecovery(channelId, job.id))
              }
            >
              {t('recovery.continueNow')}
            </Button>
          )}
          {canStop && (
            <Button
              danger
              icon={Square}
              loading={busy === 'stop'}
              size="small"
              variant="ghost"
              onClick={() => void run('stop', () => channelActions.stopRecovery(channelId, job.id))}
            >
              {t('recovery.stop')}
            </Button>
          )}
          {canNotify && (
            <Button
              icon={Send}
              loading={busy === 'notify'}
              size="small"
              variant="ghost"
              onClick={() =>
                void run('notify', () => channelActions.notifyRecoveryCommander(channelId, job.id))
              }
            >
              {t('recovery.notifyCommander')}
            </Button>
          )}
        </Flexbox>
      )}
      {error !== undefined && <AsyncError error={error} variant="inline" />}
    </Flexbox>
  );
};
