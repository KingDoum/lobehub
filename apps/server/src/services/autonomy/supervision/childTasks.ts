export type ChildTaskStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface ChildTaskEvent {
  eventId: string;
  occurredAt: string;
  status: ChildTaskStatus;
  taskId: string;
}

export interface ChildTaskReduction {
  appliedEventIds: string[];
  children: Record<string, ChildTaskStatus>;
  state: 'waiting' | 'ready' | 'failed' | 'cancelled';
}

/**
 * Reduce a persisted event list in a deterministic way. Replayed event IDs are
 * ignored, and an older event cannot overwrite a newer child-task status.
 */
export const reduceChildTaskEvents = (
  requiredTaskIds: string[],
  events: ChildTaskEvent[],
): ChildTaskReduction => {
  const required = [...new Set(requiredTaskIds)];
  const latestByTask = new Map<string, ChildTaskEvent>();
  const appliedEventIds: string[] = [];
  const seenEventIds = new Set<string>();

  for (const event of events) {
    if (!required.includes(event.taskId) || seenEventIds.has(event.eventId)) continue;
    seenEventIds.add(event.eventId);
    appliedEventIds.push(event.eventId);

    const previous = latestByTask.get(event.taskId);
    if (
      !previous ||
      Date.parse(event.occurredAt) > Date.parse(previous.occurredAt) ||
      (event.occurredAt === previous.occurredAt && event.eventId > previous.eventId)
    ) {
      latestByTask.set(event.taskId, event);
    }
  }

  const children = Object.fromEntries(
    required.map((taskId) => [taskId, latestByTask.get(taskId)?.status ?? 'pending']),
  ) as Record<string, ChildTaskStatus>;
  const statuses = Object.values(children);
  const state: ChildTaskReduction['state'] = statuses.some((status) => status === 'failed')
    ? 'failed'
    : statuses.some((status) => status === 'cancelled')
      ? 'cancelled'
      : statuses.length > 0 && statuses.every((status) => status === 'completed')
        ? 'ready'
        : 'waiting';

  return { appliedEventIds, children, state };
};
