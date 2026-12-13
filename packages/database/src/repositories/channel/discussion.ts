import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import type { ChannelItem, ChannelMessageItem } from '../../schemas';
import { channelJobs, channelMembers, channelMessages } from '../../schemas';
import type { Transaction } from '../../type';
import { appendMessage, deliver } from './delivery';
import { messageStands } from './tombstone';
import { audit } from './transaction';

/** A positive integer from Channel metadata, else the default; clamped so a typo cannot unbound it. */
const positive = (value: unknown, fallback: number, ceiling: number) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? Math.min(value, ceiling)
    : fallback;

export const discussionMode = (metadata: ChannelMessageItem['metadata'] | undefined) =>
  metadata?.discussionWrapUp === true
    ? ('wrapup' as const)
    : metadata?.discussionResume === true
      ? ('resume' as const)
      : undefined;

export const tracksDiscussion = (channel: ChannelItem) => {
  const config = channel.metadata;
  return (
    !channel.agentPairKey &&
    !channel.agentId &&
    !channel.peerUserId &&
    !channel.projectId &&
    (Number.isSafeInteger(config?.maxMentionHops) ||
      positive(config?.maxDiscussionMinutes, 0, 240) > 0 ||
      positive(config?.maxDiscussionTasks, 0, 200) > 0 ||
      config?.stopRepeatedQuestions === true)
  );
};

const budgets = (channel: ChannelItem) => ({
  // A discussion is bounded in wall-clock time and in Agent tasks as well as in hops, so a long
  // exchange cannot run all night or hire the whole roster. The Channel may set both in metadata.
  minutes: positive(channel.metadata?.maxDiscussionMinutes, 30, 240),
  tasks: positive(channel.metadata?.maxDiscussionTasks, 40, 200),
  enabled: tracksDiscussion(channel),
});

const scope = (channelId: string, root: string, threadId: string | null) =>
  and(
    eq(channelMessages.channelId, channelId),
    threadId ? eq(channelMessages.threadId, threadId) : isNull(channelMessages.threadId),
    or(eq(channelMessages.id, root), sql`${channelMessages.metadata}->>'discussionRoot' = ${root}`),
  );

/** Count all branches of the same human request together, under the Channel lock. */
export const discussionStop = async (
  tx: Transaction,
  channel: ChannelItem,
  reply: ChannelMessageItem,
  root: string,
  targetCount: number,
) => {
  const policy = budgets(channel);
  if (!policy.enabled || !targetCount) return;
  const [stats] = await tx
    .select({
      count: sql<number>`count(*)::int`,
      expired: sql<boolean>`min(${channelJobs.createdAt}) + ${policy.minutes} * interval '1 minute' < now()`,
      duplicate: sql<boolean>`bool_or(${channelMessages.agentId} = ${reply.agentId} and ${channelMessages.content} = ${reply.content})`,
    })
    .from(channelMessages)
    .innerJoin(channelJobs, eq(channelJobs.messageId, channelMessages.id))
    .where(scope(channel.id, root, reply.threadId));
  if (stats.expired) return 'time';
  if (stats.count + targetCount > policy.tasks) return 'tasks';
  if (stats.duplicate && channel.metadata?.stopRepeatedQuestions === true) return 'repeat';
};

const reasons = {
  hops: '接力次数达到上限',
  repeat: '重复提问',
  tasks: '任务预算已用完',
  time: '讨论时间已到',
};

