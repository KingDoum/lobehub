import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { useActivityMute } from './useActivityMute';

it('hides only existing revisions, isolates scopes, restores and expires snoozes', () => {
  vi.useFakeTimers();
  const items = [
    { id: 'one', revision: 1 },
    { id: 'two', revision: 1 },
  ] as Parameters<typeof useActivityMute>[1];
  const { result, rerender, unmount } = renderHook(
    (scope: string) => useActivityMute(scope, items),
    { initialProps: 'test' },
  );
  try {
    act(() => result.current.update(items, 'ignore'));
    expect(result.current.visible).toHaveLength(0);
    rerender('other');
    expect(result.current.visible).toHaveLength(2);
    items[0] = { ...items[0], revision: 2 };
    rerender('test');
    expect(result.current.visible).toEqual([items[0]]);
    act(() => result.current.update(result.current.hidden, 'resume'));
    expect(result.current.hidden).toHaveLength(0);
    act(() => result.current.update(items, 'halfHour'));
    expect(result.current.hidden).toHaveLength(2);
    act(() => {
      vi.advanceTimersByTime(1800000);
    });
    expect(result.current.hidden).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem('lobehub:activity-mute:test')!)).toEqual({});
  } finally {
    unmount();
    localStorage.removeItem('lobehub:activity-mute:test');
    vi.useRealTimers();
  }
});
