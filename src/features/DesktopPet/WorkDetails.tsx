import { CHANNEL_URL } from '@lobechat/const';
import type { DesktopPetChannel, DesktopPetChild } from '@lobechat/types';
import { Button, Flexbox, Text } from '@lobehub/ui';
import { HashIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

export function ChildWork({ rows, showNames }: { rows?: DesktopPetChild[]; showNames: boolean }) {
  const { t } = useTranslation('home');
  if (!rows?.length) return null;
  return (
    <Flexbox gap={2}>
      {rows.map((row, i) => (
        <Text
          key={row.id}
          style={{ paddingInlineStart: Math.min(row.depth, 5) * 12, overflowWrap: 'anywhere' }}
          type="secondary"
        >
          ↳ {(showNames && row.agentName) || t('activity.child', { index: i + 1 })} ·{' '}
          {t('autonomy.running')}
        </Text>
      ))}
    </Flexbox>
  );
}

export function ChannelWork({
  rows,
  showNames,
  showTitles,
  onOpen,
  onClose,
}: {
  rows?: DesktopPetChannel[];
  showNames: boolean;
  showTitles: boolean;
  onOpen?: (row: DesktopPetChannel) => void;
  onClose?: () => void;
}) {
  const { t } = useTranslation('home');
  return rows?.map((row, i) => {
    const title = (showTitles && row.title) || t('activity.channel', { index: i + 1 });
    const label = [title, showNames && row.agentName, t('activity.reply')]
      .filter(Boolean)
      .join(' · ');
    return (
      <Flexbox gap={2} key={row.id} style={{ overflowWrap: 'anywhere' }}>
        {onOpen ? (
          <Button
            icon={HashIcon}
            title={label}
            type="text"
            style={{
              height: 'auto',
              whiteSpace: 'normal',
              justifyContent: 'start',
              textAlign: 'start',
            }}
            onClick={() => onOpen(row)}
          >
            {label}
          </Button>
        ) : (
          <Link to={CHANNEL_URL(row.channelId, row.threadId, row.projectId)} onClick={onClose}>
            # {label}
          </Link>
        )}
        <ChildWork rows={row.children} showNames={showNames} />
      </Flexbox>
    );
  });
}
