import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { defaultDecisionView, usePendingDecisionList } from './usePendingDecisionList';

const idle = vi.hoisted(() => ({ value: false }));
vi.mock('@/libs/swr', async () => ({ useClientDataSWR: (await import('swr')).default }));
vi.mock('@/services/pendingDecision', () => ({
  pendingDecisionService: {
    list: async ({ limit, cursor, view }: { limit: number; cursor?: string; view: string }) => {
      const start = Number(cursor ?? 0);
      const end = Math.min(start + limit, 31);
      return {
        actionableCount: view === 'results' || !idle.value ? 31 : 0,
        resultCount: 12,
        unresolvedCount: 0,
        view,
        items: Array.from({ length: end - start }, (_, n) => ({ proposalId: `id-${start + n}` })),
        nextCursor: end < 31 ? String(end) : null,
      };
    },
  },
}));
it('shows three initially and reaches all 31 records via server cursors, resetting on scope switch', async () => {
  const { result, rerender } = renderHook((scope: string) => usePendingDecisionList(true, scope), {
    initialProps: 'a',
  });
  await waitFor(() => expect(result.current.data?.items).toHaveLength(3));
  const ids = new Set<string>();
  for (let start = 0; start < 31; start += 3) {
    await waitFor(() => expect(result.current.data?.items[0]?.proposalId).toBe(`id-${start}`));
    for (const row of result.current.data!.items) ids.add(row.proposalId);
    if (result.current.data!.nextCursor) act(() => result.current.next());
  }
  expect(ids.size).toBe(31);
  rerender('b');
  await waitFor(() => expect(result.current.data?.items[0].proposalId).toBe('id-0'));
});

it('hides settled decisions by default and opens history only on request', () => {
  const settled = { actionableCount: 0, unresolvedCount: 0, resultCount: 12 };
  expect(defaultDecisionView(settled, false)).toBeUndefined();
  expect(defaultDecisionView(settled, true)).toBe('results');
  expect(defaultDecisionView({ ...settled, unresolvedCount: 2 }, false)).toBe('unresolved');
  expect(defaultDecisionView({ ...settled, unresolvedCount: 2, actionableCount: 1 }, true)).toBe(
    'actionable',
  );
});

it('opens history once without oscillating when another tab has stale counts', async () => {
  idle.value = true;
  try {
    const { result } = renderHook(() => usePendingDecisionList(true, 'idle', true));
    await waitFor(() => expect(result.current.data?.view).toBe('results'));
    expect(result.current.view).toBe('results');
    act(() => result.current.changeView('actionable'));
    await waitFor(() => expect(result.current.data?.view).toBe('actionable'));
    expect(result.current.view).toBe('actionable');
  } finally {
    idle.value = false;
  }
});

it('returns from automatic history when a fresh poll finds actionable work', async () => {
  idle.value = true;
  try {
    const { result } = renderHook(() => usePendingDecisionList(true, 'arrivals', true));
    await waitFor(() => expect(result.current.view).toBe('results'));
    idle.value = false;
    await act(async () => {
      await result.current.mutate();
    });
    await waitFor(() => expect(result.current.data?.view).toBe('actionable'));
  } finally {
    idle.value = false;
  }
});
