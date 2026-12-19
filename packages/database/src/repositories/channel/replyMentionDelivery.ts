import type {
  ChannelProjectTask,
  ChannelProjectTaskRole,
  ChannelProjectTaskRouteSnapshot,
} from '@lobechat/types';
import { channelMessageDeletedAt } from '@lobechat/types';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import type { ChannelItem, ChannelMessageItem } from '../../schemas';
import {
  channelJobs,
  channelMembers,
  channelMessages,
  channels,
  channelThreads,
} from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import { activeMembers, deliver } from './delivery';
import { discussionStop, settleDiscussion, tracksDiscussion } from './discussion';
import { mentionRoster as queryMentionRoster } from './mentionRoster';
import { mentionHopLimit } from './policy';
import { advanceProjectTask, applyProjectTaskRoute, snapshotProjectTaskRoute } from './projectTask';
import { channelMentionHopLimit, findTextMentions, replyMentionHops } from './replyMentions';
import { detectMissedHandoff, reportThread, threadPolicy } from './threadHandoff';
import { audit } from './transaction';

/** What turning an Agent message's `@Name` text into mentions did. */
export interface ChannelMentionDelivery {
  /** The Channel's Agent-to-Agent budget this delivery was judged against. */
  hopLimit?: number;
  /**
   * True when the budget stopped this delivery: the mentions are recorded, but no Agent was
   * woken. The caller hands the interruption to the Channel's coordinator instead of dropping it.
   */
  hopLimitReached?: boolean;
  mentions: string[];
  woke: boolean;
  workspaceId: string | null;
}

export type ReplyMentionRecoveryState = 'delivered' | 'existing' | 'ignored' | 'stopped';

export interface ReplyMentionRecovery {
  messageId: string;
  state: ReplyMentionRecoveryState;
  woke: boolean;
}

type MentionRow = NonNullable<Awaited<ReturnType<typeof mentionSource>>>;

const pending = (metadata: ChannelMessageItem['metadata'] | null | undefined) =>
  metadata?.mentionDelivery === 'pending';

const completeMentionDelivery = async (tx: Transaction, messageId: string) => {
  await tx
    .update(channelMessages)
    .set({
      metadata: sql`(coalesce(${channelMessages.metadata}, '{}'::jsonb) - 'mentionDeliveryTargets') || '{"mentionDelivery":"delivered"}'::jsonb`,
    })
    .where(
      and(
        eq(channelMessages.id, messageId),
        sql`${channelMessages.metadata}->>'mentionDelivery' = 'pending'`,
      ),
    );
};

const stopMentionDelivery = async (
  tx: Transaction,
  channelId: string,
  messageId: string,
  reason: string,
) => {
  await tx
    .update(channelMessages)
    .set({
      metadata: sql`(coalesce(${channelMessages.metadata}, '{}'::jsonb) - 'mentionDeliveryTargets') || '{"mentionDelivery":"stopped"}'::jsonb`,
    })
    .where(eq(channelMessages.id, messageId));
  await audit(tx, channelId, 'reply_mention_delivery_stopped', messageId, { reason });
};

/** An Agent's message and its Channel, read under the Channel lock to record its mentions. */
export const mentionSource = async (tx: Transaction, channelId: string, messageId: string) => {
  const [row] = await tx
    .select({ channel: channels, reply: channelMessages })
    .from(channelMessages)
    .innerJoin(channels, eq(channels.id, channelMessages.channelId))
    .where(and(eq(channelMessages.channelId, channelId), eq(channelMessages.id, messageId)))
    .limit(1);
  return row;
};

/** Resolve explicit targets once, while the reply is published and its roster is still current. */
export const snapshotReplyMentionTargets = async (
  tx: Transaction,
  channelId: string,
  content: string,
  speakerMemberId: string,
) =>
  findTextMentions(content, await queryMentionRoster(tx, channelId)).filter(
    (id) => id !== speakerMemberId,
  );

/**
 * Freeze an applicable project protocol handoff at publication. Ordinary replies have no
 * project snapshot; a project reply still records an explicit `inapplicable` result so recovery
 * cannot reinterpret a task that did not own this reply.
 */
