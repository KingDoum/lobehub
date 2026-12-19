import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import type { DesktopPetSubscriptionResult } from './useDesktopPetStatus';

const styles = stylex.create({
  bubble: {
    position: 'absolute',
    insetBlockEnd: 'calc(100% + 5px)',
    width: 'max-content',
    maxWidth: 'min(240px, calc(50vw - 16px))',
    boxSizing: 'border-box',
    paddingBlock: 5,
    paddingInline: 9,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 10,
    fontSize: 12,
    lineHeight: 1.35,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorBgElevated,
    boxShadow: cssVar.boxShadowTertiary,
    whiteSpace: 'nowrap',
  },
  bubbleLeft: { insetInlineStart: 0 },
  bubbleRight: { insetInlineEnd: 0 },
  below: { insetBlockEnd: 'auto', insetBlockStart: 'calc(100% + 5px)' },
  windowed: {
    width: '100%',
    maxWidth: '100%',
    insetBlockEnd: '100%',
    paddingBlock: 4,
    paddingInline: 5,
  },
  line: { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', lineHeight: '17px' },
});

export const desktopPetStatusKey = (result: DesktopPetSubscriptionResult) => {
  if (result.connection === 'unsupported') return 'desktopPet.status.unsupported';
  if (result.connection === 'expired') return 'desktopPet.status.expired';
  if (result.connection === 'loading') return 'desktopPet.status.connecting';
  if (result.error === 'unauthorized') return 'desktopPet.status.unauthorized';
  if (result.error === 'forbidden') return 'desktopPet.status.forbidden';
  if (result.connection === 'error') return 'desktopPet.status.disconnected';
  if (result.celebration) return 'desktopPet.status.celebrating';
  if ((result.data?.summary.waitingForHuman ?? 0) > 0) return 'desktopPet.status.waiting';
  if ((result.data?.summary.failed ?? 0) > 0) return 'desktopPet.status.failed';
  if ((result.data?.summary.running ?? 0) > 0) return 'desktopPet.status.running';
  if (result.data?.summary.channelRunning) return 'desktopPet.status.channelRunning';
  return 'desktopPet.status.idle';
};

export const useDesktopPetMessage = (
  status: DesktopPetSubscriptionResult,
  includeTopicTitle: boolean,
) => {
  const { t } = useTranslation('common');
  const { t: home } = useTranslation('home');
  const summary = status.data?.summary;
  const count =
    summary?.waitingForHuman || summary?.failed || summary?.running || summary?.channelRunning || 0;
  const key = desktopPetStatusKey(status);
  const primary = t(key, { count });
  const titles =
    includeTopicTitle && status.connection === 'ready' && !status.isStale && summary?.running
      ? (status.data?.topics.flatMap(({ item }) =>
          item.activity === 'running' && item.topicTitle?.trim() ? [item.topicTitle.trim()] : [],
        ) ?? [])
      : [];
  const message =
    titles.length && key !== 'desktopPet.status.running'
      ? `${primary} · ${t('desktopPet.status.running', { count: summary?.running ?? 0 })}`
      : primary;
  if (
    summary?.channelRunning &&
    status.connection === 'ready' &&
    !status.isStale &&
    key !== 'desktopPet.status.channelRunning'
  ) {
    titles.unshift(t('desktopPet.status.channelRunning', { count: summary.channelRunning }));
  }
  if (summary?.autonomy && status.connection === 'ready' && !status.isStale)
    titles.unshift(home('autonomy.pet', summary.autonomy));
  return { message, titles, label: [message, ...titles].join('\n') };
};

export const DesktopPetBubble = ({
  message,
  titles,
  below = false,
  left = true,
  windowed = false,
}: {
  message: string;
  titles: string[];
  below?: boolean;
  left?: boolean;
  windowed?: boolean;
}) => (
  <span
    aria-hidden
    className={
      stylex.props(
        styles.bubble,
        left ? styles.bubbleLeft : styles.bubbleRight,
        below && styles.below,
        windowed && styles.windowed,
      ).className
    }
  >
    <span className={stylex.props(styles.line).className}>{message}</span>
    {titles.slice(0, 2).map((title, index) => (
      <span className={stylex.props(styles.line).className} dir="auto" key={index}>
        {title}
      </span>
    ))}
  </span>
);
