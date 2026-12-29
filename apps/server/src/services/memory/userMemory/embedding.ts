import { DEFAULT_USER_MEMORY_EMBEDDING_DIMENSIONS } from '@lobechat/const';
import type { ModelRuntime } from '@lobechat/model-runtime';
import { RequestTrigger, type SpendOrigin } from '@lobechat/types';

import { parseMemoryExtractionConfig } from '@/server/globalConfig/parseMemoryExtractionConfig';
import { encodeAsync } from '@/utils/tokenizer';
import { resolveEmbeddingTokenLimit, trimEmbeddingInput } from '@/utils/tokenizer/embedding';

const EMBEDDING_MAX_ATTEMPTS = 3;
const EMBEDDING_RETRY_BASE_DELAY_MS = 300;
const EMBEDDING_RETRY_JITTER_MS = 300;

const TIMEOUT_ERROR_CODES = new Set([
  'ESOCKETTIMEDOUT',
  'ETIMEDOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
]);
const NETWORK_ERROR_CODES = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'UND_ERR_CLOSED',
  'UND_ERR_SOCKET',
]);
const TIMEOUT_MESSAGE_PATTERN =
  /\b(?:ESOCKETTIMEDOUT|ETIMEDOUT|UND_ERR_(?:BODY|CONNECT|HEADERS)_TIMEOUT)\b|timed? ?out|\btimeout\b|deadline exceeded/i;
const NETWORK_MESSAGE_PATTERN =
  /\b(?:EAI_AGAIN|ECONNREFUSED|ECONNABORTED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EPIPE|UND_ERR_(?:CLOSED|SOCKET))\b|socket hang up|connection (?:reset|refused|closed|aborted)|other side closed|client network socket disconnected|network error|fetch failed/i;

type EmbeddingErrorKind = 'http' | 'network' | 'timeout' | 'unknown';

interface EmbeddingErrorSummary {
  kind: EmbeddingErrorKind;
  status?: number;
}

const getErrorStatus = (error: Record<string, unknown>): number | undefined => {
  const candidates = [
    error.status,
    error.statusCode,
    (error.response as Record<string, unknown> | undefined)?.status,
    (error.data as Record<string, unknown> | undefined)?.httpStatus,
  ];
  const structuredStatus = candidates.find(
    (value): value is number => typeof value === 'number' && value >= 100 && value <= 599,
  );
  if (structuredStatus !== undefined) return structuredStatus;

  if (typeof error.message !== 'string') return undefined;
  const messageStatus = error.message.match(
    /^(?:HTTP\s+)?([45]\d{2})\b|\bstatus(?: code)?\s+([45]\d{2})\b/i,
  );
  const parsedStatus = Number(messageStatus?.[1] ?? messageStatus?.[2]);
  return parsedStatus >= 400 && parsedStatus <= 599 ? parsedStatus : undefined;
};

/**
 * Classifies provider/runtime errors without retaining their raw messages, which may include
 * credentials or request URLs. Only a normalized failure kind and HTTP status are safe to log.
 */
const summarizeEmbeddingError = (error: unknown): EmbeddingErrorSummary => {
  const findHttpStatus = (
    value: unknown,
    depth = 0,
    visited = new WeakSet<object>(),
  ): number | undefined => {
    if (depth > 6 || value === null || value === undefined) return undefined;
    if (typeof value === 'string') return getErrorStatus({ message: value });
    if (typeof value !== 'object' || visited.has(value)) return undefined;
    visited.add(value);

    const record = value as Record<string, unknown>;
    const status = getErrorStatus(record);
    if (status !== undefined && status >= 400) return status;

    for (const nested of [record.cause, record.error, record.data, record.response]) {
      const nestedStatus = findHttpStatus(nested, depth + 1, visited);
      if (nestedStatus !== undefined) return nestedStatus;
    }

    return undefined;
  };

  const status = findHttpStatus(error);
  if (status !== undefined) {
    return {
      kind: status === 408 || status === 504 ? 'timeout' : 'http',
      status,
    };
  }

  let kind: EmbeddingErrorKind | undefined;
  const visited = new WeakSet<object>();

  const visit = (value: unknown, depth: number) => {
    if (depth > 6 || value === null || value === undefined) return;
    if (typeof value === 'string') {
      if (TIMEOUT_MESSAGE_PATTERN.test(value)) kind = 'timeout';
      else if (NETWORK_MESSAGE_PATTERN.test(value)) kind = 'network';
      return;
    }
    if (typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);

    const record = value as Record<string, unknown>;
    const code = typeof record.code === 'string' ? record.code.toUpperCase() : undefined;

    if (
      (code && TIMEOUT_ERROR_CODES.has(code)) ||
      record.name === 'TimeoutError' ||
      (typeof record.message === 'string' && TIMEOUT_MESSAGE_PATTERN.test(record.message))
    ) {
      kind = 'timeout';
      return;
    }

    if (
      (code && NETWORK_ERROR_CODES.has(code)) ||
      (typeof record.message === 'string' && NETWORK_MESSAGE_PATTERN.test(record.message))
    ) {
      kind = 'network';
      return;
    }

    for (const nested of [record.cause, record.error, record.data, record.response]) {
      visit(nested, depth + 1);
      if (kind === 'network' || kind === 'timeout') return;
    }
  };

  visit(error, 0);

  return { kind: kind ?? 'unknown' };
};

const getEmbeddingRetryDelayMs = (retry: number) =>
  EMBEDDING_RETRY_BASE_DELAY_MS * 2 ** (retry - 1) +
  Math.floor(Math.random() * EMBEDDING_RETRY_JITTER_MS);