export const snapshotPendingProjectRoute = async (
  tx: Transaction,
  channel: ChannelItem,
  reply: ChannelMessageItem,
  speakerMemberId: string,
): Promise<ChannelProjectTaskRouteSnapshot | undefined> => {
  if (!reply.threadId) return;
  const policy = await threadPolicy(tx, channel, reply);
  if (!policy?.project) return;
  if (!reply.replyToId) return { state: 'inapplicable' };

  const [request] = await tx
    .select({
      id: channelMessages.id,
      metadata: channelMessages.metadata,
      routingStatus: channelMessages.routingStatus,
    })
    .from(channelMessages)
    .where(and(eq(channelMessages.channelId, channel.id), eq(channelMessages.id, reply.replyToId)))
    .limit(1);
  if (!request) return { state: 'inapplicable' };
  const hops = (request.routingStatus === 'reply' ? replyMentionHops(request.metadata) : 0) + 1;
  return snapshotProjectTaskRoute(
    tx,
    policy.thread,
    reply,
    request.id,
    speakerMemberId,
    hops,
    policy.limit,
  );
};

/**
 * Records the members an Agent's message names (`@Name` in its text) on it, and queues the
 * mentioned Agents on it for `requesterMemberId`, unless the Channel is a conversation between
 * two Agents or `hops` passed {@link channelMentionHopLimit}. The speaker naming itself is dropped.
 */
