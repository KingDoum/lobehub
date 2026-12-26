import type { AgentOperationStatus, ChannelJobStatus } from '@lobechat/types';
import { and, eq, inArray } from 'drizzle-orm';

import type { ChannelJobItem } from '../../schemas';
import { agentOperations, channelJobs } from '../../schemas';
import type { Transaction } from '../../type';
import { audit } from './transaction';

/** Operation statuses a channel transition may still advance. */
export const LIVE_OPERATION_STATUSES: AgentOperationStatus[] = [
  'idle',
  'running',
  'waiting_for_async_tool',
  'waiting_for_client',
  'waiting_for_human',
];

/** Only in-flight operations can advance; runtime-owned metrics and trace remain untouched. */
export const advanceOperation = async (
  tx: Transaction,
  job: ChannelJobItem,
  status: AgentOperationStatus,
  /** A bare message, or one with the category a client explains in the viewer's language. */
  error?: string | { message: string; type?: string },
) => {
  if (!job.operationId) return;

  await tx
    .update(agentOperations)
    .set({
      status,
      ...(status === 'running' ? { startedAt: new Date() } : { completedAt: new Date() }),
      ...(error && { error: typeof error === 'string' ? { message: error } : error }),
    })
    .where(
      and(
        eq(agentOperations.id, job.operationId),
        inArray(agentOperations.status, LIVE_OPERATION_STATUSES),
      ),
    );
};

/** Current status of the job's operation, or undefined once the operation is gone. */
export const operationStatus = async (
  tx: Transaction,
  job: ChannelJobItem,
): Promise<AgentOperationStatus | undefined> => {
  if (!job.operationId) return;

  const [operation] = await tx
    .select({ status: agentOperations.status })
    .from(agentOperations)
    .where(eq(agentOperations.id, job.operationId));
  return operation?.status;
};

/** Job statuses a stop, failure or isolation still settles. */
export const OPEN_JOB_STATUSES = ['queued', 'running'] as const;

export const isOpenJob = (job: ChannelJobItem) =>
  (OPEN_JOB_STATUSES as readonly string[]).includes(job.status);

/**
 * Logically isolates a writer whose termination stayed unconfirmed (INC-049). Its
 * publication is revoked and an open job is settled as failed, so the member can run again.
 * It never claims the process stopped: `writerHeld` stays set until physical confirmation,
 * and the device directory stays locked until then.
 */
export const isolateWriter = async (tx: Transaction, job: ChannelJobItem, reason: string) => {
  if (!job.writerHeld || job.isolatedAt) return false;

  await tx
    .update(channelJobs)
    .set({
      isolatedAt: new Date(),
      publicationRevoked: true,
      ...(isOpenJob(job) && { status: 'failed' as const }),
    })
    .where(eq(channelJobs.id, job.id));
  await advanceOperation(tx, job, 'abandoned', reason);
  await audit(tx, job.channelId, 'execution_isolated', job.id, { reason, status: job.status });

  return true;
};

/**
 * How a job ends once its writer is physically released.
 *
 * - Published: completed.
 * - Failed (including an unknown execution or isolation): stays failed; nothing publishes. An
 *   unknown execution is never redelivered.
 * - Revoked (stopped or isolated): an open job is cancelled.
 * - Accepted draft not yet published: still running, so a retried publish can finish it.
 * - Stayed silent (a `followup` wake answered with `NO_REPLY`): stays silent, like a reply.
 * - Anything else ended without a reply: failed.
 */
export const releaseOutcome = (
  job: ChannelJobItem,
): {
  error?: string;
  job?: Extract<ChannelJobStatus, 'cancelled' | 'failed'>;
  operation: AgentOperationStatus;
  revoke: boolean;
} => {
  if (job.publishedMessageId || job.status === 'silent')
    return { operation: 'done', revoke: false };
  if (job.status === 'failed') return { job: 'failed', operation: 'error', revoke: true };
  if (job.publicationRevoked) return { job: 'cancelled', operation: 'interrupted', revoke: true };
  if (job.acceptedAt && job.draft !== null) return { operation: 'done', revoke: false };

  return {
    error: 'The run ended without a reply',
    job: 'failed',
    operation: 'error',
    revoke: true,
  };
};
