import type { ChannelRecoveryState, ChannelReplyFailureKind } from '@lobechat/types';
import { and, eq, inArray, isNull } from 'drizzle-orm';

import type {
  ChannelItem,
  ChannelJobItem,
  ChannelMemberItem,
  ChannelThreadItem,
} from '../../schemas';
import {
  channelJobs,
  channelMembers,
  channelMessages,
  channelThreads,
  channels,
} from '../../schemas';
import type { Transaction } from '../../type';
import { appendMessage, deliver } from './delivery';
import { ChannelError } from './error';
import { channelCollaborationPolicy } from './policy';
import { announceProjectTaskFailure } from './projectTask';
import { audit } from './transaction';
import { advanceOperation, releaseOutcome } from './writer';

export const CHANNEL_RECOVERY_COMMANDER_REQUEST_PREFIX = 'recovery-commander:';

export interface ChannelRecoveryFailure {
  errorMessage?: string | null;
  errorType?: string | null;
  kind?: ChannelReplyFailureKind | null;
}

export interface ScheduleChannelRecoveryInput {
  /** Delays indexed by attempt, in milliseconds. The last delay repeats if attempts exceed it. */
  delaysMs: readonly number[];
  failure: ChannelRecoveryFailure;
  maxAttempts: number;
  now?: Date;
}

export type ScheduleChannelRecoveryResult =
  | {
      attempt: number;
      commanderNotified: boolean;
      delayMs: number;
      job: ChannelJobItem;
      state: 'scheduled';
    }
  | {
      attempt: number;
      commanderNotified: boolean;
      job: ChannelJobItem;
      nested: boolean;
      state: 'exhausted';
    }
  | {
      commanderNotified?: boolean;
      reason: 'already_scheduled' | 'already_terminal' | 'disabled' | 'not_failed' | 'stopped';
      state: 'skipped';
    };

export interface NotifyRecoveryCommanderResult {
  commanderMemberId?: string;
  messageId?: string;
  notified: boolean;
  reason?: 'already_notified' | 'ineligible' | 'no_commander' | 'nested_notice' | 'same_agent';
}

const recoveryTerminalStates = new Set<ChannelRecoveryState>(['exhausted', 'stopped', 'succeeded']);

const failureFields = (failure: ChannelRecoveryFailure) => ({
  recoveryLastErrorMessage: failure.errorMessage?.slice(0, 2000) ?? null,
  recoveryLastErrorType: failure.errorType?.slice(0, 200) ?? null,
  recoveryLastFailureKind: failure.kind ?? null,
});

/** Requests merged into the failed run are returned to their own queued rows on the next run. */
const requeueMergedRequests = async (tx: Transaction, job: ChannelJobItem) => {
  const merged = job.manifest?.requestMessageIds?.filter((id) => id !== job.messageId) ?? [];
  if (!merged.length) return;
  await tx
    .update(channelJobs)
    .set({ status: 'queued' })
    .where(
      and(
        eq(channelJobs.channelId, job.channelId),
        eq(channelJobs.memberId, job.memberId),
        inArray(channelJobs.messageId, merged),
        eq(channelJobs.status, 'merged'),
      ),
    );
};

/** Settles a physical writer, queueing a previously saved recovery only once that writer is gone. */
export const releaseChannelWriter = async (tx: Transaction, job: ChannelJobItem) => {
  const pendingRecovery = job.recoveryState === 'scheduled' && job.recoveryAttempt > 0;
  const outcome = releaseOutcome(job);
  const status = pendingRecovery
    ? ('queued' as const)
    : outcome.job && (job.status === 'queued' || job.status === 'running')
      ? outcome.job
      : job.status;
  await tx
    .update(channelJobs)
    .set(
      pendingRecovery
        ? {
            acceptedAt: null,
            ask: null,
            blockedCode: null,
            blockedReason: null,
            claimedAt: null,
            draft: null,
            isolatedAt: null,
            leaseExpiresAt: null,
            leaseOwner: null,
            operationId: null,
            publicationRevoked: false,
            status,
            writerHeld: false,
          }
        : {
            leaseExpiresAt: null,
            leaseOwner: null,
            ...channelRecoveryEvaluationFields(job, status),
            publicationRevoked: outcome.revoke || job.publicationRevoked,
            status,
            writerHeld: false,
          },
    )
    .where(eq(channelJobs.id, job.id));
  await advanceOperation(tx, job, outcome.operation, outcome.error);
  if (pendingRecovery) await requeueMergedRequests(tx, job);
  return status;
};

