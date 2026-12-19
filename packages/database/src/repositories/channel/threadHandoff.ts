import { and, eq } from 'drizzle-orm';

import type { ChannelItem, ChannelMessageItem } from '../../schemas';
import { channelJobs, channelMembers, channelMessages } from '../../schemas';
import type { Transaction } from '../../type';
import { appendMessage, deliver, findThread, memberNotMuted } from './delivery';
import { discussionStop } from './discussion';
import { channelCollaborationPolicy, excludedFromCollaboration } from './policy';
import { audit } from './transaction';

export async function threadPolicy(
  tx: Transaction,
  channel: ChannelItem,
  reply: ChannelMessageItem,
) {
  if (
    !reply.threadId ||
    excludedFromCollaboration(channel) ||
    channel.isDeleted ||
    channel.status !== 'active'
  )
    return;
  const thread = await findThread(tx, channel.id, reply.threadId);
  if (!thread || thread.status !== 'active' || thread.metadata?.roundtable) return;
  const policy = channelCollaborationPolicy(channel);
  const lead = policy.coordinatorAgentId;
  const project = !!thread.metadata?.projectKey;
  const detect =
    policy.sources.handoffDetection === 'default' ? !!lead || project : policy.handoffDetection;
  return { thread, detect, lead, project, limit: policy.maxMentionHops };
}

/** A bounded, inert timeline update. Never feed it through mention delivery. */
export async function reportThread(
  tx: Transaction,
  reply: ChannelMessageItem,
  progress: boolean,
  stage?: string,
) {
  if (reply.kind === 'ask' || reply.metadata?.ask || !reply.agentId || !reply.content.trim())
    return;
  const requestKey = `thread-update:${reply.id}`;
  const [sent] = await tx
    .select({ id: channelMessages.id })
    .from(channelMessages)
    .where(
      and(
        eq(channelMessages.channelId, reply.channelId),
        eq(channelMessages.requestKey, requestKey),
      ),
    );
  if (sent) return;
  const excerpt = reply.content.trim().slice(0, 400);
  await appendMessage(tx, {
    channelId: reply.channelId,
    agentId: reply.agentId,
    requestKey,
    threadId: null,
    routingStatus: 'reply',
    content: `<#${reply.threadId}> ${stage === 'limit' ? '交接已达上限，请重新派单' : stage === 'blocked' ? '交接暂停，请检查线程' : progress ? '已交接' : '线程反馈'} · ${excerpt}${reply.content.trim().length > 400 ? '…' : ''}`,
  });
}

/**
 * A reply that answers an Agent's question without naming it leaves the asking Agent without the
 * answer. Only the narrow case that can be decided from records is covered: the reply quotes
 * (`replyToId`) a message an Agent posted that @mentioned this speaker, and the reply itself
 * resolves no mention. That Agent is then woken once with the reply, under the same hop budget,
 * and the wake is audited. Nothing is inferred from wording, a question mark or a second person,
 * no model is called, and the Channel row still decides whether this runs at all
 * (`handoffDetection`, off by default).
 */
