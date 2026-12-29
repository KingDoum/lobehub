import { and, asc, eq } from 'drizzle-orm';

import { channelJobs } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { ChannelError } from './error';
import { ChannelRepository } from './index';
import {
  clearPendingChannelRecovery,
  continueChannelRecovery,
  exhaustChannelRecovery,
  notifyChannelRecoveryCommander,
  scheduleChannelRecovery,
  stopChannelRecovery,
} from './recovery';
import { withChannelLock } from './transaction';

/** Requester/admin actions on one recovery, using the Channel membership boundary. */
export class ChannelRecoveryRepository {
  private readonly channels: ChannelRepository;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string | null) {
    this.channels = new ChannelRepository(db, userId, workspaceId);
  }

  continueRecovery = (channelId: string, jobId: string) =>
    this.channels.write(channelId, (tx, { member }) =>
      continueChannelRecovery(
        tx,
        channelId,
        jobId,
        member.role === 'admin' || member.role === 'owner' ? undefined : member.id,
      ),
    );

  stopRecovery = (channelId: string, jobId: string) =>
    this.channels.write(channelId, (tx, { member }) =>
      stopChannelRecovery(
        tx,
        channelId,
        jobId,
        member.role === 'admin' || member.role === 'owner' ? undefined : member.id,
      ),
    );

  notifyRecoveryCommander = (channelId: string, jobId: string) =>
    this.channels.write(channelId, async (tx, { channel, member }) => {
      const [job] = await tx
        .select({ requesterMemberId: channelJobs.requesterMemberId })
        .from(channelJobs)
        .where(and(eq(channelJobs.channelId, channelId), eq(channelJobs.id, jobId)))
        .limit(1);
      if (!job) throw new ChannelError('NOT_FOUND', 'Job not found');
      if (member.role !== 'admin' && member.role !== 'owner' && job.requesterMemberId !== member.id)
        throw new ChannelError(
          'FORBIDDEN',
          'Only the requester or an admin can notify the commander',
        );
      return notifyChannelRecoveryCommander(tx, channel, jobId);
    });
}

/**
 * Persistence for automatic recovery. Kept apart from ChannelExecutionRepository so the
 * execution module stays below its source-file limit.
 */
export class ChannelRecoveryExecutionRepository {
  constructor(private readonly db: LobeChatDatabase) {}

  scheduleRecovery = (
    channelId: string,
    jobId: string,
    input: Parameters<typeof scheduleChannelRecovery>[3],
  ) =>
    withChannelLock(this.db, channelId, (tx) =>
      scheduleChannelRecovery(tx, channelId, jobId, input),
    );

  exhaustRecovery = (
    channelId: string,
    jobId: string,
    input: Parameters<typeof exhaustChannelRecovery>[3],
  ) =>
    withChannelLock(this.db, channelId, (tx) =>
      exhaustChannelRecovery(tx, channelId, jobId, input),
    );

  notifyRecoveryCommander = (
    channelId: string,
    jobId: string,
    options?: Parameters<typeof notifyChannelRecoveryCommander>[3],
  ) =>
    withChannelLock(this.db, channelId, (tx, channel) =>
      notifyChannelRecoveryCommander(tx, channel, jobId, options),
    );

  /** Failed releases whose recovery classification may have been interrupted before reporting. */
  pendingEvaluations = (channelId: string) =>
    this.db
      .select({ id: channelJobs.id })
      .from(channelJobs)
      .where(
        and(
          eq(channelJobs.channelId, channelId),
          eq(channelJobs.recoveryState, 'pending'),
          eq(channelJobs.writerHeld, false),
        ),
      )
      .orderBy(asc(channelJobs.updatedAt))
      .limit(100);

  clearPendingEvaluation = (channelId: string, jobId: string) =>
    withChannelLock(this.db, channelId, (tx) => clearPendingChannelRecovery(tx, channelId, jobId));
}
