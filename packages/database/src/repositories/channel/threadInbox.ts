import { channelMessageAsk } from '@lobechat/types';
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';

import {
  channelJobs as jobs,
  channelMembers as members,
  channelMessages as messages,
  channels,
  channelThreads as threads,
} from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { notTrashed } from '../../utils/softDelete';
import type { ChannelAccess } from './types';

// A question stays actionable even when later messages arrive. For updates only show the
// latest message, and only when it is the published result of the viewer's own job.
export async function threadInbox(
  db: LobeChatDatabase,
  userId: string,
  workspaceId?: string | null,
) {
  const pending = sql`(${messages.kind} = 'ask' and ${messages.metadata}->'ask'->>'status' = 'pending' and ${messages.metadata}->'ask'->>'requesterMemberId' = ${members.id}::text)`;
  const rows = await db
    .select({
      channelId: channels.id,
      title: channels.title,
      projectId: channels.projectId,
      threadId: threads.id,
      project: sql<string | null>`${threads.metadata}->>'projectKey'`,
      done: sql<boolean>`coalesce(${threads.metadata}->'projectTask'->>'stage' = 'done' and ${threads.metadata}->'projectTask'->>'requestId' = ${messages.id}::text,false)`,
      id: messages.id,
      createdAt: messages.createdAt,
      kind: messages.kind,
      preview: sql<string>`left(${messages.content}, 240)`,
      question: sql<Record<
        string,
        unknown
      > | null>`case when ${pending} then ${messages.metadata}->'ask' end`,
    })
    .from(members)
    .innerJoin(channels, eq(channels.id, members.channelId))
    .innerJoin(threads, eq(threads.channelId, channels.id))
    .innerJoin(
      messages,
      and(eq(messages.channelId, channels.id), eq(messages.threadId, threads.id)),
    )
    .where(
      and(
        eq(members.userId, userId),
        eq(members.actorType, 'user'),
        eq(members.status, 'active'),
        eq(members.hidden, false),
        workspaceId ? eq(channels.workspaceId, workspaceId) : isNull(channels.workspaceId),
        isNull(channels.agentId),
        isNull(channels.peerUserId),
        notTrashed(channels.isDeleted),
        eq(channels.status, 'active'),
        notTrashed(threads.isDeleted),
        eq(threads.status, 'active'),
        sql`${messages.metadata}->>'deletedAt' is null`,
        or(
          pending,
          sql`(${messages.kind} = 'text' and ${messages.createdAt} >= now() - interval '7 days'
 and (${members.metadata}->'threadInboxRead'->>(${threads.id}::text)) is distinct from ${messages.id}::text
 and exists (select 1 from ${jobs} where ${jobs.channelId}=${channels.id} and ${jobs.threadId}=${threads.id} and ${jobs.requesterMemberId}=${members.id} and ${jobs.publishedMessageId}=${messages.id} and ${jobs.status}='completed')
 and not exists (select 1 from ${messages} newer where newer.channel_id=${channels.id} and newer.thread_id=${threads.id} and newer.sequence>${messages.sequence}))`,
        ),
      ),
    )
    .orderBy(desc(sql`case when ${pending} then 1 else 0 end`), desc(messages.createdAt))
    .limit(50);
  return rows.flatMap(({ question, kind, preview, ...row }) => {
    const ask = channelMessageAsk({ ask: question });
    if (kind === 'ask' && !ask) return [];
    return [
      {
        ...row,
        preview: ask ? preview.slice(0, ask.bodyLength) : preview,
        ask: ask
          ? {
              questions: ask.questions,
              requesterMemberId: ask.requesterMemberId,
              status: ask.status,
              bodyLength: ask.bodyLength,
            }
          : undefined,
      },
    ];
  });
}

// Acknowledge only this result, never mark the rest of the channel read.
export async function dismissThreadUpdate(
  tx: Transaction,
  { channel, member }: ChannelAccess,
  messageId: string,
) {
  const [message] = await tx
    .select({ threadId: messages.threadId })
    .from(messages)
    .where(
      and(
        eq(messages.channelId, channel.id),
        eq(messages.id, messageId),
        eq(messages.kind, 'text'),
      ),
    );
  if (!message?.threadId) return;
  await tx
    .update(members)
    .set({
      metadata: sql`coalesce(${members.metadata},'{}'::jsonb) || jsonb_build_object('threadInboxRead', coalesce(${members.metadata}->'threadInboxRead','{}'::jsonb) || jsonb_build_object(${message.threadId}::text,${messageId}::text))`,
    })
    .where(eq(members.id, member.id));
}
