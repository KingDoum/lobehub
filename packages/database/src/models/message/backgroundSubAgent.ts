import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { agentOperations, files, messagePlugins, messages, messagesFiles } from '../../schemas';
import { buildWorkspaceWhere } from '../../utils/workspace';
import { nonNull } from '../utils/rows';
import { MessageScope } from './scope';

/**
 * Bookkeeping of background sub-agent calls (`callSubAgent` / `callAgent` with
 * `runInBackground`): which are still running, and which finished results are
 * waiting to be handed to their parent agent.
 */
export class MessageBackgroundSubAgentQueries extends MessageScope {
  /** Callback ids present when a new run snapshots its topic history. */
  listUnconsumedBackgroundSubAgentCallbackIds = async (topicId: string): Promise<string[]> => {
    const rows = await this.db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.topicId, topicId),
          sql`${messages.metadata}->'subAgentCallback' is not null`,
          sql`${messages.metadata}->'subAgentCallback'->>'consumedByOperationId' is null`,
          this.ownership(),
        ),
      )
      .orderBy(asc(messages.createdAt), asc(messages.id));
    return rows.map((row) => row.id);
  };

  /**
   * Called by an execution worker after it owns a step. The operation row's
   * prepared callback ids are converted into proof that this run started with
   * them in its durable context.
   */
  consumeBackgroundSubAgentCallbacksForOperation = async (operationId: string): Promise<void> => {
    const [operation] = await this.db
      .select({ metadata: agentOperations.metadata })
      .from(agentOperations)
      .where(
        and(
          eq(agentOperations.id, operationId),
          inArray(agentOperations.status, [
            'running',
            'waiting_for_human',
            'waiting_for_async_tool',
            'waiting_for_client',
            'done',
          ]),
          sql`coalesce(${agentOperations.error}->>'type', '') != 'QueueDispatchRejected'`,
          buildWorkspaceWhere(
            { userId: this.userId, workspaceId: this.workspaceId },
            agentOperations,
          ),
        ),
      );
    const callbackIds = operation?.metadata?.backgroundSubAgentCallbackIds;
    if (!Array.isArray(callbackIds) || callbackIds.length === 0) return;

    await this.db
      .update(messages)
      .set({
        metadata: sql`jsonb_set(
          coalesce(${messages.metadata}, '{}'::jsonb),
          '{subAgentCallback,consumedByOperationId}',
          to_jsonb(${operationId}::text),
          true
        )`,
      })
      .where(
        and(
          inArray(
            messages.id,
            callbackIds.filter((id): id is string => typeof id === 'string'),
          ),
          sql`${messages.metadata}->'subAgentCallback' is not null`,
          sql`${messages.metadata}->'subAgentCallback'->>'consumedByOperationId' is null`,
          this.ownership(),
        ),
      );
  };

  /** Verify the completed operation really persisted an owned assistant result. */
  hasPersistedBackgroundSubAgentResult = async (params: {
    assistantMessageId?: string;
    operationId: string;
  }): Promise<boolean> => {
    if (!params.assistantMessageId) return false;
    const [operation] = await this.db
      .select({ topicId: agentOperations.topicId })
      .from(agentOperations)
      .where(
        and(
          eq(agentOperations.id, params.operationId),
          buildWorkspaceWhere(
            { userId: this.userId, workspaceId: this.workspaceId },
            agentOperations,
          ),
        ),
      );
    if (!operation?.topicId) return false;

    const [assistant] = await this.db
      .select({ content: messages.content })
      .from(messages)
      .where(
        and(
          eq(messages.id, params.assistantMessageId),
          eq(messages.topicId, operation.topicId),
          eq(messages.role, 'assistant'),
          sql`${messages.metadata}->>'operationId' = ${params.operationId}`,
          this.ownership(),
        ),
      );
    if (!assistant) return false;
    if (assistant.content?.trim()) return true;

    const [attachment] = await this.db
      .select({ id: messagesFiles.fileId })
      .from(messagesFiles)
      .innerJoin(
        files,
        and(
          eq(files.id, messagesFiles.fileId),
          buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, files),
        ),
      )
      .where(eq(messagesFiles.messageId, params.assistantMessageId))
      .limit(1);
    return Boolean(attachment);
  };

  /**
   * Background sub-agent calls in a topic — tool rows whose `state.background`
   * is set (`callSubAgent` / `callAgent` with `runInBackground`; only their
   * runner writes the flag).
   *
   * - `running`: the sub-agent has not reported back yet (`state.status` is
   *   `pending`). Used to cap how many run at once.
   * - `undelivered`: it finished (`completed` / `error`) but its result has not
   *   been handed to the parent yet (`state.deliveredAt` unset), oldest first.
   */
  listBackgroundSubAgentCalls = async (params: {
    scope: 'running' | 'undelivered';
    topicId: string;
  }): Promise<
    {
      agentId: string | null;
      arguments: string | null;
      id: string;
      state: Record<string, any>;
      threadId: string | null;
    }[]
  > => {
    const statusCondition =
      params.scope === 'running'
        ? sql`${messagePlugins.state}->>'status' = 'pending'`
        : and(
            sql`${messagePlugins.state}->>'status' in ('completed', 'error')`,
            sql`not coalesce(jsonb_exists(${messagePlugins.state}, 'deliveredAt'), false)`,
            sql`not coalesce(jsonb_exists(${messagePlugins.state}, 'deliveryFailedAt'), false)`,
            sql`not coalesce(jsonb_exists(${messagePlugins.state}, 'deliveryRejectedAt'), false)`,
          );

    const rows = await this.db
      .select({
        agentId: messages.agentId,
        arguments: messagePlugins.arguments,
        id: messages.id,
        state: messagePlugins.state,
        threadId: messages.threadId,
      })
      .from(messagePlugins)
      .innerJoin(messages, eq(messagePlugins.id, messages.id))
      .where(
        and(
          eq(messages.topicId, params.topicId),
          sql`coalesce(${messagePlugins.state}->>'background', '') = 'true'`,
          statusCondition,
          this.ownership(),
          this.pluginsOwnership(),
        ),
      )
      .orderBy(asc(messages.createdAt), asc(messages.id));

    // The WHERE clause requires `state->>'background' = 'true'`, so `state` is never NULL.
    return rows.map((row) => ({
      ...row,
      state: nonNull(row.state, 'message_plugins.state') as Record<string, any>,
    }));
  };

  /**
   * Lease finished results to one delivery worker. The lease expires after a
   * crash; a successful handoff is recorded separately with
   * {@link completeBackgroundSubAgentDelivery}. Keeping the claim distinct
   * from delivery is what makes an interrupted handoff recoverable.
   *
   * At the retry limit the row is still claimed once more: the worker must
   * inspect its deterministic operation before deciding that it never started.
   */
  claimBackgroundSubAgentDelivery = async (
    ids: string[],
    params: {
      leaseUntil: string;
      maxAttempts: number;
      now: string;
      operationGeneration?: number;
      operationId: string;
      ownerId: string;
    },
  ): Promise<{ attempts: number; exhausted: boolean; id: string }[]> => {
    if (ids.length === 0) return [];

    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: messagePlugins.id, state: messagePlugins.state })
        .from(messagePlugins)
        .where(and(inArray(messagePlugins.id, ids), this.pluginsOwnership()))
        .for('update', { skipLocked: true });
      const now = Date.parse(params.now);
      const claimed: { attempts: number; exhausted: boolean; id: string }[] = [];

      for (const row of rows) {
        const state = (row.state ?? {}) as Record<string, any>;
        if (
          state.deliveredAt ||
          state.cancelSuppressed ||
          state.deliveryFailedAt ||
          state.deliveryRejectedAt
        ) {
          continue;
        }

        const delivery = (state.delivery ?? {}) as Record<string, any>;
        if (delivery.leaseUntil && Date.parse(delivery.leaseUntil) > now) continue;
        if (delivery.nextAttemptAt && Date.parse(delivery.nextAttemptAt) > now) continue;

        const observing = delivery.awaitingOperationId === params.operationId;
        const previousAttempts = Math.max(0, Number(delivery.attempts) || 0);
        const exhausted = previousAttempts >= params.maxAttempts;
        const attempts = observing || exhausted ? previousAttempts : previousAttempts + 1;
        await tx
          .update(messagePlugins)
          .set({
            state: {
              ...state,
              delivery: {
                ...delivery,
                attempts,
                leaseUntil: params.leaseUntil,
                operationGeneration: params.operationGeneration,
                operationId: params.operationId,
                ownerId: params.ownerId,
                nextAttemptAt: undefined,
              },
            },
          })
          .where(and(eq(messagePlugins.id, row.id), this.pluginsOwnership()));
        claimed.push({ attempts, exhausted, id: row.id });
      }

      return claimed;
    });
  };

  /** Make a recoverable failure due after its backoff. */
  retryBackgroundSubAgentDelivery = async (
    ids: string[],
    ownerId: string,
    params: {
      error: string;
      maxAttempts: number;
      nextOperationId?: string;
      nextAttemptAt: string;
    },
  ): Promise<'failed' | 'retry'> => {
    const outcomes: ('failed' | 'retry')[] = [];
    await this.updateOwnedDeliveries(ids, ownerId, (state, delivery) => {
      const exhausted = Number(delivery.attempts) >= params.maxAttempts;
      outcomes.push(exhausted ? 'failed' : 'retry');
      return {
        ...state,
        ...(exhausted ? { deliveryFailedAt: new Date().toISOString() } : {}),
        delivery: {
          ...delivery,
          awaitingOperationId: undefined,
          executionClaimedBy: undefined,
          executionStartedBy: undefined,
          lastError: params.error,
          leaseUntil: undefined,
          observationPaused: false,
          observationDeadlineAt: undefined,
          observationRemainingMs: undefined,
          operationGeneration: params.nextOperationId
            ? Math.max(1, Number(delivery.operationGeneration) || 1) + 1
            : delivery.operationGeneration,
          operationId: params.nextOperationId ?? delivery.operationId,
          nextAttemptAt: exhausted ? undefined : params.nextAttemptAt,
          ownerId: undefined,
        },
      };
    });
    const outcome = outcomes.includes('failed') ? 'failed' : 'retry';
    if (outcome === 'failed') {
      // The result is already in the conversation; surface the failed wake on
      // its tool card as well as in durable state.
      await this.db
        .update(messagePlugins)
        .set({
          error: {
            code: 'BACKGROUND_SUB_AGENT_FOLLOWUP_FAILED',
            message: params.error,
          },
        })
        .where(and(inArray(messagePlugins.id, ids), this.pluginsOwnership()));
    }
    return outcome;
  };

  /** The parent operation exists (or ran); this result must never start another. */
  completeBackgroundSubAgentDelivery = async (ids: string[], ownerId: string): Promise<void> => {
    const at = new Date().toISOString();
    await this.updateOwnedDeliveries(ids, ownerId, (state, delivery) => ({
      ...state,
      deliveredAt: at,
      delivery: {
        ...delivery,
        awaitingOperationId: undefined,
        executionClaimedBy: undefined,
        executionStartedBy: undefined,
        leaseUntil: undefined,
        nextAttemptAt: undefined,
        observationPaused: false,
        observationDeadlineAt: undefined,
        observationRemainingMs: undefined,
        ownerId: undefined,
      },
    }));
  };

  /**
   * Queue accepted the operation. Subsequent claims are observations: they
   * wait for proof that the run read its callback, or for a terminal state
   * that proves it did not.
   */
  awaitBackgroundSubAgentDelivery = async (
    ids: string[],
    ownerId: string,
    params: { nextAttemptAt: string; observationDeadlineAt: string },
  ): Promise<void> => {
    await this.updateOwnedDeliveries(ids, ownerId, (state, delivery) => ({
      ...state,
      delivery: {
        ...delivery,
        awaitingOperationId: delivery.operationId,
        leaseUntil: undefined,
        nextAttemptAt: params.nextAttemptAt,
        observationPaused: false,
        observationDeadlineAt: delivery.observationDeadlineAt ?? params.observationDeadlineAt,
        observationRemainingMs: undefined,
        ownerId: undefined,
      },
    }));
  };

  /** Park the observation clock while the operation waits for a human approval. */
  pauseBackgroundSubAgentDelivery = async (
    ids: string[],
    ownerId: string,
    params: { nextAttemptAt: string; remainingMs: number },
  ): Promise<void> => {
    await this.updateOwnedDeliveries(ids, ownerId, (state, delivery) => ({
      ...state,
      delivery: {
        ...delivery,
        leaseUntil: undefined,
        nextAttemptAt: params.nextAttemptAt,
        observationDeadlineAt: undefined,
        observationPaused: true,
        observationRemainingMs: params.remainingMs,
        ownerId: undefined,
      },
    }));
  };

  /** Atomically grant the one worker that may invoke the reserved parent operation. */
  authorizeBackgroundSubAgentDeliveryStart = async (
    ids: string[],
    ownerId: string,
    operationId: string,
  ): Promise<boolean> => {
    if (ids.length === 0) return false;
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: messagePlugins.id, state: messagePlugins.state })
        .from(messagePlugins)
        .where(and(inArray(messagePlugins.id, ids), this.pluginsOwnership()))
        .for('update');
      if (rows.length !== ids.length) return false;

      for (const row of rows) {
        const state = (row.state ?? {}) as Record<string, any>;
        const delivery = (state.delivery ?? {}) as Record<string, any>;
        if (
          state.deliveredAt ||
          state.deliveryRejectedAt ||
          state.deliveryFailedAt ||
          state.cancelSuppressed ||
          delivery.ownerId !== ownerId ||
          delivery.executionStartedBy
        ) {
          return false;
        }
      }

      for (const row of rows) {
        const state = (row.state ?? {}) as Record<string, any>;
        await tx
          .update(messagePlugins)
          .set({
            state: {
              ...state,
              delivery: {
                ...state.delivery,
                executionClaimedBy: operationId,
              },
            },
          })
          .where(and(eq(messagePlugins.id, row.id), this.pluginsOwnership()));
      }
      return true;
    });
  };

  /**
   * Execution entry re-check. A cancel committed before this lock makes the
   * reserved operation refuse to start; once this succeeds, start is linearized.
   */
  authorizeBackgroundSubAgentDeliveryExecution = async (operationId: string): Promise<boolean> => {
    const [operation] = await this.db
      .select({ metadata: agentOperations.metadata })
      .from(agentOperations)
      .where(
        and(
          eq(agentOperations.id, operationId),
          buildWorkspaceWhere(
            { userId: this.userId, workspaceId: this.workspaceId },
            agentOperations,
          ),
        ),
      );
    const callIds = (
      operation?.metadata?.backgroundSubAgentDelivery as { callIds?: unknown } | undefined
    )?.callIds;
    if (!operation) return !operationId.startsWith('op_bg_');
    if (operation.metadata?.backgroundSubAgentDelivery == null) {
      return !operationId.startsWith('op_bg_');
    }
    if (!Array.isArray(callIds)) return false;
    const ids = callIds.filter((id): id is string => typeof id === 'string');
    if (ids.length === 0) return false;

    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: messagePlugins.id, state: messagePlugins.state })
        .from(messagePlugins)
        .where(and(inArray(messagePlugins.id, ids), this.pluginsOwnership()))
        .for('update');
      if (rows.length !== ids.length) return false;

      const allowed = rows.every((row) => {
        const state = (row.state ?? {}) as Record<string, any>;
        return (
          !state.deliveredAt &&
          !state.deliveryRejectedAt &&
          !state.deliveryFailedAt &&
          !state.cancelSuppressed &&
          state.delivery?.executionClaimedBy === operationId
        );
      });
      if (!allowed) return false;

      for (const row of rows) {
        const state = (row.state ?? {}) as Record<string, any>;
        await tx
          .update(messagePlugins)
          .set({
            state: {
              ...state,
              delivery: {
                ...state.delivery,
                executionStartedBy: operationId,
              },
            },
          })
          .where(and(eq(messagePlugins.id, row.id), this.pluginsOwnership()));
      }
      return true;
    });
  };

  /** Stop observing a result whose execution outcome cannot be proven safely. */
  failUnknownBackgroundSubAgentDelivery = async (
    ids: string[],
    ownerId: string,
    params: { error: string },
  ): Promise<void> => {
    const at = new Date().toISOString();
    await this.updateOwnedDeliveries(ids, ownerId, (state, delivery) => ({
      ...state,
      delivery: {
        ...delivery,
        awaitingOperationId: undefined,
        executionClaimedBy: undefined,
        executionStartedBy: undefined,
        lastError: params.error,
        leaseUntil: undefined,
        nextAttemptAt: undefined,
        observationPaused: false,
        observationDeadlineAt: undefined,
        observationRemainingMs: undefined,
        ownerId: undefined,
      },
      deliveryFailedAt: at,
    }));
    await this.db
      .update(messagePlugins)
      .set({
        error: {
          code: 'BACKGROUND_SUB_AGENT_RECOVERY_UNKNOWN',
          message: params.error,
        },
      })
      .where(and(inArray(messagePlugins.id, ids), this.pluginsOwnership()));
  };

  /** Close a follow-up whose approval was explicitly rejected; never wake again. */
  rejectBackgroundSubAgentDelivery = async (ids: string[], ownerId: string): Promise<void> => {
    const at = new Date().toISOString();
    await this.updateOwnedDeliveries(ids, ownerId, (state, delivery) => ({
      ...state,
      deliveryRejectedAt: at,
      delivery: {
        ...delivery,
        awaitingOperationId: undefined,
        executionClaimedBy: undefined,
        executionStartedBy: undefined,
        leaseUntil: undefined,
        nextAttemptAt: undefined,
        observationPaused: false,
        observationDeadlineAt: undefined,
        observationRemainingMs: undefined,
        ownerId: undefined,
      },
    }));
    await this.db
      .update(messagePlugins)
      .set({
        error: {
          code: 'BACKGROUND_SUB_AGENT_APPROVAL_REJECTED',
          message: 'The follow-up was not started because its approval was rejected.',
        },
      })
      .where(and(inArray(messagePlugins.id, ids), this.pluginsOwnership()));
  };

  /** `cancelSubAgent` suppresses a still-running call before interrupting it. */
  suppressBackgroundSubAgentDelivery = async (
    ids: string[],
    deliveredAt: string,
  ): Promise<string[]> => {
    if (ids.length === 0) return [];

    const claimed = await this.db
      .update(messagePlugins)
      .set({
        state: sql`coalesce(${messagePlugins.state}, '{}'::jsonb) || ${JSON.stringify({
          cancelSuppressed: true,
          deliveredAt,
        })}::jsonb`,
      })
      .where(
        and(
          inArray(messagePlugins.id, ids),
          sql`not coalesce(jsonb_exists(${messagePlugins.state}, 'deliveredAt'), false)`,
          this.pluginsOwnership(),
        ),
      )
      .returning({ id: messagePlugins.id });

    return claimed.map((row) => row.id);
  };

  /**
   * Hand back only the claims `cancelSubAgent` made, and return their ids. A
   * row a real delivery claimed afterwards keeps its claim, so the stopped
   * run's cancel and its completion can both call this without delivering an
   * answer twice.
   */
  releaseCancelSuppressedDelivery = async (ids: string[]): Promise<string[]> => {
    if (ids.length === 0) return [];

    const released = await this.db
      .update(messagePlugins)
      .set({ state: sql`${messagePlugins.state} - 'deliveredAt' - 'cancelSuppressed'` })
      .where(
        and(
          inArray(messagePlugins.id, ids),
          sql`coalesce(jsonb_exists(${messagePlugins.state}, 'cancelSuppressed'), false)`,
          this.pluginsOwnership(),
        ),
      )
      .returning({ id: messagePlugins.id });

    return released.map((row) => row.id);
  };

  private updateOwnedDeliveries = async (
    ids: string[],
    ownerId: string,
    update: (state: Record<string, any>, delivery: Record<string, any>) => Record<string, any>,
  ): Promise<void> => {
    if (ids.length === 0) return;

    await this.db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: messagePlugins.id, state: messagePlugins.state })
        .from(messagePlugins)
        .where(and(inArray(messagePlugins.id, ids), this.pluginsOwnership()))
        .for('update');

      for (const row of rows) {
        const state = (row.state ?? {}) as Record<string, any>;
        const delivery = (state.delivery ?? {}) as Record<string, any>;
        if (delivery.ownerId !== ownerId) continue;
        await tx
          .update(messagePlugins)
          .set({ state: update(state, delivery) })
          .where(and(eq(messagePlugins.id, row.id), this.pluginsOwnership()));
      }
    });
  };
}
