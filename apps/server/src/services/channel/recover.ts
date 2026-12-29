// Registers the in-process runner for a sweep that runs before any Channel request.
import './ChannelCoordinator';

import type { LobeChatDatabase } from '@lobechat/database';
import { and, asc, eq, lt, min, or, sql } from 'drizzle-orm';
import pMap from 'p-map';

import { PROJECT_LEARNING_CLOSE_EVENT } from '@/database/repositories/channel';
import { channelAudit, channelJobs, channelMessages } from '@/database/schemas';

import { projectLearningFlags } from './projectLearning/policy';
import { wakeChannel } from './queue';

/** Bounded outbox recovery, invoked by the existing runtime recovery sweep. Never replays a run. */
export const recoverChannels = async (db: LobeChatDatabase) => {
  const cutoff = new Date(Date.now() - 60_000);
  const [jobs, routing, learning] = await Promise.all([
    db
      .select({ channelId: channelJobs.channelId })
      .from(channelJobs)
      .where(
        and(
          lt(channelJobs.updatedAt, cutoff),
          or(
            eq(channelJobs.status, 'queued'),
            eq(channelJobs.status, 'running'),
            eq(channelJobs.writerHeld, true),
            eq(channelJobs.recoveryState, 'pending'),
          ),
        ),
      )
      .groupBy(channelJobs.channelId)
      .orderBy(asc(min(channelJobs.updatedAt)))
      .limit(50),
    db
      .select({ channelId: channelMessages.channelId })
      .from(channelMessages)
      .where(
        and(
          lt(channelMessages.createdAt, cutoff),
          or(
            eq(channelMessages.routingStatus, 'pending'),
            and(
              eq(channelMessages.routingStatus, 'reply'),
              sql`${channelMessages.metadata}->>'mentionDelivery' = 'pending'`,
            ),
          ),
        ),
      )
      .groupBy(channelMessages.channelId)
      .orderBy(asc(min(channelMessages.createdAt)))
      .limit(50),
    projectLearningFlags().extraction
      ? db
          .select({ channelId: channelAudit.channelId })
          .from(channelAudit)
          .where(
            and(
              lt(channelAudit.createdAt, cutoff),
              eq(channelAudit.event, PROJECT_LEARNING_CLOSE_EVENT),
              sql`${channelAudit.details}->>'state' = 'pending'`,
            ),
          )
          .groupBy(channelAudit.channelId)
          .orderBy(asc(min(channelAudit.createdAt)))
          .limit(50)
      : Promise.resolve([]),
  ]);
  const ids = [...new Set([...jobs, ...routing, ...learning].map((row) => row.channelId))];
  // Try every wakeup even when one fails, then report the failure once.
  let failed = false;
  await pMap(
    ids,
    async (id) => {
      try {
        await wakeChannel(id);
      } catch (error) {
        failed = true;
        console.error('[channel:recover]', id, error);
      }
    },
    { concurrency: 10 },
  );
  if (failed) throw new Error('Channel recovery could not enqueue every wakeup');
};
