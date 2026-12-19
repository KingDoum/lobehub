import { agentOperations as ops, autonomyExecutions as runs } from '@lobechat/database/schemas';
import { and, eq, isNull } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';

import { change, details, exhausted, type Row } from './records';
import { reduceChildTaskEvents } from './supervision/childTasks';

// Public Actions runs only. Never send credentials or follow an arbitrary URL
// embedded in a model response. Operators explicitly allow each repository.
export function actionRun(text: string) {
  const m = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)\b/u.exec(text);
  if (
    !m ||
    !process.env.AUTONOMY_GITHUB_REPOS?.split(',')
      .map((x) => x.trim())
      .includes(m[1])
  )
    return;
  return { repo: m[1], run: m[2] };
}
async function pollRun(target: { repo: string; run: string }) {
  const result = await fetch(
    `https://api.github.com/repos/${target.repo}/actions/runs/${target.run}`,
    { redirect: 'error', signal: AbortSignal.timeout(5000) },
  );
  if (!result.ok) return result.status === 404 ? 'failed' : 'waiting';
  const data = (await result.json()) as { id?: number; status?: string; conclusion?: string };
  if (String(data.id) !== target.run) return 'failed';
  return data.status !== 'completed'
    ? 'waiting'
    : data.conclusion === 'success'
      ? 'ready'
      : 'failed';
}
export async function dependencies(db: LobeChatDatabase, row: Row) {
  const s = details(row);
  const children = await db
    .select({ id: ops.id, status: ops.status, updatedAt: ops.updatedAt })
    .from(ops)
    .where(
      and(
        eq(ops.parentOperationId, row.operationId),
        eq(ops.userId, row.userId),
        row.workspaceId ? eq(ops.workspaceId, row.workspaceId) : isNull(ops.workspaceId),
      ),
    );
  const ids = children.map((c) => c.id);
  if (ids.length) {
    const result = reduceChildTaskEvents(
      ids,
      children.map((c) => ({
        taskId: c.id,
        eventId: c.id,
        occurredAt: c.updatedAt.toISOString(),
        status:
          c.status === 'done'
            ? 'completed'
            : c.status === 'interrupted'
              ? 'cancelled'
              : ['abandoned', 'error'].includes(c.status)
                ? 'failed'
                : 'running',
      })),
    );
    if (result.state !== 'ready')
      return {
        ids,
        outcome: children.some((c) => c.status === 'interrupted') ? 'failed' : result.state,
      };
  }
  const { checkResource } = await import('./supervision/resources');
  const outcome = await checkResource(db, {
    agentId: row.agentId,
    operationId: row.operationId,
    userId: row.userId,
    topicId: row.topicId,
    workspaceId: row.workspaceId ?? undefined,
    checkpoint: s.checkpoint,
  });
  if (outcome && outcome !== 'ready') return { ids, outcome };
  const target = actionRun(s.checkpoint ?? '');
  if (!target && /github\.com\/[^\s]+\/actions\/runs\//iu.test(s.checkpoint ?? ''))
    return { ids, outcome: 'failed' };
  if (target) return { ids, outcome: await pollRun(target).catch(() => 'waiting') };
  return { ids, outcome: 'ready' };
}
export async function notifyParent(db: LobeChatDatabase, operationId: string) {
  const [child] = await db
    .select({ parent: ops.parentOperationId, userId: ops.userId })
    .from(ops)
    .where(eq(ops.id, operationId));
  if (!child?.parent) return;
  const [row] = await db
    .select()
    .from(runs)
    .where(and(eq(runs.operationId, child.parent), eq(runs.userId, child.userId)));
  if (!row || details(row).status !== 'waiting' || !details(row).waitKey || exhausted(details(row)))
    return;
  await db
    .update(runs)
    .set({ dueAt: new Date() })
    .where(and(eq(runs.id, row.id), eq(runs.revision, row.revision)));
}
export async function checkWait(db: LobeChatDatabase, row: Row) {
  const { ids, outcome } = await dependencies(db, row);
  if (outcome === 'ready') return true;
  if (outcome === 'waiting') {
    const s = details(row);
    await db
      .update(runs)
      .set({ dueAt: new Date(Date.now() + 60000), state: { ...s, children: ids } })
      .where(and(eq(runs.id, row.id), eq(runs.revision, row.revision)));
  } else
    await change(db, row, {
      status: 'decision',
      reason: 'dependency failed or cancelled',
      children: ids,
    });
  return false;
}
