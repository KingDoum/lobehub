import type { ExecutionList } from '@/services/autonomy';

export const metrics = (items: ExecutionList['items']) => {
  const rows = items.map((item) => item.state);
  const completed = rows.filter((s) => s.status === 'completed');
  const rate = (n: number, total: number) => (total ? `${Math.round((n * 100) / total)}%` : '—');
  const recovered = rows.filter((s) => s.retries > 0);
  const revised = rows.filter((s) => s.reworks > 0);
  const matched = rows.filter((s) => s.hits.length > 0);
  return {
    completed: completed.length,
    budget: rows.filter((s) => s.reason === 'budget').length,
    dispatchUnknown: rows.filter((s) => s.reason === 'dispatch outcome unknown').length,
    interrupted: rows.filter((s) => s.reason === 'interrupted').length,
    superseded: rows.filter((s) => s.reason === 'superseded').length,
    continuations: rows.reduce((n, s) => n + s.continuations, 0),
    recovery: rate(recovered.filter((s) => s.status === 'completed').length, recovered.length),
    first: rate(
      completed.filter((s) => s.reviews === 1).length,
      rows.filter((s) => s.reviews > 0).length,
    ),
    repaired: rate(revised.filter((s) => s.status === 'completed').length, revised.length),
    manual: rate(
      rows.filter((s) => s.history.some((event) => event.status === 'decision')).length,
      rows.length,
    ),
    adopted: rate(matched.filter((s) => s.adopted).length, matched.length),
    hits: rate(matched.length, rows.length),
    repeated: rate(matched.filter((s) => s.reworks > 0).length, matched.length),
    tokens: rows.reduce((n, s) => n + s.extraTokens, 0),
  };
};
