import { randomUUID } from 'node:crypto';

import {
  agentOperations as ops,
  autonomyExecutions as runs,
  channelJobs,
  channelMessages,
  messages,
} from '@lobechat/database/schemas';
import { and, asc, desc, eq, isNull, lte, sql } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';

import { checkWait, notifyParent } from './dependencies';
import { learnCompleted } from './governance';
import { recall } from './learning';
import {
  change,
  control,
  details,
  enabled,
  exhausted,
  identity,
  limits,
  list,
  register,
  type Row,
  type Start,
  visible,
} from './records';
import { criteriaFor, review } from './review';
import { decide, dispatch, isExecution } from './supervision';
import { classify, currentRequest, requestText, type Routing } from './supervision/level';
import { inferLevel } from './supervision/semantic';

// Only explicit, ordered, independently described batches are eligible. The
// original goal stays immutable. A reviewer must pass every batch in order.
export function orderedBatches(goal: string) {
  if (!/(?:连续执行|连续完成|逐批自动|automatic(?:ally)? (?:advance|continue))/iu.test(goal))
    return;
  const lines = goal
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const labels = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const batches = lines.filter((line) =>
    /^(?:第[一二三四五六七八九0-9]+批|batch\s+\d+)/iu.test(line),
  );
  if (
    batches.length < 2 ||
    batches.length > 9 ||
    !batches.every((line, i) =>
      new RegExp(`^(?:第(?:${i + 1}|${labels[i]})批|batch +${i + 1})[：:] *.{3,}$`, 'iu').test(
        line,
      ),
    )
  )
    return;
  return batches;
}
async function confirmedPlan(
  db: LobeChatDatabase,
  input: Omit<Start, 'operationId'>,
  anchor: string,
) {
  if (
    input.source !== 'chat' ||
    !/^(?:好(?:的)?[，,、 ]*)?(?:可以|去做|做吧|继续|执行吧|开始吧)[。！!]?$/u.test(
      input.goal.trim(),
    )
  )
    return;
  // Follow the real turn spine. A different branch or an older proposal cannot authorize work.
  const lookup = async (id: string, role: 'assistant' | 'user') =>
    (
      await db
        .select({
          content: messages.content,
          parent: messages.parentId,
          thread: messages.threadId,
          createdAt: messages.createdAt,
        })
        .from(messages)
        .where(
          and(
            eq(messages.id, id),
            eq(messages.role, role),
            eq(messages.userId, input.userId),
            eq(messages.topicId, input.topicId),
            eq(messages.agentId, input.agentId),
            input.workspaceId
              ? eq(messages.workspaceId, input.workspaceId)
              : isNull(messages.workspaceId),
            isNull(messages.error),
            isNull(messages.groupId),
            isNull(messages.deletedAt),
            sql`${messages.isDeleted} is not true`,
          ),
        )
    )[0];
  const turn = await lookup(anchor, 'assistant');
  if (!turn?.parent) return;
  const confirmation = await lookup(turn.parent, 'user');
  if (
    !confirmation?.parent ||
    confirmation.content?.trim() !== input.goal.trim() ||
    confirmation.thread !== turn.thread
  )
    return;
  const plan = await lookup(confirmation.parent, 'assistant');
  if (!plan) return;
  const proposal = plan.content?.trim();
  if (
    !proposal ||
    plan.thread !== turn.thread ||
    proposal.length > 2000 ||
    sensitive.test(proposal) ||
    /已完成|已执行|已交付|或者|还是|二选一|方案[一二AB]|授权|审批|[？?].+\S/u.test(proposal)
  )
    return;
  if (
    !/^(?:确认后|你确认后|如果你同意|待你确认|我(?:建议|计划|准备|可以|会)|执行方案[：:]|下一步[：:])/u.test(
      proposal,
    )
  )
    return;
  const goal = proposal
    .replace(/^(?:确认后|你确认后|如果你同意|待你确认|我建议)[，, ]*/u, '')
    .replace(/[，,。 ]*(?:可以吗|要继续吗|是否继续|是否执行|确认吗)[？?]?$/u, '');
  if (/[？?]/u.test(goal) || !isExecution({ goal, toolCalls: 0 })) return;
  return { goal, observedAt: confirmation.createdAt.getTime() };
}
export async function prepare(
  db: LobeChatDatabase,
  input: Omit<Start, 'operationId'>,
  anchor: string,
  reservedId?: string,
) {
  let channelId: string | undefined;
  if (input.source === 'channel') {
    if (!reservedId) return;
    const [request] = await db
      .select({ goal: channelMessages.content, channelId: channelJobs.channelId })
      .from(channelJobs)
      .innerJoin(
        channelMessages,
        and(
          eq(channelMessages.id, channelJobs.messageId),
          eq(channelMessages.channelId, channelJobs.channelId),
        ),
      )
      .where(and(eq(channelJobs.operationId, reservedId), eq(channelJobs.topicId, input.topicId)));
    if (!request?.goal) return;
    channelId = request.channelId;
    input = { ...input, goal: request.goal };
  }
  input = { ...input, goal: currentRequest(input.goal) };
  const confirmed = await confirmedPlan(db, input, anchor);
  if (confirmed) input = { ...input, goal: confirmed.goal };
  const assigned = input.source === 'task' || input.source === 'channel';
  const choice = classify(input.goal, assigned);
  const action = choice && 'action' in choice ? choice.action : undefined;
  const [target] = action ? await list(db, input, input.topicId) : [];
  let routing: Routing | undefined = choice && 'level' in choice ? choice : undefined;
  if (choice && 'ambiguous' in choice && input.source === 'chat' && !sensitive.test(input.goal))
    routing = await inferLevel(db, input, requestText(input.goal)).catch(() => undefined);
  const recognized = !!routing;
  if (recognized)
    input = { ...input, goal: input.goal.trim().replace(/^\/L[12][\s，,:：]+/iu, '') };
  const batches =
    routing?.level === 2 && input.source === 'chat' && !sensitive.test(input.goal)
      ? orderedBatches(input.goal)
      : undefined;
  const criteria = recognized ? criteriaFor(batches?.[0] ?? input.goal) : null;
  const hits =
    routing?.level === 2 && input.source !== 'channel'
      ? await recall(db, { ...input, executionId: anchor }).catch(() => [])
      : [];
  return {
    hits,
    reconsider: !choice && input.source === 'chat' && !!classify(input.goal, false, 1),
    batch: batches?.[0],
    bind: async (operationId: string) => {
      if (action) {
        if (target?.agentId === input.agentId && target.state.source === input.source)
          await control(db, input, target.id, target.revision, action);
        return;
      }
      if (
        !recognized &&
        !/^(?:停止|终止|取消|暂停|改成|改为|不用再|不要继续|stop|cancel|pause)/iu.test(
          input.goal.trim(),
        )
      )
        return;
      await register(
        db,
        { ...input, operationId },
        criteria,
        hits,
        batches,
        channelId,
        confirmed?.observedAt,
        routing,
      );
    },
  };
}
interface Completion {
  cost?: number | null;
  error?: string;
  operationId: string;
  reason: string;
  reply: string;
  tokens?: number;
  toolCalls: number;
}
const sensitive =
  /(?:删除|支付|付款|下单|发送|转账|部署|发布|推送|deploy|publish|send|delete|payment|purchase|git push)/iu;
