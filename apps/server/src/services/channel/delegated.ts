import type { LobeChatDatabase } from '@lobechat/database';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { ChannelError } from '@/database/repositories/channel';
import { agentOperations } from '@/database/schemas';
import type { ActiveHeteroOperationPrincipal } from '@/server/services/heterogeneousAgent/operationPrincipal';

import type { ChannelService } from './ChannelService';

const principalFields = {
  userId: z.string().min(1),
  workspaceId: z.string().min(1).nullable(),
  agentId: z.string().min(1),
};
const grants = z.array(
  z.union([
    z.strictObject({
      ...principalFields,
      channelId: z.string().min(1),
      access: z.enum(['read', 'post']),
    }),
    z.strictObject({
      ...principalFields,
      channelScope: z.literal('joined'),
      access: z.literal('read'),
    }),
  ]),
);
const deny = (): never => {
  throw new ChannelError('FORBIDDEN', 'No delegated access to this channel');
};
export function allowsDelegation(
  raw: string | undefined,
  scope: { userId: string; workspaceId?: string; agentId: string; channelId: string },
  post: boolean,
) {
  try {
    return grants
      .parse(JSON.parse(raw ?? '[]'))
      .some(
        (g) =>
          g.userId === scope.userId &&
          g.workspaceId === (scope.workspaceId ?? null) &&
          g.agentId === scope.agentId &&
          ('channelId' in g
            ? g.channelId === scope.channelId && (!post || g.access === 'post')
            : !post),
      );
  } catch {
    return false;
  }
}
export async function delegatedChannel(
  db: LobeChatDatabase,
  principal: ActiveHeteroOperationPrincipal,
  service: ChannelService,
  input: {
    channelId: string;
    threadId?: string;
    limit?: number;
    before?: number;
    post?: { content: string; memberId?: string; requestKey: string };
  },
) {
  const { userId, workspaceId, operationId } = principal;
  const { channelId, threadId, post } = input;
  const [op] = await db
    .select({ agentId: agentOperations.agentId })
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.id, operationId),
        eq(agentOperations.status, 'running'),
        eq(agentOperations.trigger, 'chat'),
        eq(agentOperations.userId, userId),
      ),
    );
  if (
    !op?.agentId ||
    !allowsDelegation(
      process.env.CHANNEL_DELEGATED_GRANTS,
      { userId, workspaceId, channelId, agentId: op.agentId },
      !!post,
    )
  )
    return deny();
  // A joined grant only permits the lookup. Always verify live membership before returning data.
  const detail = await service.detail(channelId, {
    threadId,
    limit: input.limit ?? 10,
    before: input.before,
  });
  const members = detail.members.filter((m) => m.status === 'active');
  const thread = detail.threads.find((t) => t.id === threadId);
  if (
    ('readOnly' in detail && detail.readOnly) ||
    detail.joined === false ||
    !members.some((m) => m.userId === userId && m.actorType === 'user') ||
    (threadId && !thread)
  )
    return deny();
  if (post) {
    if (
      thread?.status === 'archived' ||
      (post.memberId &&
        !members.some((m) => m.id === post.memberId && m.actorType === 'agent' && !m.muted))
    )
      return deny();
    const message = await service.send(channelId, {
      content: `${post.content}\n\n[由智能体 ${op.agentId} 代发]`,
      threadId,
      mentions: post.memberId ? [post.memberId] : [],
      requestKey: `delegated:${op.agentId}:${userId}:${post.requestKey}`,
    });
    return { id: message.id, threadId: message.threadId };
  }
  const rows = detail.messages
    .filter((m) => m.threadId === (threadId ?? null))
    .sort((a, b) => a.sequence - b.sequence);
  return {
    channelId,
    threadId: threadId ?? null,
    agents: members.filter((m) => m.actorType === 'agent').map(({ id, name }) => ({ id, name })),
    threads: detail.threads.map(({ id, title, status, rootMessageId }) => ({
      id,
      title,
      status,
      rootMessageId,
    })),
    rootMessage:
      threadId && detail.rootMessage
        ? {
            id: detail.rootMessage.id,
            author: detail.rootMessage.author.name,
            content: detail.rootMessage.deletedAt ? '' : detail.rootMessage.content,
            createdAt: detail.rootMessage.createdAt,
          }
        : null,
    messages: rows.map((m) => ({
      id: m.id,
      author: m.author.name,
      content: m.deletedAt ? '' : m.content,
      createdAt: m.createdAt,
    })),
    nextBeforeSequence: detail.hasMore ? rows[0]?.sequence : null,
  };
}
