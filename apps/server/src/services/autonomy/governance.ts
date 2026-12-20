import {
  autonomyExecutions as runs,
  autonomyExperiences as lessons,
  channelJobs,
  channelMembers,
} from '@lobechat/database/schemas';
import { and, eq, isNull } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';

import { learn } from './learning';
import { govern as governExperience, recordFeedback } from './learning/governance';
import { change, details, enabled, identity, type Owner, owner, type Row } from './records';

export async function learnCompleted(db: LobeChatDatabase, row: Row) {
  const s = details(row);
  if (process.env.AUTONOMY_LEARNING !== '1') return;
  const [job] =
    s.source === 'channel'
      ? await db
          .select({ channelId: channelJobs.channelId })
          .from(channelJobs)
          .where(eq(channelJobs.operationId, row.operationId))
      : [];
  if (s.source === 'channel' && !job) return;
  await learn(db, {
    ...identity(row),
    goal: s.goal,
    checkpoint: s.checkpoint,
    failures: s.history
      .filter((event) => event.status === 'reworking')
      .map((event) => event.reason),
    version: s.version,
    reworks: s.reworks,
    reason: s.reason,
    evidence: s.evidence.filter(
      (item) =>
        item.version === s.version &&
        (item.accepted || (item.review === s.reviews && item.operationId === row.operationId)),
    ),
    hits: s.hits,
    scope: job
      ? { type: 'channel', channelId: job.channelId, reviewed: false }
      : { type: 'private' },
  });
  const [lesson] = await db
    .select({ state: lessons.state })
    .from(lessons)
    .where(
      and(eq(lessons.id, row.id), eq(lessons.userId, row.userId), eq(lessons.agentId, row.agentId)),
    );
  if (!lesson) return;
  return {
    lesson: job ? ('pending' as const) : ('active' as const),
    guidance: job
      ? JSON.stringify({
          channelId: job.channelId,
          reason: lesson.state.reason,
          resolution: lesson.state.resolution,
          evidence: lesson.state.evidence,
        })
      : undefined,
  };
}
export async function govern(
  db: LobeChatDatabase,
  o: Owner,
  id: string,
  revision: number,
  action: 'share' | 'revoke' | 'adopt',
) {
  if (!enabled() || process.env.AUTONOMY_LEARNING !== '1') return false;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(runs)
      .where(and(eq(runs.id, id), eq(runs.revision, revision), owner(o)))
      .for('update');
    if (!row) return false;
    const s = details(row);
    if (action === 'adopt') {
      if (s.status !== 'completed' || s.adopted || !s.hits.length || s.pending) return false;
      const ids = [
        ...new Set(
          s.hits
            .map((hit) => /^Experience (\S+) v\d+:/u.exec(hit)?.[1])
            .filter((value): value is string => !!value),
        ),
      ].sort();
      if (!ids.length) return false;
      let recorded = false;
      for (const executionId of ids) {
        const [target] = await tx
          .select({ state: lessons.state })
          .from(lessons)
          .where(
            and(
              eq(lessons.id, executionId),
              eq(lessons.userId, row.userId),
              eq(lessons.agentId, row.agentId),
              o.workspaceId ? eq(lessons.workspaceId, o.workspaceId) : isNull(lessons.workspaceId),
            ),
          )
          .for('update');
        if (target?.state.status === 'active')
          recorded =
            (await recordFeedback(tx, {
              ...identity(row),
              executionId,
              goal: s.goal,
              adopted: true,
              successful: s.status === 'completed',
            })) || recorded;
      }
      return (
        recorded && !!(await change(tx, row, { status: s.status, reason: s.reason, adopted: true }))
      );
    }
    if (s.status !== 'completed' || s.pending || !s.lesson || s.lesson === 'revoked') return false;
    const [lesson] = await tx
      .select()
      .from(lessons)
      .where(
        and(
          eq(lessons.id, id),
          eq(lessons.userId, o.userId),
          eq(lessons.agentId, row.agentId),
          o.workspaceId ? eq(lessons.workspaceId, o.workspaceId) : isNull(lessons.workspaceId),
        ),
      )
      .for('update');
    if (!lesson) return false;
    const scope = lesson.state.learningScope as {
      type: string;
      channelId?: string;
      reviewed?: boolean;
    };
    if (
      action === 'share' &&
      (scope?.type !== 'channel' || !scope.channelId || scope.reviewed || s.lesson !== 'pending')
    )
      return false;
    if (scope?.type === 'channel') {
      if (!scope.channelId || scope.channelId !== s.channelId) return false;
      const [member] = await tx
        .select({ id: channelMembers.id })
        .from(channelMembers)
        .where(
          and(
            eq(channelMembers.channelId, scope.channelId),
            eq(channelMembers.userId, o.userId),
            eq(channelMembers.status, 'active'),
          ),
        )
        .for('share');
      if (!member) return false;
    }
    if (
      !(await governExperience(tx, {
        ...identity(row),
        goal: s.goal,
        action: action === 'share' ? 'approve' : 'revoke',
        reason: action,
        scope:
          scope?.type === 'channel'
            ? { type: 'channel', channelId: scope.channelId }
            : { type: 'private' },
      }))
    )
      return false;
    return !!(await change(tx, row, {
      status: s.status,
      reason: action,
      lesson: action === 'share' ? 'active' : 'revoked',
    }));
  });
}
