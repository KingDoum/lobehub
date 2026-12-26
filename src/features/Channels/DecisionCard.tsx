import type { ChannelDecision, ChannelDetail } from '@lobechat/types';
import { Block, Button, Flexbox, Tag, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { useNavigateToTaskDetail } from '@/features/AgentTasks/shared/taskDetailPath';
import BriefCardActions from '@/features/DailyBrief/BriefCardActions';
import BriefCardDecision from '@/features/DailyBrief/BriefCardDecision';
import { useBriefStore } from '@/store/brief';
import { briefListSelectors } from '@/store/brief/selectors';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { isCurrentUserMember } from './memberName';

export const DecisionCard = ({
  card,
  detail,
}: {
  card: ChannelDecision;
  detail: ChannelDetail;
}) => {
  const { t } = useTranslation('channel');
  const userId = useUserStore(userProfileSelectors.userId);
  const openTask = useNavigateToTaskDetail();
  const requester = detail.members.find((m) => m.id === card.requesterMemberId);
  const own = !!requester && isCurrentUserMember(requester, userId);
  const pending =
    own && card.items.some((i) => i.kind === 'decide' && i.snapshot.status === 'pending');
  const useFetchBriefs = useBriefStore((s) => s.useFetchBriefs);
  useFetchBriefs(pending);
  const briefs = useBriefStore(briefListSelectors.briefs);
  return (
    <Block gap={12} padding={12} variant="outlined">
      {card.title && <Text weight={600}>{card.title}</Text>}
      {card.items.map(({ itemId, ref, snapshot }) => {
        const brief =
          pending && ref.type === 'brief' && snapshot.status === 'pending'
            ? briefs.find((b) => b.id === ref.id)
            : undefined;
        const decision = brief?.metadata?.decision;
        return (
          <Flexbox gap={6} key={itemId}>
            <Flexbox horizontal align="center" gap={6} wrap="wrap">
              <Text weight={500}>{snapshot.title}</Text>
              {ref.type === 'task' && own ? (
                <Button size="small" onClick={() => openTask(ref.id)}>
                  {snapshot.identifier || t('decision.task')}
                </Button>
              ) : (
                <Tag>
                  {ref.type === 'task' ? t('decision.task') : t(`decision.${snapshot.status}`)}
                </Tag>
              )}
            </Flexbox>
            {snapshot.short && <Text type="secondary">{snapshot.short}</Text>}
            {brief && (
              <>
                {brief.summary !== snapshot.title && brief.summary !== snapshot.short && (
                  <Text>{brief.summary}</Text>
                )}
                {decision && <BriefCardDecision decision={decision} />}
                <BriefCardActions
                  actions={brief.actions}
                  briefId={brief.id}
                  briefType={brief.type}
                  recommendedActionKey={decision?.recommendedAction}
                />
              </>
            )}
          </Flexbox>
        );
      })}
    </Block>
  );
};
