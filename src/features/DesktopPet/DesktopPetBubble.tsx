import { AGENT_CHAT_TOPIC_URL } from '@lobechat/const';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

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
    insetBlockEnd: 'auto',
    insetBlockStart: 0,
    paddingBlock: 4,
    paddingInline: 5,
  },
  link: {
    display: 'block',
    width: '100%',
    textAlign: 'start',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: cssVar.colorText,
    fontSize: 'inherit',
    cursor: 'pointer',
    textDecoration: { 'default': 'none', ':hover': 'underline' },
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
  const key = desktopPetStatusKey(status);
  const count = status.celebration
    ? status.completionCount || 1
    : summary?.waitingForHuman ||
      summary?.failed ||
      summary?.running ||
      summary?.channelRunning ||
      0;
  const fresh = status.connection === 'ready' && !status.isStale;
  const activity = summary?.waitingForHuman
    ? 'waitingForHuman'
    : summary?.failed
      ? 'failed'
      : 'running';
  const topics =
    fresh && includeTopicTitle
      ? (status.data?.topics ?? []).map(({ item }, index) => ({
          ...item,
          title: item.topicTitle?.trim() || t('desktopPet.topic.anonymous', { index: index + 1 }),
        }))
      : [];
  // 两行优先留给当前状态，悬停仍可查看其它运行话题和助理统计。
  const current = topics.filter((item) => item.activity === activity);
  const reason = status.data?.topics[0]?.item.reason;
  const primaryMessage =
    fresh && reason === 'budget' && activity === 'failed'
      ? t('desktopPet.state.budget')
      : t(key, { count });
  const work = status.data?.work;
  const children =
    work?.children ??
    [...(status.data?.topics ?? []), ...(status.data?.channels ?? [])].reduce(
      (n, row) => n + (row.children?.length ?? 0),
      0,
    );
  const channelCount = work?.channels ?? summary?.channelRunning;
  const mixed = channelCount && (summary?.running || work);
  const message =
    fresh && (children || mixed) && activity === 'running' && !status.celebration
      ? [
          summary?.running && t('desktopPet.status.running', { count: summary.running }),
          channelCount && home('activity.shortChannel', { count: channelCount }),
          children && home('activity.shortChild', { count: children }),
        ]
          .filter(Boolean)
          .join(' · ')
      : primaryMessage;
  const titles = current.map((item) => item.title);
  const concurrent =
    fresh && activity !== 'running' && summary?.running
      ? t('desktopPet.status.running', { count: summary.running })
      : '';
  if (concurrent && includeTopicTitle)
    titles.splice(1, 0, t('desktopPet.status.alsoRunning', { count: summary?.running }));
  if (
    summary?.channelRunning &&
    fresh &&
    key !== 'desktopPet.status.channelRunning' &&
    includeTopicTitle
  )
    titles.push(t('desktopPet.status.channelRunning', { count: summary.channelRunning }));
  if (fresh && includeTopicTitle && status.data?.channels?.[0]?.title)
    titles.push(`# ${status.data.channels[0].title}`);
  const details = topics.filter((item) => item.activity !== activity).map((item) => item.title);
  if (fresh && work?.agents)
    details.unshift(home('activity.work', { ...work, topics: summary?.running ?? 0 }));
  if (summary?.autonomy && fresh) details.push(home('autonomy.pet', summary.autonomy));
  const label = [concurrent ? `${message} · ${concurrent}` : message, ...titles, ...details].join(
    '\n',
  );
  const links = current.slice(0, concurrent ? 1 : 2);
  return { message, titles, label, links };
};

export const DesktopPetBubble = ({
  message,
  titles,
  label,
  links,
  onOpenTopic,
  below = false,
  left = true,
  windowed = false,
}: ReturnType<typeof useDesktopPetMessage> & {
  onOpenTopic?: (agentId: string, topicId: string) => void;
  below?: boolean;
  left?: boolean;
  windowed?: boolean;
}) => {
  const { t } = useTranslation('common');
  return (
    <div
      title={label}
      {...stylex.props(
        styles.bubble,
        left ? styles.bubbleLeft : styles.bubbleRight,
        below && styles.below,
        windowed && styles.windowed,
      )}
    >
      <span {...stylex.props(styles.line)}>{message}</span>
      {titles.slice(0, 2).map((title, index) => {
        const item = links[index];
        if (!item)
          return (
            <span key={index} {...stylex.props(styles.line)}>
              {title}
            </span>
          );
        const props = {
          ...stylex.props(styles.line, styles.link),
          'aria-label': t('desktopPet.topic.open', { label: title, index: index + 1 }),
          title,
        };
        return onOpenTopic ? (
          <button
            {...props}
            dir="auto"
            key={item.topicId}
            type="button"
            onClick={() => onOpenTopic(item.agentId, item.topicId)}
          >
            {title}
          </button>
        ) : (
          <Link
            {...props}
            dir="auto"
            key={item.topicId}
            to={AGENT_CHAT_TOPIC_URL(item.agentId, item.topicId)}
          >
            {title}
          </Link>
        );
      })}
    </div>
  );
};
