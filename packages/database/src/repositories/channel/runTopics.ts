import type { ChannelRunTopic } from '@lobechat/types';
import { and, asc, desc, eq, isNull, or, sql } from 'drizzle-orm';

import {
  channelJobs,
  channelMembers,
  channelMessages,
  channels,
  channelThreads,
  topics,
  users,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { notTrashed } from '../../utils/softDelete';
import { CHANNEL_TOPIC_TRIGGER } from '../../utils/topicVisibility';

/** Restrict the private transcript link to its own requester. A continued topic can have many jobs. */
export const listChannelRunTopics = async (
  db: LobeChatDatabase,
  userId: string,
  workspaceId: string | null | undefined,
  agentId: string,
  topicId?: string,
): Promise<ChannelRunTopic[]> => {
  const first = db
    .selectDistinctOn([topics.id], {
      id: topics.id,
      title: topics.title,
      createdAt: topics.createdAt,
      updatedAt: topics.updatedAt,
      totalCost: topics.totalCost,
      totalTokens: topics.totalTokens,
      channelId: channelJobs.channelId,
      channelTitle: sql<string>`${channels.title}`.as('channel_title'),
      projectId: channels.projectId,
      threadId: channelJobs.threadId,
      threadTitle: sql<string | null>`${channelThreads.metadata}->>'title'`.as('thread_title'),
      preview: sql<
        string | null
      >`case when ${channelMessages.metadata}->>'deletedAt' is null then left(${channelMessages.content},160) end`.as(
        'preview',
      ),
      avatar: users.avatar,
      name: users.fullName,
      username: users.username,
    })
    .from(topics)
    .innerJoin(channelJobs, eq(channelJobs.topicId, topics.id))
    .innerJoin(channels, eq(channels.id, channelJobs.channelId))
    .innerJoin(channelMembers, eq(channelMembers.id, channelJobs.requesterMemberId))
    .innerJoin(users, eq(users.id, channelMembers.userId))
    .innerJoin(channelMessages, eq(channelMessages.id, channelJobs.messageId))
    .leftJoin(channelThreads, eq(channelThreads.id, channelJobs.threadId))
    .where(
      and(
        eq(topics.trigger, CHANNEL_TOPIC_TRIGGER),
        eq(topics.agentId, agentId),
        eq(topics.userId, userId),
        isNull(topics.senderId),
        notTrashed(topics.isDeleted),
        topicId ? eq(topics.id, topicId) : undefined,
        workspaceId ? eq(topics.workspaceId, workspaceId) : isNull(topics.workspaceId),
        workspaceId ? eq(channels.workspaceId, workspaceId) : isNull(channels.workspaceId),
        notTrashed(channels.isDeleted),
        notTrashed(channelThreads.isDeleted),
        or(isNull(channels.agentId), eq(channels.userId, userId)),
        eq(channelMembers.userId, userId),
        eq(channelMembers.actorType, 'user'),
        eq(channelMembers.status, 'active'),
      ),
    )
    .orderBy(topics.id, asc(channelJobs.createdAt), asc(channelJobs.id))
    .as('first_run');
  const rows = await db.select().from(first).orderBy(desc(first.updatedAt)).limit(200);
  return rows.map(
    ({
      channelId,
      channelTitle,
      projectId,
      threadId,
      threadTitle,
      avatar,
      name,
      username,
      totalCost,
      totalTokens,
      ...topic
    }) => ({
      ...topic,
      channel: { id: channelId, title: channelTitle, projectId },
      thread: threadId ? { id: threadId, title: threadTitle } : null,
      forGuest: false,
      requester: { id: userId, type: 'user', name: name || username, avatar },
      totalCost: Number(totalCost ?? 0),
      totalTokens: totalTokens ?? 0,
    }),
  );
};
