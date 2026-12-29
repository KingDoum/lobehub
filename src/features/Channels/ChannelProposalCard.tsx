import { CHANNEL_URL } from '@lobechat/const';
import type { PendingChannelProposal } from '@lobechat/types';
import { Button, Center, Flexbox, Icon, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Hash, UserRound } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

import { declineChannelProposal } from './channelProposalActions';
import { openChannelProposal } from './CreateChannel';

const styles = stylex.create({
  actions: {
    alignItems: 'center',
    display: 'flex',
    flexShrink: 0,
    flexWrap: 'wrap',
    gap: 8,
  },
  card: {
    alignItems: { 'default': 'center', '@media (max-width: 680px)': 'flex-start' },
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 12,
    borderStyle: 'solid',
    borderWidth: 1,
    flexDirection: { 'default': 'row', '@media (max-width: 680px)': 'column' },
    gap: 12,
    padding: 12,
  },
  content: { minWidth: 0 },
  icon: {
    backgroundColor: cssVar.colorFillSecondary,
    borderRadius: 10,
    color: cssVar.colorTextSecondary,
    flexShrink: 0,
    height: 36,
    width: 36,
  },
  proposer: {
    alignItems: 'center',
    display: 'flex',
    gap: 5,
  },
});

interface ChannelProposalCardProps {
  proposal: PendingChannelProposal;
  workspaceId: string | null;
}

/**
 * One Channel request in the home "Needs you" queue. Review opens the same
 * approval dialog as mobile; declining skips that dialog and consumes the same
 * proposal row through the same guarded action.
 */
export const ChannelProposalCard = ({ proposal, workspaceId }: ChannelProposalCardProps) => {
  const { t } = useTranslation('channel');
  const navigate = useWorkspaceAwareNavigate();
  const [declining, setDeclining] = useState(false);

  const review = () =>
    openChannelProposal(proposal, (id) => {
      if (id) navigate(CHANNEL_URL(id));
    });

  const decline = async () => {
    if (declining) return;
    setDeclining(true);
    try {
      await declineChannelProposal(proposal.id, workspaceId);
    } catch {
      toast.error(t('actionFailed'));
    } finally {
      setDeclining(false);
    }
  };

  return (
    <Flexbox data-testid={'channel-proposal-card'} gap={4} {...stylex.props(styles.card)}>
      <Center {...stylex.props(styles.icon)}>
        <Icon icon={Hash} />
      </Center>
      <Flexbox flex={1} gap={3} {...stylex.props(styles.content)}>
        <Text ellipsis weight={500}>
          {proposal.title}
        </Text>
        <div {...stylex.props(styles.proposer)}>
          <Icon color={cssVar.colorTextTertiary} icon={UserRound} size={ICON_SIZE.xs} />
          <Text ellipsis fontSize={12} type={'secondary'}>
            {t('proposal.from', { name: proposal.proposer })}
          </Text>
        </div>
      </Flexbox>
      <div {...stylex.props(styles.actions)}>
        <Button disabled={declining} size={'small'} onClick={decline}>
          {t('proposal.reject')}
        </Button>
        <Button disabled={declining} size={'small'} variant={'primary'} onClick={review}>
          {t('proposal.reviewAction')}
        </Button>
      </div>
    </Flexbox>
  );
};
