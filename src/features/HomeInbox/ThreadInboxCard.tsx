import { CHANNEL_URL } from '@lobechat/const';
import { Button, Flexbox, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ChannelQuestionForm } from '@/features/Channels/AskCard';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { channelService } from '@/services/channel';

const styles = stylex.create({
  card: {
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBgContainer,
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
});

type Notice = Awaited<ReturnType<typeof channelService.threadInbox>>[number];

export const ThreadInboxCard = ({ item, onHandled }: { item: Notice; onHandled: () => void }) => {
  const { t } = useTranslation('channel');
  const navigate = useWorkspaceAwareNavigate();
  const [saving, setSaving] = useState(false);
  const dismiss = async () => {
    setSaving(true);
    try {
      await channelService.dismissThreadUpdate(item.channelId, item.id);
      onHandled();
    } catch {
      toast.error(t('threadInbox.failed'));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Flexbox {...stylex.props(styles.card)} gap={10}>
      <Flexbox horizontal align="center" gap={8} wrap="wrap">
        <Text weight={500}>
          {item.ask
            ? t('threadInbox.choose')
            : item.done
              ? t('projectTask.done')
              : t('threadInbox.latest')}
        </Text>
        <Text type="secondary">{[item.title, item.project].filter(Boolean).join(' · ')}</Text>
        <Text fontSize={12} type="secondary">
          {dayjs(item.createdAt).format('MM-DD HH:mm')}
        </Text>
      </Flexbox>
      {item.preview && <Text>{item.preview}</Text>}
      {item.ask && (
        <ChannelQuestionForm
          canAnswer
          ask={item.ask}
          channelId={item.channelId}
          messageId={item.id}
          threadId={item.threadId}
          onSubmitted={onHandled}
        />
      )}
      <Flexbox horizontal gap={8} wrap="wrap">
        <Button
          size="small"
          onClick={() => navigate(CHANNEL_URL(item.channelId, item.threadId, item.projectId))}
        >
          {t('threadInbox.open')}
        </Button>
        {!item.ask && (
          <Button loading={saving} size="small" variant="text" onClick={dismiss}>
            {t('threadInbox.read')}
          </Button>
        )}
      </Flexbox>
    </Flexbox>
  );
};
