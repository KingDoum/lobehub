import { Button, Flexbox, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import RailCard from '@/features/Home/components/RailCard';

import { openPendingDecisionDialog } from './PendingDecisionDialog';
import type { usePendingDecisionList } from './usePendingDecisionList';

const PendingDecisionRailCard = memo<{
  list: ReturnType<typeof usePendingDecisionList>;
  scope: string;
}>(({ list, scope }) => {
  const { t, i18n } = useTranslation('home');
  const { data, page, view } = list;
  if (!data) return null;
  const total =
    view === 'actionable'
      ? data.actionableCount
      : view === 'results'
        ? data.resultCount
        : data.unresolvedCount;
  return (
    <RailCard title={t('inbox.pendingDecision.title')}>
      <Flexbox gap={12}>
        <Flexbox horizontal gap={4} wrap="wrap">
          {(['actionable', 'results', 'unresolved'] as const).map((key) => (
            <Button
              key={key}
              size="small"
              variant={view === key ? 'primary' : undefined}
              onClick={() => list.changeView(key)}
            >
              {t(`inbox.pendingDecision.tabs.${key}`)} (
              {key === 'actionable'
                ? data.actionableCount
                : key === 'results'
                  ? data.resultCount
                  : data.unresolvedCount}
              )
            </Button>
          ))}
        </Flexbox>
        {data.items.map((item) => (
          <Flexbox gap={4} key={item.proposalId}>
            <Text type="secondary">{item.domain}</Text>
            <Text>{item.question}</Text>
            {'requestId' in item ? (
              <Text type="secondary">
                {item.requestId} · {t(`inbox.pendingDecision.state.${item.decisionStatus}`)} ·{' '}
                {t(`inbox.pendingDecision.state.${item.executionStatus}`)}
              </Text>
            ) : (
              <>
                <Text>
                  {t('inbox.pendingDecision.recommendation', {
                    label: item.recommendedOptionLabel,
                  })}
                </Text>
                <Text type="secondary">{item.impact}</Text>
                <Text type="secondary">
                  {t('inbox.pendingDecision.expires', {
                    time: new Date(item.expiresAt).toLocaleString(i18n.language),
                  })}
                </Text>
              </>
            )}
            <Button
              onClick={() =>
                openPendingDecisionDialog({
                  scope,
                  id: item.proposalId,
                  onChanged: list.refresh,
                  title: t('inbox.pendingDecision.dialogTitle'),
                })
              }
            >
              {'requestId' in item
                ? t('inbox.pendingDecision.lookup')
                : t('inbox.pendingDecision.review')}
            </Button>
          </Flexbox>
        ))}
        {data.items.length === 0 && (
          <Text type="secondary">{t('inbox.pendingDecision.empty')}</Text>
        )}
        {(page > 0 || data.nextCursor) && (
          <Flexbox horizontal align="center" justify="space-between">
            <Button disabled={!page} size="small" onClick={list.previous}>
              {t('inbox.pendingDecision.previous')}
            </Button>
            <Text>
              {page * 3 + data.items.length}/{total}
            </Text>
            <Button disabled={!data.nextCursor} size="small" onClick={list.next}>
              {t('inbox.pendingDecision.next')}
            </Button>
          </Flexbox>
        )}
      </Flexbox>
    </RailCard>
  );
});
export default PendingDecisionRailCard;
