import {
  agents,
  autonomyExecutions as runs,
  topics,
  workspaceMembers,
} from '@lobechat/database/schemas';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';

import type { Criterion, Evidence } from './review';
import type { Routing } from './supervision/level';

export interface Owner {
  userId: string;
  workspaceId?: string;
}
export interface Start extends Owner {
  agentId: string;
  goal: string;
  operationId: string;
  source: 'chat' | 'channel' | 'task' | 'project';
  topicId: string;
}
export type Status =
  | 'running'
  | 'waiting'
  | 'reviewing'
  | 'reworking'
  | 'decision'
  | 'paused'
  | 'completed'
  | 'terminated'
  | 'failed';
export interface Details extends Partial<Routing> {
  adopted?: boolean;
  batch?: number;
  batches?: string[];
  channelId?: string;
  checkpoint?: string;
  children?: string[];
  continuations: number;
  cost: number;
  criteria: Criterion[];
  decisionMode?: 'review' | 'tool' | 'manual';
  evidence: (Evidence & {
    accepted?: boolean;
    operationId?: string;
    batch?: number;
    review?: number;
    version?: number;
  })[];
  extraTokens: number;
  goal: string;
  guidance?: string;
  history: { at: number; status: Status; reason: string; operationId: string }[];
  hits: string[];
  interventions: number;
  learningAttempts?: number;
  lesson?: 'pending' | 'active' | 'revoked';
  pausedFrom?: { status: Status; pending: Details['pending']; reason: string; dueAt?: number };
  pending?: 'dispatch' | 'review' | 'learning' | 'watch' | 'judging';
  reason: string;
  retries: number;
  reviews: number;
  reworks: number;
  source: Start['source'];
  startedAt: number;
  status: Status;
  tokens: number;
  version: number;
  waitKey?: string;
}
export type Row = typeof runs.$inferSelect;
export const details = (row: Row) => row.state as unknown as Details;
export const enabled = () => process.env.AUTONOMY_ENABLED === '1';
const limit = (name: string, fallback: number) => {
  const value = Number(process.env[`AUTONOMY_${name}`]);
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
};
export const limits = () => ({
  maxContinuations: limit('CONTINUATIONS', 2),
  maxRetries: limit('RETRIES', 3),
  maxReworks: limit('REWORKS', 2),
  tokens: limit('TOKENS', 100000),
  minutes: limit('MINUTES', 1440),
  cost: limit('COST_CENTS', 500) / 100,
});
export function exhausted(s: Details) {
  const cap = limits();
  return (
    s.extraTokens >= cap.tokens ||
    s.cost >= cap.cost ||
    Date.now() - s.startedAt >= cap.minutes * 60000
  );
}
export const visible = sql`exists (select 1 from ${topics} where ${topics.id}=${runs.topicId} and ${topics.userId}=${runs.userId} and ${topics.workspaceId} is not distinct from ${runs.workspaceId} and ${topics.isDeleted} is not true)
 and exists (select 1 from ${agents} where ${agents.id}=${runs.agentId} and ${agents.userId}=${runs.userId} and ${agents.workspaceId} is not distinct from ${runs.workspaceId} and ${agents.isDeleted} is not true)
 and ((${runs.state}->>'channelId') is null or exists (select 1 from channel_members cm where cm.channel_id=${runs.state}->>'channelId' and cm.user_id=${runs.userId} and cm.status='active'))
 and (${runs.workspaceId} is null or exists (select 1 from ${workspaceMembers} where ${workspaceMembers.workspaceId}=${runs.workspaceId} and ${workspaceMembers.userId}=${runs.userId} and ${workspaceMembers.deletedAt} is null))`;
export const owner = (o: Owner) =>
  and(
    visible,
    eq(runs.userId, o.userId),
    o.workspaceId ? eq(runs.workspaceId, o.workspaceId) : isNull(runs.workspaceId),
  );
