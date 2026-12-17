import { createHash, randomUUID } from 'node:crypto';

import type { ExecAgentResult, UserInterventionConfig } from '@lobechat/types';
import { isAgentOperationInFlight, RequestTrigger } from '@lobechat/types';
import debug from 'debug';

import type { AgentOperationModel } from '@/database/models/agentOperation';
import type { MessageModel } from '@/database/models/message';
import type { TopicModel } from '@/database/models/topic';

import type { InternalExecAgentParams } from './types';

const log = debug('lobe-server:ai-agent:background-sub-agent');

/** Long enough to cover operation preparation without permitting a live worker to be stolen. */
export const BACKGROUND_DELIVERY_LEASE_MS = 5 * 60_000;
export const BACKGROUND_DELIVERY_MAX_ATTEMPTS = 8;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 60 * 60_000;

/**
 * Background sub-agents (`callSubAgent` / `callAgent` with `runInBackground`)
 * report to a parent that did not wait for them. A finished one stores its
 * answer on its placeholder (see `AgentRuntimeService.completeSubAgentBridge`);
 * this module hands those answers back to the conversation.
 *
 * Each answer lands on the conversation's main line as a user message whose
 * sender is the sub-agent (`metadata.subAgentCallback`) — the chat shows the
 * sub-agent speaking, the model reads it wrapped as `<sub_agent_result>` — and
 * the parent agent then runs off that history.
 *
 * It runs when a background sub-agent finishes and whenever a run of the topic
 * settles, so an answer that arrives mid-turn is delivered once that turn ends
 * — the parent is never interrupted, and never waits on a result it chose not
 * to wait for. Results are leased together and assigned one durable operation
 * id before any external work. Recovery inspects that operation instead of
 * guessing whether a lost call started it; callback row ids are derived from
 * the calls, so retries do not repeat the visible answers.
 */

export interface BackgroundSubAgentResult {
  /** The background call's placeholder tool message. */
  callId: string;
  result: string;
  sender: { agentId?: string; name: string };
  status: 'completed' | 'error';
  /** The sub-agent's isolation thread. */
  threadId: string;
}

export interface BackgroundSubAgentDeliveryDeps {
  agentOperationModel: Pick<
    AgentOperationModel,
    'findById' | 'findBackgroundCallbackConsumer' | 'reserveBackgroundSubAgentDelivery'
  >;
  /**
   * Append one callback message per result to the topic's main line, in order,
   * skipping any that already exist; returns the id of the line's last message.
   */
  appendResultMessages: (params: {
    agentId: string;
    results: BackgroundSubAgentResult[];
    topicId: string;
  }) => Promise<string | undefined>;
  execAgent: (params: InternalExecAgentParams) => Promise<ExecAgentResult>;
  /** Whether an in-flight row still has the prepared runtime state a retry can resume. */
  hasOperationState: (operationId: string) => Promise<boolean>;
  messageModel: Pick<
    MessageModel,
    | 'awaitBackgroundSubAgentDelivery'
    | 'claimBackgroundSubAgentDelivery'
    | 'completeBackgroundSubAgentDelivery'
    | 'listBackgroundSubAgentCalls'
    | 'retryBackgroundSubAgentDelivery'
  >;
  /** Approval policy for the wake-up run — the user's foreground preferences. */
  resolveInterventionConfig: () => Promise<UserInterventionConfig>;
  topicModel: Pick<TopicModel, 'findById'>;
}

type PendingCall = Awaited<
  ReturnType<BackgroundSubAgentDeliveryDeps['messageModel']['listBackgroundSubAgentCalls']>
>[number];

const toResult = (call: PendingCall): BackgroundSubAgentResult => {
  const sender = call.state.sender as { agentId?: string; name?: string } | undefined;
  return {
    callId: call.id,
    result:
      typeof call.state.result === 'string' && call.state.result
        ? call.state.result
        : 'Finished without a textual answer.',
    sender: { agentId: sender?.agentId, name: sender?.name ?? '' },
    status: call.state.status === 'error' ? 'error' : 'completed',
    threadId: typeof call.state.threadId === 'string' ? call.state.threadId : '',
  };
};

/**
 * Whether another run still holds the topic. `settledOperationId` is the run
 * whose completion triggered this delivery: its mark may not be cleared yet,
 * but it is done. A mark naming a run that already ended is stale.
 */
const isTopicBusy = async (
  deps: BackgroundSubAgentDeliveryDeps,
  marker: { operationId?: string } | null | undefined,
  settledOperationId: string | undefined,
): Promise<boolean> => {
  const operationId = marker?.operationId;
  if (!operationId || operationId === settledOperationId) return false;

  const operation = await deps.agentOperationModel.findById(operationId);
  return !!operation && isAgentOperationInFlight(operation.status);
};

