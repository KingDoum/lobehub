import type { ChannelProposal, PendingChannelProposal } from '@lobechat/types';
import { and, desc, eq, isNull } from 'drizzle-orm';

import { agentOperations, agents, notifications } from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { ChannelError } from './error';

const pending = (userId: string, workspaceId?: string | null) =>
  and(
    eq(notifications.userId, userId),
    workspaceId ? eq(notifications.workspaceId, workspaceId) : isNull(notifications.workspaceId),
    eq(notifications.type, 'channel_proposal'),
    eq(notifications.isArchived, false),
  );

export const proposeChannel = async (
  db: LobeChatDatabase,
  userId: string,
  workspaceId: string | undefined,
  operationId: string,
  proposal: ChannelProposal,
) => {
  const [actor] = await db
    .select({ id: agents.id, name: agents.name, title: agents.title })
    .from(agentOperations)
    .innerJoin(agents, eq(agentOperations.agentId, agents.id))
    .where(
      and(
        eq(agentOperations.id, operationId),
        eq(agentOperations.userId, userId),
        eq(agentOperations.status, 'running'),
        workspaceId
          ? eq(agentOperations.workspaceId, workspaceId)
          : isNull(agentOperations.workspaceId),
      ),
    );
  if (!actor) throw new ChannelError('FORBIDDEN', 'A running Agent is required');
  const name = actor.name || actor.title || actor.id;
  const [created] = await db
    .insert(notifications)
    .values({
      userId,
      workspaceId,
      category: 'channel',
      type: 'channel_proposal',
      title: proposal.title,
      content: name,
      actionUrl: '/channels',
      metadata: { agent: { id: actor.id, name }, channelProposal: proposal },
      dedupeKey: `channel-proposal:${operationId}`,
    })
    .onConflictDoNothing()
    .returning({ id: notifications.id });
  if (!created) throw new ChannelError('CONFLICT', 'This run already submitted a proposal');
  return created;
};

export const pendingProposals = async (
  db: LobeChatDatabase,
  userId: string,
  workspaceId?: string | null,
): Promise<PendingChannelProposal[]> => {
  const rows = await db
    .select({ id: notifications.id, metadata: notifications.metadata })
    .from(notifications)
    .where(pending(userId, workspaceId))
    .orderBy(desc(notifications.createdAt))
    .limit(50);
  return rows.flatMap(({ id, metadata }) =>
    metadata?.channelProposal && metadata.agent
      ? [{ ...metadata.channelProposal, id, proposer: metadata.agent.name || metadata.agent.id }]
      : [],
  );
};

/** Approval consumes the pending row in the same transaction as membership and the silent opening. */
export const closeProposal = async (
  db: Transaction | LobeChatDatabase,
  userId: string,
  workspaceId: string | null | undefined,
  id: string,
) => {
  const [row] = await db
    .update(notifications)
    .set({ isRead: true, isArchived: true })
    .where(and(pending(userId, workspaceId), eq(notifications.id, id)))
    .returning({ id: notifications.id });
  if (!row) throw new ChannelError('CONFLICT', 'This proposal is no longer pending');
  return row;
};
