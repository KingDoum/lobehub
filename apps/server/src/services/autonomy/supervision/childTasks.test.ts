import { describe, expect, it } from 'vitest';

import { reduceChildTaskEvents } from './childTasks';

describe('reduceChildTaskEvents', () => {
  it('wakes only when every required child has completed', () => {
    const first = {
      eventId: 'e1',
      taskId: 'a',
      status: 'completed' as const,
      occurredAt: '2026-01-01',
    };
    expect(reduceChildTaskEvents(['a', 'b'], [first])).toMatchObject({
      state: 'waiting',
      children: { a: 'completed', b: 'pending' },
    });
    expect(
      reduceChildTaskEvents(
        ['a', 'b'],
        [first, { eventId: 'e2', taskId: 'b', status: 'completed', occurredAt: '2026-01-02' }],
      ),
    ).toMatchObject({ state: 'ready', children: { a: 'completed', b: 'completed' } });
  });

  it('deduplicates event IDs and prevents stale events from replacing newer state', () => {
    const events = [
      { eventId: 'newer', taskId: 'a', status: 'failed' as const, occurredAt: '2026-01-03' },
      { eventId: 'older', taskId: 'a', status: 'completed' as const, occurredAt: '2026-01-02' },
      { eventId: 'newer', taskId: 'a', status: 'completed' as const, occurredAt: '2026-01-04' },
    ];
    expect(reduceChildTaskEvents(['a'], events)).toMatchObject({
      state: 'failed',
      appliedEventIds: ['newer', 'older'],
      children: { a: 'failed' },
    });
  });

  it('propagates failure or cancellation instead of waiting forever', () => {
    expect(
      reduceChildTaskEvents(
        ['a'],
        [{ eventId: 'e1', taskId: 'a', status: 'failed', occurredAt: '2026-01-01' }],
      ).state,
    ).toBe('failed');
    expect(
      reduceChildTaskEvents(
        ['a', 'b'],
        [
          { eventId: 'e1', taskId: 'a', status: 'completed', occurredAt: '2026-01-01' },
          { eventId: 'e2', taskId: 'b', status: 'cancelled', occurredAt: '2026-01-01' },
        ],
      ).state,
    ).toBe('cancelled');
  });
});