/** Only a reply that entered recovery reports success; ordinary replies need no extra state. */
export const channelRecoverySuccessFields = (job: Pick<ChannelJobItem, 'recoveryAttempt'>) =>
  job.recoveryAttempt > 0 ? { recoveryNextAt: null, recoveryState: 'succeeded' as const } : {};

/** A failed physical release becomes the durable input to recovery evaluation. */
export const channelRecoveryEvaluationFields = (
  job: Pick<ChannelJobItem, 'recoveryCommanderNotifiedAt' | 'recoveryState'>,
  status: ChannelJobItem['status'],
) =>
  status === 'failed' &&
  (!job.recoveryState ||
    job.recoveryState === 'active' ||
    (job.recoveryState === 'exhausted' && !job.recoveryCommanderNotifiedAt))
    ? { recoveryState: 'pending' as const }
    : {};

/** A failed release awaits this evaluation. Only the current Channel worker may clear it. */
export const clearPendingChannelRecovery = async (
  tx: Transaction,
  channelId: string,
  jobId: string,
) => {
  const [job] = await tx
    .select({ recoveryState: channelJobs.recoveryState })
    .from(channelJobs)
    .where(and(eq(channelJobs.channelId, channelId), eq(channelJobs.id, jobId)));
  if (!job || job.recoveryState !== 'pending') return false;
  await tx
    .update(channelJobs)
    .set({ recoveryNextAt: null, recoveryState: null })
    .where(eq(channelJobs.id, jobId));
  await announceProjectTaskFailure(tx, channelId, jobId);
  await audit(tx, channelId, 'job_recovery_evaluated', jobId, { recoverable: false });
  return true;
};

const isNestedRecoveryNotice = async (
  tx: Transaction,
  channelId: string,
  messageId: string,
): Promise<boolean> => {
  const [request] = await tx
    .select({ metadata: channelMessages.metadata })
    .from(channelMessages)
    .where(and(eq(channelMessages.channelId, channelId), eq(channelMessages.id, messageId)))
    .limit(1);
  return !!request?.metadata?.recoveryNotice;
};

async function notifyExhaustedCommander(tx: Transaction, channelId: string, jobId: string) {
  const [channel] = await tx.select().from(channels).where(eq(channels.id, channelId));
  if (!channel) return { notified: false as const, reason: 'ineligible' as const };
  return notifyChannelRecoveryCommander(tx, channel, jobId, { automatic: true });
}

