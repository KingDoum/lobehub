import type {
  ChannelDecision,
  ChannelDecisionItem,
  ChannelInputManifest,
  ChannelRequestDecisionsParams,
  ChannelRequestDecisionsResult,
} from '@lobechat/types';
import {
  channelMessageDeletedAt,
  channelMessageVia,
  DEFAULT_BRIEF_ACTIONS,
  normalizeBriefDecisionMetadata,
} from '@lobechat/types';
import { and, eq } from 'drizzle-orm';

import { BriefModel } from '../../models/brief';
import { TaskModel } from '../../models/task';
import type { BriefItem, ChannelItem, ChannelMemberItem } from '../../schemas';
import { channelMessages } from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { activeMembers, appendMessage } from './delivery';
import { discussionMode } from './discussion';
import { ChannelError } from './error';
import { audit, withChannelLock } from './transaction';

const result = (messageId: string, decision: ChannelDecision): ChannelRequestDecisionsResult => ({
  messageId,
  items: decision.items.map(({ itemId, kind, ref }) => ({ itemId, kind, refId: ref.id })),
});

/** Called inside the running operation's membership check and Channel lock. */
export const postDecisions = async (
  tx: Transaction,
  channel: ChannelItem,
  manifest: ChannelInputManifest,
  requester: ChannelMemberItem,
  input: ChannelRequestDecisionsParams,
  requestKey: string,
) => {
  const channelId = channel.id;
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
    !requester.userId ||
    !request ||
    request.userId !== requester.userId ||
    channelMessageVia(request.metadata) ||
    channelMessageDeletedAt(request.metadata) ||
    discussionMode(request.metadata) === 'wrapup'
  )
    throw new ChannelError(
      'FORBIDDEN',
      'Only a direct request from a person can receive a decision card',
    );
  const [existing] = await tx
    .select()
    .from(channelMessages)
    .where(
      and(eq(channelMessages.channelId, channelId), eq(channelMessages.requestKey, requestKey)),
    );
  if (existing) {
    if (!existing.metadata?.decision || channelMessageDeletedAt(existing.metadata))
      throw new ChannelError('CONFLICT', 'Decision card unavailable');
    return result(existing.id, existing.metadata.decision);
  }
  const messageId = crypto.randomUUID();
  const items: ChannelDecisionItem[] = [];
  const agentId = manifest.self.agentId;
  const briefs = new BriefModel(
    tx as LobeChatDatabase,
    requester.userId,
    channel.workspaceId ?? undefined,
  );
  const tasks = new TaskModel(
    tx as LobeChatDatabase,
    requester.userId,
    channel.workspaceId ?? undefined,
  );
  for (const item of input.items) {
    const itemId = crypto.randomUUID();
    const source = { channelId, itemId, messageId, threadId: manifest.threadId ?? undefined };
    const snapshot = { title: item.title, short: item.short, status: 'pending' as const };
    if (item.kind === 'decide') {
      const actions =
        item.actions?.map((action) => ({ ...action, type: action.type ?? 'resolve' })) ??
        DEFAULT_BRIEF_ACTIONS.decision;
      const brief = await briefs.create({
        agentId,
        actions,
        metadata: {
          channel: source,
          decision: normalizeBriefDecisionMetadata(
            item,
            actions.map((a) => a.key),
          ),
        },
        priority: 'normal',
        title: item.title,
        summary: item.summary || item.short || item.title,
        trigger: 'channel',
        type: 'decision',
      });
      items.push({ itemId, kind: item.kind, ref: { type: 'brief', id: brief.id }, snapshot });
    } else {
      const task = await tasks.create(
        {
          createdByAgentId: agentId,
          context: { channel: { ...source, recommendedAgentIds: item.recommendedAgentIds } },
          instruction: item.instruction!,
          name: item.title,
          visibility: 'private',
          status: 'backlog',
        },
        { maxRetries: 1 },
      );
      items.push({
        itemId,
        kind: item.kind,
        ref: { type: 'task', id: task.id },
        snapshot: { ...snapshot, identifier: task.identifier },
      });
    }
  }
  const decision: ChannelDecision = {
    bodyLength: 0,
    items,
    requesterMemberId: requester.id,
    title: input.title,
  };
  await appendMessage(tx, {
    id: messageId,
    agentId,
    channelId,
    content: [
      input.title,
      ...items.map(({ snapshot: s }) => `- ${s.identifier ? `${s.identifier} ` : ''}${s.title}`),
    ]
      .filter(Boolean)
      .join('\n'),
    kind: 'decision',
    metadata: { decision },
    replyToId: request.id,
    requestKey,
    routingStatus: 'reply',
    threadId: manifest.threadId,
  });
  await audit(tx, channelId, 'agent_posted', manifest.self.memberId, { messageId });
  return result(messageId, decision);
};

/** Do not copy private comments, drafts, or evidence to a shared timeline. */
export const settleDecisionBrief = async (db: LobeChatDatabase, brief: BriefItem) => {
  const source = brief.metadata?.channel as
    { channelId?: string; messageId?: string; itemId?: string } | undefined;
  if (
    brief.trigger !== 'channel' ||
    !source?.channelId ||
    !source.messageId ||
    !source.itemId ||
    !brief.resolvedAt
  )
    return;
  const { channelId, messageId, itemId } = source;
  const handledAt = brief.resolvedAt.toISOString();
  return withChannelLock(db, channelId, async (tx, channel) => {
    if (channel.isDeleted || channel.workspaceId !== brief.workspaceId) return;
    const [message] = await tx
      .select()
      .from(channelMessages)
      .where(and(eq(channelMessages.id, messageId), eq(channelMessages.channelId, channelId)));
    const card = message?.metadata?.decision;
    if (!card || message.kind !== 'decision' || channelMessageDeletedAt(message.metadata)) return;
    const item = card.items.find(
      (i) => i.itemId === itemId && i.ref.type === 'brief' && i.ref.id === brief.id,
    );
    if (!item || item.snapshot.status !== 'pending') return;
    const [member] = await activeMembers(tx, channelId, [card.requesterMemberId]);
    if (!member || member.userId !== brief.userId) return;
    item.snapshot = {
      ...item.snapshot,
      handledAt,
      status: brief.resolvedComment ? 'commented' : 'approved',
      action: brief.resolvedAction ?? undefined,
    };
    await tx
      .update(channelMessages)
      .set({ metadata: { ...message.metadata, decision: card } })
      .where(eq(channelMessages.id, messageId));
    return channelId;
  });
};
