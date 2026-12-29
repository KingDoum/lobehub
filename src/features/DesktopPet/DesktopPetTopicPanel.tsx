'use client';

import { AGENT_CHAT_TOPIC_URL } from '@lobechat/const';
import type {
  DesktopPetChannel,
  DesktopPetCompletedItem,
  DesktopPetStatus,
  DesktopPetStatusItem,
} from '@lobechat/types';
import { ActionIcon, Button, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  BoxIcon,
  ChevronRightIcon,
  HeartIcon,
  MusicIcon,
  PersonStandingIcon,
  RotateCcwIcon,
  RotateCwIcon,
  XIcon,
} from 'lucide-react';
import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { ReminderMute } from '@/features/Autonomy/ReminderMute';
import type { useReminderMute } from '@/features/Autonomy/useReminderMute';
import type { DesktopPetRequestFailure } from '@/services/desktopPet';

import type { DesktopPetConnection } from './petState';
import { type DesktopPetPrivacy, sanitizeDesktopPetItem } from './privacy';
import type { PetAction } from './useDesktopPetDisplayMood';
import { ChannelWork, ChildWork } from './WorkDetails';

const styles = stylex.create({
  alert: {
    paddingBlock: 10,
    paddingInline: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 10,
    backgroundColor: cssVar.colorFillQuaternary,
    fontSize: 13,
    lineHeight: 1.45,
    color: cssVar.colorTextSecondary,
  },
  close: { flex: 'none' },
  content: {
    overflowY: 'auto',
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    gap: 10,
    minHeight: 0,
    padding: 12,
  },
  footer: {
    display: 'flex',
    gap: 8,
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBlock: 10,
    paddingInline: 12,
    borderBlockStartWidth: 1,
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorFillQuaternary,
  },
  header: {
    display: 'flex',
    gap: 10,
    alignItems: 'center',
    minHeight: 48,
    paddingBlock: 8,
    paddingInline: 8,
    paddingInlineStart: 14,
    borderBlockEndWidth: 1,
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorFillQuaternary,
  },
  heading: { flex: '1', fontSize: 14, fontWeight: 600, color: cssVar.colorText },
  link: {
    display: 'flex',
    gap: 10,
    alignItems: 'center',
    minHeight: 48,
    paddingBlock: 8,
    paddingInline: 10,
    borderRadius: 10,
    color: 'inherit',
    textDecorationLine: 'none',
    backgroundColor: {
      'default': cssVar.colorFillQuaternary,
      ':hover': cssVar.colorFillSecondary,
      ':focus-visible': cssVar.colorFillSecondary,
    },
  },
  button: {
    width: '100%',
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    font: 'inherit',
    textAlign: 'start',
    cursor: 'pointer',
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  meta: {
    display: 'flex',
    gap: 6,
    alignItems: 'center',
    fontSize: 12,
    color: cssVar.colorTextTertiary,
  },
  name: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  number: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 28,
    height: 28,
    paddingInline: 6,
    borderRadius: 9,
    fontSize: 12,
    fontFamily: cssVar.fontFamilyCode,
    color: cssVar.colorPrimary,
    backgroundColor: cssVar.colorPrimaryBg,
  },
  panel: {
    position: 'absolute',
    zIndex: 2,
    display: 'flex',
    flexDirection: 'column',
    insetBlockEnd: 'calc(100% + 10px)',
    overflow: 'hidden',
    width: 'min(352px, calc(100vw - 32px))',
    maxHeight: 'min(520px, calc(100vh - 132px))',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 16,
    backgroundColor: cssVar.colorBgElevated,
    boxShadow: cssVar.boxShadowSecondary,
  },
  panelLeft: { insetInlineStart: 0 },
  panelRight: { insetInlineEnd: 0 },
  panelBelow: {
    insetBlockStart: 'calc(100% + 10px)',
    insetBlockEnd: 'auto',
  },
  panelWindowAbove: {
    insetBlockStart: 8,
    insetBlockEnd: 0,
    insetInline: 8,
    width: 'auto',
    maxHeight: 'none',
  },
  panelWindowBelow: {
    insetBlockStart: 0,
    insetBlockEnd: 8,
    insetInline: 8,
    width: 'auto',
    maxHeight: 'none',
  },
  state: { flex: 'none', fontSize: 12, color: cssVar.colorTextSecondary },
  text: { flex: '1', minWidth: 0 },
  title: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: 13,
    fontWeight: 500,
  },
});