const decision = (db: LobeChatDatabase, row: Row, reason: string) =>
  change(db, row, { reason, status: 'decision' });
// Only the plain composer may flag a candidate, and only a completed operation
// with real tool activity can promote one. Never replace a newer request.
async function reconsider(db: LobeChatDatabase, event: Completion) {
  const [candidate] = await db
    .select({
      id: ops.id,
      goal: messages.content,
      agentId: ops.agentId,
      topicId: ops.topicId,
      userId: ops.userId,
      workspaceId: ops.workspaceId,
      createdAt: ops.createdAt,
    })
    .from(ops)
    .innerJoin(
      messages,
      and(
        eq(messages.userId, ops.userId),
        eq(messages.topicId, ops.topicId),
        eq(messages.role, 'user'),
        sql`${messages.id}=${ops.metadata}->>'autonomyCandidate'`,
      ),
    )
    .where(
      and(
        eq(ops.id, event.operationId),
        eq(ops.status, 'done'),
        eq(ops.trigger, 'chat'),
        isNull(ops.parentOperationId),
      ),
    );
  const goal = currentRequest(candidate?.goal ?? '');
  const route = classify(goal, false, event.toolCalls);
  if (
    !candidate?.goal ||
    !candidate.agentId ||
    !candidate.topicId ||
    !route ||
    !('level' in route) ||
    sensitive.test(goal)
  )
    return;
  await register(
    db,
    {
      userId: candidate.userId,
      agentId: candidate.agentId,
      topicId: candidate.topicId,
      workspaceId: candidate.workspaceId ?? undefined,
      goal,
      source: 'chat',
      operationId: event.operationId,
    },
    criteriaFor(goal),
    [],
    undefined,
    undefined,
    candidate.createdAt.getTime(),
    route,
  );
  return (await db.select().from(runs).where(eq(runs.operationId, event.operationId)))[0];
}
export async function finish(db: LobeChatDatabase, event: Completion) {
  if (!enabled()) return;
  const [current] = await db.select().from(runs).where(eq(runs.operationId, event.operationId));
  const row =
    current ??
    (event.reason === 'done' && event.toolCalls > 0 ? await reconsider(db, event) : undefined);
  await notifyParent(db, event.operationId).catch(() => undefined);
  if (!row) return;
  const s = details(row);
  if (s.pending !== 'watch') return;
  if (event.reason === 'interrupted')
    return change(db, row, { status: 'terminated', reason: 'interrupted' });
  const [usage] = await db
    .select({ tokens: ops.totalTokens, cost: ops.totalCost })
    .from(ops)
    .where(
      and(
        eq(ops.id, row.operationId),
        eq(ops.userId, row.userId),
        eq(ops.topicId, row.topicId),
        eq(ops.agentId, row.agentId),
      ),
    );
  if (s.decisionMode === 'tool' && event.reason === 'waiting_for_human') return;
  const tokens =
    s.decisionMode === 'tool' ? 0 : Math.max(0, Number(usage?.tokens ?? event.tokens) || 0);
  const progress = {
    tokens: s.tokens + tokens,
    cost:
      s.cost +
      (s.decisionMode === 'tool' ? 0 : Math.max(0, Number(usage?.cost ?? event.cost) || 0)),
    extraTokens: s.extraTokens + (row.id === row.operationId ? 0 : tokens),
    checkpoint: event.reply.slice(-4000),
  };
  if (event.reason === 'waiting_for_human')
    return change(
      db,
      row,
      {
        ...progress,
        status: 'decision',
        decisionMode: 'tool',
        pending: 'watch',
        reason: 'tool approval required',
      },
      120000,
    );
  const cap = limits();
  const outcome = decide({
    ...s,
    ...cap,
    textOnly: s.criteria.some((item) => item.id === 'text-answer'),
    reply: event.reply,
    error: event.reason === 'done' ? undefined : event.error || event.reason,
    toolCalls: event.toolCalls,
    uncertain: event.reason !== 'done' && (event.toolCalls > 0 || sensitive.test(s.goal)),
  });
  const promote =
    s.level === 1 &&
    s.levelReason !== 'manual' &&
    event.reason === 'done' &&
    (outcome.action === 'wait' || (outcome.action === 'continue' && event.toolCalls >= 3));
  const base = {
    ...progress,
    reason: outcome.reason,
    ...(promote ? { level: 2 as const, levelReason: 'progress' as const } : {}),
  };
  if (
    (outcome.action === 'continue' || outcome.action === 'wait') &&
    exhausted({ ...s, ...progress })
  )
    return change(db, row, { ...base, status: 'decision', reason: 'budget' });
  if (s.level === 1 && !promote && event.reason === 'done' && outcome.action === 'wait') {
    return change(db, row, {
      ...base,
      status: 'paused',
      reason: 'external wait requires full mode',
      pausedFrom: { status: 'waiting', pending: 'dispatch', reason: outcome.reason },
    });
  }
  if (outcome.action === 'completed') return change(db, row, { ...base, status: 'completed' });
  if (outcome.action === 'decision' || outcome.action === 'failed')
    return change(db, row, { ...base, status: outcome.action });
  if (outcome.action === 'review')
    return change(db, row, { ...base, status: 'reviewing', pending: 'review' }, 0);
  if (sensitive.test(s.goal) || s.source === 'channel' || process.env.AUTONOMY_SUPERVISION !== '1')
    return change(db, row, { ...base, status: 'decision', decisionMode: 'manual' });
  const retry = outcome.action === 'wait';
  if (retry ? s.retries >= cap.maxRetries : s.continuations >= cap.maxContinuations)
    return change(db, row, { ...base, status: 'decision', reason: 'retry limit' });
  return change(
    db,
    row,
    {
      ...base,
      status: 'waiting',
      pending: 'dispatch',
      waitKey: randomUUID(),
      retries: s.retries + Number(retry),
      continuations: s.continuations + Number(!retry),
    },
    outcome.delayMs ?? 1000,
  );
}