const abortReason = (signal: AbortSignal) =>
  signal.reason instanceof Error
    ? signal.reason
    : new DOMException('The operation was aborted', 'AbortError');

const wait = (delayMs: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal!));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

const requestEmbeddingsWithRetry = async <T>(
  request: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      const { kind } = summarizeEmbeddingError(error);
      const retryable = kind === 'network' || kind === 'timeout';
      if (signal?.aborted) throw abortReason(signal);
      if (attempt >= EMBEDDING_MAX_ATTEMPTS || !retryable) throw error;

      await wait(getEmbeddingRetryDelayMs(attempt), signal);
    }
  }
};

export interface UserMemoryEmbeddingRuntime {
  /**
   * Runtime embedding method used by memory-specific call sites.
   */
  embeddings: ModelRuntime['embeddings'];
}

/**
 * Options for embedding user-memory text with memory-specific trimming.
 */
export interface EmbedUserMemoryTextsParams {
  /**
   * Embedding dimension requested by the memory table schema.
   *
   * @default DEFAULT_USER_MEMORY_EMBEDDING_DIMENSIONS
   */
  dimensions?: number;
  /**
   * User memory texts to embed. Empty values keep their output slot as `undefined`.
   */
  input: Array<string | null | undefined>;
  /**
   * Embedding model name passed to the runtime.
   */
  model: string;
  /**
   * Runtime that performs the provider request.
   */
  runtime: UserMemoryEmbeddingRuntime;
  /** Cancels an in-flight provider request and any retry backoff. */
  signal?: AbortSignal;
  /**
   * Stable call-site label used for trim diagnostics.
   */
  source: string;
  /**
   * Origin attribution for the embedding spend. A shared-agent visitor run
   * supplies it so the embedding is billed to the shared agent instead of
   * disappearing into the creator's plain memory usage; its `trigger`
   * overrides the default {@link RequestTrigger.Memory}.
   */
  spendOrigin?: SpendOrigin;
  /**
   * User id passed to runtime billing/tracing metadata.
   */
  userId: string;
}

/**
 * Embeds user-memory text after applying the memory embedding context limit.
 *
 * Use when:
 * - User memory search, tools, or maintenance jobs call an embedding model
 * - Inputs may contain long chat/tool payloads or stored memory text
 *
 * Expects:
 * - `input` order must be meaningful to the caller
 * - `runtime.embeddings` returns vectors in request input order
 *
 * Returns:
 * - An output array with the same length as `input`
 * - `undefined` for empty values or values trimmed to empty text
 */
export const embedUserMemoryTexts = async (
  params: EmbedUserMemoryTextsParams,
): Promise<Array<number[] | undefined>> => {
  const { embedding } = parseMemoryExtractionConfig();
  const tokenLimit = resolveEmbeddingTokenLimit(params.model, embedding.contextLimit);
  const requests: Array<{ index: number; text: string }> = [];

  for (const [index, value] of params.input.entries()) {
    if (typeof value !== 'string') continue;

    const trimmedValue = value.trim();
    if (!trimmedValue) continue;

    const text = await trimEmbeddingInput(trimmedValue, params.model, tokenLimit);
    const normalizedText = text.trim();
    if (!normalizedText) continue;

    if (tokenLimit) {
      const [originalTokens, trimmedTokens] = await Promise.all([
        encodeAsync(trimmedValue),
        encodeAsync(normalizedText),
      ]);

      if (trimmedTokens < originalTokens) {
        console.warn('[user-memory] trimmed embedding input', {
          limit: tokenLimit,
          model: params.model,
          originalTokens,
          source: params.source,
          trimmedTokens,
          userId: params.userId,
        });
      }
    }

    requests.push({ index, text: normalizedText });
  }

  const outputs = params.input.map<number[] | undefined>(() => undefined);
  if (requests.length === 0) return outputs;

  const embeddings = await requestEmbeddingsWithRetry(
    () =>
      params.runtime.embeddings(
        {
          dimensions: params.dimensions ?? DEFAULT_USER_MEMORY_EMBEDDING_DIMENSIONS,
          input: requests.map((item) => item.text),
          model: params.model,
        },
        {
          metadata: {
            ...params.spendOrigin,
            trigger: params.spendOrigin?.trigger ?? RequestTrigger.Memory,
          },
          // The shared retry loop owns the complete three-attempt budget for each memory
          // embedding. Disabling per-attempt SDK retries keeps actual provider requests within it.
          maxRetries: 0,
          ...(params.signal ? { signal: params.signal } : {}),
          user: params.userId,
        },
      ),
    params.signal,
  );

  for (const [requestIndex, embeddingVector] of (embeddings ?? []).entries()) {
    const request = requests[requestIndex];
    if (!request || !embeddingVector) continue;

    outputs[request.index] = embeddingVector;
  }

  return outputs;
};

/**
 * Search can continue with lexical retrieval when embeddings remain unavailable. This wrapper
 * is intentionally limited to search call sites so persistence paths still surface write errors.
 */
export const embedUserMemoryTextsForSearch = async (
  params: EmbedUserMemoryTextsParams,
): Promise<Array<number[] | undefined>> => {
  try {
    return await embedUserMemoryTexts(params);
  } catch (error) {
    const summary = summarizeEmbeddingError(error);
    console.warn('[user-memory] embedding unavailable; using lexical search', {
      error: summary,
      inputCount: params.input.length,
      retryable: summary.kind === 'network' || summary.kind === 'timeout',
      source: params.source,
    });
    return params.input.map(() => undefined);
  }
};