export const scheduleChannelRecovery = async (
  tx: Transaction,
  channelId: string,
  jobId: string,
  input: ScheduleChannelRecoveryInput,
): Promise<ScheduleChannelRecoveryResult> => {
  const [job] = await tx
    .select()
    .from(channelJobs)
    .where(and(eq(channelJobs.channelId, channelId), eq(channelJobs.id, jobId)));
  if (!job) throw new ChannelError('NOT_FOUND', 'Job not found');
  if (job.status !== 'failed' || job.publishedMessageId)
    return { reason: 'not_failed', state: 'skipped' };
  if (job.recoveryState === 'stopped') return { reason: 'stopped', state: 'skipped' };
  if (job.recoveryState && recoveryTerminalStates.has(job.recoveryState)) {
    const exhausted = job.recoveryState === 'exhausted';
    const notification =
      exhausted && !job.writerHeld
        ? await notifyExhaustedCommander(tx, channelId, jobId)
        : undefined;
    const commanderNotified = notification?.notified ?? false;
    if (
      exhausted &&
      notification &&
      !notification.notified &&
      notification.reason !== 'already_notified'
    )
      await announceProjectTaskFailure(tx, channelId, jobId);
    return { commanderNotified, reason: 'already_terminal', state: 'skipped' };
  }
  if (input.maxAttempts <= 0) {
    if (job.recoveryState === 'pending') {
      await tx
        .update(channelJobs)
        .set({
          ...failureFields(input.failure),
          recoveryMaxAttempts: 0,
          recoveryNextAt: null,
          recoveryState: null,
        })
        .where(eq(channelJobs.id, job.id));
      await audit(tx, channelId, 'job_recovery_evaluated', job.id, { recovery: 'disabled' });
    }
    if (!job.writerHeld) await announceProjectTaskFailure(tx, channelId, job.id);
    return { reason: 'disabled', state: 'skipped' };
  }
  if (job.writerHeld && job.recoveryState === 'scheduled')
    return { reason: 'already_scheduled', state: 'skipped' };

  const now = input.now ?? new Date();
  const attempt = job.recoveryAttempt + 1;
  const nested = await isNestedRecoveryNotice(tx, channelId, job.messageId);
  if (attempt > input.maxAttempts) {
    const [exhausted] = await tx
      .update(channelJobs)
      .set({
        ...failureFields(input.failure),
        recoveryExhaustedAt: now,
        recoveryMaxAttempts: input.maxAttempts,
        recoveryNextAt: null,
        recoveryState: 'exhausted',
      })
      .where(eq(channelJobs.id, job.id))
      .returning();
    await audit(tx, channelId, 'job_recovery_exhausted', job.id, {
      attempt: job.recoveryAttempt,
      maxAttempts: input.maxAttempts,
    });
    const notification = !job.writerHeld
      ? await notifyExhaustedCommander(tx, channelId, job.id)
      : undefined;
    const commanderNotified = notification?.notified ?? false;
    if (notification && !notification.notified && notification.reason !== 'already_notified')
      await announceProjectTaskFailure(tx, channelId, job.id);
    return {
      attempt: job.recoveryAttempt,
      commanderNotified,
      job: exhausted,
      nested,
      state: 'exhausted',
    };
  }

  const delayMs = input.delaysMs[Math.min(attempt - 1, input.delaysMs.length - 1)] ?? 0;
  if (job.writerHeld) {
    // Keep the old operation and manifest intact until physical termination is confirmed. A
    // crash between this write and releaseWriter then leaves a recoverable intent, not a lost
    // failure; releaseWriter atomically turns it into a queued delivery.
    const [scheduled] = await tx
      .update(channelJobs)
      .set({
        ...failureFields(input.failure),
        recoveryAttempt: attempt,
        recoveryExhaustedAt: null,
        recoveryMaxAttempts: input.maxAttempts,
        recoveryNextAt: new Date(now.getTime() + delayMs),
        recoveryState: 'scheduled',
        recoveryStoppedAt: null,
      })
      .where(eq(channelJobs.id, job.id))
      .returning();
    await requeueMergedRequests(tx, job);
    await audit(tx, channelId, 'job_recovery_scheduled', job.id, {
      attempt,
      delayMs,
      deviceId: scheduled.deviceId,
      model: scheduled.executionConfig?.model ?? null,
      topicId: scheduled.topicId,
      workingDirectory: scheduled.workingDirectory,
      waitingForWriter: true,
    });
    return { attempt, commanderNotified: false, delayMs, job: scheduled, state: 'scheduled' };
  }

  const [scheduled] = await tx
    .update(channelJobs)
    .set({
      acceptedAt: null,
      ask: null,
      blockedCode: null,
      blockedReason: null,
      claimedAt: null,
      draft: null,
      isolatedAt: null,
      leaseExpiresAt: null,
      leaseOwner: null,
      // Keep the failed run's topic, model, device, working directory and manifest. The claim
      // checks the topic and device again, but never substitutes a different environment.
      operationId: null,
      publicationRevoked: false,
      ...failureFields(input.failure),
      recoveryAttempt: attempt,
      recoveryExhaustedAt: null,
      recoveryMaxAttempts: input.maxAttempts,
      recoveryNextAt: new Date(now.getTime() + delayMs),
      recoveryState: 'scheduled',
      recoveryStoppedAt: null,
      status: 'queued',
    })
    .where(eq(channelJobs.id, job.id))
    .returning();
  await requeueMergedRequests(tx, job);
  await audit(tx, channelId, 'job_recovery_scheduled', job.id, {
    attempt,
    delayMs,
    deviceId: scheduled.deviceId,
    model: scheduled.executionConfig?.model ?? null,
    topicId: scheduled.topicId,
    workingDirectory: scheduled.workingDirectory,
  });
  return { attempt, commanderNotified: false, delayMs, job: scheduled, state: 'scheduled' };
};

