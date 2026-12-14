import type { ChannelInputManifest } from '@lobechat/types';
import { channelMessageVia, isChannelRuntime } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import type { ChannelItem, ChannelMemberItem } from '../../schemas';
import { agents, channelMembers, channelMessages } from '../../schemas';
import type { Transaction } from '../../type';
import { agentUsableByWhere } from '../../utils/agent-access';
import { addAgentMember, agentRuntime } from './agent';
import { appendMessage, deliver } from './delivery';
import { ChannelError } from './error';
import { channelCollaborationPolicy } from './policy';
import { audit } from './transaction';

export interface Invitation {
  agentId: string;
  question: string;
  reason: string;
}

const required = (value: string, limit: number) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit)
    throw new ChannelError(
      'BAD_REQUEST',
      'Supply an Agent, reason and focused question within the limits',
    );
  return value.trim();
};

/** Runs inside the live operation's locked transaction. Never accept a caller-supplied Channel or inviter. */
export const inviteExpert = async (
  tx: Transaction,
  channel: ChannelItem,
  requester: ChannelMemberItem,
  manifest: ChannelInputManifest,
  operationId: string,
  input: Invitation,
) => {
  const channelId = channel.id;
  const inviter = manifest.self.agentId;
  // The coordinator may be configured on this Channel or supplied as the deployment default;
  // either way it only invites for the owner, on the main timeline, as a native Channel run.
  if (
    channelCollaborationPolicy(channel).coordinatorAgentId !== inviter ||
    !requester.userId ||
    requester.role !== 'owner' ||
    channel.projectId ||
    channel.agentId ||
    channel.agentPairKey ||
    channel.peerUserId ||
    manifest.roundtable ||
    manifest.threadId
  )
    throw new ChannelError(
      'FORBIDDEN',
      'Only the designated coordinator may invite for the owner on the main timeline',
    );

  const [request] = await tx
    .select()
    .from(channelMessages)
    .where(
      and(
        eq(channelMessages.channelId, channelId),
        eq(channelMessages.id, manifest.requestMessageId),
      ),
    );
  if (
    !request ||
    request.userId !== requester.userId ||
    request.agentId ||
    request.threadId ||
    channelMessageVia(request.metadata) ||
    request.metadata?.roundtable ||
    request.metadata?.discussionResume ||
    !request.recipientMemberIds.includes(manifest.self.memberId)
  )
    throw new ChannelError(
      'FORBIDDEN',
      'An invitation needs a direct request from the Channel owner',
    );

  const agentId = required(input?.agentId, 128);
  const reason = required(input?.reason, 300);
  const question = required(input?.question, 1200);
  if (agentId === inviter) throw new ChannelError('BAD_REQUEST', 'Cannot invite yourself');
  const prefix = `expert:${request.id}:`;
  const requestKey = prefix + agentId;
  const invitations = await tx
    .select({ id: channelMessages.id, key: channelMessages.requestKey })
    .from(channelMessages)
    .where(
      and(
        eq(channelMessages.channelId, channelId),
        sql`starts_with(${channelMessages.requestKey}, ${prefix})`,
      ),
    );
  const previous = invitations.find((entry) => entry.key === requestKey);
  const [existing] = await tx
    .select()
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, channelId),
        eq(channelMembers.agentId, agentId),
        eq(channelMembers.status, 'active'),
      ),
    );
  if (existing)
    return {
      channelId,
      memberId: existing.id,
      name: existing.name,
      messageId: previous?.id,
      status: previous ? ('alreadyInvited' as const) : ('alreadyMember' as const),
    };
  if (previous || invitations.length >= 3)
    throw new ChannelError(
      'CONFLICT',
      'Invitation removed or three experts already invited for this request',
    );

  const [target] = await tx
    .select({ agencyConfig: agents.agencyConfig, model: agents.model })
    .from(agents)
    .where(
      and(
        eq(agents.userId, requester.userId),
        agentUsableByWhere(agentId, {
          userId: requester.userId,
          workspaceId: channel.workspaceId ?? undefined,
        }),
      ),
    )
    .for('share');
  if (
    !target ||
    !isChannelRuntime(
      agentRuntime({ agencyConfig: target.agencyConfig ?? undefined, model: target.model ?? '' }),
    )
  )
    throw new ChannelError('NOT_FOUND', 'Choose an available Agent you own in this scope');

  const expert = await addAgentMember(tx, channel, requester, { agentId });
  // Deliver by member id. Free-form text must never fan out to other Agents.
  const message = await appendMessage(tx, {
    agentId: inviter,
    channelId,
    content: `@${expert.name} ${reason}\n${question}`,
    mentions: [expert.id],
    // An invitation spends no hop: without `mentionHops` the expert's reply starts the exchange
    // at hop 1, so inviting never eats into the Channel's discussion budget.
    metadata: {
      discussionRoot: request.id,
      expertInvitation: true,
      operationId,
      source: 'agent-post',
    },
    replyToId: request.id,
    requestKey,
    routingStatus: 'reply',
  });
  await deliver(tx, message, [expert], requester.id);
  await audit(tx, channelId, 'expert_invited', expert.id, {
    agentId,
    inviter,
    messageId: message.id,
    requestId: request.id,
  });
  return {
    channelId,
    memberId: expert.id,
    messageId: message.id,
    name: expert.name,
    status: 'queued' as const,
  };
};
