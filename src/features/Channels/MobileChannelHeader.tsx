import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Flexbox, Icon, Tag } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronLeft, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import NavHeader from '@/features/NavHeader';

const styles = stylex.create({
  group: {
    minWidth: 0,
  },
  action: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: 44,
    height: 44,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderRadius: 12,
    backgroundColor: {
      'default': 'transparent',
      ':active': cssVar.colorFillTertiary,
    },
    color: cssVar.colorTextSecondary,
    cursor: 'pointer',
  },
  title: {
    overflow: 'hidden',
    fontSize: 16,
    fontWeight: 600,
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

/** Shared mobile header for all Channel conversation surfaces; every action is a 44px target. */
export const MobileChannelHeader = ({
  action,
  archived,
  leading,
  onBack,
  title,
}: {
  action?: { icon: LucideIcon; label: string; onClick: () => void };
  archived?: boolean;
  leading?: ReactNode;
  onBack: () => void;
  title: string;
}) => {
  const { t } = useTranslation('channel');

  return (
    <NavHeader
      showTogglePanelButton={false}
      left={
        <Flexbox horizontal align={'center'} gap={4} {...stylex.props(styles.group)}>
          <button
            aria-label={t('back', { ns: 'common' })}
            title={t('back', { ns: 'common' })}
            type={'button'}
            {...stylex.props(styles.action)}
            onClick={onBack}
          >
            <Icon icon={ChevronLeft} size={ICON_SIZE.xl} />
          </button>
          {leading}
          <span {...stylex.props(styles.title)}>{title}</span>
          {archived && <Tag size={'small'}>{t('archived')}</Tag>}
        </Flexbox>
      }
      right={
        action ? (
          <button
            aria-label={action.label}
            title={action.label}
            type={'button'}
            {...stylex.props(styles.action)}
            onClick={action.onClick}
          >
            <Icon icon={action.icon} size={ICON_SIZE.xl} />
          </button>
        ) : null
      }
    />
  );
};