const operationIdFor = (topicId: string, ids: string[], generation: number): string => {
  const digest = createHash('sha256')
    .update(topicId)
    .update('\0')
    .update(String(generation))
    .update('\0')
    .update([...ids].sort().join('\0'))
    .digest('hex')
    .slice(0, 32);
  return `op_bg_${digest}`;
};

const isDispatchFailure = (operation: { error?: Record<string, unknown> | null }): boolean =>
  operation.error?.type === 'QueueDispatchError';

const callbacksWereConsumed = async (
  deps: BackgroundSubAgentDeliveryDeps,
  topicId: string,
  callIds: Iterable<string>,
): Promise<boolean> => {
  const consumer = await deps.agentOperationModel.findBackgroundCallbackConsumer({
    callbackIds: [...callIds].map((id) => `subagent-cb-${id}`),
    topicId,
  });
  if (!consumer) return false;
  if (!isAgentOperationInFlight(consumer.status)) return true;
  return deps.hasOperationState(consumer.id);
};

const retryDelay = (attempt: number): number =>
  Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempt - 1));

/**
 * Deliver the topic's finished background sub-agent results, unless another
 * run still holds the topic — its own completion calls this again. Never
 * throws: an undelivered result stays stored for the next attempt.
 */
export const deliverBackgroundSubAgentResults = async (
  deps: BackgroundSubAgentDeliveryDeps,
  params: { settledOperationId?: string; topicId: string },
): Promise<void> => {
  const { settledOperationId, topicId } = params;
  let ownerId: string | undefined;
  let claimed: { attempts: number; exhausted: boolean; id: string }[] = [];

  try {
    const topic = await deps.topicModel.findById(topicId);
    if (!topic?.agentId) return;

    // Background calls only start from the main line (see
    // `checkBackgroundSubAgentAllowed`), which is where they report back.
    const allPending = (
      await deps.messageModel.listBackgroundSubAgentCalls({ scope: 'undelivered', topicId })
    ).filter((call) => !call.threadId);
    if (allPending.length === 0) return;

    // Once an attempt has named its operation, finish that exact group. A
    // result arriving meanwhile joins the next group instead of changing this
    // operation's identity and creating a second parent turn.
    const recovered = allPending.find(
      (call) => typeof call.state.delivery?.operationId === 'string',
    );
    const pending = recovered
      ? allPending.filter(
          (call) => call.state.delivery?.operationId === recovered.state.delivery?.operationId,
        )
      : allPending;

    // A worker may have persisted the operation and died before its terminal
    // marker. Its run owns the topic, but finding that operation is proof the
    // handoff succeeded, so do not wait for the run to settle before closing it.
    const recordedOperationIds = new Set(
      pending
        .map((call) => call.state.delivery?.operationId)
        .filter((id): id is string => typeof id === 'string'),
    );
    const busyMarker = topic.metadata?.runningOperation;
    const busyIsOwnDelivery =
      !!busyMarker?.operationId && recordedOperationIds.has(busyMarker.operationId);
    if (!busyIsOwnDelivery && (await isTopicBusy(deps, busyMarker, settledOperationId))) {
      log('topic %s is busy; results wait for its run to settle', topicId);
      return;
    }

    const now = new Date();
    const operationGeneration = Math.max(
      1,
      Number(recovered?.state.delivery?.operationGeneration ?? 1) || 1,
    );
    const operationIdToUse =
      recovered?.state.delivery?.operationId ??
      operationIdFor(
        topicId,
        pending.map((call) => call.id),
        operationGeneration,
      );
    ownerId = randomUUID();
    claimed = await deps.messageModel.claimBackgroundSubAgentDelivery(
      pending.map((call) => call.id),
      {
        leaseUntil: new Date(now.getTime() + BACKGROUND_DELIVERY_LEASE_MS).toISOString(),
        maxAttempts: BACKGROUND_DELIVERY_MAX_ATTEMPTS,
        now: now.toISOString(),
        operationGeneration,
        operationId: operationIdToUse,
        ownerId,
      },
    );
    const claimedIds = new Set(claimed.map((call) => call.id));
    const results = pending.filter((call) => claimedIds.has(call.id)).map(toResult);
    if (results.length === 0) return;

    const agentId = topic.agentId;
    const exhausted = claimed.some((call) => call.exhausted);
    let attemptedOperationId: string | undefined;
    try {
      const parentMessageId = await deps.appendResultMessages({ agentId, results, topicId });
      attemptedOperationId = operationIdToUse;

      let operation = await deps.agentOperationModel.findById(operationIdToUse);
      if (operation && isDispatchFailure(operation)) {
        throw new Error(
          operation.error?.message
            ? String(operation.error.message)
            : 'the parent turn could not be dispatched',
        );
      }

      if (await callbacksWereConsumed(deps, topicId, claimedIds)) {
        await deps.messageModel.completeBackgroundSubAgentDelivery([...claimedIds], ownerId);
        return;
      }

      if (operation && operation.status !== 'idle') {
        if (isAgentOperationInFlight(operation.status)) {
          await deps.messageModel.awaitBackgroundSubAgentDelivery([...claimedIds], ownerId, {
            nextAttemptAt: new Date(Date.now() + retryDelay(claimed[0].attempts)).toISOString(),
          });
          return;
        }
        throw new Error('the follow-up operation ended before reading its callback');
      }
      if (exhausted) {
        throw new Error('the background follow-up exhausted its retry budget');
      }

      // Reserve before dispatch. `execAgent` then claims this idle row with a
      // conditional update, so two workers that both discover it can start at
      // most one turn.
      if (!operation) {
        await deps.agentOperationModel.reserveBackgroundSubAgentDelivery({
          agentId,
          operationId: operationIdToUse,
          topicId,
          trigger: RequestTrigger.Chat,
        });
        operation = await deps.agentOperationModel.findById(operationIdToUse);
      }

      if (await callbacksWereConsumed(deps, topicId, claimedIds)) {
        await deps.messageModel.completeBackgroundSubAgentDelivery([...claimedIds], ownerId);
        return;
      }

      const started = await deps.execAgent({
        agentId,
        appContext: { topicId },
        autoStart: true,
        parentMessageId,
        prompt: `Process ${results.length} finished background result${results.length === 1 ? '' : 's'}`,
        reservedOperationId: operationIdToUse,
        suppressUserMessage: true,
        trigger: RequestTrigger.Chat,
        userInterventionConfig: await deps.resolveInterventionConfig(),
      });

      if (await callbacksWereConsumed(deps, topicId, claimedIds)) {
        await deps.messageModel.completeBackgroundSubAgentDelivery([...claimedIds], ownerId);
        return;
      }
      const finishedOperation = await deps.agentOperationModel.findById(operationIdToUse);
      if (finishedOperation && isDispatchFailure(finishedOperation)) {
        throw new Error(
          finishedOperation.error?.message
            ? String(finishedOperation.error.message)
            : 'the parent turn could not be dispatched',
        );
      }
      if (!started.success || started.operationId !== operationIdToUse) {
        throw new Error(started.error ?? 'the turn did not start');
      }
      if (finishedOperation && !isAgentOperationInFlight(finishedOperation.status)) {
        throw new Error('the follow-up operation ended before reading its callback');
      }
      log('scheduled agent %s in topic %s with %d result(s)', agentId, topicId, results.length);
      await deps.messageModel.awaitBackgroundSubAgentDelivery([...claimedIds], ownerId, {
        nextAttemptAt: new Date(Date.now() + retryDelay(claimed[0].attempts)).toISOString(),
      });
      return;
    } catch (error) {
      // A thrown call has an unknown outcome. Only callback consumption proves
      // delivery; an in-flight operation waits for that proof or for recovery.
      const attemptedOperation = attemptedOperationId
        ? await deps.agentOperationModel.findById(attemptedOperationId).catch(() => undefined)
        : undefined;
      if (await callbacksWereConsumed(deps, topicId, claimedIds)) {
        await deps.messageModel.completeBackgroundSubAgentDelivery([...claimedIds], ownerId);
        return;
      }
      if (
        attemptedOperation &&
        !isDispatchFailure(attemptedOperation) &&
        isAgentOperationInFlight(attemptedOperation.status)
      ) {
        await deps.messageModel.awaitBackgroundSubAgentDelivery([...claimedIds], ownerId, {
          nextAttemptAt: new Date(Date.now() + retryDelay(claimed[0].attempts)).toISOString(),
        });
        return;
      }

      const message = error instanceof Error ? error.message : String(error);
      log('waking agent %s in topic %s failed, results kept: %O', agentId, topicId, error);
      const attempt = Math.max(...claimed.map((call) => call.attempts));
      const outcome = await deps.messageModel.retryBackgroundSubAgentDelivery(
        [...claimedIds],
        ownerId,
        {
          error: message,
          maxAttempts: BACKGROUND_DELIVERY_MAX_ATTEMPTS,
          nextOperationId:
            attemptedOperation &&
            attemptedOperation.status !== 'idle' &&
            !isAgentOperationInFlight(attemptedOperation.status)
              ? operationIdFor(topicId, [...claimedIds], operationGeneration + 1)
              : undefined,
          nextAttemptAt: new Date(Date.now() + retryDelay(attempt)).toISOString(),
        },
      );
      if (outcome === 'failed') {
        console.error(
          '[background-sub-agent] delivery failed permanently for topic %s after %d attempts: %s',
          topicId,
          attempt,
          message,
        );
      }
    }
  } catch (error) {
    log('delivering background results for topic %s failed: %O', topicId, error);
  }
};
