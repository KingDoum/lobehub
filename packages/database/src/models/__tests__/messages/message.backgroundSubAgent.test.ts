// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agentOperations, messagePlugins, messages, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { MessageModel } from '../../message';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'background-sub-agent-user';
const otherUserId = 'background-sub-agent-other';
const messageModel = new MessageModel(serverDB, userId);

const identifier = 'lobe-agent';
const apiName = 'callSubAgent';
const query = { topicId: 'bsa-topic' };
const claim = (ownerId: string, now = '2026-10-01T00:00:00.000Z') => ({
  leaseUntil: new Date(Date.parse(now) + 60_000).toISOString(),
  maxAttempts: 8,
  now,
  operationGeneration: 1,
  operationId: 'op_bg_test',
  ownerId,
});

const seedCall = async (opts: {
  apiName?: string;
  createdAt?: Date;
  id: string;
  ownerId?: string;
  state: Record<string, unknown> | null;
  topicId?: string;
}) => {
  const owner = opts.ownerId ?? userId;
  await serverDB.insert(messages).values({
    content: '',
    createdAt: opts.createdAt ?? new Date('2026-10-01T00:00:00Z'),
    id: opts.id,
    role: 'tool',
    topicId: opts.topicId ?? 'bsa-topic',
    userId: owner,
  });
  await serverDB.insert(messagePlugins).values({
    apiName: opts.apiName ?? apiName,
    id: opts.id,
    identifier,
    state: opts.state,
    toolCallId: `tc-${opts.id}`,
    userId: owner,
  });
};

const readState = async (id: string) => {
  const [row] = await serverDB
    .select({ state: messagePlugins.state })
    .from(messagePlugins)
    .where(eq(messagePlugins.id, id));
  return row?.state as Record<string, unknown> | null;
};

beforeEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.delete(users).where(eq(users.id, otherUserId));
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(topics).values([
    { id: 'bsa-topic', userId },
    { id: 'bsa-topic2', userId },
    { id: 'bsa-other-topic', userId: otherUserId },
  ]);
});

afterEach(async () => {
  await serverDB.delete(users).where(eq(users.id, userId));
  await serverDB.delete(users).where(eq(users.id, otherUserId));
});

