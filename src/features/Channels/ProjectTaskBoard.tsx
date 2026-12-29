import type { ChannelDetail } from '@lobechat/types';
import { Button, Flexbox, Text } from '@lobehub/ui';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

import { channelJobStatus } from './jobStatus';
import { projectTaskRows } from './projectTaskRows';

export function ProjectTaskBoard({
  detail,
  onOpenThread,
}: {
  detail: ChannelDetail;
  onOpenThread?: (id: string) => void;
}) {
  const { t } = useTranslation('channel');
  const navigate = useNavigate();
  const [now, setNow] = useState(Date.now);
  const { monitoring, rows } = projectTaskRows(detail, now);
  useEffect(() => {
    if (!monitoring) return;
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [monitoring]);
  if (!rows.length) return null;
  return (
    <Flexbox
      gap={4}
      style={{ maxHeight: '25vh', overflowY: 'auto', flexShrink: 0, paddingInline: 12 }}
    >
      <Text weight={500}>{t('projectTask.title', { count: rows.length })}</Text>
      {rows.map(({ thread, task, name, job, attention, slow }) => (
        <Button
          key={thread.id}
          size="small"
          variant="text"
          style={{
            height: 'auto',
            whiteSpace: 'normal',
            justifyContent: 'flex-start',
            textAlign: 'start',
          }}
          onClick={() =>
            onOpenThread ? onOpenThread(thread.id) : navigate(`threads/${thread.id}`)
          }
        >
          <span role={attention ? 'status' : undefined} style={{ overflowWrap: 'anywhere' }}>
            {thread.projectKey} · {name || t('unnamedAgent')} · {t(`projectTask.${task.stage}`)} ·{' '}
            {t('projectTask.hops', { hops: task.hops, limit: task.limit })}
            {job?.blockedCode && ` · ${t(channelJobStatus(job))}`}
            {slow && ` · ${t('projectTask.slow')}`}
          </span>
        </Button>
      ))}
    </Flexbox>
  );
}
