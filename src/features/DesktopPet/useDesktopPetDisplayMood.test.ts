import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DesktopPetMood } from './position';
import { useDesktopPetDisplayMood } from './useDesktopPetDisplayMood';

const renderMood = () =>
  renderHook((mood: DesktopPetMood) => useDesktopPetDisplayMood(mood), {
    initialProps: 'idle' as DesktopPetMood,
  });

describe('desktop pet interactions', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['failed', 'disconnected', 'waiting', 'connecting'] as const)(
    'cancels a request on %s without replaying it on recovery',
    (mood) => {
      const { result, rerender } = renderMood();
      act(() => result.current.interact?.('dance'));
      expect(result.current.reaction?.action).toBe('dance');
      rerender(mood);
      expect(result.current.interact).toBeUndefined();
      expect(result.current.reaction).toBeUndefined();
      rerender('idle');
      expect(result.current.reaction).toBeUndefined();
    },
  );

  it('restarts the heart timer on a second pat and times out a stalled clip', () => {
    vi.useFakeTimers();
    const { result } = renderMood();
    act(() => result.current.interact?.('pat'));
    act(() => vi.advanceTimersByTime(1000));
    act(() => result.current.interact?.('pat'));
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current.reaction?.sequence).toBe(2);
    act(() => vi.advanceTimersByTime(800));
    expect(result.current.reaction).toBeUndefined();
    act(() => result.current.interact?.('stretch'));
    act(() => vi.advanceTimersByTime(15_000));
    expect(result.current.reaction).toBeUndefined();
  });
});
