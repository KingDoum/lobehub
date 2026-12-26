import type { LobeChatDatabase } from '@lobechat/database';
import { and, eq, isNotNull, or, sql } from 'drizzle-orm';

import { messagePlugins, messages } from '@/database/schemas';

const RECOVERY_BATCH_SIZE = 20;

/**
 * Re-enter delivery for topics whose background result has no live worker.
 * The per-result database lease makes overlapping sweeps harmless.
 */
export const recoverBackgroundSubAgentDeliveries = async (
  db: LobeChatDatabase,
  now = new Date(),
): Promise<{ topics: number }> => {
  const scopes = await db
    .selectDistinct({
      topicId: messages.topicId,
      userId: messages.userId,
      workspaceId: messages.workspaceId,
    })
    .from(messagePlugins)
    .innerJoin(messages, eq(messagePlugins.id, messages.id))
    .where(
      and(
        isNotNull(messages.topicId),
        sql`coalesce(${messagePlugins.state}->>'background', '') = 'true'`,
        sql`${messagePlugins.state}->>'status' in ('completed', 'error')`,
        sql`not coalesce(jsonb_exists(${messagePlugins.state}, 'deliveredAt'), false)`,
        sql`not coalesce(jsonb_exists(${messagePlugins.state}, 'deliveryFailedAt'), false)`,
        sql`not coalesce(jsonb_exists(${messagePlugins.state}, 'deliveryRejectedAt'), false)`,
        sql`not coalesce(jsonb_exists(${messagePlugins.state}, 'cancelSuppressed'), false)`,
        or(
          sql`${messagePlugins.state}->'delivery'->>'leaseUntil' is null`,
          sql`${messagePlugins.state}->'delivery'->>'leaseUntil' <= ${now.toISOString()}`,
        ),
        or(
          sql`${messagePlugins.state}->'delivery'->>'nextAttemptAt' is null`,
          sql`${messagePlugins.state}->'delivery'->>'nextAttemptAt' <= ${now.toISOString()}`,
        ),
      ),
    )
    .limit(RECOVERY_BATCH_SIZE);

  let topics = 0;
  if (scopes.length === 0) return { topics };
  const { AiAgentService } = await import('./index');
  for (const scope of scopes) {
    if (!scope.topicId) continue;
    const service = new AiAgentService(db, scope.userId, {
      workspaceId: scope.workspaceId ?? undefined,
    });
    await service.deliverBackgroundSubAgentResults({ topicId: scope.topicId });
    topics += 1;
  }

  return { topics };
};