export const detectMissedHandoff = async (
  tx: Transaction,
  row: { channel: ChannelItem; reply: ChannelMessageItem },
  input: {
    threadDetection?: boolean;
    hops: number;
    hopLimit: number;
    requesterMemberId: string;
    request?: {
      agentId: string | null;
      id: string;
      mentions: string[];
      metadata: ChannelMessageItem['metadata'];
      routingStatus: string;
    };
    root: string;
    speakerMemberId: string;
  },
): Promise<boolean> => {
  const { channel, reply } = row;
  const { request } = input;
  const policy = channelCollaborationPolicy(channel);
  if (
    reply.threadId ? !input.threadDetection : !policy.discussionEnabled || !policy.handoffDetection
  )
    return false;
  // A stopped, archived or deleted Channel takes no new work.
  if (channel.isDeleted || channel.status !== 'active') return false;
  if (!request?.agentId || request.routingStatus !== 'reply') return false;
  // A closing discussion takes no new hand-offs, and an interrupted one is already at its budget.
  if (request.metadata?.discussionWrapUp || request.metadata?.discussionStop) return false;
  if (reply.metadata?.discussionRoot) return false;
  // Exclude broadcasts. A single mention alone cannot distinguish a question from thanks.
  if (!request.mentions.includes(input.speakerMemberId)) return false;
  if (!request.mentions.every((id) => id === input.speakerMemberId)) {
    // Only a configured coordinator's explicit assignment can join several replies.
    // The channel transaction serializes publication. The highest sequence is the
    // sole eligible trigger even if completion callbacks arrive out of order.
    if (
      process.env.AUTONOMY_ENABLED !== '1' ||
      process.env.AUTONOMY_SUPERVISION !== '1' ||
      policy.coordinatorAgentId !== request.agentId
    )
      return false;
    const siblings = await tx
      .select({
        member: channelJobs.memberId,
        status: channelJobs.status,
        sequence: channelMessages.sequence,
        kind: channelMessages.kind,
        mentions: channelMessages.mentions,
        requester: channelJobs.requesterMemberId,
        revoked: channelJobs.publicationRevoked,
      })
      .from(channelJobs)
      .leftJoin(channelMessages, eq(channelMessages.id, channelJobs.publishedMessageId))
      .where(and(eq(channelJobs.channelId, channel.id), eq(channelJobs.messageId, request.id)));
    if (
      !request.mentions.every((id) => siblings.some((job) => job.member === id)) ||
      siblings.some(
        (job) =>
          job.status !== 'completed' ||
          job.revoked ||
          job.requester !== input.requesterMemberId ||
          job.kind === 'ask' ||
          job.mentions?.length ||
          job.sequence === null ||
          job.sequence > reply.sequence,
      )
    )
      return false;
  }
  if (request.agentId === reply.agentId) return false;
  // An ask card belongs to its human requester, even when an Agent initiated this job.
  if (reply.kind === 'ask' || reply.metadata?.ask || request.metadata?.ask) return false;
  const [asker] = await tx
    .select()
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, channel.id),
        eq(channelMembers.agentId, request.agentId),
        eq(channelMembers.actorType, 'agent'),
        eq(channelMembers.status, 'active'),
        memberNotMuted(),
      ),
    )
    .limit(1);
  if (!asker) return false;
  const [queued] = await tx
    .select({ id: channelJobs.id })
    .from(channelJobs)
    .where(
      and(
        eq(channelJobs.channelId, channel.id),
        eq(channelJobs.messageId, reply.id),
        eq(channelJobs.memberId, asker.id),
      ),
    )
    .limit(1);
  if (queued) return false;
  const stop =
    input.hops > input.hopLimit ? 'hops' : await discussionStop(tx, channel, reply, input.root, 1);
  if (stop) {
    // An inferred hand-off is not an explicit unanswered mention. Keep it out of resume.
    await audit(tx, channel.id, 'handoff_skipped', reply.id, {
      asker: asker.id,
      hopLimit: input.hopLimit,
      hops: input.hops,
      quote: request.id,
      reason: stop,
      root: input.root,
    });
    return false;
  }
  await deliver(tx, reply, [asker], input.requesterMemberId);
  // `deliver` returns its recipients whether or not the row was inserted, so prove the job is
  // really there before reporting a hand-off as done.
  const [created] = await tx
    .select({ id: channelJobs.id })
    .from(channelJobs)
    .where(
      and(
        eq(channelJobs.channelId, channel.id),
        eq(channelJobs.messageId, reply.id),
        eq(channelJobs.memberId, asker.id),
      ),
    )
    .limit(1);
  if (!created) return false;
  await audit(tx, channel.id, 'handoff_detected', reply.id, {
    asker: asker.id,
    hops: input.hops,
    quote: request.id,
  });
  return true;
};