describe('MessageModel background sub-agent calls', () => {
  describe('listBackgroundSubAgentCalls', () => {
    it('lists only still-running background calls for the running scope', async () => {
      await seedCall({ id: 'running', state: { background: true, status: 'pending' } });
      await seedCall({ id: 'done', state: { background: true, status: 'completed' } });
      await seedCall({ id: 'foreground', state: { status: 'pending' } });
      await seedCall({ id: 'no-state', state: null });

      const rows = await messageModel.listBackgroundSubAgentCalls({ ...query, scope: 'running' });

      expect(rows.map((row) => row.id)).toEqual(['running']);
    });

    it('lists finished, undelivered background calls oldest first', async () => {
      await seedCall({
        createdAt: new Date('2026-10-01T00:00:02Z'),
        id: 'failed',
        state: { background: true, status: 'error', threadId: 'thd-2' },
      });
      await seedCall({
        createdAt: new Date('2026-10-01T00:00:01Z'),
        id: 'completed',
        state: { background: true, status: 'completed', threadId: 'thd-1' },
      });
      await seedCall({
        id: 'delivered',
        state: { background: true, deliveredAt: '2026-10-01T00:00:03Z', status: 'completed' },
      });
      await seedCall({ id: 'running', state: { background: true, status: 'pending' } });

      const rows = await messageModel.listBackgroundSubAgentCalls({
        ...query,
        scope: 'undelivered',
      });

      expect(rows.map((row) => row.id)).toEqual(['completed', 'failed']);
      expect(rows[0].state).toMatchObject({ status: 'completed', threadId: 'thd-1' });
    });

    it('covers every background call of the topic and owner, whichever tool made it', async () => {
      const state = { background: true, status: 'completed' };
      await seedCall({ createdAt: new Date('2026-10-01T00:00:01Z'), id: 'mine', state });
      await seedCall({
        apiName: 'callAgent',
        createdAt: new Date('2026-10-01T00:00:02Z'),
        id: 'call-agent',
        state,
      });
      await seedCall({ id: 'other-topic', state, topicId: 'bsa-topic2' });
      await seedCall({ id: 'other-user', ownerId: otherUserId, state, topicId: 'bsa-other-topic' });

      const rows = await messageModel.listBackgroundSubAgentCalls({
        ...query,
        scope: 'undelivered',
      });

      expect(rows.map((row) => row.id)).toEqual(['mine', 'call-agent']);
    });

    it('does not let a permanently failed delivery hide a newer result', async () => {
      await seedCall({
        createdAt: new Date('2026-10-01T00:00:00Z'),
        id: 'failed-old',
        state: {
          background: true,
          deliveryFailedAt: '2026-10-01T00:05:00Z',
          status: 'completed',
        },
      });
      await seedCall({
        createdAt: new Date('2026-10-01T00:01:00Z'),
        id: 'new-result',
        state: { background: true, status: 'completed' },
      });

      expect(
        (await messageModel.listBackgroundSubAgentCalls({ ...query, scope: 'undelivered' })).map(
          (row) => row.id,
        ),
      ).toEqual(['new-result']);
    });
  });

  describe('claimBackgroundSubAgentDelivery', () => {
    it('leases a result without marking it delivered', async () => {
      await seedCall({ id: 'a', state: { background: true, status: 'completed', threadId: 't' } });

      const first = await messageModel.claimBackgroundSubAgentDelivery(['a'], claim('worker-1'));
      const second = await messageModel.claimBackgroundSubAgentDelivery(['a'], claim('worker-2'));

      expect(first).toEqual([{ attempts: 1, exhausted: false, id: 'a' }]);
      expect(second).toEqual([]);
      expect(await readState('a')).toMatchObject({
        background: true,
        delivery: { attempts: 1, ownerId: 'worker-1' },
        status: 'completed',
        threadId: 't',
      });
      expect(await readState('a')).not.toHaveProperty('deliveredAt');
    });

    it('lets a new worker take over after the first worker dies', async () => {
      await seedCall({ id: 'expired', state: { background: true, status: 'completed' } });
      await messageModel.claimBackgroundSubAgentDelivery(['expired'], claim('dead'));

      expect(
        await messageModel.claimBackgroundSubAgentDelivery(
          ['expired'],
          claim('replacement', '2026-10-01T00:02:00.000Z'),
        ),
      ).toEqual([{ attempts: 2, exhausted: false, id: 'expired' }]);
    });

    it('observes a scheduled operation without spending another dispatch attempt', async () => {
      await seedCall({ id: 'observing', state: { background: true, status: 'completed' } });
      await messageModel.claimBackgroundSubAgentDelivery(['observing'], claim('worker-1'));
      await messageModel.awaitBackgroundSubAgentDelivery(['observing'], 'worker-1', {
        nextAttemptAt: '2026-10-01T00:01:00.000Z',
        observationDeadlineAt: '2026-10-01T00:05:00.000Z',
      });

      expect(
        await messageModel.claimBackgroundSubAgentDelivery(
          ['observing'],
          claim('worker-2', '2026-10-01T00:02:00.000Z'),
        ),
      ).toEqual([{ attempts: 1, exhausted: false, id: 'observing' }]);
      await messageModel.awaitBackgroundSubAgentDelivery(['observing'], 'worker-2', {
        nextAttemptAt: '2026-10-01T00:03:00.000Z',
        observationDeadlineAt: '2026-10-01T00:30:00.000Z',
      });
      expect(await readState('observing')).toMatchObject({
        delivery: { observationDeadlineAt: '2026-10-01T00:05:00.000Z' },
      });
    });

    it('pauses observation time for approval and clears the pause when resumed', async () => {
      await seedCall({ id: 'approval', state: { background: true, status: 'completed' } });
      await messageModel.claimBackgroundSubAgentDelivery(['approval'], claim('worker'));
      await messageModel.awaitBackgroundSubAgentDelivery(['approval'], 'worker', {
        nextAttemptAt: '2026-10-01T00:01:00.000Z',
        observationDeadlineAt: '2026-10-01T00:05:00.000Z',
      });
      await messageModel.claimBackgroundSubAgentDelivery(
        ['approval'],
        claim('observer', '2026-10-01T00:02:00.000Z'),
      );
      await messageModel.pauseBackgroundSubAgentDelivery(['approval'], 'observer', {
        nextAttemptAt: '2026-10-01T00:02:00.000Z',
        remainingMs: 120_000,
      });

      expect(await readState('approval')).toMatchObject({
        delivery: {
          observationPaused: true,
          observationRemainingMs: 120_000,
        },
      });
      expect(await readState('approval')).not.toHaveProperty('delivery.observationDeadlineAt');

      await messageModel.claimBackgroundSubAgentDelivery(
        ['approval'],
        claim('resumed', '2026-10-01T01:00:00.000Z'),
      );
      await messageModel.awaitBackgroundSubAgentDelivery(['approval'], 'resumed', {
        nextAttemptAt: '2026-10-01T01:01:00.000Z',
        observationDeadlineAt: '2026-10-01T01:02:00.000Z',
      });
      expect(await readState('approval')).toMatchObject({
        delivery: {
          observationDeadlineAt: '2026-10-01T01:02:00.000Z',
          observationPaused: false,
        },
      });
    });

    it('records delivery only after the operation is known to exist', async () => {
      await seedCall({ id: 'done', state: { background: true, status: 'completed' } });
      await messageModel.claimBackgroundSubAgentDelivery(['done'], claim('worker'));
      await messageModel.completeBackgroundSubAgentDelivery(['done'], 'worker');

      expect(await readState('done')).toMatchObject({
        deliveredAt: expect.any(String),
      });
      expect(
        await messageModel.claimBackgroundSubAgentDelivery(
          ['done'],
          claim('later', '2026-10-02T00:00:00.000Z'),
        ),
      ).toEqual([]);
    });

    it('cannot claim another user’s row', async () => {
      await seedCall({
        id: 'foreign',
        ownerId: otherUserId,
        state: { background: true, status: 'completed' },
        topicId: 'bsa-other-topic',
      });

      expect(
        await messageModel.claimBackgroundSubAgentDelivery(['foreign'], claim('worker')),
      ).toEqual([]);
      expect(await readState('foreign')).not.toHaveProperty('deliveredAt');
    });

    it('lets a retry be claimed again after its backoff', async () => {
      await seedCall({ id: 'b', state: { background: true, status: 'completed' } });
      await messageModel.claimBackgroundSubAgentDelivery(['b'], claim('worker-1'));

      await messageModel.retryBackgroundSubAgentDelivery(['b'], 'worker-1', {
        error: 'temporary',
        maxAttempts: 8,
        nextAttemptAt: '2026-10-01T00:01:00.000Z',
      });

      expect(
        await messageModel.claimBackgroundSubAgentDelivery(
          ['b'],
          claim('worker-2', '2026-10-01T00:02:00.000Z'),
        ),
      ).toEqual([{ attempts: 2, exhausted: false, id: 'b' }]);
    });

    it('marks the exhausted result and its tool card as failed', async () => {
      await seedCall({
        id: 'exhausted',
        state: {
          background: true,
          delivery: { attempts: 7 },
          status: 'completed',
        },
      });
      await messageModel.claimBackgroundSubAgentDelivery(['exhausted'], claim('worker'));

      expect(
        await messageModel.retryBackgroundSubAgentDelivery(['exhausted'], 'worker', {
          error: 'no model',
          maxAttempts: 8,
          nextAttemptAt: '2026-10-01T00:01:00.000Z',
        }),
      ).toBe('failed');

      expect(await readState('exhausted')).toMatchObject({
        delivery: { attempts: 8, lastError: 'no model' },
        deliveryFailedAt: expect.any(String),
      });
      const [plugin] = await serverDB
        .select({ error: messagePlugins.error })
        .from(messagePlugins)
        .where(eq(messagePlugins.id, 'exhausted'));
      expect(plugin?.error).toEqual({
        code: 'BACKGROUND_SUB_AGENT_FOLLOWUP_FAILED',
        message: 'no model',
      });
    });

    it('never increments past the hard retry limit', async () => {
      await seedCall({
        id: 'hard-limit',
        state: {
          background: true,
          delivery: { attempts: 8 },
          status: 'completed',
        },
      });

      expect(
        await messageModel.claimBackgroundSubAgentDelivery(['hard-limit'], claim('worker')),
      ).toEqual([{ attempts: 8, exhausted: true, id: 'hard-limit' }]);
    });

    it('advances the operation generation only after a proven dispatch failure', async () => {
      await seedCall({
        id: 'rotate',
        state: {
          background: true,
          delivery: {
            executionClaimedBy: 'op_bg_old',
            executionStartedBy: 'op_bg_old',
          },
          status: 'completed',
        },
      });
      await messageModel.claimBackgroundSubAgentDelivery(['rotate'], claim('worker'));

      await messageModel.retryBackgroundSubAgentDelivery(['rotate'], 'worker', {
        error: 'queue unavailable',
        maxAttempts: 8,
        nextOperationId: 'op_bg_rotated',
        nextAttemptAt: '2026-10-01T00:01:00.000Z',
      });

      expect(await readState('rotate')).toMatchObject({
        delivery: {
          operationGeneration: 2,
          operationId: 'op_bg_rotated',
        },
      });
      expect(await readState('rotate')).not.toHaveProperty('delivery.executionClaimedBy');
      expect(await readState('rotate')).not.toHaveProperty('delivery.executionStartedBy');
    });

    it('persists a queryable failure when execution proof is unavailable', async () => {
      await seedCall({ id: 'unknown', state: { background: true, status: 'completed' } });
      await messageModel.claimBackgroundSubAgentDelivery(['unknown'], claim('worker'));

      await messageModel.failUnknownBackgroundSubAgentDelivery(['unknown'], 'worker', {
        error: 'execution outcome unknown',
      });

      expect(await readState('unknown')).toMatchObject({
        delivery: { lastError: 'execution outcome unknown' },
        deliveryFailedAt: expect.any(String),
      });
      const [plugin] = await serverDB
        .select({ error: messagePlugins.error })
        .from(messagePlugins)
        .where(eq(messagePlugins.id, 'unknown'));
      expect(plugin?.error).toEqual({
        code: 'BACKGROUND_SUB_AGENT_RECOVERY_UNKNOWN',
        message: 'execution outcome unknown',
      });
    });

    it('records explicit approval rejection as terminal rather than unknown', async () => {
      await seedCall({ id: 'rejected', state: { background: true, status: 'completed' } });
      await messageModel.claimBackgroundSubAgentDelivery(['rejected'], claim('worker'));
      await messageModel.rejectBackgroundSubAgentDelivery(['rejected'], 'worker');

      expect(await readState('rejected')).toMatchObject({
        deliveryRejectedAt: expect.any(String),
      });
      expect(await readState('rejected')).not.toHaveProperty('deliveryFailedAt');
      const [plugin] = await serverDB
        .select({ error: messagePlugins.error })
        .from(messagePlugins)
        .where(eq(messagePlugins.id, 'rejected'));
      expect(plugin?.error).toMatchObject({
        code: 'BACKGROUND_SUB_AGENT_APPROVAL_REJECTED',
      });
    });
  });

  describe('consumeBackgroundSubAgentCallbacksForOperation', () => {
    const seedCallback = async (id: string) => {
      await serverDB.insert(messages).values({
        content: 'Sub-agent result',
        id,
        metadata: { subAgentCallback: { name: 'Worker', status: 'completed' } },
        role: 'user',
        topicId: 'bsa-topic',
        userId,
      });
    };
    const readCallback = async (id: string) => {
      const [row] = await serverDB
        .select({ metadata: messages.metadata })
        .from(messages)
        .where(eq(messages.id, id));
      return row?.metadata as any;
    };

    it('records consumption only when the operation is in an executable state', async () => {
      await seedCallback('subagent-cb-running');
      await seedCallback('subagent-cb-failed');
      await serverDB.insert(agentOperations).values([
        {
          id: 'reader-running',
          metadata: { backgroundSubAgentCallbackIds: ['subagent-cb-running'] },
          status: 'running',
          userId,
        },
        {
          id: 'reader-dispatch-failed',
          metadata: { backgroundSubAgentCallbackIds: ['subagent-cb-failed'] },
          status: 'error',
          userId,
        },
      ]);

      await messageModel.consumeBackgroundSubAgentCallbacksForOperation('reader-running');
      await messageModel.consumeBackgroundSubAgentCallbacksForOperation('reader-dispatch-failed');

      expect(await readCallback('subagent-cb-running')).toMatchObject({
        subAgentCallback: { consumedByOperationId: 'reader-running' },
      });
      expect(await readCallback('subagent-cb-failed')).not.toHaveProperty(
        'subAgentCallback.consumedByOperationId',
      );
    });
  });

  describe('hasPersistedBackgroundSubAgentResult', () => {
    it('requires an owned assistant row tied to the operation and persisted content', async () => {
      await serverDB.insert(agentOperations).values({
        id: 'op_persisted_result',
        status: 'done',
        topicId: query.topicId,
        userId,
      });
      await serverDB.insert(messages).values({
        content: 'Persisted answer',
        id: 'persisted-assistant',
        metadata: { operationId: 'op_persisted_result' },
        role: 'assistant',
        topicId: query.topicId,
        userId,
      });

      expect(
        await messageModel.hasPersistedBackgroundSubAgentResult({
          assistantMessageId: 'persisted-assistant',
          operationId: 'op_persisted_result',
        }),
      ).toBe(true);
      expect(
        await new MessageModel(serverDB, otherUserId).hasPersistedBackgroundSubAgentResult({
          assistantMessageId: 'persisted-assistant',
          operationId: 'op_persisted_result',
        }),
      ).toBe(false);

      await serverDB
        .update(messages)
        .set({ content: '' })
        .where(eq(messages.id, 'persisted-assistant'));
      expect(
        await messageModel.hasPersistedBackgroundSubAgentResult({
          assistantMessageId: 'persisted-assistant',
          operationId: 'op_persisted_result',
        }),
      ).toBe(false);
    });
  });

  describe('background delivery start authorization', () => {
    it('cancel wins atomically before execution entry and leaves execution at zero', async () => {
      await seedCall({
        id: 'cancel-race',
        state: {
          background: true,
          delivery: { ownerId: 'worker' },
          status: 'completed',
        },
      });
      await serverDB.insert(agentOperations).values({
        id: 'op_cancel_race',
        metadata: {
          backgroundSubAgentDelivery: { callIds: ['cancel-race'] },
        },
        status: 'idle',
        userId,
      });

      expect(
        await messageModel.authorizeBackgroundSubAgentDeliveryStart(
          ['cancel-race'],
          'worker',
          'op_cancel_race',
        ),
      ).toBe(true);
      await messageModel.suppressBackgroundSubAgentDelivery(
        ['cancel-race'],
        '2026-10-01T00:00:00.000Z',
      );
      expect(
        await messageModel.authorizeBackgroundSubAgentDeliveryExecution('op_cancel_race'),
      ).toBe(false);
      expect(await readState('cancel-race')).toMatchObject({
        cancelSuppressed: true,
        deliveredAt: '2026-10-01T00:00:00.000Z',
      });
    });

    it('refuses start authorization after cancellation was recorded', async () => {
      await seedCall({
        id: 'cancelled-first',
        state: {
          background: true,
          delivery: { ownerId: 'worker' },
          status: 'completed',
        },
      });
      await messageModel.suppressBackgroundSubAgentDelivery(
        ['cancelled-first'],
        '2026-10-01T00:00:00.000Z',
      );

      expect(
        await messageModel.authorizeBackgroundSubAgentDeliveryStart(
          ['cancelled-first'],
          'worker',
          'op_cancelled_first',
        ),
      ).toBe(false);
    });

    it('rejects a background operation with missing authorization metadata', async () => {
      expect(await messageModel.authorizeBackgroundSubAgentDeliveryExecution('op_bg_missing')).toBe(
        false,
      );
      await serverDB.insert(agentOperations).values({
        id: 'op_bg_no_metadata',
        status: 'idle',
        userId,
      });
      expect(
        await messageModel.authorizeBackgroundSubAgentDeliveryExecution('op_bg_no_metadata'),
      ).toBe(false);
      expect(
        await messageModel.authorizeBackgroundSubAgentDeliveryExecution('op_ordinary_chat'),
      ).toBe(true);
    });

    it('clears the failed generation authorization before retrying with a new operation', async () => {
      await seedCall({ id: 'retry-auth', state: { background: true, status: 'completed' } });
      await serverDB.insert(agentOperations).values({
        id: 'op_bg_first',
        metadata: { backgroundSubAgentDelivery: { callIds: ['retry-auth'] } },
        status: 'idle',
        userId,
      });
      await messageModel.claimBackgroundSubAgentDelivery(['retry-auth'], claim('worker-1'));
      expect(
        await messageModel.authorizeBackgroundSubAgentDeliveryStart(
          ['retry-auth'],
          'worker-1',
          'op_bg_first',
        ),
      ).toBe(true);
      expect(await messageModel.authorizeBackgroundSubAgentDeliveryExecution('op_bg_first')).toBe(
        true,
      );

      await messageModel.retryBackgroundSubAgentDelivery(['retry-auth'], 'worker-1', {
        error: 'queue unavailable',
        maxAttempts: 8,
        nextAttemptAt: '2026-10-01T00:01:00.000Z',
        nextOperationId: 'op_bg_second',
      });
      await messageModel.claimBackgroundSubAgentDelivery(['retry-auth'], {
        ...claim('worker-2', '2026-10-01T00:02:00.000Z'),
        operationId: 'op_bg_second',
      });

      expect(
        await messageModel.authorizeBackgroundSubAgentDeliveryStart(
          ['retry-auth'],
          'worker-2',
          'op_bg_second',
        ),
      ).toBe(true);
      expect(await readState('retry-auth')).toMatchObject({
        delivery: {
          executionClaimedBy: 'op_bg_second',
          operationId: 'op_bg_second',
        },
      });
      expect(await readState('retry-auth')).not.toHaveProperty('delivery.executionStartedBy');
    });
  });

  describe('releaseCancelSuppressedDelivery', () => {
    it('hands back a cancel claim once, so the finished answer is delivered once', async () => {
      await seedCall({ id: 'c', state: { background: true, status: 'pending', threadId: 't' } });
      await messageModel.suppressBackgroundSubAgentDelivery(['c'], 'when-cancel');
      expect(await readState('c')).toMatchObject({
        cancelSuppressed: true,
        deliveredAt: 'when-cancel',
      });
      // The run still finishes with an answer, recorded as a state merge.
      await messageModel.updateToolMessage('c', { pluginState: { status: 'completed' } });

      expect(await messageModel.releaseCancelSuppressedDelivery(['c'])).toEqual(['c']);
      expect(await readState('c')).toEqual({
        background: true,
        status: 'completed',
        threadId: 't',
      });

      // A real delivery claims it next; a second release must not undo that claim.
      expect(
        await messageModel.claimBackgroundSubAgentDelivery(
          ['c'],
          claim('worker', '2026-10-01T00:02:00.000Z'),
        ),
      ).toEqual([{ attempts: 1, exhausted: false, id: 'c' }]);
      expect(await messageModel.releaseCancelSuppressedDelivery(['c'])).toEqual([]);
      expect(await readState('c')).toMatchObject({
        delivery: { ownerId: 'worker' },
      });
    });

    it('releases nothing when given no ids', async () => {
      expect(await messageModel.releaseCancelSuppressedDelivery([])).toEqual([]);
    });

    it('leaves a delivery claim alone', async () => {
      await seedCall({ id: 'd', state: { background: true, status: 'completed' } });
      await messageModel.claimBackgroundSubAgentDelivery(['d'], claim('worker'));

      expect(await messageModel.releaseCancelSuppressedDelivery(['d'])).toEqual([]);
      expect(await readState('d')).toMatchObject({ delivery: { ownerId: 'worker' } });
    });

    it('cannot release another user’s row', async () => {
      await seedCall({
        id: 'foreign-cancel',
        ownerId: otherUserId,
        state: { background: true, cancelSuppressed: true, deliveredAt: 'x', status: 'pending' },
        topicId: 'bsa-other-topic',
      });

      expect(await messageModel.releaseCancelSuppressedDelivery(['foreign-cancel'])).toEqual([]);
      expect(await readState('foreign-cancel')).toHaveProperty('deliveredAt', 'x');
    });
  });
});
