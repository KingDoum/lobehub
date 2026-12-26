import type { DesktopPetCompletedItem, DesktopPetStatus } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { notifyAutonomyChange } from '@/services/autonomyEvents';
import { useUserStore } from '@/store/user';

import { DESKTOP_PET_SNAPSHOT_TTL_MS } from './petState';
import { useDesktopPetStatus } from './useDesktopPetStatus';

const mocks = vi.hoisted(() => ({
  notices: new Map<string, () => void>(),
  origin: { current: 'https://one.example' },
  request: vi.fn(),
  workspace: { current: null as string | null },
}));
let pageVisibility: DocumentVisibilityState = 'visible';
let networkOnline = true;

vi.mock('@/libs/realtime', () => ({
  useRealtimeTopic: (topic: { kind: string } | null, handler: () => void) => {
    if (topic) mocks.notices.set(topic.kind, handler);
  },
}));
vi.mock('@/hooks/useAppOrigin', () => ({ useAppOrigin: () => mocks.origin.current }));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => mocks.workspace.current,
}));
vi.mock('@/services/desktopPet', () => ({
  DESKTOP_PET_REQUEST_TIMEOUT_MS: 10_000,
  requestDesktopPetStatus: mocks.request,
}));

const user = (id: string) => ({ id, username: id });
const originalUserState = useUserStore.getState();

const deferred = <T>() => {
  let reject!: (reason?: unknown) => void;
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
};

const success = (
  _label: string,
  recentDone: DesktopPetCompletedItem[] = [],
): { data: DesktopPetStatus; kind: 'success' } => ({
  data: {
    activity: 'idle',
    generatedAt: new Date(0),
    recentDone,
    summary: { failed: 0, running: 0, waitingForHuman: 0 },
    topics: [],
    totalTopics: 0,
    truncated: false,
    version: 1,
  } satisfies DesktopPetStatus,
  kind: 'success' as const,
});

const completed = (id: string): DesktopPetCompletedItem => ({
  activity: 'completed',
  agentId: 'agent',
  completionId: `${id}:completed`,
  operationId: id,
  reason: 'completed',
  since: new Date(0),
  sinceSource: 'operationCompletedAt',
  topicId: `topic-${id}`,
});

const flush = async (milliseconds = 0) => {
  await act(async () => {
    if (milliseconds > 0) await vi.advanceTimersByTimeAsync(milliseconds);
    else await Promise.resolve();
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  mocks.origin.current = 'https://one.example';
  mocks.workspace.current = null;
  mocks.request.mockReset();
  pageVisibility = 'visible';
  networkOnline = true;
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => pageVisibility,
  });
  Object.defineProperty(navigator, 'onLine', {
    configurable: true,
    get: () => networkOnline,
  });
  useUserStore.setState({
    isSignedIn: true,
    user: user('account-a') as never,
  });
});

afterEach(() => {
  vi.useRealTimers();
  useUserStore.setState(originalUserState, true);
  mocks.origin.current = 'https://one.example';
  mocks.workspace.current = null;
  delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
  delete (navigator as { onLine?: boolean }).onLine;
});

