import { Button, Flexbox, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import type { useReminderMute } from './useReminderMute';

export function ReminderMute({ until, mute }: ReturnType<typeof useReminderMute>) {
  const { t, i18n } = useTranslation('home');
  return (
    <Flexbox gap={4}>
      <Text type="secondary">
        {until
          ? t('autonomy.muted', {
              time: new Date(until).toLocaleString(i18n.language, {
                hour: '2-digit',
                minute: '2-digit',
                day: 'numeric',
                month: 'numeric',
              }),
            })
          : t('autonomy.snooze')}
      </Text>
      <Flexbox horizontal gap={4} wrap="wrap">
        {until ? (
          <Button size="small" onClick={() => mute('resume')}>
            {t('autonomy.unmute')}
          </Button>
        ) : (
          (['halfHour', 'twoHours', 'today'] as const).map((period) => (
            <Button key={period} size="small" onClick={() => mute(period)}>
              {t(`autonomy.${period}`)}
            </Button>
          ))
        )}
      </Flexbox>
    </Flexbox>
  );
}