export const identity = (row: Row) => ({
  agentId: row.agentId,
  executionId: row.id,
  topicId: row.topicId,
  userId: row.userId,
  workspaceId: row.workspaceId ?? undefined,
});
export const active = (s: Details) => !['terminated', 'completed', 'failed'].includes(s.status);
export async function list(db: LobeChatDatabase, o: Owner, topicId?: string, home = false) {
  if (!enabled()) return [];
  const rows = await db
    .select()
    .from(runs)
    .where(
      and(
        owner(o),
        topicId ? eq(runs.topicId, topicId) : undefined,
        home
          ? sql`(${runs.state}->>'level' is distinct from '1' or (${runs.state}->>'status' = 'decision' and (${runs.state}->>'decisionMode' = 'tool' or ${runs.state}->>'reason' in ('approval required','The failure requires authorization or human input.'))))`
          : undefined,
      ),
    )
    .orderBy(
      topicId
        ? desc(runs.createdAt)
        : sql`case when ${runs.state}->>'status' in ('terminated','completed','failed') then 1 else 0 end`,
      desc(runs.updatedAt),
      desc(runs.createdAt),
    )
    .limit(topicId ? 1 : 100);
  return rows.map((row) => ({ ...row, state: details(row) }));
}
// A revision is consumed exactly once, including by scanner workers. Due work is
// committed with its state, so queue delivery is never the sole wake-up path.
export async function change(
  db: Pick<LobeChatDatabase, 'update'>,
  row: Row,
  patch: Partial<Details> & Pick<Details, 'status' | 'reason'>,
  delay?: number,
  operationId = row.operationId,
) {
  const prev = details(row);
  const now = new Date();
  const state = {
    ...prev,
    decisionMode: patch.status === 'decision' && prev.status === 'reviewing' ? 'review' : undefined,
    pending: undefined,
    waitKey: undefined,
    ...patch,
    history: [
      ...prev.history,
      { at: +now, operationId, reason: patch.reason, status: patch.status },
    ],
  };
  const [next] = await db
    .update(runs)
    .set({
      state,
      operationId,
      dueAt: delay === undefined ? null : new Date(+now + delay),
      updatedAt: now,
      revision: row.revision + 1,
    })
    .where(and(eq(runs.id, row.id), eq(runs.revision, row.revision)))
    .returning();
  return next;
}
export async function register(
  db: LobeChatDatabase,
  input: Start,
  criteria: Criterion[] | null,
  hits: string[],
  batches?: string[],
  channelId?: string,
  observedAt?: number,
  routing?: Routing,
) {
  const { goal, operationId, topicId, agentId, userId, workspaceId, source } = input;
  return db.transaction(async (tx) => {
    const [topic] = await tx
      .select({ id: topics.id })
      .from(topics)
      .where(
        and(
          eq(topics.id, topicId),
          eq(topics.userId, userId),
          workspaceId ? eq(topics.workspaceId, workspaceId) : isNull(topics.workspaceId),
        ),
      )
      .for('update');
    if (!topic) return;
    const [duplicate] = await tx.select({ id: runs.id }).from(runs).where(eq(runs.id, operationId));
    if (duplicate) return;
    if (
      !criteria &&
      !/(?:停止|终止|取消|暂停|改成|改为|不用再|不要继续|\b(?:stop|cancel|instead|pause)\b)/iu.test(
        goal,
      )
    )
      return;
    const prior = await tx
      .select()
      .from(runs)
      .where(and(owner(input), eq(runs.topicId, topicId)))
      .orderBy(desc(runs.createdAt))
      .limit(1)
      .for('update');
    const last = prior[0];
    if (last?.operationId === operationId) return;
    if (observedAt && last && (active(details(last)) || last.createdAt.getTime() >= observedAt))
      return;
    if (last && active(details(last)))
      await change(tx, last, { status: 'terminated', reason: 'superseded' });
    if (!criteria) return;
    const startedAt = observedAt ?? Date.now();
    const state: Details = {
      ...routing,
      goal,
      batches,
      batch: batches ? 0 : undefined,
      channelId,
      source,
      criteria,
      hits,
      startedAt,
      version: last ? details(last).version + 1 : 1,
      status: 'running',
      reason: 'started',
      cost: 0,
      tokens: 0,
      extraTokens: 0,
      retries: 0,
      continuations: 0,
      reworks: 0,
      reviews: 0,
      interventions: 0,
      evidence: [],
      pending: 'watch',
      history: [{ at: startedAt, status: 'running', reason: 'started', operationId }],
    };
    await tx
      .insert(runs)
      .values({
        agentId,
        id: operationId,
        operationId,
        userId,
        workspaceId,
        topicId,
        state: { ...state },
        dueAt: new Date(startedAt + 120000),
      })
      .onConflictDoNothing();
  });
}
export async function trackApproval(
  db: LobeChatDatabase,
  o: Owner,
  topicId: string,
  agentId: string,
  sourceId: string,
  operationId: string,
) {
  if (!enabled()) return;
  const [row] = await db
    .select()
    .from(runs)
    .where(
      and(
        owner(o),
        eq(runs.operationId, sourceId),
        eq(runs.topicId, topicId),
        eq(runs.agentId, agentId),
      ),
    );
  if (!row || details(row).pending !== 'watch') return;
  await change(
    db,
    row,
    { status: 'running', reason: 'tool decision received', pending: 'watch' },
    120000,
    operationId,
  );
}
export function hasReviewEvidence(row: Row) {
  const s = details(row);
  return (
    !s.batches?.[(s.batch ?? 0) + 1] &&
    s.criteria.some((c) => c.required) &&
    s.criteria.every(
      (c) =>
        !c.required ||
        s.evidence.some(
          (e) =>
            e.operationId === row.operationId &&
            e.review === s.reviews &&
            e.version === s.version &&
            e.criterionId === c.id,
        ),
    )
  );
}
export function canSwitch(s: Details) {
  return (
    !s.batches &&
    !s.reworks &&
    ((s.status === 'running' && s.pending === 'watch') ||
      (s.status === 'waiting' && s.pending === 'dispatch') ||
      (s.status === 'reviewing' && s.pending === 'review'))
  );
}
export async function control(
  db: LobeChatDatabase,
  o: Owner,
  id: string,
  revision: number,
  action:
    'light' | 'full' | 'accept' | 'pause' | 'resume' | 'terminate' | 'retry' | 'approve' | 'reject',
) {
  if (!enabled()) return false;
  const [row] = await db
    .select()
    .from(runs)
    .where(and(owner(o), eq(runs.id, id), eq(runs.revision, revision)));
  if (!row) return false;
  const s = details(row);
  if (action === 'light' || action === 'full') {
    const level = action === 'light' ? 1 : 2;
    if (!canSwitch(s) || ((s.level ?? 2) === level && s.levelReason === 'manual')) return false;
    const skipReview = level === 1 && s.pending === 'review';
    return !!(await change(
      db,
      row,
      {
        level,
        levelReason: 'manual',
        status: skipReview ? 'completed' : s.status,
        pending: skipReview ? undefined : s.pending,
        waitKey: s.waitKey,
        reason: skipReview ? 'light completion' : s.reason,
        interventions: s.interventions + 1,
      },
      skipReview ? undefined : Math.max(0, (row.dueAt?.getTime() ?? 0) - Date.now()),
    ));
  }
  if (
    action === 'accept' &&
    s.status === 'decision' &&
    s.decisionMode === 'review' &&
    hasReviewEvidence(row)
  )
    return !!(await change(
      db,
      row,
      {
        status: 'completed',
        reason: 'human acceptance',
        pending: 'learning',
        interventions: s.interventions + 1,
      },
      0,
    ));
  if (action === 'approve' && s.decisionMode) return false;
  if ((action === 'terminate' && active(s)) || (action === 'reject' && s.status === 'decision'))
    return !!(await change(db, row, { status: 'terminated', reason: action }));
  if (action === 'pause' && ['waiting', 'reworking', 'running', 'reviewing'].includes(s.status))
    return !!(await change(db, row, {
      status: 'paused',
      reason: action,
      pausedFrom: {
        status: s.status,
        pending: s.pending,
        reason: s.reason,
        dueAt: row.dueAt?.getTime(),
      },
    }));
  if (
    (action === 'resume' && s.status === 'paused') ||
    (action === 'retry' && s.status === 'failed') ||
    (action === 'approve' && s.status === 'decision')
  ) {
    if (exhausted(s)) return false;
    const [latest] = await db
      .select({ id: runs.id })
      .from(runs)
      .where(and(owner(o), eq(runs.topicId, row.topicId)))
      .orderBy(desc(runs.createdAt))
      .limit(1);
    if (latest?.id !== id) return false;
    if (action === 'resume') {
      const previous = s.pausedFrom;
      if (!previous?.pending) return false;
      return !!(await change(
        db,
        row,
        {
          status: previous.status,
          pending: previous.pending,
          reason: previous.reason,
          pausedFrom: undefined,
        },
        Math.max(0, (previous.dueAt ?? 0) - Date.now()),
      ));
    }
    if (
      s.source === 'channel' ||
      /outcome (?:is uncertain|unknown)|manual verification required/iu.test(s.reason)
    )
      return false;
    return !!(await change(
      db,
      row,
      {
        status: 'waiting',
        reason: action,
        pending: 'dispatch',
        interventions: s.interventions + 1,
      },
      0,
    ));
  }
  return false;
}
