import { useState } from 'react';

import { useClientDataSWR } from '@/libs/swr';
import { pendingDecisionService, type PendingDecisionView } from '@/services/pendingDecision';

export const usePendingDecisionList = (enabled: boolean, scope: string) => {
  const initial = { scope, view: 'actionable' as PendingDecisionView, cursors: [] as string[] };
  const [page, setPage] = useState(initial);
  const current = page.scope === scope ? page : initial;
  const { view, cursors } = current;
  const cursor = cursors.at(-1);
  const list = useClientDataSWR<Awaited<ReturnType<typeof pendingDecisionService.list>>>(
    enabled ? ['pendingDecision/list', scope, view, cursor] : null,
    () => pendingDecisionService.list({ cursor, limit: 3, view }),
    { keepPreviousData: false, refreshInterval: (data) => (data?.disabled ? 0 : 30000) },
  );
  const token = list.data?.nextCursor;
  return {
    ...list,
    view,
    page: cursors.length,
    next: () => {
      if (token) setPage({ ...current, cursors: [...cursors, token] });
    },
    previous: () => setPage({ ...current, cursors: cursors.slice(0, -1) }),
    changeView: (value: PendingDecisionView) => setPage({ ...initial, view: value }),
    refresh: () => {
      void list.mutate();
      setPage(initial);
    },
  };
};