export const recordMentions = async (
  tx: Transaction,
  row: MentionRow,
  input: {
    hops: number;
    mentionTargets?: string[];
    request?: {
      agentId: string | null;
      id: string;
      mentions: string[];
      metadata: ChannelMessageItem['metadata'];
      routingStatus: string;
    };
    requesterMemberId: string;
    root?: string;
    speakerMemberId: string;
    /** A frozen project decision replaces live protocol routing during recovery. */
    projectDelivery?: {
      transfer?: { stage: string; targets: string[] };
    };
  },
): Promise<ChannelMentionDelivery> => {
  const { channel, reply } = row;
  const thread = input.request ? await threadPolicy(tx, channel, reply) : undefined;
  const hopLimit =
    thread?.limit ??
    mentionHopLimit(channel, {
      tracking: !reply.threadId && tracksDiscussion(channel),
    });
  const none = {
    hopLimit,
    hopLimitReached: false,
    mentions: [],
    woke: false,
    workspaceId: channel.workspaceId,
  };
  const members = await queryMentionRoster(tx, channel.id);
  // Resolve against everyone, the speaker included, so a longer or shared name is still
  // recognised as the speaker's; only then drop the speaker naming itself.
  const transfer = input.projectDelivery
    ? input.projectDelivery.transfer
    : thread?.project && input.request
      ? await advanceProjectTask(
          tx,
          thread.thread,
          reply,
          input.request.id,
          input.speakerMemberId,
          input.hops,
          hopLimit,
        )
      : undefined;
  const mentions =
    transfer?.targets ??
    (input.mentionTargets ?? findTextMentions(reply.content, members)).filter(
      (id) => id !== input.speakerMemberId,
    );
  const track = !reply.threadId && tracksDiscussion(channel);
  if (!mentions.length && !track && !thread) return none;

  const agentIds = new Set(
    members.filter((member) => member.actorType === 'agent').map((member) => member.id),
  );
  // A conversation between two Agents keeps its own exchange. Every other Channel wakes mentions
  // up to its own budget (`metadata.maxMentionHops`), so a long discussion can be given more room.
  const root = input.root ?? reply.id;
  const count = mentions.filter((id) => agentIds.has(id)).length;
  const stop =
    !channel.agentPairKey && count > 0
      ? input.hops > hopLimit
        ? 'hops'
        : track
          ? await discussionStop(tx, channel, reply, root, count)
          : undefined
      : undefined;
  const overBudget = !!stop;
  const targets =
    channel.agentPairKey || overBudget
      ? []
      : await activeMembers(
          tx,
          channel.id,
          mentions.filter((id) => agentIds.has(id)),
        );

  // A reply with no mention may still answer an Agent's question without naming it. It is decided
  // before the wrap-up check: a hand-off must not race a summary that already closed this root,
  // and it is the hand-off, not the summary, that should happen first.
  const handoff =
    !transfer &&
    !mentions.length &&
    !overBudget &&
    (!reply.threadId || (thread?.detect && reply.agentId !== thread.lead))
      ? await detectMissedHandoff(tx, row, {
          threadDetection: thread?.detect,
          hops: input.hops,
          hopLimit,
          request: input.request,
          requesterMemberId: input.requesterMemberId,
          root,
          speakerMemberId: input.speakerMemberId,
        })
      : false;

  // Past the budget the reply keeps its mentions and the hop it reached, so the interruption can
  // be read, handed to the Channel's coordinator and resumed later; only the wake is skipped.
  // A hand-off writes the hop too, otherwise the next reply would restart the count at one.
  const metadata =
    transfer || targets.length || overBudget || handoff || track
      ? {
          ...reply.metadata,
          ...(transfer && { projectRouted: true }),
          ...(targets.length || overBudget || handoff ? { mentionHops: input.hops } : {}),
          ...(track || overBudget ? { discussionRoot: root } : {}),
          ...(overBudget && { discussionRequester: input.requesterMemberId, discussionStop: stop }),
          ...(overBudget && { mentionHopLimit: hopLimit }),
        }
      : undefined;
  await tx
    .update(channelMessages)
    .set({ mentions, ...(metadata && { metadata }) })
    .where(eq(channelMessages.id, reply.id));
  if (reply.threadId) {
    // Like a person's mention, the mentioned follow the Thread they were called into.
    const [thread] = await tx
      .select({ followerMemberIds: channelThreads.followerMemberIds })
      .from(channelThreads)
      .where(eq(channelThreads.id, reply.threadId));
    if (thread && mentions.some((id) => !thread.followerMemberIds.includes(id)))
      await tx
        .update(channelThreads)
        .set({ followerMemberIds: [...new Set([...thread.followerMemberIds, ...mentions])] })
        .where(eq(channelThreads.id, reply.threadId));
  }
  const woke = targets.length
    ? (await deliver(tx, { ...reply, mentions }, targets, input.requesterMemberId)).length > 0
    : false;
  if (mentions.length)
    await audit(tx, channel.id, 'reply_mentioned', reply.id, {
      hops: input.hops,
      hopLimit,
      hopLimitReached: overBudget,
      ...(stop && { stop }),
      mentions,
      woke: targets.map((target) => target.id),
    });

  if (
    thread &&
    (thread.lead === reply.agentId || (transfer && !transfer.targets.length)) &&
    !overBudget &&
    (thread.project || input.request?.agentId)
  )
    await reportThread(tx, reply, woke, transfer?.stage);
  const closing =
    !woke &&
    !handoff &&
    (track || overBudget) &&
    (await settleDiscussion(tx, channel, root, reply.threadId, input.requesterMemberId));
  return {
    hopLimit,
    hopLimitReached: stop === 'hops',
    mentions,
    woke: woke || handoff || closing,
    workspaceId: channel.workspaceId,
  };
};