export const exhaustChannelRecovery = async (
  tx: Transaction,
  channelId: string,
  jobId: string,
  input: {
    failure: ChannelRecoveryFailure;
    maxAttempts: number;
    now?: Date;
  },
): Promise<{ changed: boolean; commanderNotified: boolean; nested: boolean }> => {
  const [job] = await tx
    .select()
    .from(channelJobs)
    .where(and(eq(channelJobs.channelId, channelId), eq(channelJobs.id, jobId)));
  if (job?.recoveryState === 'exhausted') {
    const nested = await isNestedRecoveryNotice(tx, channelId, job.messageId);
    const notification = !job.writerHeld
      ? await notifyExhaustedCommander(tx, channelId, job.id)
      : undefined;
    const commanderNotified = notification?.notified ?? false;
    if (notification && !notification.notified && notification.reason !== 'already_notified')
      await announceProjectTaskFailure(tx, channelId, job.id);
    return { changed: false, commanderNotified, nested };
  }
  if (job?.recoveryState === 'pending' && job.recoveryAttempt <= 0) {
    const nested = await isNestedRecoveryNotice(tx, channelId, job.messageId);
    await tx
      .update(channelJobs)
      .set({
        ...failureFields(input.failure),
        recoveryMaxAttempts: input.maxAttempts,
        recoveryNextAt: null,
        recoveryState: null,
      })
      .where(eq(channelJobs.id, job.id));
    await audit(tx, channelId, 'job_recovery_evaluated', job.id, { recoverable: false });
    await announceProjectTaskFailure(tx, channelId, job.id);
    return { changed: false, commanderNotified: false, nested };
  }
  if (
    !job ||
    job.status !== 'failed' ||
    job.recoveryAttempt <= 0 ||
    job.recoveryState === 'stopped' ||
    job.recoveryState === 'succeeded'
  )
    return { changed: false, commanderNotified: false, nested: false };
  const nested = await isNestedRecoveryNotice(tx, channelId, job.messageId);
  await tx
    .update(channelJobs)
    .set({
      ...failureFields(input.failure),
      recoveryExhaustedAt: input.now ?? new Date(),
      recoveryMaxAttempts: input.maxAttempts,
      recoveryNextAt: null,
      recoveryState: 'exhausted',
    })
    .where(eq(channelJobs.id, job.id));
  await audit(tx, channelId, 'job_recovery_exhausted', job.id, {
    attempt: job.recoveryAttempt,
    maxAttempts: input.maxAttempts,
    nonRetryable: true,
  });
  const notification = !job.writerHeld
    ? await notifyExhaustedCommander(tx, channelId, job.id)
    : undefined;
  const commanderNotified = notification?.notified ?? false;
  if (notification && !notification.notified && notification.reason !== 'already_notified')
    await announceProjectTaskFailure(tx, channelId, job.id);
  return { changed: true, commanderNotified, nested };
};

const resumeFields = () => ({
  acceptedAt: null,
  ask: null,
  blockedCode: null,
  blockedReason: null,
  claimedAt: null,
  draft: null,
  isolatedAt: null,
  leaseExpiresAt: null,
  leaseOwner: null,
  // Recovery never clears topicId, executionConfig, deviceId or workingDirectory.
  operationId: null,
  publicationRevoked: false,
  recoveryExhaustedAt: null,
  recoveryNextAt: null,
  recoveryState: 'scheduled' as const,
  recoveryStoppedAt: null,
  status: 'queued' as const,
});

/** Makes a scheduled or exhausted recovery due immediately without changing its environment. */
export const continueChannelRecovery = async (
  tx: Transaction,
  channelId: string,
  jobId: string,
  requesterMemberId?: string,
): Promise<ChannelJobItem> => {
  const [job] = await tx
    .select()
    .from(channelJobs)
    .where(and(eq(channelJobs.channelId, channelId), eq(channelJobs.id, jobId)));
  if (!job) throw new ChannelError('NOT_FOUND', 'Job not found');
  if (requesterMemberId && job.requesterMemberId !== requesterMemberId)
    throw new ChannelError('FORBIDDEN', 'Only the requester or an admin can continue recovery');
  if (
    !job.recoveryState ||
    job.publishedMessageId ||
    job.status === 'running' ||
    job.writerHeld ||
    !['exhausted', 'scheduled', 'stopped'].includes(job.recoveryState)
  )
    throw new ChannelError('CONFLICT', 'This reply cannot continue recovery');

  const [continued] = await tx
    .update(channelJobs)
    .set(resumeFields())
    .where(eq(channelJobs.id, job.id))
    .returning();
  await requeueMergedRequests(tx, job);
  await audit(tx, channelId, 'job_recovery_continued', job.id, {
    attempt: job.recoveryAttempt,
    deviceId: job.deviceId,
    model: job.executionConfig?.model ?? null,
    topicId: job.topicId,
    workingDirectory: job.workingDirectory,
  });
  return continued;
};

