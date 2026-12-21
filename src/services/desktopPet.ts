import { DESKTOP_PET_STATUS_VERSION, type DesktopPetStatus } from '@lobechat/types';

import { createWorkspaceLambdaClient } from '@/libs/trpc/client';

const PROCEDURE = 'desktopPet.getStatus';
export const DESKTOP_PET_REQUEST_TIMEOUT_MS = 10_000;

export type DesktopPetRequestFailure =
  'forbidden' | 'gateway' | 'network' | 'server' | 'timeout' | 'unauthorized';

export type DesktopPetRequestResult =
  | { data: DesktopPetStatus; kind: 'success' }
  | { kind: 'cancelled' }
  | { kind: 'unsupported' }
  | { cause: DesktopPetRequestFailure; error: unknown; kind: 'error' };

interface TrpcErrorShape {
  cause?: {
    name?: string;
    status?: number;
  };
  data?: {
    code?: string;
    httpStatus?: number;
    path?: string;
  };
  message?: string;
  status?: number;
}

const isAbortError = (error: unknown) =>
  error instanceof Error &&
  (error.name === 'AbortError' ||
    (error.cause instanceof Error && error.cause.name === 'AbortError') ||
    /aborted|signal is aborted/i.test(error.message));

/**
 * A tRPC procedure miss carries both NOT_FOUND and the missing procedure path.
 * A gateway's plain HTTP 404 does not have that tRPC shape and must remain a
 * retryable transport failure.
 */
export const isMissingDesktopPetProcedure = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as TrpcErrorShape;
  const pathMatches =
    candidate.data?.path === PROCEDURE ||
    new RegExp(`^No procedure found on path ["']?${PROCEDURE.replace('.', '\\.')}["']?$`).test(
      candidate.message ?? '',
    );

  return candidate.data?.code === 'NOT_FOUND' && pathMatches;
};

export const classifyDesktopPetRequestError = (
  error: unknown,
): Extract<DesktopPetRequestResult, { kind: 'cancelled' | 'error' | 'unsupported' }> => {
  if (isAbortError(error)) return { kind: 'cancelled' };
  if (isMissingDesktopPetProcedure(error)) return { kind: 'unsupported' };

  const candidate = error as TrpcErrorShape;
  const code = candidate?.data?.code;
  const status =
    candidate?.data?.httpStatus ??
    (typeof candidate?.status === 'number' ? candidate.status : undefined) ??
    (typeof candidate?.cause?.status === 'number' ? candidate.cause.status : undefined);

  if (code === 'UNAUTHORIZED' || status === 401)
    return { cause: 'unauthorized', error, kind: 'error' };
  if (code === 'FORBIDDEN' || status === 403) return { cause: 'forbidden', error, kind: 'error' };
  if (status === 404) {
    return { cause: 'gateway', error, kind: 'error' };
  }
  if (status !== undefined || code) {
    return { cause: 'server', error, kind: 'error' };
  }
  return { cause: 'network', error, kind: 'error' };
};

let personalClient: ReturnType<typeof createWorkspaceLambdaClient> | undefined;

/**
 * Polling uses a client pinned to the personal scope and isolated from chat's
 * batch client. Global notifications stay disabled on every desktop-pet call.
 */
export const requestDesktopPetStatus = async ({
  alerts,
  includeAgentName,
  includeTopicTitle,
  signal,
}: {
  alerts?: ('running' | 'approval' | 'failure' | 'review' | 'budget')[];
  includeAgentName: boolean;
  includeTopicTitle: boolean;
  signal?: AbortSignal;
}): Promise<DesktopPetRequestResult> => {
  if (signal?.aborted) return { kind: 'cancelled' };

  personalClient ??= createWorkspaceLambdaClient(null, {
    suppressProxyErrorNotifications: true,
  });
  const controller = new AbortController();
  const timeoutToken = Symbol('desktopPetTimeout');
  const abortToken = Symbol('desktopPetAbort');
  let rejectStop!: (reason: symbol) => void;
  const stop = new Promise<never>((_, reject) => {
    rejectStop = reject;
  });
  const abortFromCaller = () => {
    controller.abort();
    rejectStop(abortToken);
  };
  signal?.addEventListener('abort', abortFromCaller, { once: true });
  const timeout = setTimeout(() => {
    controller.abort();
    rejectStop(timeoutToken);
  }, DESKTOP_PET_REQUEST_TIMEOUT_MS);

  try {
    const response = await Promise.race([
      personalClient.desktopPet.getStatus.query(
        { alerts, includeAgentName, includeTopicTitle },
        {
          context: { showNotification: false },
          signal: controller.signal,
        },
      ),
      stop,
    ]);

    if (!response.data || response.data.version !== DESKTOP_PET_STATUS_VERSION) {
      return { kind: 'unsupported' };
    }
    return { data: response.data, kind: 'success' };
  } catch (error) {
    if (error === timeoutToken) {
      return { cause: 'timeout', error: new Error('Desktop pet request timed out'), kind: 'error' };
    }
    if (error === abortToken) return { kind: 'cancelled' };
    return classifyDesktopPetRequestError(error);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abortFromCaller);
  }
};
