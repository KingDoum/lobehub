import { RequestTrigger } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type BackgroundSubAgentDeliveryDeps,
  deliverBackgroundSubAgentResults,
} from '../backgroundSubAgentDelivery';

const finished = (
  id: string,
  overrides: {
    sender?: { agentId?: string; name?: string };
    state?: object;
    threadId?: string | null;
  } = {},
) => ({
  agentId: 'agent-1',
  arguments: null,
  id,
  state: {
    background: true,
    result: `Answer of ${id}`,
    sender: overrides.sender ?? { agentId: 'agent-1', name: `Task ${id}` },
    status: 'completed',
    threadId: `thread-${id}`,
    ...overrides.state,
  },
  threadId: overrides.threadId ?? null,
});

const createDeps = (opts: {
  callbackConsumed?: boolean;
  existingOperation?: boolean;
  marker?: { operationId: string } | null;
  markerStatus?: string;
  pending?: ReturnType<typeof finished>[];
}) => {
  const deps = {
    agentOperationModel: {
      findById: vi.fn(async (id: string): Promise<any> => {
        if (opts.existingOperation) return { id, status: opts.markerStatus ?? 'running' };
        if (id === opts.marker?.operationId && opts.markerStatus) {
          return { id, status: opts.markerStatus };
        }
        return null;
      }),
      reserveBackgroundSubAgentDelivery: vi.fn().mockResolvedValue({
        id: 'op_bg_reserved',
        status: 'idle',
      }),
    },
    appendResultMessages: vi.fn().mockResolvedValue('leaf-msg'),
    execAgent: vi.fn(async (params: { reservedOperationId?: string }): Promise<any> => ({
      operationId: params.reservedOperationId,
      success: true,
    })),
    messageModel: {
      awaitBackgroundSubAgentDelivery: vi.fn().mockResolvedValue(undefined),
      authorizeBackgroundSubAgentDeliveryStart: vi.fn().mockResolvedValue(true),
      claimBackgroundSubAgentDelivery: vi.fn(async (ids: string[]) =>
        ids.map((id) => ({ attempts: 1, exhausted: false, id })),
      ),
      completeBackgroundSubAgentDelivery: vi.fn().mockResolvedValue(undefined),
      failUnknownBackgroundSubAgentDelivery: vi.fn().mockResolvedValue(undefined),
      findById: vi.fn(async (id: string) => ({
        id,
        metadata: opts.callbackConsumed
          ? { subAgentCallback: { consumedByOperationId: 'reader-operation' } }
          : {},
      })),
      listBackgroundSubAgentCalls: vi.fn().mockResolvedValue(opts.pending ?? []),
      pauseBackgroundSubAgentDelivery: vi.fn().mockResolvedValue(undefined),
      rejectBackgroundSubAgentDelivery: vi.fn().mockResolvedValue(undefined),
      retryBackgroundSubAgentDelivery: vi.fn().mockResolvedValue('retry'),
    },
    resolveInterventionConfig: vi.fn().mockResolvedValue({ allowList: [], approvalMode: 'manual' }),
    topicModel: {
      findById: vi.fn().mockResolvedValue({
        agentId: 'agent-1',
        id: 'topic-1',
        metadata: { runningOperation: opts.marker ?? null },
      }),
    },
  };
  return deps as typeof deps & BackgroundSubAgentDeliveryDeps;
};