/** Stops the next automatic attempt while leaving the failed reply and its explanation. */
export const stopChannelRecovery = async (
  tx: Transaction,
  channelId: string,
  jobId: string,
  requesterMemberId?: string,
): Promise<ChannelJobItem> => {
  const [job] = await tx
    .select()
    .from(channelJobs)
    .where(and(eq(channelJobs.channelId, channelId), eq(channelJobs.id, jobId)));
  if (!job) throw new ChannelError('NOT_FOUND', 'Job not found');
  if (requesterMemberId && job.requesterMemberId !== requesterMemberId)
    throw new ChannelError('FORBIDDEN', 'Only the requester or an admin can stop recovery');
  if (!job.recoveryState || job.publishedMessageId || job.writerHeld || job.status === 'running')
    throw new ChannelError('CONFLICT', 'Only a waiting recovery can be stopped');
  if (job.recoveryState === 'succeeded')
    throw new ChannelError('CONFLICT', 'A successful recovery cannot be stopped');
  if (job.recoveryState === 'stopped') return job;

  const [stopped] = await tx
    .update(channelJobs)
    .set({
      blockedCode: null,
      blockedReason: null,
      publicationRevoked: true,
      recoveryNextAt: null,
      recoveryState: 'stopped',
      recoveryStoppedAt: new Date(),
      status: job.status === 'queued' ? 'failed' : job.status,
    })
    .where(eq(channelJobs.id, job.id))
    .returning();
  await audit(tx, channelId, 'job_recovery_stopped', job.id, {
    attempt: job.recoveryAttempt,
  });
  return stopped;
};

const findCommander = async (
  tx: Transaction,
  channel: ChannelItem,
  job: ChannelJobItem,
  thread: ChannelThreadItem | null,
): Promise<ChannelMemberItem | undefined> => {
  const projectOwner = thread?.metadata?.projectTask?.lead;
  if (projectOwner) {
    const [member] = await tx
      .select()
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, channel.id),
          eq(channelMembers.id, projectOwner),
          eq(channelMembers.actorType, 'agent'),
          eq(channelMembers.status, 'active'),
        ),
      )
      .limit(1);
    if (member) return member;
  }

  const configured = [
    channel.metadata?.inviterAgentId,
    channel.metadata?.coordinatorAgentId,
    channelCollaborationPolicy(channel).coordinatorAgentId,
  ].filter((value): value is string => typeof value === 'string' && !!value.trim());
  for (const agentId of new Set(configured)) {
    const [member] = await tx
      .select()
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, channel.id),
          eq(channelMembers.agentId, agentId),
          eq(channelMembers.actorType, 'agent'),
          eq(channelMembers.status, 'active'),
        ),
      )
      .limit(1);
    if (member && member.id !== job.memberId) return member;
  }
};

/**
 * Wakes the Channel's coordinator about a reply whose automatic recovery stopped. One
 * deterministic request key and one timestamp guard make concurrent calls or crash retries
 * idempotent; a notice job never emits another notice, so recoveries cannot form a wake loop.
 */
