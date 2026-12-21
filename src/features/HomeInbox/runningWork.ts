import type { DesktopPetStatus } from '@lobechat/types';

/** The inbox can already contain an optimistic row for a live personal topic. */
export function runningWork(running: readonly { id: string }[], live?: DesktopPetStatus) {
  const topics = live?.topics.filter(({ item }) => item.activity === 'running') ?? [];
  const channels = live?.channels ?? [];
  const existing = new Set(running.map((row) => row.id));
  const extra = topics.filter((row) => !existing.has(row.topicId));
  const children = new Map(topics.map((row) => [row.topicId, row.children]));
  const childCount =
    live?.work?.children ??
    [...topics, ...channels].reduce((n, row) => n + (row.children?.length ?? 0), 0);
  const topicCount = live?.truncated
    ? Math.max(live.summary.running, running.length + extra.length)
    : running.length + extra.length;
  const count = topicCount + (live?.work?.replies ?? channels.length) + childCount;
  return { channels, childCount, children, count, extra, topicCount };
}
