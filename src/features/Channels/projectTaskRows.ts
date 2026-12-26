import type { ChannelDetail } from '@lobechat/types';

const delayedAfter = 30 * 60_000;
export function projectTaskRows(
  detail: Pick<ChannelDetail, 'threads' | 'members' | 'jobs'>,
  now: number,
) {
  const tasks = detail.threads.flatMap((thread) =>
    thread.status === 'active' && thread.projectTask ? [{ thread, task: thread.projectTask }] : [],
  );
  const monitoring = tasks.some(
    ({ task }) => !['done', 'failed', 'limit', 'blocked'].includes(task.stage),
  );
  const rows = tasks
    .map(({ thread, task }) => {
      const job = detail.jobs.find(
        (j) =>
          j.threadId === thread.id && j.memberId === task.owner && j.messageId === task.requestId,
      );
      const stopped = ['failed', 'limit', 'blocked'].includes(task.stage);
      const slow =
        !stopped && task.stage !== 'done' && now - Date.parse(task.updatedAt) >= delayedAfter;
      const attention = stopped || slow || !!job?.blockedCode;
      const name = detail.members.find((m) => m.id === task.owner)?.name;
      return { thread, task, attention, name, slow, job };
    })
    .sort(
      (a, b) =>
        Number(b.attention) - Number(a.attention) ||
        Date.parse(b.task.updatedAt) - Date.parse(a.task.updatedAt),
    );
  return { monitoring, rows };
}
