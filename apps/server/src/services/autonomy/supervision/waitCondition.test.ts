import { describe, expect, it } from 'vitest';

import { reduceWaitCondition } from './waitCondition';

describe('reduceWaitCondition', () => {
  const condition = {
    event: { type: 'build.completed', key: 'run-1' },
    until: '2026-12-20T12:00:00.000Z',
    expiresAt: '2026-12-21T12:00:00.000Z',
  };

  it('wakes only on the matching event', () => {
    expect(
      reduceWaitCondition(condition, {
        kind: 'event',
        eventId: 'event-2',
        type: 'build.failed',
        key: 'run-1',
      }),
    ).toEqual({ state: 'waiting' });
    expect(
      reduceWaitCondition(condition, {
        kind: 'event',
        eventId: 'event-1',
        type: 'build.completed',
        key: 'run-1',
        at: '2026-12-20T11:00:00.000Z',
      }),
    ).toEqual({
      state: 'woken',
      wake: { at: '2026-12-20T11:00:00.000Z', cause: 'event', eventId: 'event-1' },
    });
  });

  it('wakes on the deadline and preserves an existing wake receipt', () => {
    expect(
      reduceWaitCondition(condition, { kind: 'timer', at: '2026-12-20T12:00:00.000Z' }),
    ).toEqual({
      state: 'woken',
      wake: { at: '2026-12-20T12:00:00.000Z', cause: 'timer' },
    });
    const wake = { at: '2026-12-20T11:30:00.000Z', cause: 'event' as const, eventId: 'event-1' };
    expect(
      reduceWaitCondition({ ...condition, wake }, { kind: 'timer', at: condition.until }),
    ).toEqual({ state: 'woken', wake });
  });

  it('honors cancellation and expiry before event delivery', () => {
    const event = {
      kind: 'event' as const,
      eventId: 'event-1',
      type: 'build.completed',
      key: 'run-1',
    };
    expect(reduceWaitCondition({ ...condition, cancelledAt: condition.until }, event)).toEqual({
      state: 'cancelled',
    });
    expect(reduceWaitCondition(condition, event, '2026-12-22T00:00:00.000Z')).toEqual({
      state: 'expired',
    });
  });
});
