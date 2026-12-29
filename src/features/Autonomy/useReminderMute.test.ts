import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { muteDeadline, useReminderMute } from './useReminderMute';

it('uses local midnight and expires or cancels a scoped mute across listeners', () => {
  vi.useFakeTimers();
  try {
    const now = new Date(2026, 11, 21, 23, 55).getTime();
    vi.setSystemTime(now);
    expect(muteDeadline('today')).toBe(now + 300000);
    expect(muteDeadline('twoHours')).toBe(now + 7200000);
    const { result, rerender, unmount } = renderHook(
      (scope: string) => [useReminderMute(scope), useReminderMute('a')],
      { initialProps: 'a' },
    );
    act(() => result.current[0].mute('halfHour'));
    expect(result.current[1].until).toBe(now + 1800000);
    rerender('b');
    expect(result.current[0].until).toBe(0);
    act(() => vi.advanceTimersByTime(1800000));
    expect(result.current[1].until).toBe(0);
    act(() => result.current[1].mute('today'));
    act(() => result.current[1].mute('resume'));
    expect(result.current[1].until).toBe(0);
    unmount();
  } finally {
    vi.useRealTimers();
  }
});
