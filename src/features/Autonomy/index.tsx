import { AGENT_CHAT_TOPIC_URL } from '@lobechat/const';
import { agentDisplayName } from '@lobechat/types';
import { Button, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentDisplayMeta } from '@/features/AgentTasks/shared/useAgentDisplayMeta';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { autonomyService, type ExecutionList } from '@/services/autonomy';

import { metrics } from './metrics';
import { useExecutions } from './useExecutions';

const styles = stylex.create({
  list: {
    overflowY: 'auto',
    maxHeight: 'min(42vh, 440px)',
    overflowWrap: 'anywhere',
    backgroundColor: cssVar.colorBgContainer,
    borderRadius: cssVar.borderRadius,
  },
  summary: { cursor: 'pointer', paddingBlock: 6, paddingInline: 8 },
});
type Item = ExecutionList['items'][number];
type Action = Parameters<typeof autonomyService.control>[0]['action'];
function Execution({
  item,
  refresh,
  compact,
}: {
  item: Item;
  refresh: () => void;
  compact?: boolean;
}) {
  const { t } = useTranslation('home');
  const navigate = useWorkspaceAwareNavigate();
  const agent = useAgentDisplayMeta(item.agentId);
  const [busy, setBusy] = useState<Action>();
  const [confirm, setConfirm] = useState<Action>();
  const [failed, setFailed] = useState(false);
  const { state: s } = item;
  const actions: Action[] =
    s.status === 'decision'
      ? item.canAccept
        ? ['accept', 'reject']
        : s.decisionMode === 'tool'
          ? ['terminate']
          : s.decisionMode ||
              s.source === 'channel' ||
              /outcome (?:is uncertain|unknown)|manual verification required|budget/iu.test(
                s.reason,
              )
            ? ['reject']
            : ['approve', 'reject']
      : s.status === 'paused'
        ? ['resume', 'terminate']
        : s.status === 'failed'
          ? ['retry']
          : ['terminated', 'completed'].includes(s.status)
            ? []
            : ['pause', 'terminate'];
  if (s.lesson === 'pending') actions.push('share');
  if (s.lesson === 'active' || s.lesson === 'pending') actions.push('revoke');
  if (s.status === 'completed' && s.hits.length && !s.adopted && !s.pending) actions.push('adopt');
  const act = async (action: Action) => {
    if (
      ['accept', 'approve', 'terminate', 'reject', 'retry', 'share', 'revoke'].includes(action) &&
      confirm !== action
    ) {
      setConfirm(action);
      return;
    }
    setBusy(action);
    setFailed(false);
    try {
      await autonomyService.control({ action, id: item.id, revision: item.revision });
    } catch {
      setFailed(true);
    } finally {
      setBusy(undefined);
      setConfirm(undefined);
      refresh();
    }
  };
  return (
    <details>
      <summary {...stylex.props(styles.summary)}>
        <strong>{t(`autonomy.${s.status}`)}</strong> ·{' '}
        {agent ? agentDisplayName(agent) : item.agentId} · {s.goal.slice(0, 52)}
      </summary>
      <Flexbox gap={8} padding={8}>
        <Text>{s.goal}</Text>
        <Text type={'secondary'}>
          {s.source} · v{s.version} · {new Date(item.updatedAt).toLocaleString()}
        </Text>
        <Text>{s.reason}</Text>
        {s.batches?.slice(s.batch ?? 0).map((batch) => (
          <Text key={batch}>{batch}</Text>
        ))}
        {s.lesson === 'pending' && s.guidance && <Text>{s.guidance}</Text>}
        {item.dueAt && s.status === 'waiting' && (
          <Text>
            {t('autonomy.next')} {new Date(item.dueAt).toLocaleString()}
          </Text>
        )}
        {s.checkpoint && <Text>{s.checkpoint}</Text>}
        <Flexbox horizontal gap={6} wrap={'wrap'}>
          {actions.map((action) => (
            <Button
              disabled={!!busy}
              key={action}
              loading={busy === action}
              size={'small'}
              onClick={() => void act(action)}
            >
              {confirm === action
                ? t('autonomy.confirm', { action: t(`autonomy.${action}`) })
                : t(`autonomy.${action}`)}
            </Button>
          ))}
          {confirm && (
            <Button size={'small'} onClick={() => setConfirm(undefined)}>
              {t('autonomy.cancel')}
            </Button>
          )}
          {!compact && (
            <Button
              size={'small'}
              type={'text'}
              onClick={() => navigate(AGENT_CHAT_TOPIC_URL(item.agentId, item.topicId))}
            >
              {t('autonomy.open')}
            </Button>
          )}
        </Flexbox>
        {failed && <span role={'alert'}>{t('autonomy.conflict')}</span>}
        <Text type={'secondary'}>
          {t('autonomy.usage', { tokens: s.tokens, reworks: s.reworks, cost: s.cost.toFixed(3) })}
        </Text>
        <details>
          <summary {...stylex.props(styles.summary)}>{t('autonomy.history')}</summary>
          {s.children?.map((child) => (
            <div key={child}>{child}</div>
          ))}
          {s.criteria.map((c) => (
            <div key={c.id}>{c.description}</div>
          ))}
          {s.evidence.map((e, i) => (
            <p key={`${e.reference}-${i}`}>
              {e.operationId} · {e.criterionId} · {e.source} · {e.reference} ·{' '}
              {new Date(e.observedAt).toLocaleString()} · {e.summary}
            </p>
          ))}
          {s.history.map((event, i) => (
            <div key={i}>
              {new Date(event.at).toLocaleString()} · {t(`autonomy.${event.status}`)} ·{' '}
              {event.reason}
            </div>
          ))}
          {s.hits.map((hit) => (
            <p key={hit}>{hit}</p>
          ))}
        </details>
      </Flexbox>
    </details>
  );
}
export function ExecutionListView({
  items,
  refresh,
  compact,
}: {
  items: Item[];
  refresh: () => void;
  compact?: boolean;
}) {
  if (!items.length) return null;
  return (
    <div {...stylex.props(styles.list)}>
      {items.map((item) => (
        <Execution
          compact={compact}
          item={item}
          key={`${item.id}-${item.revision}`}
          refresh={refresh}
        />
      ))}
    </div>
  );
}
export function ConversationExecution({ topicId }: { topicId: string }) {
  const { data, mutate } = useExecutions(true, topicId);
  if (!data?.enabled) return null;
  return (
    <ExecutionListView
      compact
      items={data.items.filter((item) => item.state.status !== 'terminated')}
      refresh={() => void mutate()}
    />
  );
}

export function ExecutionMetrics({ items }: { items: Item[] }) {
  const { t } = useTranslation('home');
  return (
    <details>
      <summary {...stylex.props(styles.summary)}>
        {t('autonomy.metrics', { count: items.length })}
      </summary>
      {Object.entries(metrics(items)).map(([name, value]) => (
        <div key={name}>
          {t(`autonomy.metric.${name}`)} · {value}
        </div>
      ))}
    </details>
  );
}