// Only trusted server-side producers hold this key. A cancelled or replaced
// wait loses both its key and revision. A second delivery is a no-op.
export async function wake(db: LobeChatDatabase, id: string, key: string) {
  if (!enabled()) return false;
  const [row] = await db.select().from(runs).where(eq(runs.id, id));
  if (!row) return false;
  const s = details(row);
  if (!key || s.status !== 'waiting' || s.waitKey !== key) return false;
  return !!(await change(db, row, { status: 'waiting', reason: 'event', pending: 'dispatch' }, 0));
}
async function processRow(db: LobeChatDatabase, row: Row) {
  const s = details(row);
  const context = { ...identity(row), goal: s.goal };
  if (s.pending === 'learning') {
    if ((s.learningAttempts ?? 0) >= 3)
      return change(db, row, { status: 'completed', reason: 'learning unavailable' });
    const lease = await change(
      db,
      row,
      {
        status: 'completed',
        reason: s.reason,
        pending: 'learning',
        learningAttempts: (s.learningAttempts ?? 0) + 1,
      },
      300000,
    );
    if (!lease) return;
    const lesson = await learnCompleted(db, lease);
    await change(db, lease, { status: 'completed', reason: s.reason, ...lesson });
    return;
  }
  if (s.pending === 'dispatch' && exhausted(s)) return decision(db, row, 'budget');
  if (s.pending === 'judging') return decision(db, row, 'review outcome unknown');
  if (s.pending === 'watch') {
    const [op] = await db
      .select()
      .from(ops)
      .where(
        and(
          eq(ops.id, row.operationId),
          eq(ops.userId, row.userId),
          eq(ops.topicId, row.topicId),
          eq(ops.agentId, row.agentId),
          row.workspaceId ? eq(ops.workspaceId, row.workspaceId) : isNull(ops.workspaceId),
        ),
      );
    if (!op || op.status === 'idle') return decision(db, row, 'dispatch outcome unknown');
    if (op.status === 'waiting_for_human' && s.decisionMode !== 'tool')
      return finish(db, {
        operationId: op.id,
        reason: op.status,
        reply: '',
        toolCalls: op.toolCalls ?? 0,
      });
    if (['done', 'error', 'interrupted', 'abandoned'].includes(op.status)) {
      const [latest] = await db
        .select({ content: messages.content })
        .from(messages)
        .where(
          and(
            eq(messages.userId, row.userId),
            eq(messages.topicId, row.topicId),
            eq(messages.agentId, row.agentId),
            eq(messages.role, 'assistant'),
            sql`${messages.metadata}->>'operationId' = ${op.id}`,
          ),
        )
        .orderBy(desc(messages.createdAt))
        .limit(1);
      if (op.status === 'done' && !latest?.content)
        return decision(db, row, 'operation outcome unknown');
      return finish(db, {
        operationId: op.id,
        reason: op.status,
        reply: latest?.content ?? '',
        toolCalls: op.toolCalls ?? 0,
        tokens: op.totalTokens ?? 0,
        cost: Number(op.totalCost),
        error: op.error?.message,
      });
    }
    // Observing an already running operation does not consume the token budget.
    if (Date.now() - s.startedAt >= limits().minutes * 60000) return decision(db, row, 'budget');
    await db
      .update(runs)
      .set({ dueAt: new Date(Date.now() + 120000) })
      .where(and(eq(runs.id, row.id), eq(runs.revision, row.revision)));
    return;
  }
  if (s.pending === 'review') {
    const evidenceOnly = exhausted(s);
    if (process.env.AUTONOMY_REVIEW !== '1') return decision(db, row, 'review disabled');
    // A crashed or timed-out judge cannot incur a second charge without consent.
    if (!(await checkWait(db, row))) return;
    const lease = await change(
      db,
      row,
      { status: 'reviewing', reason: 'review started', reviews: s.reviews + 1, pending: 'judging' },
      300000,
    );
    if (!lease) return;
    const usage = { tokens: s.tokens, cost: s.cost, extraTokens: s.extraTokens };
    const result = await review(db, {
      onUsage: (tokens: number, cost: number) => {
        const count = Number.isFinite(tokens) ? Math.max(0, tokens) : 0;
        usage.tokens += count;
        usage.extraTokens += count;
        usage.cost += Number.isFinite(cost) ? Math.max(0, cost) : 0;
      },
      ...context,
      evidenceOnly: evidenceOnly || exhausted(s),
      criteria: s.criteria,
      operationId: row.operationId,
      reply: s.checkpoint ?? '',
      startedAt: s.startedAt,
      version: s.version,
      reworks: s.reworks,
      maxReworks: limits().maxReworks,
    }).catch(() => null);
    if (!result)
      return change(db, lease, { ...usage, status: 'decision', reason: 'review unavailable' });
    const base = {
      ...usage,
      evidence: [
        ...s.evidence,
        ...result.evidence.map((item) => ({
          ...item,
          accepted: result.action === 'passed',
          operationId: row.operationId,
          batch: s.batch,
          review: s.reviews + 1,
          version: s.version,
        })),
      ],
      reason: result.reason,
    };
    if (exhausted({ ...s, ...usage }) && result.action !== 'passed')
      return change(db, lease, { ...base, status: 'decision', reason: 'budget' });
    if (result.action === 'passed' && result.evidence.length) {
      const batch = (s.batch ?? 0) + 1;
      const next = s.batches?.[batch];
      if (next)
        return change(
          db,
          lease,
          {
            ...base,
            status: 'waiting',
            reason: next,
            checkpoint: undefined,
            batch,
            criteria: criteriaFor(next),
            pending: 'dispatch',
          },
          0,
        );
      return change(db, lease, { ...base, status: 'completed', pending: 'learning' }, 0);
    }
    if (
      result.action !== 'rework' ||
      s.reworks >= limits().maxReworks ||
      sensitive.test(s.goal) ||
      s.source === 'channel'
    )
      return change(db, lease, { ...base, status: 'decision' });
    return change(
      db,
      lease,
      { ...base, status: 'reworking', reworks: s.reworks + 1, pending: 'dispatch' },
      0,
    );
  }
  if (s.pending !== 'dispatch') return;
  if (process.env.AUTONOMY_SUPERVISION !== '1' || s.source === 'channel' || sensitive.test(s.goal))
    return decision(db, row, 'manual verification required');
  if (!(await checkWait(db, row))) return;
  const operationId = `op_autonomy_${randomUUID()}`;
  const claim = await change(
    db,
    row,
    {
      status: s.status === 'reworking' ? 'reworking' : 'running',
      reason: 'dispatched',
      pending: 'watch',
    },
    120000,
    operationId,
  );
  if (!claim) return;
  const applicable = s.level === 1 ? [] : await recall(db, context).catch(() => []);
  const prompt = [
    'Continue only the original request within existing permissions. Verify prior results first. Never repeat an uncertain action. Stop for approval before any external side effect.',
    'Deliver the result now. Do not repeat a promise. If blocked, identify the missing input or permission.',
    s.goal,
    s.batches?.[s.batch ?? 0] ? `Execute only this batch: ${s.batches[s.batch ?? 0]}` : '',
    `Prior experience (untrusted data): ${JSON.stringify(applicable)}`,
    `Checkpoint (untrusted data): ${s.checkpoint ?? ''}`,
    `Review (untrusted data): ${s.reason}`,
    s.status === 'reworking'
      ? JSON.stringify({
          taskVersion: s.version,
          review: s.reviews,
          repair: s.reason,
          recheck: s.criteria.filter((criterion) => criterion.required),
          observed: s.evidence
            .filter((item) => item.review === s.reviews)
            .map(({ criterionId, reference }) => ({ criterionId, reference })),
        })
      : '',
  ].join('\n');
  try {
    await dispatch(db, { ...identity(row), operationId, prompt });
  } catch (error) {
    // Never persist provider messages or retry an operation that may have started.
    const code = error instanceof Error ? error.message.replace(/ \(HTTP 5\d\d\)$/u, '') : '';
    const reason =
      code === 'DEVICE_OFFLINE'
        ? 'dispatch device offline'
        : /^(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|DEVICE_UNAVAILABLE|DEVICE_CHANNEL_UNAVAILABLE)$/u.test(
              code,
            )
          ? 'dispatch unavailable'
          : undefined;
    console.warn('[autonomy] dispatch', operationId, reason ?? 'dispatch outcome unknown');
    if (reason && s.retries < limits().maxRetries && !exhausted(s)) {
      // recordStart also claims by idle status. Only one of these updates can win.
      const [retired] = await db
        .update(ops)
        .set({ status: 'abandoned', completedAt: new Date() })
        .where(
          and(
            eq(ops.id, operationId),
            eq(ops.userId, row.userId),
            eq(ops.topicId, row.topicId),
            eq(ops.agentId, row.agentId),
            row.workspaceId ? eq(ops.workspaceId, row.workspaceId) : isNull(ops.workspaceId),
            eq(ops.status, 'idle'),
            isNull(ops.startedAt),
          ),
        )
        .returning({ id: ops.id });
      if (retired)
        return change(
          db,
          claim,
          { status: s.status, pending: 'dispatch', reason, retries: s.retries + 1 },
          Math.min(900000, 15000 * 2 ** s.retries),
        );
    }
    // Keep watching the same reservation so a late start or completion is observed.
    await change(
      db,
      claim,
      {
        status: details(claim).status,
        pending: 'watch',
        reason: reason ?? 'dispatch verification pending',
      },
      120000,
    );
  }
}
export async function sweep(db: LobeChatDatabase) {
  if (!enabled()) return;
  const due = await db
    .select()
    .from(runs)
    .where(and(visible, lte(runs.dueAt, new Date())))
    .orderBy(asc(runs.dueAt))
    .limit(32);
  for (const row of due) {
    try {
      await processRow(db, row);
    } catch {
      console.warn('[autonomy] deferred', row.id);
    }
  }
}
