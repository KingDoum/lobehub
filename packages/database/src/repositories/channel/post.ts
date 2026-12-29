import type {
  ChannelMessageKind,
  ChannelMessageMetadata,
  ChannelMessageSurface,
} from '@lobechat/types';
import { channelSurfacesText } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';

import type { ChannelMessageItem } from '../../schemas';
import { agents, channelMembers, channelMessages } from '../../schemas';
import type { Transaction } from '../../type';
import { agentUsableByWhere } from '../../utils/agent-access';
import { appendMessage, findThread } from './delivery';
import { ChannelError } from './error';
import { audit } from './transaction';

export interface ChannelAgentPostInput {
  /** The Agent that wrote it; must be an active member of the Channel. */
  agentId: string;
  content: string;
  /** What the message is; its payload goes in `metadata.<kind>`. Default `text`. */
  kind?: ChannelMessageKind;
  /** Explicit people to notify without routing a new Agent request. */
  mentions?: string[];
  metadata?: ChannelMessageMetadata;
  /** The message it answers, e.g. the request a run's question card belongs to. */
  replyToId?: string;
  /** Identity of what produced the post (e.g. the run). Posting it again returns the stored one. */
  requestKey: string;
  /** Reject a Thread archived between destination lookup and the write lock. */
  requireOpenThread?: boolean;
  /**
   * Cards the Agent drew (`lobe-a2ui.renderUI`). Stored like a published reply's: in
   * `metadata.surfaces`, with their text form after the post's own words in `content`. With
   * cards the post's own text may be empty.
   */
  surfaces?: ChannelMessageSurface[];
  /** The Thread to post in; one that is gone or closed falls back to the main timeline. */
  threadId?: string | null;
}

/**
 * Posts a message an Agent wrote outside any Channel job — what it found after something
 * outside the Channel woke it — at the end of the main timeline or the given Thread. Stored like a published reply
 * that answers no request, so it reads as the Agent's and wakes no one.
 *
 * Expects the caller to hold the Channel lock.
 */
export const postAgentMessage = async (
  tx: Transaction,
  channelId: string,
  input: ChannelAgentPostInput,
): Promise<ChannelMessageItem> => {
  const [existing] = await tx
    .select()
    .from(channelMessages)
    .where(
      and(
        eq(channelMessages.channelId, channelId),
        eq(channelMessages.requestKey, input.requestKey),
      ),
    )
    .limit(1);
  if (existing) {
    if (existing.agentId !== input.agentId)
      throw new ChannelError('CONFLICT', 'Message key belongs to another sender');
    return existing;
  }

  const surfaces = input.surfaces ?? [];
  const body = input.content.trim();
  if (!body && !surfaces.length)
    throw new ChannelError('BAD_REQUEST', 'A post needs text or a card');

  const [member] = await tx
    .select({ config: channelMembers.config, id: channelMembers.id })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, channelId),
        eq(channelMembers.actorType, 'agent'),
        eq(channelMembers.agentId, input.agentId),
        eq(channelMembers.status, 'active'),
      ),
    )
    .limit(1);
  if (!member) throw new ChannelError('CONFLICT', 'The Agent is not a member of this Channel');
  if (member.config?.muted)
    throw new ChannelError('CONFLICT', 'The Agent is muted in this Channel');

  const thread = await findThread(tx, channelId, input.threadId);
  if (input.requireOpenThread && thread?.status === 'archived')
    throw new ChannelError('CONFLICT', 'Thread is archived');
  const message = await appendMessage(tx, {
    agentId: input.agentId,
    channelId,
    // Like a published reply: the cards' text form follows the post's own words, read by
    // everything that cannot draw them; views show only the body.
    content: surfaces.length
      ? [body, channelSurfacesText(surfaces)].filter(Boolean).join('\n\n')
      : input.content,
    ...(input.kind && { kind: input.kind }),
    mentions: input.mentions,
    metadata: {
      ...input.metadata,
      ...(surfaces.length > 0 && { surfaces, surfacesBodyLength: body.length }),
    },
    ...(input.replyToId && { replyToId: input.replyToId }),
    requestKey: input.requestKey,
    routingStatus: 'reply',
    threadId: thread?.status === 'archived' ? null : (thread?.id ?? null),
  });
  await audit(tx, channelId, 'agent_posted', member.id, { messageId: message.id });

  return message;
};

/** Being able to use a workspace Agent does not give permission to speak as it. */
export const postOwnedAgentMessage = async (
  tx: Transaction,
  channel: { id: string; workspaceId: string | null },
  userId: string,
  input: Pick<ChannelAgentPostInput, 'agentId' | 'content' | 'requestKey' | 'threadId'>,
  metadata?: Pick<ChannelMessageMetadata, 'operationId' | 'postedFor'>,
) => {
  const [agent] = await tx
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.userId, userId),
        agentUsableByWhere(input.agentId, {
          userId,
          workspaceId: channel.workspaceId ?? undefined,
        }),
      ),
    )
    .for('share');
  if (!agent) throw new ChannelError('NOT_FOUND', 'Agent not found');
  return postAgentMessage(tx, channel.id, {
    ...input,
    metadata: { ...metadata, source: 'agent-post' },
    requestKey: `cli-owner:${JSON.stringify([userId, agent.id, input.requestKey])}`,
    requireOpenThread: true,
  });
};
