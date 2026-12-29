'use client';

import type { ChannelPublicMember } from '@lobechat/types';
import { createModal } from '@lobehub/ui';
import { t } from 'i18next';

import { StartRoundtableContent } from './StartRoundtableContent';

export const createStartRoundtableModal = (params: {
  channelId: string;
  initialAgenda: string;
  members: ChannelPublicMember[];
  onConsumed?: () => void;
  onStarted?: (threadId: string) => void;
}) =>
  createModal({
    content: <StartRoundtableContent {...params} />,
    footer: null,
    maskClosable: false,
    styles: {
      content: { maxHeight: 'min(80vh, 760px)', overflowY: 'auto', padding: 16 },
    },
    title: t('roundtable.title', { ns: 'channel' }),
    width: 'min(92vw, 620px)',
  });