export const notifyChannelRecoveryCommander = async (
  tx: Transaction,
  channel: ChannelItem,
  jobId: string,
  options: { automatic?: boolean; now?: Date } = {},
): Promise<NotifyRecoveryCommanderResult> => {
  if (channel.isDeleted || channel.status !== 'active')
    return { notified: false, reason: 'ineligible' };
  if (options.automatic) {
    const [current] = await tx
      .select({
        recoveryState: channelJobs.recoveryState,
        writerHeld: channelJobs.writerHeld,
      })
      .from(channelJobs)
      .where(and(eq(channelJobs.channelId, channel.id), eq(channelJobs.id, jobId)))
      .limit(1);
    if (!current || current.writerHeld || current.recoveryState !== 'exhausted')
      return { notified: false, reason: 'ineligible' };
  }
  const [job] = await tx
    .select()
    .from(channelJobs)
    .where(and(eq(channelJobs.channelId, channel.id), eq(channelJobs.id, jobId)));
  if (
    !job ||
    job.publishedMessageId ||
    job.writerHeld ||
    job.status === 'running' ||
    job.status === 'completed' ||
    !job.recoveryState ||
    !['active', 'exhausted', 'scheduled', 'stopped'].includes(job.recoveryState)
  )
    return { notified: false, reason: 'ineligible' };
  if (job.recoveryCommanderNotifiedAt) return { notified: false, reason: 'already_notified' };
  // A notice job must never produce another notice, even when a person asks for it. Otherwise
  // repeated failures or clicks could grow a chain of Agent-to-Agent assignments.
  if (await isNestedRecoveryNotice(tx, channel.id, job.messageId))
    return { notified: false, reason: 'nested_notice' };

  const thread = job.threadId
    ? await tx
        .select()
        .from(channelThreads)
        .where(and(eq(channelThreads.channelId, channel.id), eq(channelThreads.id, job.threadId)))
        .then((rows) => rows[0] ?? null)
    : null;
  const commander = await findCommander(tx, channel, job, thread);
  if (!commander) return { notified: false, reason: 'no_commander' };
  if (commander.id === job.memberId) return { notified: false, reason: 'same_agent' };

  const requestKey = `${CHANNEL_RECOVERY_COMMANDER_REQUEST_PREFIX}${job.id}`;
  const [existing] = await tx
    .select({ id: channelMessages.id })
    .from(channelMessages)
    .where(
      and(eq(channelMessages.channelId, channel.id), eq(channelMessages.requestKey, requestKey)),
    )
    .limit(1);
  if (existing) {
    await tx
      .update(channelJobs)
      .set({ recoveryCommanderNotifiedAt: options.now ?? new Date() })
      .where(and(eq(channelJobs.id, job.id), isNull(channelJobs.recoveryCommanderNotifiedAt)));
    return {
      commanderMemberId: commander.id,
      messageId: existing.id,
      notified: true,
    };
  }

  const [author] = await tx
    .select({ agentId: channelMembers.agentId })
    .from(channelMembers)
    .where(and(eq(channelMembers.channelId, channel.id), eq(channelMembers.id, job.memberId)))
    .limit(1);
  const authorAgentId = job.manifest?.self.agentId ?? author?.agentId;
  if (!authorAgentId) return { notified: false, reason: 'ineligible' };

  let source = '';
  const [request] = await tx
    .select({ content: channelMessages.content })
    .from(channelMessages)
    .where(eq(channelMessages.id, job.messageId))
    .limit(1);
  source = request?.content ?? '';
  const chinese = /[㐀-鿿]/u.test(source);
  const threadRef = job.threadId ? `<#${job.threadId}>` : '';
  const content = chinese
    ? `@${commander.name ?? '指挥官'} 自动恢复已连续失败 ${job.recoveryAttempt} 次，请接管这条异常回复${threadRef ? `：${threadRef}` : '。'}`
    : `@${commander.name ?? 'Coordinator'} Automatic recovery failed after ${job.recoveryAttempt} attempts. Please take over this reply${threadRef ? `: ${threadRef}` : '.'}`;

  const message = await appendMessage(tx, {
    agentId: authorAgentId,
    channelId: channel.id,
    content,
    mentions: [commander.id],
    metadata: {
      recoveryNotice: {
        attempt: job.recoveryAttempt,
        automatic: !!options.automatic,
        jobId: job.id,
      },
    },
    requestKey,
    routingStatus: 'reply',
    threadId: null,
  });
  await deliver(tx, message, [commander], job.requesterMemberId);
  await tx
    .update(channelJobs)
    .set({ recoveryCommanderNotifiedAt: options.now ?? new Date() })
    .where(eq(channelJobs.id, job.id));
  await audit(tx, channel.id, 'job_recovery_commander_notified', job.id, {
    attempt: job.recoveryAttempt,
    commanderMemberId: commander.id,
    messageId: message.id,
  });
  return {
    commanderMemberId: commander.id,
    messageId: message.id,
    notified: true,
  };
};