const terminalReason = async (
  tx: Transaction,
  channel: ChannelItem,
  row: MentionRow,
): Promise<string | undefined> => {
  const { reply } = row;
  if (channel.isDeleted || channel.status !== 'active') return 'channel_inactive';
  if (channelMessageDeletedAt(reply.metadata)) return 'message_deleted';
  if (reply.metadata?.mentionDelivery === 'stopped') return 'already_stopped';
  if (reply.metadata?.discussionRouting === 'stopped') return 'discussion_stopped';
  if (reply.metadata?.discussionStop) return 'budget_exhausted';
  if (reply.metadata?.discussionWrapUp || reply.metadata?.discussionRoot)
    return 'discussion_closed';

  const [job] = await tx
    .select()
    .from(channelJobs)
    .where(and(eq(channelJobs.channelId, channel.id), eq(channelJobs.publishedMessageId, reply.id)))
    .limit(1);
  if (!job || job.publicationRevoked || job.status !== 'completed') return 'job_unavailable';

  const [author] = await tx
    .select({ id: channelMembers.id })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, channel.id),
        eq(channelMembers.id, job.memberId),
        eq(channelMembers.status, 'active'),
      ),
    )
    .limit(1);
  if (!author) return 'author_unavailable';

  const [requester] = await tx
    .select({ id: channelMembers.id })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, channel.id),
        eq(channelMembers.id, job.requesterMemberId),
        eq(channelMembers.status, 'active'),
      ),
    )
    .limit(1);
  if (!requester) return 'requester_unavailable';

  if (reply.threadId) {
    const [thread] = await tx
      .select()
      .from(channelThreads)
      .where(and(eq(channelThreads.channelId, channel.id), eq(channelThreads.id, reply.threadId)))
      .limit(1);
    if (!thread || thread.isDeleted || thread.status !== 'active') return 'thread_closed';
  }
  return;
};

const projectStages = new Set([
  'planning',
  'development',
  'audit',
  'rework',
  'acceptance',
  'done',
  'blocked',
  'failed',
  'limit',
]);
const projectRoles = new Set(['engineer', 'auditor', 'lead']);

const nonemptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const memberId = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const budget = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const stage = (value: unknown): value is ChannelProjectTask['stage'] =>
  typeof value === 'string' && projectStages.has(value);
const role = (value: unknown): value is ChannelProjectTaskRole =>
  typeof value === 'string' && projectRoles.has(value);
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

const projectRouteSnapshot = (value: unknown): ChannelProjectTaskRouteSnapshot | undefined => {
  if (!value || typeof value !== 'object') return;
  const snapshot = value as Record<string, unknown>;
  if (snapshot.state === 'inapplicable')
    return exactKeys(snapshot, ['state']) ? { state: 'inapplicable' } : undefined;
  if (snapshot.state !== 'ready' || !exactKeys(snapshot, ['expected', 'result', 'state', 'target']))
    return;

  const expected = snapshot.expected as Record<string, unknown> | undefined;
  const result = snapshot.result as Record<string, unknown> | undefined;
  const target = snapshot.target as Record<string, unknown> | null | undefined;
  if (
    !expected ||
    !result ||
    !memberId(expected.owner) ||
    !nonemptyString(expected.ownerAgentId) ||
    !nonemptyString(expected.requestId) ||
    !stage(expected.stage) ||
    !budget(expected.hops) ||
    !budget(expected.limit) ||
    !budget(expected.replyHops) ||
    !budget(expected.taskLimit) ||
    !memberId(result.owner) ||
    !nonemptyString(result.requestId) ||
    !stage(result.stage) ||
    !budget(result.hops) ||
    !budget(result.limit)
  )
    return;
  if (
    !exactKeys(expected as Record<string, unknown>, [
      'hops',
      'limit',
      'owner',
      'ownerAgentId',
      'replyHops',
      'requestId',
      'stage',
      'taskLimit',
    ]) ||
    !exactKeys(result as Record<string, unknown>, ['hops', 'limit', 'owner', 'requestId', 'stage'])
  )
    return;
  if (
    target !== null &&
    (!target ||
      typeof target !== 'object' ||
      !exactKeys(target, ['agentId', 'memberId', 'role']) ||
      !memberId(target.memberId) ||
      !nonemptyString(target.agentId) ||
      !role(target.role))
  )
    return;

  return {
    expected: {
      hops: expected.hops,
      limit: expected.limit,
      owner: expected.owner,
      ownerAgentId: expected.ownerAgentId,
      replyHops: expected.replyHops,
      requestId: expected.requestId,
      stage: expected.stage,
      taskLimit: expected.taskLimit,
    },
    result: {
      hops: result.hops,
      limit: result.limit,
      owner: result.owner,
      requestId: result.requestId,
      stage: result.stage,
    },
    state: 'ready',
    target:
      target === null
        ? null
        : {
            agentId: target.agentId as string,
            memberId: target.memberId as string,
            role: target.role as ChannelProjectTaskRole,
          },
  };
};