export interface DesktopPetTopicPanelProps {
  canPlay?: boolean;
  celebration: DesktopPetCompletedItem | null;
  connection: DesktopPetConnection;
  data: DesktopPetStatus | null;
  error: DesktopPetRequestFailure | null;
  isStale: boolean;
  maxHeight?: number;
  onClose: () => void;
  onInteract?: (action: PetAction) => void;
  onOpenChannel?: (row: DesktopPetChannel) => void;
  onOpenTopic?: (agentId: string, topicId: string) => void;
  onResetPosition?: () => void;
  onRetry: () => void;
  panelId: string;
  placement: 'left' | 'right';
  privacy?: DesktopPetPrivacy;
  ref?: Ref<HTMLDivElement>;
  reminders?: ReturnType<typeof useReminderMute>;
  size?: number;
  verticalPlacement?: 'above' | 'below';
  windowed?: boolean;
}

const activityKey = (item: DesktopPetStatusItem) => {
  if (item.reason === 'budget' || item.reason === 'reviewing' || item.reason === 'reworking')
    return `desktopPet.state.${item.reason}`;
  if (item.reason === 'waitingForTool') return 'desktopPet.state.waitingForTool';
  if (item.reason === 'waitingForClient') return 'desktopPet.state.waitingForClient';
  return `desktopPet.state.${item.activity}`;
};

/**
 * Topic locators are anonymous by default. Titles and agent names are rendered
 * only when the server returned them after explicit preference authorization.
 */