/** Called after routing each reply. A completed job may still be awaiting mention processing. */
export const settleDiscussion = async (
  tx: Transaction,
  channel: ChannelItem,
  root: string,
  threadId: string | null,
  requesterMemberId: string,
) => {
  const messages = await tx
    .select({
      id: channelMessages.id,
      agentId: channelMessages.agentId,
      metadata: channelMessages.metadata,
      mentions: channelMessages.mentions,
      sequence: channelMessages.sequence,
    })
    .from(channelMessages)
    .where(and(scope(channel.id, root, threadId), messageStands()))
    .orderBy(channelMessages.sequence);
  if (!messages.length || channel.isDeleted || channel.status !== 'active') return false;
  const ids = messages.map((m) => m.id);
  const jobs = await tx
    .select({
      status: channelJobs.status,
      published: channelJobs.publishedMessageId,
      member: channelJobs.memberId,
    })
    .from(channelJobs)
    .where(
      and(
        eq(channelJobs.channelId, channel.id),
        eq(channelJobs.requesterMemberId, requesterMemberId),
        inArray(channelJobs.messageId, ids),
      ),
    );
  if (
    jobs.some(
      (j) =>
        j.status === 'cancelled' ||
        j.status === 'queued' ||
        j.status === 'running' ||
        (j.status === 'completed' && j.published && !ids.includes(j.published)),
    )
  )
    return false;
  const interrupted = messages.filter(
    (m) => m.metadata?.discussionStop && !m.metadata.mentionResumedAt,
  );
  const designated = channel.metadata?.inviterAgentId;
  if (
    !interrupted.length &&
    (!budgets(channel).enabled || !designated || new Set(jobs.map((j) => j.member)).size < 2)
  )
    return false;
  const requestKey = 'wrapup:' + root;
  const [existing] = await tx
    .select({ id: channelMessages.id })
    .from(channelMessages)
    .where(
      and(eq(channelMessages.channelId, channel.id), eq(channelMessages.requestKey, requestKey)),
    );
  if (existing) return false;
  const members = await tx
    .select()
    .from(channelMembers)
    .where(and(eq(channelMembers.channelId, channel.id), eq(channelMembers.status, 'active')));
  const host = members.find((m) => m.agentId && m.agentId === designated && !m.config?.muted);
  const requester = members.find((m) => m.id === requesterMemberId && m.userId);
  const canSummarize =
    host && requester && !threadId && !channel.projectId && !channel.agentId && !channel.peerUserId;
  if (!canSummarize && !interrupted.length) return false;
  const speaker = canSummarize ? host.agentId : interrupted.at(-1)?.agentId;
  if (!speaker) return false;
  const pending = interrupted.map((m) => {
    const names = members.filter((x) => x.agentId && m.mentions.includes(x.id)).map((x) => x.name);
    const why = reasons[m.metadata?.discussionStop as keyof typeof reasons] ?? reasons.hops;
    return `第 ${m.sequence} 条 → ${names.join('、')}（${why}）`;
  });
  const content = [
    '【频道自动提示】',
    ...(pending.length
      ? [
          `以下 ${pending.length} 条提问暂停，尚未唤醒对应成员。`,
          ...pending,
          '原发起人可在本对话单独发送「继续讨论」恢复。',
        ]
      : ['本轮讨论已结束。']),
    ...(canSummarize
      ? [
          '请综合本轮证据，列出结论、未解决的问题和需用户决策的事项。仅总结，不要点名唤醒、调用工具派单或继续讨论。',
        ]
      : []),
  ].join('\n');
  const notice = await appendMessage(tx, {
    agentId: speaker,
    channelId: channel.id,
    content,
    threadId,
    requestKey,
    routingStatus: 'reply',
    metadata: {
      discussionWrapUp: true,
      source: 'system',
      discussionContext: canSummarize ? { [host.id]: ids } : {},
    },
  });
  if (canSummarize) await deliver(tx, notice, [host], requesterMemberId);
  await audit(tx, channel.id, 'discussion_wrap_up', notice.id, {
    root,
    pending: interrupted.map((m) => m.id),
    coordinator: canSummarize ? host.id : null,
  });
  return !!canSummarize;
};

// Successful publication settles after mention delivery. Only a new non-publishing terminal
// transition needs this check. Use the already locked Channel, including its current policy.
export const settleEndedJob = async (
  tx: Transaction,
  channel: ChannelItem,
  job: { messageId: string; requesterMemberId: string; threadId: string | null },
) => {
  if (!tracksDiscussion(channel) || job.threadId) return false;
  const [request] = await tx
    .select({ metadata: channelMessages.metadata })
    .from(channelMessages)
    .where(and(eq(channelMessages.channelId, channel.id), eq(channelMessages.id, job.messageId)));
  if (!request || request.metadata?.discussionWrapUp || request.metadata?.roundtable) return false;
  const root =
    typeof request.metadata?.discussionRoot === 'string'
      ? request.metadata.discussionRoot
      : job.messageId;
  return settleDiscussion(tx, channel, root, job.threadId, job.requesterMemberId);
};