describe('deliverBackgroundSubAgentResults', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // The answer lands as a message from the sub-agent, and the parent runs off
  // that history — no made-up user turn.
  it('lands each answer as a message from its sender, then wakes the parent once', async () => {
    const deps = createDeps({
      pending: [finished('a'), finished('b', { sender: { agentId: 'poet', name: 'Poet' } })],
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.appendResultMessages).toHaveBeenCalledWith({
      agentId: 'agent-1',
      results: [
        {
          callId: 'a',
          result: 'Answer of a',
          sender: { agentId: 'agent-1', name: 'Task a' },
          status: 'completed',
          threadId: 'thread-a',
        },
        {
          callId: 'b',
          result: 'Answer of b',
          sender: { agentId: 'poet', name: 'Poet' },
          status: 'completed',
          threadId: 'thread-b',
        },
      ],
      topicId: 'topic-1',
    });
    expect(deps.execAgent).toHaveBeenCalledTimes(1);
    expect(deps.execAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agent-1',
        appContext: { topicId: 'topic-1' },
        autoStart: true,
        parentMessageId: 'leaf-msg',
        suppressUserMessage: true,
        trigger: RequestTrigger.Chat,
        userInterventionConfig: { allowList: [], approvalMode: 'manual' },
      }),
    );
    expect(deps.messageModel.claimBackgroundSubAgentDelivery).toHaveBeenCalledWith(
      ['a', 'b'],
      expect.objectContaining({ operationId: expect.stringMatching(/^op_bg_/) }),
    );
    expect(deps.messageModel.awaitBackgroundSubAgentDelivery).toHaveBeenCalled();
    expect(deps.messageModel.completeBackgroundSubAgentDelivery).not.toHaveBeenCalled();
  });

  it('returns before reading the topic when there are no pending results', async () => {
    const deps = createDeps({ pending: [] });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.messageModel.listBackgroundSubAgentCalls).toHaveBeenCalledWith({
      scope: 'undelivered',
      topicId: 'topic-1',
    });
    expect(deps.topicModel.findById).not.toHaveBeenCalled();
    expect(deps.messageModel.claimBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.appendResultMessages).not.toHaveBeenCalled();
    expect(deps.execAgent).not.toHaveBeenCalled();
  });

  it('waits while another run holds the topic', async () => {
    const deps = createDeps({
      marker: { operationId: 'user-op' },
      markerStatus: 'running',
      pending: [finished('a')],
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.messageModel.listBackgroundSubAgentCalls).toHaveBeenCalledTimes(1);
    expect(deps.messageModel.claimBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.appendResultMessages).not.toHaveBeenCalled();
    expect(deps.execAgent).not.toHaveBeenCalled();
  });

  it('does not count the run that is settling right now as busy', async () => {
    const deps = createDeps({
      marker: { operationId: 'parent-op' },
      markerStatus: 'running',
      pending: [finished('a')],
    });

    await deliverBackgroundSubAgentResults(deps, {
      settledOperationId: 'parent-op',
      topicId: 'topic-1',
    });

    expect(deps.execAgent).toHaveBeenCalledTimes(1);
  });

  it('treats a mark left by a run that already ended as free', async () => {
    const deps = createDeps({
      marker: { operationId: 'old-op' },
      markerStatus: 'done',
      pending: [finished('a')],
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.execAgent).toHaveBeenCalledTimes(1);
  });

  it('only delivers what it claimed, so a racing delivery cannot repeat a result', async () => {
    const deps = createDeps({ pending: [finished('a'), finished('b')] });
    deps.messageModel.claimBackgroundSubAgentDelivery.mockResolvedValue([
      { attempts: 1, exhausted: false, id: 'b' },
    ]);

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    const [{ results }] = deps.appendResultMessages.mock.calls[0];
    expect(results.map((item: { callId: string }) => item.callId)).toEqual(['b']);
  });

  it('starts nothing when every result was already claimed', async () => {
    const deps = createDeps({ pending: [finished('a')] });
    deps.messageModel.claimBackgroundSubAgentDelivery.mockResolvedValue([]);

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.appendResultMessages).not.toHaveBeenCalled();
    expect(deps.execAgent).not.toHaveBeenCalled();
  });

  it('backs off when the turn cannot start and no operation exists', async () => {
    const deps = createDeps({ pending: [finished('a')] });
    deps.execAgent.mockRejectedValue(new Error('Topic topic-1 remained busy'));

    await expect(
      deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' }),
    ).resolves.toBeUndefined();

    expect(deps.messageModel.retryBackgroundSubAgentDelivery).toHaveBeenCalledWith(
      ['a'],
      expect.any(String),
      expect.objectContaining({ error: 'Topic topic-1 remained busy' }),
    );
    expect(deps.messageModel.completeBackgroundSubAgentDelivery).not.toHaveBeenCalled();
  });

  it('backs off when the turn reports it did not start and no operation exists', async () => {
    const deps = createDeps({ pending: [finished('a')] });
    deps.execAgent.mockResolvedValue({ error: 'no model', success: false });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.messageModel.retryBackgroundSubAgentDelivery).toHaveBeenCalledWith(
      ['a'],
      expect.any(String),
      expect.objectContaining({ error: 'no model' }),
    );
  });

  it('waits after a lost acknowledgement until the run proves it read the callback', async () => {
    const deps = createDeps({ pending: [finished('a')] });
    deps.execAgent.mockRejectedValue(new Error('connection closed during dispatch'));
    deps.agentOperationModel.findById
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'op_bg_1', status: 'running' });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.execAgent).toHaveBeenCalledTimes(1);
    expect(deps.messageModel.awaitBackgroundSubAgentDelivery).toHaveBeenCalled();
    expect(deps.messageModel.completeBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.messageModel.retryBackgroundSubAgentDelivery).not.toHaveBeenCalled();
  });

  it('does not treat a running operation from a pre-schedule interruption as delivered', async () => {
    const deps = createDeps({
      existingOperation: true,
      markerStatus: 'running',
      pending: [finished('a')],
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.execAgent).not.toHaveBeenCalled();
    expect(deps.messageModel.awaitBackgroundSubAgentDelivery).toHaveBeenCalled();
    expect(deps.messageModel.completeBackgroundSubAgentDelivery).not.toHaveBeenCalled();
  });

  it('fails visibly after the observation deadline when execution cannot be proven', async () => {
    const deps = createDeps({
      existingOperation: true,
      markerStatus: 'running',
      pending: [
        finished('a', {
          state: { delivery: { observationDeadlineAt: '2026-01-01T00:00:00.000Z' } },
        }),
      ],
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.execAgent).not.toHaveBeenCalled();
    expect(deps.messageModel.awaitBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.messageModel.completeBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.messageModel.failUnknownBackgroundSubAgentDelivery).toHaveBeenCalledWith(
      ['a'],
      expect.any(String),
      expect.objectContaining({ error: expect.stringContaining('observation deadline') }),
    );
  });

  it('does not reserve again when an observed operation record disappears', async () => {
    const deps = createDeps({
      pending: [
        finished('a', {
          state: {
            delivery: {
              awaitingOperationId: 'op_bg_missing',
              observationDeadlineAt: '2026-01-01T00:00:00.000Z',
              operationId: 'op_bg_missing',
            },
          },
        }),
      ],
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.agentOperationModel.reserveBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.execAgent).not.toHaveBeenCalled();
    expect(deps.messageModel.failUnknownBackgroundSubAgentDelivery).toHaveBeenCalled();
  });

  it('does not start after cancellation wins the atomic start authorization', async () => {
    const deps = createDeps({ pending: [finished('a')] });
    deps.messageModel.authorizeBackgroundSubAgentDeliveryStart.mockResolvedValue(false);

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.execAgent).not.toHaveBeenCalled();
    expect(deps.messageModel.completeBackgroundSubAgentDelivery).not.toHaveBeenCalled();
  });

  it('pauses the observation deadline while waiting for human approval', async () => {
    const deps = createDeps({
      existingOperation: true,
      markerStatus: 'waiting_for_human',
      pending: [
        finished('a', {
          state: { delivery: { observationDeadlineAt: '2026-01-01T00:00:00.000Z' } },
        }),
      ],
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.messageModel.pauseBackgroundSubAgentDelivery).toHaveBeenCalledWith(
      ['a'],
      expect.any(String),
      expect.objectContaining({ remainingMs: 0 }),
    );
    expect(deps.messageModel.failUnknownBackgroundSubAgentDelivery).not.toHaveBeenCalled();
  });

  it('closes an explicitly rejected approval without retrying or marking it unknown', async () => {
    const deps = createDeps({
      existingOperation: true,
      markerStatus: 'interrupted',
      pending: [finished('a')],
    });
    deps.agentOperationModel.findById.mockResolvedValue({
      id: 'op_bg_rejected',
      interruption: { reason: 'human_rejected' },
      status: 'interrupted',
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.execAgent).not.toHaveBeenCalled();
    expect(deps.messageModel.rejectBackgroundSubAgentDelivery).toHaveBeenCalledWith(
      ['a'],
      expect.any(String),
    );
    expect(deps.messageModel.failUnknownBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.messageModel.retryBackgroundSubAgentDelivery).not.toHaveBeenCalled();
  });

  it('keeps the original observation deadline on later checks', async () => {
    const deadline = '2099-01-01T00:00:00.000Z';
    const deps = createDeps({
      existingOperation: true,
      markerStatus: 'running',
      pending: [finished('a', { state: { delivery: { observationDeadlineAt: deadline } } })],
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.messageModel.awaitBackgroundSubAgentDelivery).toHaveBeenCalledWith(
      ['a'],
      expect.any(String),
      expect.objectContaining({ observationDeadlineAt: deadline }),
    );
  });

  it.each(['error', 'interrupted'])(
    'retries when a user run ended as %s before reading the callback',
    async (status) => {
      const deps = createDeps({
        marker: { operationId: 'user-op' },
        markerStatus: status,
        pending: [finished('a')],
      });
      deps.agentOperationModel.findById.mockImplementation(async (id: string) =>
        id === 'user-op' ? { id, status } : null,
      );

      await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

      expect(deps.execAgent).toHaveBeenCalledTimes(1);
      expect(deps.messageModel.completeBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    },
  );

  it('retries with a new operation when queue dispatch definitely failed', async () => {
    const deps = createDeps({
      callbackConsumed: true,
      existingOperation: true,
      markerStatus: 'error',
      pending: [finished('a')],
    });
    deps.agentOperationModel.findById.mockResolvedValue({
      error: { message: 'queue unavailable', type: 'QueueDispatchRejected' },
      id: 'op_bg_1',
      status: 'error',
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.execAgent).not.toHaveBeenCalled();
    expect(deps.messageModel.completeBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.messageModel.retryBackgroundSubAgentDelivery).toHaveBeenCalledWith(
      ['a'],
      expect.any(String),
      expect.objectContaining({
        error: 'queue unavailable',
        nextOperationId: expect.stringMatching(/^op_bg_/),
      }),
    );
  });

  it('observes an ambiguous timeout instead of rotating to a second operation', async () => {
    const deps = createDeps({ existingOperation: true, pending: [finished('a')] });
    deps.agentOperationModel.findById.mockResolvedValue({
      error: { message: 'publish timeout', type: 'QueueDispatchError' },
      id: 'op_bg_timeout',
      status: 'error',
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.execAgent).not.toHaveBeenCalled();
    expect(deps.messageModel.retryBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.messageModel.completeBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.messageModel.awaitBackgroundSubAgentDelivery).toHaveBeenCalled();
  });

  it('rotates after execAgent records a queue dispatch failure before throwing', async () => {
    const deps = createDeps({ pending: [finished('a')] });
    const dispatchFailure = {
      error: { message: 'publish rejected', type: 'QueueDispatchRejected' },
      id: 'op_bg_failed',
      status: 'error',
    };
    deps.agentOperationModel.findById
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(dispatchFailure);
    deps.execAgent.mockRejectedValue(new Error('publish rejected'));

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.execAgent).toHaveBeenCalledTimes(1);
    expect(deps.messageModel.completeBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.messageModel.retryBackgroundSubAgentDelivery).toHaveBeenCalledWith(
      ['a'],
      expect.any(String),
      expect.objectContaining({
        error: 'publish rejected',
        nextOperationId: expect.stringMatching(/^op_bg_/),
      }),
    );
  });

  it('does not wake again when a run durably consumed the callback', async () => {
    const deps = createDeps({ callbackConsumed: true, pending: [finished('a')] });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.execAgent).not.toHaveBeenCalled();
    expect(deps.messageModel.completeBackgroundSubAgentDelivery).toHaveBeenCalled();
  });

  it('never executes after a crash on the final permitted claim', async () => {
    const deps = createDeps({ pending: [finished('a')] });
    deps.messageModel.claimBackgroundSubAgentDelivery.mockResolvedValue([
      { attempts: 8, exhausted: true, id: 'a' },
    ]);
    deps.messageModel.retryBackgroundSubAgentDelivery.mockResolvedValue('failed');

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.execAgent).not.toHaveBeenCalled();
    expect(deps.agentOperationModel.reserveBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.messageModel.retryBackgroundSubAgentDelivery).toHaveBeenCalledWith(
      ['a'],
      expect.any(String),
      expect.objectContaining({ maxAttempts: 8 }),
    );
  });

  it('does not replay a terminal operation whose execution proof is missing', async () => {
    const deps = createDeps({ pending: [finished('a')] });
    deps.agentOperationModel.findById.mockResolvedValue({
      id: 'op_bg_1',
      status: 'done',
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.execAgent).not.toHaveBeenCalled();
    expect(deps.messageModel.completeBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.messageModel.retryBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.messageModel.awaitBackgroundSubAgentDelivery).toHaveBeenCalled();
  });

  it('finishes without dispatching when an existing run consumed the callback', async () => {
    const deps = createDeps({ callbackConsumed: true, pending: [finished('a')] });
    deps.agentOperationModel.findById.mockResolvedValue({
      id: 'op_bg_1',
      status: 'error',
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.execAgent).not.toHaveBeenCalled();
    expect(deps.messageModel.completeBackgroundSubAgentDelivery).toHaveBeenCalled();
  });

  it('dispatches an idle reservation left by a worker that died before execution', async () => {
    const deps = createDeps({
      existingOperation: true,
      markerStatus: 'idle',
      pending: [finished('a')],
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.agentOperationModel.reserveBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.execAgent).toHaveBeenCalledWith(
      expect.objectContaining({ reservedOperationId: expect.stringMatching(/^op_bg_/) }),
    );
  });

  it('starts with a stable operation id shared by every retry', async () => {
    const first = createDeps({ pending: [finished('a')] });
    first.execAgent.mockResolvedValue({ success: false });
    await deliverBackgroundSubAgentResults(first, { topicId: 'topic-1' });

    const second = createDeps({ pending: [finished('a')] });
    second.execAgent.mockResolvedValue({ operationId: 'wake-op', success: true });
    await deliverBackgroundSubAgentResults(second, { topicId: 'topic-1' });

    const firstId = first.execAgent.mock.calls[0][0].reservedOperationId;
    const secondId = second.execAgent.mock.calls[0][0].reservedOperationId;
    expect(firstId).toBe(secondId);
  });

  it('finishes a recovered group before adding results that arrived meanwhile', async () => {
    const deps = createDeps({
      pending: [
        finished('a', { state: { delivery: { operationId: 'op_bg_original' } } }),
        finished('b'),
      ],
    });
    deps.execAgent.mockResolvedValue({ operationId: 'op_bg_original', success: true });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.messageModel.claimBackgroundSubAgentDelivery).toHaveBeenCalledWith(
      ['a'],
      expect.any(Object),
    );
    expect(deps.execAgent).toHaveBeenCalledWith(
      expect.objectContaining({ reservedOperationId: 'op_bg_original' }),
    );
  });

  it('carries a failure as an error result', async () => {
    const deps = createDeps({
      pending: [finished('a', { state: { result: 'boom', status: 'error' } })],
    });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    const [{ results }] = deps.appendResultMessages.mock.calls[0];
    expect(results[0]).toMatchObject({ result: 'boom', status: 'error' });
  });

  it('leaves calls made inside a thread alone', async () => {
    const deps = createDeps({ pending: [finished('a', { threadId: 'user-thread' })] });

    await deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' });

    expect(deps.messageModel.claimBackgroundSubAgentDelivery).not.toHaveBeenCalled();
    expect(deps.execAgent).not.toHaveBeenCalled();
  });

  it('never throws, even when the topic lookup fails', async () => {
    const deps = createDeps({ pending: [finished('a')] });
    deps.topicModel.findById.mockRejectedValue(new Error('db down'));

    await expect(
      deliverBackgroundSubAgentResults(deps, { topicId: 'topic-1' }),
    ).resolves.toBeUndefined();
    expect(deps.messageModel.claimBackgroundSubAgentDelivery).not.toHaveBeenCalled();
  });
});