export const DesktopPetTopicPanel = ({
  reminders,
  canPlay,
  onInteract,
  celebration,
  connection,
  data,
  error,
  isStale,
  onOpenChannel,
  onOpenTopic,
  onClose,
  onResetPosition,
  onRetry,
  panelId,
  size = 128,
  maxHeight,
  placement,
  privacy = { includeAgentName: false, includeTopicTitle: false },
  ref,
  verticalPlacement = 'above',
  windowed = false,
}: DesktopPetTopicPanelProps) => {
  const { t } = useTranslation('common');
  const { t: home } = useTranslation('home');
  const hasFreshData = !!data && !isStale;
  const channelRunning = hasFreshData ? data.summary.channelRunning : 0;
  const canRetry =
    connection === 'error' || connection === 'expired' || connection === 'unsupported';
  const connectionKey =
    connection === 'unsupported'
      ? 'desktopPet.connection.unsupported'
      : connection === 'expired'
        ? 'desktopPet.connection.expired'
        : error === 'unauthorized'
          ? 'desktopPet.connection.unauthorized'
          : error === 'forbidden'
            ? 'desktopPet.connection.forbidden'
            : connection === 'error'
              ? 'desktopPet.connection.error'
              : connection === 'loading'
                ? 'desktopPet.connection.loading'
                : null;

  return (
    <div
      aria-labelledby={`${panelId}-title`}
      aria-modal={false}
      id={panelId}
      ref={ref}
      role="dialog"
      tabIndex={-1}
      className={
        stylex.props(
          styles.panel,
          windowed
            ? verticalPlacement === 'above'
              ? styles.panelWindowAbove
              : styles.panelWindowBelow
            : placement === 'left'
              ? styles.panelLeft
              : styles.panelRight,
          !windowed && verticalPlacement === 'below' && styles.panelBelow,
        ).className
      }
      style={
        windowed
          ? verticalPlacement === 'above'
            ? { insetBlockEnd: size + 8 }
            : { insetBlockStart: size + 8 }
          : { maxHeight: Math.min(520, Math.max(120, maxHeight ?? 520)) }
      }
    >
      <div className={stylex.props(styles.header).className}>
        <Text as={'h2'} className={stylex.props(styles.heading).className} id={`${panelId}-title`}>
          {t('desktopPet.panel.title')}
        </Text>
        <ActionIcon
          aria-label={t('desktopPet.panel.close')}
          className={stylex.props(styles.close).className}
          icon={XIcon}
          size={'small'}
          title={t('desktopPet.panel.close')}
          onClick={onClose}
        />
      </div>

      <div className={stylex.props(styles.content).className}>
        {reminders && (!!reminders.until || !!data?.summary.waitingForHuman) && (
          <ReminderMute {...reminders} />
        )}
        {connectionKey && (
          <div className={stylex.props(styles.alert).className} role={error ? 'alert' : 'status'}>
            {t(connectionKey)}
          </div>
        )}
        {celebration && hasFreshData && (
          <div aria-live="polite" className={stylex.props(styles.alert).className} role="status">
            {t('desktopPet.panel.completed')}
          </div>
        )}

        {hasFreshData && !!data.work?.agents && (
          <div className={stylex.props(styles.alert).className}>
            {home('activity.work', { ...data.work, topics: data.summary.running })}
          </div>
        )}
        {!!channelRunning && (
          <div className={stylex.props(styles.alert).className} role="status">
            {t('desktopPet.status.channelRunning', { count: channelRunning })}
            {!data?.channels?.length &&
              privacy.includeAgentName &&
              !!data?.channelAgentNames?.length && (
                <div dir="auto">{data.channelAgentNames.join(' · ')}</div>
              )}
          </div>
        )}
        {!!channelRunning && (
          <ChannelWork
            rows={data?.channels}
            showNames={privacy.includeAgentName}
            showTitles={privacy.includeTopicTitle}
            onClose={onClose}
            onOpen={onOpenChannel}
          />
        )}
        {data?.topics.length ? (
          <>
            {data.truncated && (
              <Text className={stylex.props(styles.state).className} type={'secondary'}>
                {t('desktopPet.panel.truncated', {
                  shown: data.topics.length,
                  total: data.totalTopics,
                })}
              </Text>
            )}
            <ul className={stylex.props(styles.list).className}>
              {data.topics.map((topic, index) => {
                const item = sanitizeDesktopPetItem(topic.item, privacy);
                const topicNumber = index + 1;
                const fallback = t('desktopPet.topic.anonymous', { index: topicNumber });
                const label = item.topicTitle || fallback;
                const body = (
                  <>
                    <span className={stylex.props(styles.number).className}>#{topicNumber}</span>
                    <span className={stylex.props(styles.text).className}>
                      <span className={stylex.props(styles.title).className}>
                        {item.topicTitle || fallback}
                      </span>
                      <span className={stylex.props(styles.meta).className}>
                        <span>{t(activityKey(item) as any)}</span>
                        {item.agentName && (
                          <>
                            <span aria-hidden>·</span>
                            <span className={stylex.props(styles.name).className}>
                              {item.agentName}
                            </span>
                          </>
                        )}
                      </span>
                    </span>
                  </>
                );

                return (
                  <li key={topic.topicId}>
                    {hasFreshData && onOpenTopic ? (
                      <button
                        aria-label={t('desktopPet.topic.open', { label, index: topicNumber })}
                        className={stylex.props(styles.link, styles.button).className}
                        type={'button'}
                        onClick={() => onOpenTopic(item.agentId, topic.topicId)}
                      >
                        {body}
                        <ChevronRightIcon aria-hidden size={'1em'} />
                      </button>
                    ) : hasFreshData ? (
                      <Link
                        aria-label={t('desktopPet.topic.open', { label, index: topicNumber })}
                        className={stylex.props(styles.link).className}
                        to={AGENT_CHAT_TOPIC_URL(item.agentId, topic.topicId)}
                        onClick={onClose}
                      >
                        {body}
                        <ChevronRightIcon aria-hidden size={'1em'} />
                      </Link>
                    ) : (
                      <div className={stylex.props(styles.link).className}>{body}</div>
                    )}
                    {hasFreshData && (
                      <ChildWork rows={topic.children} showNames={privacy.includeAgentName} />
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          connectionKey === null &&
          !channelRunning && (
            <div className={stylex.props(styles.alert).className} role={'status'}>
              {t('desktopPet.panel.empty')}
            </div>
          )
        )}
        {onInteract && (
          <Flexbox horizontal gap={4} wrap={'wrap'}>
            <Button
              icon={HeartIcon}
              size={'small'}
              title={t('desktopPet.action.patHint')}
              type={'text'}
              onClick={() => onInteract('pat')}
            >
              {canPlay ? t('desktopPet.action.pat') : t('desktopPet.action.cheer')}
            </Button>
            {canPlay && (
              <>
                <Button
                  icon={MusicIcon}
                  size={'small'}
                  type={'text'}
                  onClick={() => onInteract('dance')}
                >
                  {t('desktopPet.action.dance')}
                </Button>
                <Button
                  icon={BoxIcon}
                  size={'small'}
                  type={'text'}
                  onClick={() => onInteract('play-cube')}
                >
                  {t('desktopPet.action.cube')}
                </Button>
                <Button
                  icon={PersonStandingIcon}
                  size={'small'}
                  type={'text'}
                  onClick={() => onInteract('stretch')}
                >
                  {t('desktopPet.action.stretch')}
                </Button>
              </>
            )}
          </Flexbox>
        )}
      </div>

      <div className={stylex.props(styles.footer).className}>
        {onResetPosition ? (
          <Button icon={RotateCcwIcon} size={'small'} type={'text'} onClick={onResetPosition}>
            {t('desktopPet.action.resetPosition')}
          </Button>
        ) : (
          <span />
        )}
        {canRetry && (
          <Button icon={RotateCwIcon} size={'small'} onClick={onRetry}>
            {t('desktopPet.action.retry')}
          </Button>
        )}
      </div>
    </div>
  );
};

DesktopPetTopicPanel.displayName = 'DesktopPetTopicPanel';
