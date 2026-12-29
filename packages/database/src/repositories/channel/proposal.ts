import type {
  ChannelProposal,
  PendingChannelProposal,
  PendingChannelProposalPage,
} from '@lobechat/types';
import { and, desc, eq, isNull, lt, or, sql } from 'drizzle-orm';

import { agentOperations, agents, channelMembers, channels, notifications } from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { ChannelError } from './error';
import type { ChannelAccess } from './types';

export type ChannelProposalDecision = 'approved' | 'rejected';

const proposalStatus = sql<string | null>`${notifications.metadata}->>'channelProposalStatus'`;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const createdAtUtc = sql<string>`to_char(
  ${notifications.createdAt} AT TIME ZONE 'UTC',
  'YYYY-MM-DD"T"HH24:MI:SS.US'
)`;

const pending = (userId: string, workspaceId?: string | null) =>
  and(
    eq(notifications.userId, userId),
    workspaceId ? eq(notifications.workspaceId, workspaceId) : isNull(notifications.workspaceId),
    eq(notifications.type, 'channel_proposal'),
    // A proposal has its own decision state. Archiving the notification in the notification
    // center must not consume it. Rows created before the state was stored keep the old
    // unarchived check so existing pending proposals remain visible.
    or(
      eq(proposalStatus, 'pending'),
      and(isNull(proposalStatus), eq(notifications.isArchived, false)),
    ),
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
      metadata: {
        agent: { id: actor.id, name },
        channelProposal: proposal,
        channelProposalStatus: 'pending',
      },
      dedupeKey: `channel-proposal:${operationId}`,
    })
    .onConflictDoNothing()
    .returning({ id: notifications.id });
  if (!created) throw new ChannelError('CONFLICT', 'This run already submitted a proposal');
  return created;
};

const encodeCursor = (createdAt: string, id: string) =>
  Buffer.from(JSON.stringify([createdAt, id])).toString('base64url');

const decodeCursor = (cursor: string) => {
  try {
    const [createdAt, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as [
      unknown,
      unknown,
    ];
    if (
      typeof createdAt !== 'string' ||
      typeof id !== 'string' ||
      !CURSOR_TIME_PATTERN.test(createdAt) ||
      !UUID_PATTERN.test(id)
    )
      throw new Error('Invalid proposal cursor');
    const wholeMilliseconds = new Date(`${createdAt.slice(0, 23)}Z`);
    if (
      Number.isNaN(wholeMilliseconds.getTime()) ||
      wholeMilliseconds.toISOString().slice(0, 23) !== createdAt.slice(0, 23)
    )
      throw new Error('Invalid proposal cursor');
    return { createdAt, id };
  } catch {
    throw new ChannelError('BAD_REQUEST', 'Invalid proposal cursor');
  }
};

export const pendingProposalPage = async (
  db: LobeChatDatabase,
  userId: string,
  workspaceId?: string | null,
  options: { cursor?: string; limit?: number } = {},
): Promise<PendingChannelProposalPage> => {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 50);
  const cursor = options.cursor ? decodeCursor(options.cursor) : undefined;
  const rows = await db
    .select({
      createdAt: createdAtUtc,
      id: notifications.id,
      metadata: notifications.metadata,
    })
    .from(notifications)
    .where(
      and(
        pending(userId, workspaceId),
        cursor
          ? or(
              lt(
                sql`${notifications.createdAt} AT TIME ZONE 'UTC'`,
                sql`${cursor.createdAt}::timestamp`,
              ),
              and(
                eq(
                  sql`${notifications.createdAt} AT TIME ZONE 'UTC'`,
                  sql`${cursor.createdAt}::timestamp`,
                ),
                lt(notifications.id, cursor.id),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const items = page.flatMap(({ id, metadata }) =>
    metadata?.channelProposal && metadata.agent
      ? [{ ...metadata.channelProposal, id, proposer: metadata.agent.name || metadata.agent.id }]
      : [],
  );
  const last = page.at(-1);
  return {
    items,
    nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null,
  };
};

export const pendingProposals = async (
  db: LobeChatDatabase,
  userId: string,
  workspaceId?: string | null,
): Promise<PendingChannelProposal[]> => (await pendingProposalPage(db, userId, workspaceId)).items;

/** Approval consumes the pending row in the same transaction as membership and the silent opening. */
export const closeProposal = async (
  db: Transaction | LobeChatDatabase,
  userId: string,
  workspaceId: string | null | undefined,
  id: string,
  decision: ChannelProposalDecision,
) => {
  const [row] = await db
    .update(notifications)
    .set({
      isRead: true,
      isArchived: true,
      metadata: sql`coalesce(${notifications.metadata}, '{}'::jsonb) || ${JSON.stringify({
        channelProposalStatus: decision,
      })}::jsonb`,
      updatedAt: new Date(),
    })
    .where(and(pending(userId, workspaceId), eq(notifications.id, id)))
    .returning({ id: notifications.id });
  if (!row) throw new ChannelError('CONFLICT', 'This proposal is no longer pending');
  return row;
};

/** The Channel an approved proposal already created, scoped to the approving user. */
export const findProposalChannel = async (
  db: LobeChatDatabase | Transaction,
  userId: string,
  workspaceId: string | null | undefined,
  proposalId: string,
): Promise<ChannelAccess | undefined> => {
  const [row] = await db
    .select({ channel: channels, member: channelMembers })
    .from(channels)
    .innerJoin(channelMembers, eq(channelMembers.channelId, channels.id))
    .where(
      and(
        sql`${channels.metadata}->>'channelProposalId' = ${proposalId}`,
        eq(channels.userId, userId),
        eq(channelMembers.actorType, 'user'),
        eq(channelMembers.userId, userId),
        eq(channelMembers.status, 'active'),
        workspaceId ? eq(channels.workspaceId, workspaceId) : isNull(channels.workspaceId),
      ),
    )
    .limit(1);

  return row;
};

/**
 * Claims a pending proposal for a new Channel. If another request won the claim and committed
 * its Channel, the follow-up lookup returns that Channel so a lost response can be retried.
 */
export const claimProposalForChannel = async (
  tx: Transaction,
  userId: string,
  workspaceId: string | null | undefined,
  proposalId: string,
): Promise<ChannelAccess | undefined> => {
  const existing = await findProposalChannel(tx, userId, workspaceId, proposalId);
  if (existing) return existing;
  try {
    await closeProposal(tx, userId, workspaceId, proposalId, 'approved');
  } catch (error) {
    const created = await findProposalChannel(tx, userId, workspaceId, proposalId);
    if (created) return created;
    throw error;
  }
  return undefined;
};