/**
 * Turns the `@Name` text of a published reply into real mentions: records them on the reply,
 * so people are notified and see it in their mentions, and queues each mentioned Agent on it,
 * for the same requester, unless the exchange already took {@link channelMentionHopLimit}
 * Agent-to-Agent hops since a person spoke. A conversation between two Agents has its own
 * exchange and only records them. Idempotent: a retry finds the mentions already recorded.
 */
export const deliverReplyMentions = async (
  tx: Transaction,
  channelId: string,
  replyMessageId: string,
  options: { recovering?: boolean } = {},
): Promise<ChannelMentionDelivery & { recoveryState?: ReplyMentionRecoveryState }> => {
  const row = await mentionSource(tx, channelId, replyMessageId);
  const none = {
    hopLimit: channelMentionHopLimit(row?.channel.metadata),
    hopLimitReached: false,
    mentions: [],
    woke: false,
    workspaceId: row?.channel.workspaceId ?? null,
  };
  if (!row || row.reply.routingStatus !== 'reply') return none;
  if (row.reply.metadata?.mentionDelivery === 'stopped')
    return {
      ...none,
      ...(options.recovering && { recoveryState: 'stopped' as const }),
    };
  if (row.reply.metadata?.mentionDelivery === 'delivered')
    return {
      ...none,
      ...(options.recovering && { recoveryState: 'ignored' as const }),
    };

  const isPending = pending(row.reply.metadata);
  if (options.recovering && !isPending) return { ...none, recoveryState: 'ignored' as const };
  let mentionTargets: string[] | undefined;
  let projectPolicy: Awaited<ReturnType<typeof threadPolicy>>;
  let projectSnapshot: ChannelProjectTaskRouteSnapshot | undefined;
  let publicationJob:
    | {
        memberId: string;
        messageId: string;
        requesterMemberId: string;
      }
    | undefined;
  let request:
    | {
        agentId: string | null;
        id: string;
        mentions: string[];
        metadata: ChannelMessageItem['metadata'];
        routingStatus: string;
      }
    | undefined;
  if (isPending) {
    const reason = await terminalReason(tx, row.channel, row);
    if (reason) {
      if (reason !== 'already_stopped')
        await stopMentionDelivery(tx, channelId, replyMessageId, reason);
      return { ...none, recoveryState: 'stopped' };
    }
    const targets = row.reply.metadata?.mentionDeliveryTargets;
    if (targets === undefined) {
      await stopMentionDelivery(tx, channelId, replyMessageId, 'missing_target_snapshot');
      return { ...none, recoveryState: 'stopped' };
    }
    if (
      !Array.isArray(targets) ||
      !targets.every(memberId) ||
      new Set(targets).size !== targets.length
    ) {
      await stopMentionDelivery(tx, channelId, replyMessageId, 'invalid_target_snapshot');
      return { ...none, recoveryState: 'stopped' };
    }
    const members = targets.length
      ? await tx
          .select({ id: channelMembers.id })
          .from(channelMembers)
          .where(
            and(
              eq(channelMembers.channelId, channelId),
              eq(channelMembers.status, 'active'),
              inArray(channelMembers.id, targets),
            ),
          )
      : [];
    if (members.length !== targets.length) {
      await stopMentionDelivery(tx, channelId, replyMessageId, 'invalid_target_snapshot');
      return { ...none, recoveryState: 'stopped' };
    }
    mentionTargets = targets;

    [publicationJob] = await tx
      .select({
        memberId: channelJobs.memberId,
        messageId: channelJobs.messageId,
        requesterMemberId: channelJobs.requesterMemberId,
      })
      .from(channelJobs)
      .where(
        and(
          eq(channelJobs.channelId, channelId),
          eq(channelJobs.publishedMessageId, replyMessageId),
        ),
      )
      .limit(1);
    if (!publicationJob) {
      await stopMentionDelivery(tx, channelId, replyMessageId, 'job_missing');
      return { ...none, recoveryState: 'stopped' };
    }
    const replyToId = row.reply.replyToId;
    if (!replyToId) {
      await stopMentionDelivery(tx, channelId, replyMessageId, 'original_request_missing');
      return { ...none, recoveryState: 'stopped' };
    }
    if (replyToId !== publicationJob.messageId) {
      await stopMentionDelivery(tx, channelId, replyMessageId, 'original_request_changed');
      return { ...none, recoveryState: 'stopped' };
    }
    [request] = await tx
      .select({
        agentId: channelMessages.agentId,
        id: channelMessages.id,
        mentions: channelMessages.mentions,
        metadata: channelMessages.metadata,
        routingStatus: channelMessages.routingStatus,
      })
      .from(channelMessages)
      .where(
        and(eq(channelMessages.channelId, channelId), eq(channelMessages.id, replyToId)),
      )
      .limit(1);
    if (!request) {
      await stopMentionDelivery(tx, channelId, replyMessageId, 'original_request_missing');
      return { ...none, recoveryState: 'stopped' };
    }
    if (channelMessageDeletedAt(request.metadata)) {
      await stopMentionDelivery(tx, channelId, replyMessageId, 'original_request_deleted');
      return { ...none, recoveryState: 'stopped' };
    }

    projectPolicy = await threadPolicy(tx, row.channel, row.reply);
    if (projectPolicy?.project) {
      const raw = row.reply.metadata?.projectTaskRoute;
      if (raw === undefined) {
        await stopMentionDelivery(tx, channelId, replyMessageId, 'missing_project_route_snapshot');
        return { ...none, recoveryState: 'stopped' };
      }
      projectSnapshot = projectRouteSnapshot(raw);
      if (!projectSnapshot) {
        await stopMentionDelivery(tx, channelId, replyMessageId, 'invalid_project_route_snapshot');
        return { ...none, recoveryState: 'stopped' };
      }
    } else if (row.reply.metadata?.projectTaskRoute !== undefined) {
      await stopMentionDelivery(tx, channelId, replyMessageId, 'invalid_project_route_snapshot');
      return { ...none, recoveryState: 'stopped' };
    }
  }
  if (row.reply.metadata?.projectRouted && !isPending) return none;
  if (row.reply.mentions.length) {
    if (isPending && options.recovering) {
      const existing = await tx
        .select({ status: channelJobs.status })
        .from(channelJobs)
        .where(
          and(eq(channelJobs.channelId, channelId), eq(channelJobs.messageId, replyMessageId)),
        );
      await completeMentionDelivery(tx, replyMessageId);
      return {
        ...none,
        mentions: row.reply.mentions,
        recoveryState: existing.length ? 'existing' : 'delivered',
        woke: existing.some(({ status }) => status === 'queued' || status === 'running'),
      };
    }
    if (isPending) await completeMentionDelivery(tx, replyMessageId);
    return none;
  }

  if (!publicationJob) {
    [publicationJob] = await tx
      .select({
        memberId: channelJobs.memberId,
        messageId: channelJobs.messageId,
        requesterMemberId: channelJobs.requesterMemberId,
      })
      .from(channelJobs)
      .where(
        and(
          eq(channelJobs.channelId, channelId),
          eq(channelJobs.publishedMessageId, replyMessageId),
        ),
      )
      .limit(1);
  }
  if (!publicationJob) {
    if (isPending) await stopMentionDelivery(tx, channelId, replyMessageId, 'job_missing');
    return { ...none, ...(isPending && { recoveryState: 'stopped' as const }) };
  }

  if (!request && row.reply.replyToId) {
    [request] = await tx
      .select({
        agentId: channelMessages.agentId,
        id: channelMessages.id,
        mentions: channelMessages.mentions,
        metadata: channelMessages.metadata,
        routingStatus: channelMessages.routingStatus,
      })
      .from(channelMessages)
      .where(
        and(eq(channelMessages.channelId, channelId), eq(channelMessages.id, row.reply.replyToId)),
      )
      .limit(1);
  }
  if (row.reply.metadata?.discussionRouting === 'stopped') {
    if (isPending) await stopMentionDelivery(tx, channelId, replyMessageId, 'discussion_stopped');
    return { ...none, ...(isPending && { recoveryState: 'stopped' as const }) };
  }
  const skip = request?.metadata?.discussionWrapUp || row.reply.metadata?.discussionRoot;
  if (row.reply.metadata?.discussionRouting === 'pending') {
    // Normally recordMentions persists this change. Clean up here on an early
    // return or if tracking was switched off between publication and routing.
    row.reply.metadata = { ...row.reply.metadata };
    delete row.reply.metadata.discussionRouting;
    if (skip || !tracksDiscussion(row.channel))
      await tx
        .update(channelMessages)
        .set({ metadata: row.reply.metadata })
        .where(eq(channelMessages.id, replyMessageId));
  }
  if (skip) {
    if (isPending) await completeMentionDelivery(tx, replyMessageId);
    return { ...none, ...(isPending && { recoveryState: 'delivered' as const }) };
  }
  // Only a person's message resets the count; an Agent's reply carries the hops so far.
  const hops = (request?.routingStatus === 'reply' ? replyMentionHops(request.metadata) : 0) + 1;

  let projectDelivery: { transfer?: { stage: string; targets: string[] } } | undefined;
  if (isPending && projectPolicy?.project) {
    projectDelivery = {};
    if (projectSnapshot?.state === 'ready') {
      if (!request || channelMessageDeletedAt(request.metadata)) {
        await stopMentionDelivery(tx, channelId, replyMessageId, 'project_request_changed');
        return { ...none, recoveryState: 'stopped' };
      }
      const applied = await applyProjectTaskRoute(tx, projectPolicy.thread, row.reply, {
        hops,
        limit: projectPolicy.limit,
        snapshot: projectSnapshot,
        speaker: publicationJob.memberId,
      });
      if (!applied.ok) {
        await stopMentionDelivery(tx, channelId, replyMessageId, applied.reason);
        return { ...none, recoveryState: 'stopped' };
      }
      projectDelivery.transfer = { stage: applied.stage, targets: applied.targets };
    }
  }

  const existingBefore = await tx
    .select({ id: channelJobs.id })
    .from(channelJobs)
    .where(and(eq(channelJobs.channelId, channelId), eq(channelJobs.messageId, replyMessageId)));
  const delivery = await recordMentions(tx, row, {
    hops,
    mentionTargets,
    request,
    root:
      typeof request?.metadata?.discussionRoot === 'string'
        ? request.metadata.discussionRoot
        : (row.reply.replyToId ?? undefined),
    requesterMemberId: publicationJob.requesterMemberId,
    speakerMemberId: publicationJob.memberId,
    projectDelivery,
  });
  const existingAfter = await tx
    .select({ id: channelJobs.id })
    .from(channelJobs)
    .where(and(eq(channelJobs.channelId, channelId), eq(channelJobs.messageId, replyMessageId)));
  if (isPending) await completeMentionDelivery(tx, replyMessageId);
  return {
    ...delivery,
    ...(options.recovering && {
      recoveryState:
        existingBefore.length > 0 && existingAfter.length === existingBefore.length
          ? 'existing'
          : 'delivered',
    }),
  };
};

export const pendingReplyMentionDeliveries = (db: LobeChatDatabase, channelId: string) =>
  db
    .select({ id: channelMessages.id })
    .from(channelMessages)
    .where(
      and(
        eq(channelMessages.channelId, channelId),
        eq(channelMessages.routingStatus, 'reply'),
        sql`${channelMessages.metadata}->>'mentionDelivery' = 'pending'`,
      ),
    )
    .orderBy(asc(channelMessages.sequence))
    .limit(100);

export const recoverReplyMentionDelivery = async (
  tx: Transaction,
  channelId: string,
  messageId: string,
): Promise<ReplyMentionRecovery> => {
  const result = await deliverReplyMentions(tx, channelId, messageId, { recovering: true });
  return {
    messageId,
    state: result.recoveryState ?? 'ignored',
    woke: result.woke,
  };
};
