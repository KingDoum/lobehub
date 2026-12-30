import { AGENT_CHAT_TOPIC_URL } from '@lobechat/const';
import { agentDisplayName } from '@lobechat/types';
import { ActionIcon, Button, Flexbox, Popover, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ActivityIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentDisplayMeta } from '@/features/AgentTasks/shared/useAgentDisplayMeta';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { autonomyService, type ExecutionList } from '@/services/autonomy';

import { metrics } from './metrics';
import {
  canRejectContinuation,
  conversationIndicator,
  executionCounters,
  executionTitle,
  needsAuthorization,
} from './presentation';
import type { ActivityPeriod } from './useActivityMute';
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
  onMute,
}: {
  item: Item;
  refresh: () => void;
  compact?: boolean;
  onMute?: (item: Item, period: ActivityPeriod) => void;
}) {
  const { t } = useTranslation('home');
  const navigate = useWorkspaceAwareNavigate();
  const agent = useAgentDisplayMeta(item.agentId);
  const [busy, setBusy] = useState<Action>();
  const [confirm, setConfirm] = useState<Action>();
  const [failed, setFailed] = useState(false);
  const { state: s } = item;
  const reasonLabel = (reason: string) => {
    switch (reason) {
      case 'budget': {
        return t('autonomy.stop.budget');
      }
      case 'dispatch outcome unknown': {
        return t('autonomy.stop.dispatchUnknown');
      }
      case 'dispatch device offline': {
        return t('autonomy.stop.offline');
      }
      case 'dispatch unavailable': {
        return t('autonomy.stop.unavailable');
      }
      case 'dispatch verification pending': {
        return t('autonomy.stop.checking');
      }
      case 'interrupted': {
        return t('autonomy.metric.interrupted');
      }
      case 'superseded': {
        return t('autonomy.metric.superseded');
      }
      case 'light completion': {
        return t('autonomy.lightDone');
      }
      case 'external wait requires full mode': {
        return t('autonomy.lightWait');
      }
      default: {
        return reason;
      }
    }
  };
  const counters = executionCounters(s, item.limits);
  const title = executionTitle(s.goal) || t('autonomy.task');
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
  if (item.canSwitch) actions.unshift(s.level === 1 ? 'full' : 'light');
  if (s.lesson === 'pending') actions.push('share');
  if (s.lesson === 'active' || s.lesson === 'pending') actions.push('revoke');
  if (s.status === 'completed' && s.hits.length && !s.adopted && !s.pending) actions.push('adopt');
  const act = async (action: Action) => {
    if (
      [
        'full',
        'light',
        'accept',
        'approve',
        'terminate',
        'reject',
        'retry',
        'share',
        'revoke',
      ].includes(action) &&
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
        <strong>
          {t(s.level === 1 ? 'autonomy.level1' : 'autonomy.level2')} · {t(`autonomy.${s.status}`)}
        </strong>{' '}
        · {agent ? agentDisplayName(agent) : item.agentId} · {title.slice(0, 52)}
      </summary>
      <Flexbox gap={8} padding={8}>
        <Text>{title}</Text>
        <Text type={'secondary'}>
          {s.source} · v{s.version} · {new Date(item.updatedAt).toLocaleString()}
        </Text>
        {s.levelReason && <Text>{t(`autonomy.why.${s.levelReason}`)}</Text>}
        {counters && <Text type={'secondary'}>{t('autonomy.counters', counters)}</Text>}
        <Text>{reasonLabel(s.reason)}</Text>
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
        {onMute && (
          <Flexbox horizontal gap={4} wrap="wrap">
            {(['ignore', 'halfHour', 'twoHours', 'today'] as const).map((period) => (
              <Button key={period} size="small" type="text" onClick={() => onMute(item, period)}>
                {t(`autonomy.${period}`)}
              </Button>
            ))}
          </Flexbox>
        )}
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
              {reasonLabel(event.reason)}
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
function RejectContinuations({ items, refresh }: { items: Item[]; refresh: () => void }) {
  const { t } = useTranslation('home');
  const [confirm, setConfirm] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState(0);
  const candidates = items.filter(({ state }) => canRejectContinuation(state));
  // 确认后新增的事项不得被一并拒绝。每条提交仍由服务端校验所有者和版本。
  const version = JSON.stringify(candidates.map(({ id, revision }) => [id, revision]));
  const pending = confirm === version;
  const reject = async () => {
    if (!pending) return setConfirm(version);
    setBusy(true);
    setErrors(await autonomyService.rejectContinuations(candidates));
    setBusy(false);
    setConfirm(undefined);
    refresh();
  };
  return (
    <Flexbox gap={4}>
      {candidates.length > 1 && (
        <Flexbox horizontal gap={4} wrap="wrap">
          <Button danger loading={busy} size="small" onClick={() => void reject()}>
            {t(pending ? 'autonomy.confirmBatch' : 'autonomy.rejectBatch', {
              count: candidates.length,
            })}
          </Button>
          {pending && !busy && (
            <Button size="small" onClick={() => setConfirm(undefined)}>
              {t('autonomy.cancel')}
            </Button>
          )}
        </Flexbox>
      )}
      {errors > 0 && <span role="alert">{t('autonomy.batchFailed', { count: errors })}</span>}
    </Flexbox>
  );
}
export function ExecutionListView({
  items,
  refresh,
  compact,
  onMute,
  bulk,
}: {
  bulk?: boolean;
  items: Item[];
  refresh: () => void;
  compact?: boolean;
  onMute?: (item: Item, period: ActivityPeriod) => void;
}) {
  if (!items.length) return null;
  return (
    <div {...stylex.props(styles.list)}>
      {bulk && <RejectContinuations items={items} refresh={refresh} />}
      {items.map((item) => (
        <Execution
          compact={compact}
          item={item}
          key={`${item.id}-${item.revision}`}
          refresh={refresh}
          onMute={onMute}
        />
      ))}
    </div>
  );
}
export function ConversationExecution({ topicId }: { topicId: string }) {
  const { data, mutate } = useExecutions(true, topicId);
  const { t } = useTranslation('home');
  if (!data?.enabled) return null;
  const items = data.items.filter((item) => item.state.status !== 'terminated');
  const status = conversationIndicator(items.map((item) => item.state));
  if (!status) return null;
  const label = `${t('autonomy.title')} · ${t(`autonomy.${status}`)}`;
  return (
    <Popover
      placement="topRight"
      trigger="click"
      content={
        <Flexbox gap={8} style={{ width: 'min(400px, 80vw)' }}>
          <Text weight={600}>{t('autonomy.title')}</Text>
          <ExecutionListView compact items={items} refresh={() => void mutate()} />
        </Flexbox>
      }
    >
      {items.some(({ state }) => needsAuthorization(state)) ? (
        <Button aria-label={label} size="small">
          {t('autonomy.decision')}
        </Button>
      ) : (
        <ActionIcon aria-label={label} icon={ActivityIcon} size="small" title={label} />
      )}
    </Popover>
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
