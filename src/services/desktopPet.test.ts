import type { DesktopPetStatus } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  classifyDesktopPetRequestError,
  isMissingDesktopPetProcedure,
  requestDesktopPetStatus,
} from './desktopPet';

const mocks = vi.hoisted(() => ({
  createWorkspaceClient: vi.fn(),
  query: vi.fn(),
}));

vi.mock('@/libs/trpc/client', () => ({
  createWorkspaceLambdaClient: mocks.createWorkspaceClient,
}));

const status: DesktopPetStatus = {
  activity: 'idle',
  generatedAt: new Date(),
  recentDone: [],
  summary: { failed: 0, running: 0, waitingForHuman: 0 },
  topics: [],
  totalTopics: 0,
  truncated: false,
  version: 1,
};

beforeEach(() => {
  mocks.createWorkspaceClient.mockReset().mockReturnValue({
    desktopPet: { getStatus: { query: mocks.query } },
  });
  mocks.query.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('desktop pet service', () => {
  it('pins the personal scope, disables global errors and carries caller cancellation', async () => {
    mocks.query.mockResolvedValue({ data: status, success: true });
    const controller = new AbortController();

    await expect(
      requestDesktopPetStatus({
        includeAgentName: true,
        includeTopicTitle: false,
        signal: controller.signal,
      }),
    ).resolves.toEqual({ data: status, kind: 'success' });

    expect(mocks.createWorkspaceClient).toHaveBeenCalledWith(null, {
      suppressProxyErrorNotifications: true,
    });
    expect(mocks.query).toHaveBeenCalledWith(
      { includeAgentName: true, includeTopicTitle: false },
      { context: { showNotification: false }, signal: expect.any(AbortSignal) },
    );
  });

  it('bounds a hanging request to ten seconds', async () => {
    vi.useFakeTimers();
    let requestSignal: AbortSignal | undefined;
    mocks.query.mockImplementation((_input, options: { signal: AbortSignal }) => {
      requestSignal = options.signal;
      return new Promise(() => {});
    });

    const pending = requestDesktopPetStatus({
      includeAgentName: false,
      includeTopicTitle: false,
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(requestSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ cause: 'timeout', kind: 'error' });
    expect(requestSignal?.aborted).toBe(true);
  });

  it('clears the ten-second timer when caller cancellation wins first', async () => {
    vi.useFakeTimers();
    mocks.query.mockImplementation(() => new Promise(() => {}));
    const caller = new AbortController();

    const pending = requestDesktopPetStatus({
      includeAgentName: false,
      includeTopicTitle: false,
      signal: caller.signal,
    });
    expect(vi.getTimerCount()).toBe(1);
    caller.abort();

    await expect(pending).resolves.toEqual({ kind: 'cancelled' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects an unknown response version as an incompatible server', async () => {
    mocks.query.mockResolvedValue({
      data: { ...status, version: 2 },
      success: true,
    });

    await expect(
      requestDesktopPetStatus({
        includeAgentName: false,
        includeTopicTitle: false,
      }),
    ).resolves.toEqual({ kind: 'unsupported' });
  });

  it('recognizes an old server procedure miss only from the tRPC procedure shape', () => {
    const procedureError = {
      data: { code: 'NOT_FOUND', httpStatus: 404, path: 'desktopPet.getStatus' },
      message: 'No procedure found on path "desktopPet.getStatus"',
    };
    const gatewayError = {
      data: { code: 'NOT_FOUND', httpStatus: 404 },
      message: 'Not Found',
    };

    expect(isMissingDesktopPetProcedure(procedureError)).toBe(true);
    expect(classifyDesktopPetRequestError(procedureError)).toEqual({ kind: 'unsupported' });
    expect(
      classifyDesktopPetRequestError({
        data: { code: 'NOT_FOUND' },
        message: 'No procedure found on path "desktopPet.getStatus"',
      }),
    ).toEqual({ kind: 'unsupported' });
    expect(isMissingDesktopPetProcedure(gatewayError)).toBe(false);
    expect(classifyDesktopPetRequestError(gatewayError)).toMatchObject({
      cause: 'gateway',
      kind: 'error',
    });
  });

  it('keeps authorization, server and offline failures distinct', () => {
    expect(
      classifyDesktopPetRequestError({
        data: { code: 'UNAUTHORIZED', httpStatus: 401 },
      }),
    ).toMatchObject({ cause: 'unauthorized', kind: 'error' });
    expect(
      classifyDesktopPetRequestError({
        data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 },
      }),
    ).toMatchObject({ cause: 'server', kind: 'error' });
    expect(classifyDesktopPetRequestError(new TypeError('offline'))).toMatchObject({
      cause: 'network',
      kind: 'error',
    });
    expect(
      classifyDesktopPetRequestError({
        cause: { name: 'UnreadableServerResponseError', status: 401 },
      }),
    ).toMatchObject({ cause: 'unauthorized', kind: 'error' });
    expect(
      classifyDesktopPetRequestError({
        cause: { name: 'UnreadableServerResponseError', status: 403 },
      }),
    ).toMatchObject({ cause: 'forbidden', kind: 'error' });
    expect(
      classifyDesktopPetRequestError({
        cause: { name: 'UnreadableServerResponseError', status: 404 },
      }),
    ).toMatchObject({ cause: 'gateway', kind: 'error' });
  });
});