describe('useDesktopPetStatus polling and lifetime', () => {
  it('stays disabled and does not poll until the feature is explicitly enabled', async () => {
    const { result, unmount } = renderHook(() => useDesktopPetStatus());

    expect(result.current).toMatchObject({ connection: 'disabled', data: null });
    await flush(60_000);
    expect(mocks.request).not.toHaveBeenCalled();
    unmount();
  });

  it('polls every 15 seconds and reuses a result requested again within 7.5 seconds', async () => {
    let calls = 0;
    mocks.request.mockImplementation(async () => success(`call-${++calls}`));
    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(1);

    await flush(5_000);
    result.current.refresh();
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(1);

    await flush(10_000);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    unmount();
  });

  it('removes private labels before caching an unexpected response and its completion', async () => {
    const privateCompletion: DesktopPetCompletedItem = {
      ...completed('completed'),
      agentName: 'Unexpected agent',
      topicTitle: 'Unexpected topic',
    };
    mocks.request.mockResolvedValue({
      data: {
        ...success('private', [privateCompletion]).data,
        topics: [
          {
            item: {
              activity: 'waitingForHuman',
              agentId: 'agent',
              agentName: 'Unexpected agent',
              operationId: 'operation',
              reason: 'approvalPending',
              since: new Date(0),
              sinceSource: 'operationCreatedAt',
              topicId: 'topic',
              topicTitle: 'Unexpected topic',
            },
            topicId: 'topic',
          },
        ],
      },
      kind: 'success',
    });

    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();

    expect(result.current.data?.topics[0].item).not.toHaveProperty('agentName');
    expect(result.current.data?.topics[0].item).not.toHaveProperty('topicTitle');
    expect(result.current.celebration).toBeNull();
    unmount();
  });

  it('does not cache private fields when a completion is announced without permission', async () => {
    const privateCompletion: DesktopPetCompletedItem = {
      ...completed('completed'),
      agentName: 'Unexpected agent',
      topicTitle: 'Unexpected topic',
    };
    mocks.request
      .mockResolvedValueOnce(success('initial'))
      .mockResolvedValueOnce(success('completion', [privateCompletion]));

    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    await flush(15_000);

    expect(result.current.celebration).not.toBeNull();
    expect(result.current.celebration).not.toHaveProperty('agentName');
    expect(result.current.celebration).not.toHaveProperty('topicTitle');
    unmount();
  });

  it('clears the snapshot at 45 seconds even while a newer request is pending', async () => {
    mocks.request
      .mockResolvedValueOnce(success('fresh'))
      .mockImplementationOnce(() => new Promise(() => {}));
    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    expect(result.current.data?.generatedAt).toEqual(new Date(0));

    await flush(5_000);
    result.current.refresh();
    await flush();
    await flush(DESKTOP_PET_SNAPSHOT_TTL_MS - 5_000 - 1);
    expect(result.current).toMatchObject({ isStale: false });
    expect(result.current.data).not.toBeNull();
    await flush(1);
    expect(result.current).toMatchObject({
      connection: 'expired',
      data: null,
      isStale: true,
    });
    unmount();
  });

  it('times out a hanging first request at 10 seconds and expires the initial state at 45', async () => {
    mocks.request.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(
            () =>
              resolve({
                cause: 'timeout',
                error: new Error('timed out'),
                kind: 'error',
              }),
            10_000,
          );
        }),
    );
    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush(9_999);
    expect(result.current.connection).toBe('loading');

    await flush(1);
    expect(result.current).toMatchObject({
      connection: 'error',
      error: 'timeout',
    });
    await flush(35_000);
    expect(result.current).toMatchObject({
      connection: 'expired',
      data: null,
      isStale: true,
    });
    unmount();
  });

  it('aborts an in-flight request when the component unmounts', async () => {
    let requestSignal: AbortSignal | undefined;
    mocks.request.mockImplementation(({ signal }: { signal: AbortSignal }) => {
      requestSignal = signal;
      return new Promise(() => {});
    });
    const { unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    expect(requestSignal?.aborted).toBe(false);

    unmount();
    expect(requestSignal?.aborted).toBe(true);
  });

  it('aborts an in-flight timeout when the page hides and does not revive it', async () => {
    let calls = 0;
    let requestSignal: AbortSignal | undefined;
    mocks.request.mockImplementation(({ signal }: { signal: AbortSignal }) => {
      calls += 1;
      requestSignal = signal;
      return new Promise(() => {});
    });
    const { unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush(5_000);
    expect(requestSignal?.aborted).toBe(false);

    await act(async () => {
      pageVisibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(requestSignal?.aborted).toBe(true);
    await flush(10_000);
    expect(calls).toBe(1);
    unmount();
  });

  it('pauses while hidden and refreshes immediately when visible again', async () => {
    let calls = 0;
    mocks.request.mockImplementation(async () => success(`call-${++calls}`));
    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(1);

    await act(async () => {
      pageVisibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush(60_000);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(result.current.data).toBeNull();

    await act(async () => {
      pageVisibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(result.current.connection).toBe('ready');
    unmount();
  });

  it('does not celebrate a completion that arrives after a short hidden period', async () => {
    mocks.request
      .mockResolvedValueOnce(success('initial'))
      .mockResolvedValueOnce(success('returned', [completed('while-hidden')]));
    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();

    await act(async () => {
      pageVisibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush(5_000);
    await act(async () => {
      pageVisibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush();

    expect(result.current.connection).toBe('ready');
    expect(result.current.celebration).toBeNull();
    unmount();
  });

  it('invalidates offline data immediately and refreshes without celebrating on recovery', async () => {
    mocks.request
      .mockResolvedValueOnce(success('online'))
      .mockResolvedValueOnce(success('recovered', [completed('while-offline')]));
    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    expect(result.current.data).not.toBeNull();

    await act(async () => {
      networkOnline = false;
      window.dispatchEvent(new Event('offline'));
    });
    expect(result.current).toMatchObject({
      connection: 'error',
      data: null,
      error: 'network',
      isStale: true,
    });
    await flush(60_000);
    expect(mocks.request).toHaveBeenCalledTimes(1);

    await act(async () => {
      networkOnline = true;
      window.dispatchEvent(new Event('online'));
    });
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({ connection: 'ready', celebration: null });
    unmount();
  });

  it('backs failed gateway polls off at 15 then 30 seconds', async () => {
    mocks.request.mockResolvedValue({
      cause: 'gateway',
      error: new Error('bad gateway'),
      kind: 'error',
    });
    renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(1);

    await flush(14_999);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    await flush(1);
    expect(mocks.request).toHaveBeenCalledTimes(2);

    await flush(29_999);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    await flush(1);
    expect(mocks.request).toHaveBeenCalledTimes(3);
  });
});

describe('useDesktopPetStatus identity and privacy scope', () => {
  it('drops A responses after A to B to A and accepts only the newest login generation', async () => {
    const firstA = deferred<ReturnType<typeof success>>();
    const accountB = deferred<ReturnType<typeof success>>();
    const secondA = deferred<ReturnType<typeof success>>();
    mocks.request
      .mockImplementationOnce(() => firstA.promise)
      .mockImplementationOnce(() => accountB.promise)
      .mockImplementationOnce(() => secondA.promise);

    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    await act(async () => {
      useUserStore.setState({ user: user('account-b') as never });
    });
    await flush();
    await act(async () => {
      useUserStore.setState({ user: user('account-a') as never });
    });
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(3);

    firstA.resolve(success('old-a'));
    await flush();
    expect(result.current.data).toBeNull();

    const newest = success('new-a');
    secondA.resolve(newest);
    await flush();
    expect(result.current.data).toBe(newest.data);

    accountB.resolve(success('old-b'));
    await flush();
    expect(result.current.data).toBe(newest.data);
    unmount();
  });

  it('clears immediately for privacy, origin and workspace changes', async () => {
    const first = deferred<ReturnType<typeof success>>();
    const privacy = deferred<ReturnType<typeof success>>();
    const origin = deferred<ReturnType<typeof success>>();
    mocks.request
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => privacy.promise)
      .mockImplementationOnce(() => origin.promise);

    const { result, rerender, unmount } = renderHook(
      (options: { enabled: boolean; includeAgentName?: boolean }) => useDesktopPetStatus(options),
      { initialProps: { enabled: true } },
    );
    first.resolve(success('initial'));
    await flush();
    expect(result.current.data).not.toBeNull();

    rerender({ enabled: true, includeAgentName: true });
    expect(result.current).toMatchObject({ connection: 'loading', data: null });
    expect(mocks.request).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeAgentName: true }),
    );

    privacy.resolve(success('private'));
    await flush();
    mocks.origin.current = 'https://two.example';
    rerender({ enabled: true, includeAgentName: true });
    expect(result.current).toMatchObject({ connection: 'loading', data: null });
    expect(mocks.request).toHaveBeenCalledTimes(3);

    origin.resolve(success('second-origin'));
    await flush();
    mocks.workspace.current = 'workspace';
    rerender({ enabled: true, includeAgentName: true });
    expect(result.current).toMatchObject({ connection: 'disabled', data: null });
    expect(mocks.request).toHaveBeenCalledTimes(3);
    unmount();
  });
});

describe('useDesktopPetStatus service compatibility and completion', () => {
  it('stops polling an old server but retries a gateway failure after a scope change', async () => {
    mocks.request
      .mockResolvedValueOnce({ kind: 'unsupported' })
      .mockResolvedValueOnce({
        cause: 'gateway',
        error: new Error('Not Found'),
        kind: 'error',
      })
      .mockImplementationOnce(() => new Promise(() => {}));
    const { result, rerender, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    expect(result.current.connection).toBe('unsupported');

    await flush(60_000);
    expect(mocks.request).toHaveBeenCalledTimes(1);

    mocks.origin.current = 'https://new.example';
    rerender();
    await flush();
    expect(result.current).toMatchObject({ connection: 'error', error: 'gateway' });
    await flush(15_000);
    expect(mocks.request).toHaveBeenCalledTimes(3);
    unmount();
  });

  it('keeps an incompatible-server terminal across network events and allows one manual recheck', async () => {
    const retry = deferred<ReturnType<typeof success>>();
    mocks.request
      .mockResolvedValueOnce({ kind: 'unsupported' })
      .mockImplementationOnce(() => retry.promise);
    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    expect(result.current.connection).toBe('unsupported');

    await act(async () => {
      networkOnline = false;
      window.dispatchEvent(new Event('offline'));
    });
    expect(result.current.connection).toBe('unsupported');
    await act(async () => {
      networkOnline = true;
      window.dispatchEvent(new Event('online'));
    });
    expect(result.current.connection).toBe('unsupported');

    result.current.refresh();
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(result.current.connection).toBe('loading');
    retry.resolve(success('compatible'));
    await flush();
    expect(result.current.connection).toBe('ready');
    unmount();
  });

  it('does not celebrate the first snapshot and emits a new completion once', async () => {
    const first = completed('first');
    const next = completed('next');
    mocks.request
      .mockResolvedValueOnce(success('initial', [first]))
      .mockResolvedValueOnce(success('same', [first]))
      .mockResolvedValueOnce(success('new', [first, next]));
    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    expect(result.current.celebration).toBeNull();

    await flush(15_000);
    expect(result.current.celebration).toBeNull();
    await flush(15_000);
    expect(result.current.celebration).toBe(next);
    await flush(4_999);
    expect(result.current.celebration).toBe(next);
    await flush(1);
    expect(result.current.celebration).toBeNull();
    unmount();
  });

  it('does not celebrate a completion while another reminder is active', async () => {
    const busy = success('busy', [completed('new-while-busy')]);
    busy.data.summary.waitingForHuman = 1;
    busy.data.activity = 'waitingForHuman';
    mocks.request.mockResolvedValueOnce(success('initial')).mockResolvedValueOnce(busy);
    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    await flush(15_000);

    expect(result.current.connection).toBe('ready');
    expect(result.current.celebration).toBeNull();
    unmount();
  });

  it('keeps working during channel runs and drops unsolicited channel names', async () => {
    const busy = success('busy', [completed('other-topic')]);
    busy.data.summary.channelRunning = 1;
    busy.data.channelAgentNames = ['Private'];
    busy.data.activity = 'running';
    mocks.request.mockResolvedValueOnce(success('initial')).mockResolvedValueOnce(busy);
    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    await flush(15_000);
    expect(result.current.data?.summary.channelRunning).toBe(1);
    expect(result.current.data).not.toHaveProperty('channelAgentNames');
    expect(result.current.celebration).toBeNull();
    unmount();
  });

  it('does not celebrate when animation is disallowed', async () => {
    mocks.request
      .mockResolvedValueOnce(success('initial'))
      .mockResolvedValueOnce(success('complete', [completed('new')]));
    const { result, unmount } = renderHook(() =>
      useDesktopPetStatus({ allowCelebration: false, enabled: true }),
    );
    await flush();
    await flush(15_000);

    expect(result.current.celebration).toBeNull();
    unmount();
  });

  it('rebuilds the completion baseline when an expired snapshot is recovered', async () => {
    const pending = new Promise<ReturnType<typeof success>>(() => {});
    mocks.request
      .mockResolvedValueOnce(success('initial'))
      .mockImplementationOnce(() => pending)
      .mockResolvedValueOnce(success('expired-recovery', [completed('missed')]));
    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    await flush(15_000);

    await act(async () => {
      pageVisibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush(30_000);
    expect(result.current.connection).toBe('expired');

    await act(async () => {
      pageVisibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await flush();
    expect(result.current.connection).toBe('ready');
    expect(result.current.celebration).toBeNull();
    unmount();
  });

  it('does not celebrate completions that appear during offline recovery', async () => {
    mocks.request
      .mockResolvedValueOnce(success('initial'))
      .mockResolvedValueOnce({
        cause: 'network',
        error: new TypeError('offline'),
        kind: 'error',
      })
      .mockResolvedValueOnce(success('recovered', [completed('during-outage')]));
    const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
    await flush();
    await flush(15_000);
    expect(result.current.connection).toBe('error');

    await flush(7_500);
    result.current.refresh();
    await flush();
    expect(result.current.connection).toBe('ready');
    expect(result.current.celebration).toBeNull();
    unmount();
  });

  it.each(['unauthorized', 'forbidden'] as const)(
    'clears a titled snapshot and celebration after %s without replacing the terminal reason',
    async (terminal) => {
      const labeled = completed('private-completion');
      labeled.agentName = 'Private agent';
      labeled.topicTitle = 'Private topic';
      mocks.request
        .mockResolvedValueOnce(success('initial'))
        .mockResolvedValueOnce(success('completion', [labeled]))
        .mockResolvedValueOnce({
          cause: terminal,
          error: new Error(terminal),
          kind: 'error',
        });
      const { result, unmount } = renderHook(() =>
        useDesktopPetStatus({
          enabled: true,
          includeAgentName: true,
          includeTopicTitle: true,
        }),
      );
      await flush();
      await flush(15_000);
      expect(result.current.data?.recentDone[0]).toMatchObject({
        agentName: 'Private agent',
        topicTitle: 'Private topic',
      });
      expect(result.current.celebration).toBe(labeled);

      await flush(7_500);
      result.current.refresh();
      await flush();
      expect(result.current).toMatchObject({
        celebration: null,
        connection: 'error',
        data: null,
        error: terminal,
        isStale: true,
      });

      await act(async () => {
        networkOnline = false;
        window.dispatchEvent(new Event('offline'));
      });
      await act(async () => {
        networkOnline = true;
        window.dispatchEvent(new Event('online'));
      });
      result.current.refresh();
      await flush();
      expect(result.current.error).toBe(terminal);
      expect(mocks.request).toHaveBeenCalledTimes(3);
      unmount();
    },
  );
});

it('refreshes after a decision even inside the request reuse window', async () => {
  const busy = success('pending');
  busy.data.summary.waitingForHuman = 1;
  busy.data.activity = 'waitingForHuman';
  mocks.request.mockResolvedValueOnce(busy).mockResolvedValue(success('cleared'));
  const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
  await flush();
  expect(result.current.data?.summary.waitingForHuman).toBe(1);
  notifyAutonomyChange();
  await flush();
  expect(result.current.data?.summary.waitingForHuman).toBe(0);
  unmount();
});

it('snoozes only authorizations and restores the original selection on resume', async () => {
  mocks.request.mockResolvedValue(success('idle'));
  const { result, unmount } = renderHook(() =>
    useDesktopPetStatus({ enabled: true, alerts: 'approval,budget' }),
  );
  await flush();
  act(() => result.current.reminders!.mute('halfHour'));
  await flush();
  expect(mocks.request.mock.lastCall?.[0].alerts).toEqual(['budget']);
  act(() => result.current.reminders!.mute('resume'));
  await flush();
  expect(mocks.request.mock.lastCall?.[0].alerts).toEqual(['approval', 'budget']);
  unmount();
});

it('counts only newly completed distinct topics in the five second reminder', async () => {
  const first = completed('a');
  mocks.request
    .mockResolvedValueOnce(success('baseline', [first]))
    .mockResolvedValueOnce(
      success('idle', [first, completed('b'), completed('c'), completed('c')]),
    );
  const { result, unmount } = renderHook(() => useDesktopPetStatus({ enabled: true }));
  await flush();
  await flush(15000);
  expect(result.current.completionCount).toBe(2);
  await flush(5000);
  expect(result.current.completionCount).toBe(0);
  unmount();
});

it('suppresses approval counts even if an older backend ignores the selected alerts', async () => {
  const busy = success('old');
  busy.data.summary.waitingForHuman = 1;
  busy.data.activity = 'waitingForHuman';
  mocks.request.mockResolvedValue(busy);
  const { result, unmount } = renderHook(() =>
    useDesktopPetStatus({ enabled: true, alerts: 'running' }),
  );
  await flush();
  expect(result.current.data?.summary.waitingForHuman).toBe(0);
  expect(result.current.data?.activity).toBe('idle');
  unmount();
});

it('coalesces operation and channel pushes and rechecks after an in-flight request', async () => {
  const inflight = deferred<ReturnType<typeof success>>();
  const reload = vi.fn();
  mocks.request
    .mockResolvedValueOnce(success('initial'))
    .mockReturnValueOnce(inflight.promise)
    .mockResolvedValue(success('final'));
  const { unmount } = renderHook(() =>
    useDesktopPetStatus({ enabled: true, onWorkChange: reload }),
  );
  await flush();
  mocks.notices.get('operation')!();
  mocks.notices.get('channel')!();
  await flush(250);
  expect(mocks.request).toHaveBeenCalledTimes(2);
  mocks.notices.get('operation')!();
  await flush(300);
  expect(mocks.request).toHaveBeenCalledTimes(2);
  inflight.resolve(success('middle'));
  await flush();
  await flush(250);
  expect(mocks.request).toHaveBeenCalledTimes(3);
  expect(reload).toHaveBeenCalledTimes(2);
  unmount();
});
