export interface WaitCondition {
  cancelledAt?: string;
  /** An event condition may be combined with a time deadline. */
  event?: { type: string; key: string };
  expiresAt?: string;
  until?: string;
  /** Stored wake receipt makes repeated reductions stable. */
  wake?: { eventId?: string; at: string; cause: 'event' | 'timer' };
}

export type WaitSignal =
  | { kind: 'event'; eventId: string; type: string; key: string; at?: string }
  | { kind: 'timer'; at: string };

export type WaitReduction =
  | { state: 'waiting' }
  | { state: 'woken'; wake: NonNullable<WaitCondition['wake']> }
  | { state: 'expired' }
  | { state: 'cancelled' };

/** Pure wait-state reducer. The caller persists the returned wake with its CAS. */
export const reduceWaitCondition = (
  condition: WaitCondition,
  signal: WaitSignal,
  now = new Date().toISOString(),
): WaitReduction => {
  if (condition.cancelledAt) return { state: 'cancelled' };
  if (condition.wake) return { state: 'woken', wake: condition.wake };

  const nowMs = Date.parse(now);
  const expiresAtMs = condition.expiresAt ? Date.parse(condition.expiresAt) : undefined;
  if (expiresAtMs !== undefined && nowMs >= expiresAtMs) return { state: 'expired' };

  if (signal.kind === 'event') {
    if (!condition.event) return { state: 'waiting' };
    if (signal.type !== condition.event.type || signal.key !== condition.event.key)
      return { state: 'waiting' };
    const at = signal.at ?? now;
    return {
      state: 'woken',
      wake: { at, cause: 'event', eventId: signal.eventId },
    };
  }

  if (!condition.until || Date.parse(signal.at) < Date.parse(condition.until))
    return { state: 'waiting' };

  return { state: 'woken', wake: { at: signal.at, cause: 'timer' } };
};
