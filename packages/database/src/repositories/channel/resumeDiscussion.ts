import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import type { ChannelMessageItem } from '../../schemas';
import { channelAudit, channelJobs, channelMembers, channelMessages } from '../../schemas';
import type { Transaction } from '../../type';
import { tracksDiscussion } from './discussion';
import { ChannelError } from './error';
import { mentionHopLimit } from './policy';
import { MAX_REPLY_MENTION_HOPS } from './replyMentions';
import { messageStands } from './tombstone';
import { audit } from './transaction';
import type { ChannelAccess } from './types';

/**
 * Old releases only recorded the fourth hop in the audit, with no metadata on the reply, so that
 * legacy marker stays fixed. Walking a reply back to its root follows the Channel's own hop
 * budget instead: a Channel given ten hops has branches deeper than the upstream default.
 */
const rootOf = async (tx: Transaction, reply: ChannelMessageItem, maxDepth: number) => {
  if (typeof reply.metadata?.discussionRoot === 'string') return reply.metadata.discussionRoot;
  let current = reply;
  for (let n = 0; n <= maxDepth && current.agentId && current.replyToId; n++) {
    const [parent] = await tx
      .select()
      .from(channelMessages)
      .where(
        and(
          eq(channelMessages.channelId, reply.channelId),
          eq(channelMessages.id, current.replyToId),
        ),
      );
    if (!parent) break;
    current = parent;
  }
  return current.id;
};

/** The command is a new human request. Deliver one job per expert, preserving all of their questions. */
export const resumeDiscussion = async (
  tx: Transaction,
  { channel, member }: ChannelAccess,
  threadId: string | null,
) => {
  const channelId = channel.id;
  const candidates = await tx
    .select({ reply: channelMessages })
    .from(channelMessages)
    .innerJoin(
      channelAudit,
      and(
        eq(channelAudit.channelId, channelId),
        eq(channelAudit.event, 'reply_mentioned'),
        sql`${channelAudit.targetId}=${channelMessages.id}::text`,
      ),
    )
    .leftJoin(
      channelJobs,
      and(
        eq(channelJobs.channelId, channelId),
        eq(channelJobs.publishedMessageId, channelMessages.id),
      ),
    )
    .where(
      and(
        eq(channelMessages.channelId, channelId),
        messageStands(),
        threadId ? eq(channelMessages.threadId, threadId) : isNull(channelMessages.threadId),
        or(
          eq(channelJobs.requesterMemberId, member.id),
          sql`${channelMessages.metadata}->>'discussionRequester' = ${member.id}`,
        ),
        sql`coalesce(${channelMessages.metadata}->>'mentionResumedAt','')=''`,
        sql`${channelAudit.details}->'woke'='[]'::jsonb`,
        sql`(${channelAudit.details}->>'hopLimitReached'='true' OR
        (NOT (${channelAudit.details} ? 'hopLimitReached') AND ${channelAudit.details}->>'hops'=${String(MAX_REPLY_MENTION_HOPS + 1)}))`,
      ),
    )
    .orderBy(desc(channelMessages.sequence))
    .limit(80);
  const members = await tx
    .select()
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, channelId),
        eq(channelMembers.status, 'active'),
        eq(channelMembers.actorType, 'agent'),
      ),
    );
  const context: Record<string, string[]> = {};
  const consumed: string[] = [];
  const maxDepth = mentionHopLimit(channel, {
    tracking: !threadId && tracksDiscussion(channel),
  });
  let root: string | undefined;
  for (const { reply } of candidates) {
    if (!reply.agentId || consumed.includes(reply.id)) continue;
    const available = members.filter(
      (m) => reply.mentions.includes(m.id) && !m.config?.muted && m.agentId,
    );
    if (!available.length) continue;
    const original = await rootOf(tx, reply, maxDepth);
    if (root && original !== root) continue;
    const delivered = await tx
      .select({ id: channelJobs.id })
      .from(channelJobs)
      .where(and(eq(channelJobs.channelId, channelId), eq(channelJobs.messageId, reply.id)))
      .limit(1);
    if (delivered.length) continue;
    root = original;
    for (const target of available) (context[target.id] ??= []).unshift(reply.id);
    consumed.push(reply.id);
  }
  if (!consumed.length) throw new ChannelError('CONFLICT', '当前对话没有可恢复的未处理提问。');
  const at = new Date().toISOString();
  await tx
    .update(channelMessages)
    .set({
      metadata: sql`coalesce(${channelMessages.metadata},'{}'::jsonb) || jsonb_build_object('mentionResumedAt',${at}::text)`,
    })
    .where(and(eq(channelMessages.channelId, channelId), inArray(channelMessages.id, consumed)));
  const targets = members.filter((m) => context[m.id]);
  await audit(tx, channelId, 'discussion_resumed', root!, {
    replies: consumed,
    requester: member.id,
    woke: targets.map((t) => t.id),
  });
  return { context, targets };
};
