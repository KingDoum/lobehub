import { useState } from 'react';

import { useClientDataSWR } from '@/libs/swr';
import {
  type PendingDecisionListResult,
  pendingDecisionService,
  type PendingDecisionView,
} from '@/services/pendingDecision';

export function defaultDecisionView(
  data:
    | Pick<PendingDecisionListResult, 'actionableCount' | 'unresolvedCount' | 'resultCount'>
    | undefined,
  showHistory: boolean,
): PendingDecisionView | undefined {
  if (data?.actionableCount) return 'actionable';
  if (data?.unresolvedCount) return 'unresolved';
  if (showHistory && data?.resultCount) return 'results';
}

export const usePendingDecisionList = (enabled: boolean, scope: string, showHistory = false) => {
  const initial = {
    manual: false,
    scope,
    view: 'actionable' as PendingDecisionView,
    cursors: [] as string[],
  };
  const [page, setPage] = useState(initial);
  const current = page.scope === scope ? page : initial;
  const { view: requested, cursors } = current;
  const cursor = cursors.at(-1);
  const list = useClientDataSWR<Awaited<ReturnType<typeof pendingDecisionService.list>>>(
    enabled
      ? ['pendingDecision/list', scope, current.manual ? requested : 'auto', showHistory, cursor]
      : null,
    async () => {
      // 自动模式以同一轮查询的最新计数为准，避免各标签的旧缓存互相切换。
      const data = await pendingDecisionService.list({ cursor, limit: 3, view: requested });
      const next = defaultDecisionView(data, showHistory);
      return !current.manual && next && next !== requested
        ? pendingDecisionService.list({ limit: 3, view: next })
        : data;
    },
    { keepPreviousData: false, refreshInterval: (data) => (data?.disabled ? 0 : 30000) },
  );
  const defaultView = defaultDecisionView(list.data, showHistory);
  const view = list.data?.view ?? requested;
  const token = list.data?.nextCursor;
  return {
    ...list,
    defaultView,
    view,
    page: cursors.length,
    next: () => {
      if (token) setPage({ ...current, manual: true, view, cursors: [...cursors, token] });
    },
    previous: () => setPage({ ...current, manual: true, view, cursors: cursors.slice(0, -1) }),
    changeView: (value: PendingDecisionView) => setPage({ ...initial, manual: true, view: value }),
    refresh: () => {
      void list.mutate();
      setPage(initial);
    },
  };
};
