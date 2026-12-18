import { createOpenAICompatibleRuntime } from '@lobechat/model-runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { UserMemoryEmbeddingRuntime } from '../embedding';
import { embedUserMemoryTexts, embedUserMemoryTextsForSearch } from '../embedding';

const mocks = vi.hoisted(() => ({
  contextLimit: 3 as number | undefined,
  encodeAsync: vi.fn(async (text: string) => text.split(/\s+/).filter(Boolean).length),
  trimBasedOnBatchProbe: vi.fn(async (text: string, limit?: number) =>
    text
      .split(/\s+/)
      .filter(Boolean)
      .slice(-(limit ?? 0))
      .join(' '),
  ),
}));

vi.mock('@/server/globalConfig/parseMemoryExtractionConfig', () => ({
  parseMemoryExtractionConfig: () => ({
    embedding: {
      contextLimit: mocks.contextLimit,
    },
  }),
}));

vi.mock('@/utils/chunkers', () => ({
  trimBasedOnBatchProbe: mocks.trimBasedOnBatchProbe,
}));

vi.mock('@/utils/tokenizer', () => ({
  encodeAsync: mocks.encodeAsync,
}));

const Runtime = createOpenAICompatibleRuntime({ provider: 'openai' });

const createRuntimeWithFetch = (fetchImpl: () => Promise<Response>) =>
  new Runtime({
    apiKey: 'test-key',
    baseURL: 'https://embedding.example.test/v1',
    fetch: fetchImpl,
  });

const errorResponse = (status: number) =>
  Response.json(
    {
      error: {
        message: 'invalid timeout parameter: ECONNRESET socket hang up',
        type: 'invalid_request_error',
      },
    },
    { status },
  );

const successResponse = () =>
  Response.json({
    data: [{ embedding: [1, 2, 3], index: 0, object: 'embedding' }],
    model: 'text-embedding-3-large',
    object: 'list',
    usage: { prompt_tokens: 2, total_tokens: 2 },
  });

describe('embedUserMemoryTexts', () => {
  beforeEach(() => {
    mocks.contextLimit = 3;
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('trims long inputs and preserves output indexes', async () => {
    const runtime = {
      embeddings: vi.fn(async () => [
        [1, 2, 3],
        [4, 5, 6],
      ]),
    } satisfies UserMemoryEmbeddingRuntime;

    const result = await embedUserMemoryTexts({
      input: ['one two three four', '', null, 'short text'],
      model: 'text-embedding-3-large',
      runtime,
      source: 'test:source',
      userId: 'user-test',
    });

    expect(runtime.embeddings).toHaveBeenCalledWith(
      {
        dimensions: 1024,
        input: ['two three four', 'short text'],
        model: 'text-embedding-3-large',
      },
      { maxRetries: 0, metadata: { trigger: 'memory' }, user: 'user-test' },
    );
    expect(result).toEqual([[1, 2, 3], undefined, undefined, [4, 5, 6]]);
    expect(console.warn).toHaveBeenCalledWith('[user-memory] trimmed embedding input', {
      limit: 3,
      model: 'text-embedding-3-large',
      originalTokens: 4,
      source: 'test:source',
      trimmedTokens: 3,
      userId: 'user-test',
    });
  });

  it('skips trimming when no context limit is configured', async () => {
    mocks.contextLimit = undefined;
    const runtime = {
      embeddings: vi.fn(async () => [[1, 2, 3]]),
    } satisfies UserMemoryEmbeddingRuntime;

    const result = await embedUserMemoryTexts({
      input: ['one two three four'],
      model: 'text-embedding-3-large',
      runtime,
      source: 'test:no-limit',
      userId: 'user-test',
    });

    expect(mocks.trimBasedOnBatchProbe).not.toHaveBeenCalled();
    expect(runtime.embeddings).toHaveBeenCalledWith(
      {
        dimensions: 1024,
        input: ['one two three four'],
        model: 'text-embedding-3-large',
      },
      { maxRetries: 0, metadata: { trigger: 'memory' }, user: 'user-test' },
    );
    expect(result).toEqual([[1, 2, 3]]);
  });

  it('overrides the default memory trigger with the caller spend attribution', async () => {
    const runtime = {
      embeddings: vi.fn(async () => [[1, 2, 3]]),
    } satisfies UserMemoryEmbeddingRuntime;

    await embedUserMemoryTexts({
      input: ['short text'],
      model: 'text-embedding-3-large',
      runtime,
      source: 'test:share',
      spendOrigin: {
        agentShare: { agentId: 'agent-1', shareId: 'share-1', visitorUserId: 'visitor-1' },
        trigger: 'agent_share',
      },
      userId: 'creator-1',
    });

    expect(runtime.embeddings).toHaveBeenCalledWith(expect.anything(), {
      maxRetries: 0,
      metadata: {
        agentShare: { agentId: 'agent-1', shareId: 'share-1', visitorUserId: 'visitor-1' },
        trigger: 'agent_share',
      },
      user: 'creator-1',
    });
  });

  it('keeps the memory trigger when no spend attribution is supplied', async () => {
    const runtime = {
      embeddings: vi.fn(async () => [[1, 2, 3]]),
    } satisfies UserMemoryEmbeddingRuntime;

    await embedUserMemoryTexts({
      input: ['short text'],
      model: 'text-embedding-3-large',
      runtime,
      source: 'test:plain',
      userId: 'user-test',
    });

    expect(runtime.embeddings).toHaveBeenCalledWith(expect.anything(), {
      maxRetries: 0,
      metadata: { trigger: 'memory' },
      user: 'user-test',
    });
  });

  it('retries transient provider failures with exponential backoff and jitter', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const runtime = {
      embeddings: vi
        .fn()
        .mockRejectedValueOnce({
          error: {
            message:
              'Client network socket disconnected before secure TLS connection was established',
          },
          errorType: 'ProviderBizError',
        })
        .mockRejectedValueOnce(new Error('socket hang up'))
        .mockResolvedValueOnce([[1, 2, 3]]),
    } satisfies UserMemoryEmbeddingRuntime;

    const resultPromise = embedUserMemoryTexts({
      input: ['short text'],
      model: 'text-embedding-3-large',
      runtime,
      source: 'test:retry',
      userId: 'user-test',
    });
    const expectation = expect(resultPromise).resolves.toEqual([[1, 2, 3]]);

    await vi.advanceTimersByTimeAsync(0);
    expect(runtime.embeddings).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(449);
    expect(runtime.embeddings).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(runtime.embeddings).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(749);
    expect(runtime.embeddings).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(runtime.embeddings).toHaveBeenCalledTimes(3);
    await expectation;
  });

  it('stops after the initial attempt plus two retries when a transient failure persists', async () => {
    vi.useFakeTimers();
    const error = Object.assign(
      new Error('Client network socket disconnected before secure TLS connection was established'),
      { code: 'ECONNRESET' },
    );
    const runtime = {
      embeddings: vi.fn().mockRejectedValue(error),
    } satisfies UserMemoryEmbeddingRuntime;

    const resultPromise = embedUserMemoryTexts({
      input: ['short text'],
      model: 'text-embedding-3-large',
      runtime,
      source: 'test:exhausted',
      userId: 'user-test',
    });
    const expectation = expect(resultPromise).rejects.toBe(error);

    await vi.advanceTimersByTimeAsync(0);
    await vi.runAllTimersAsync();
    await expectation;
    expect(runtime.embeddings).toHaveBeenCalledTimes(3);
  });

  it('cancels retry backoff and forwards the signal to the provider runtime', async () => {
    vi.useFakeTimers();
    const cancellation = new AbortController();
    const runtime = {
      embeddings: vi.fn(async (_payload: unknown, options: { signal?: AbortSignal }) => {
        expect(options.signal).toBe(cancellation.signal);
        throw new Error('ECONNRESET');
      }),
    } satisfies UserMemoryEmbeddingRuntime;

    const resultPromise = embedUserMemoryTexts({
      input: ['short text'],
      model: 'text-embedding-3-large',
      runtime,
      signal: cancellation.signal,
      source: 'test:cancelled',
      userId: 'user-test',
    });
    const expectation = expect(resultPromise).rejects.toThrow('cancelled');

    await vi.advanceTimersByTimeAsync(0);
    expect(runtime.embeddings).toHaveBeenCalledTimes(1);
    cancellation.abort(new Error('cancelled'));
    await expectation;
    await vi.advanceTimersByTimeAsync(2000);
    expect(runtime.embeddings).toHaveBeenCalledTimes(1);
  });

  it('does not retry permanent provider errors', async () => {
    vi.useFakeTimers();
    const error = Object.assign(new Error('Invalid API key provided: sk-secret'), {
      code: 'invalid_api_key',
      status: 401,
    });
    const runtime = {
      embeddings: vi.fn().mockRejectedValue(error),
    } satisfies UserMemoryEmbeddingRuntime;

    const resultPromise = embedUserMemoryTexts({
      input: ['short text'],
      model: 'text-embedding-3-large',
      runtime,
      source: 'test:permanent',
      userId: 'user-test',
    });
    const expectation = expect(resultPromise).rejects.toBe(error);

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2000);
    await expectation;
    expect(runtime.embeddings).toHaveBeenCalledTimes(1);
  });

  it('caps persistent SDK 504 failures at three actual HTTP requests', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const fetch = vi.fn(async () => errorResponse(504));
    const runtime = createRuntimeWithFetch(fetch);

    const resultPromise = embedUserMemoryTexts({
      input: ['short text'],
      model: 'text-embedding-3-large',
      runtime,
      source: 'test:sdk-exhausted',
      userId: 'user-test',
    });
    const expectation = expect(resultPromise).rejects.toBeDefined();

    await vi.advanceTimersByTimeAsync(0);
    await vi.runAllTimersAsync();
    await expectation;
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('stops at the first successful retry of a real SDK request', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(504))
      .mockResolvedValueOnce(successResponse());
    const runtime = createRuntimeWithFetch(fetch);

    const resultPromise = embedUserMemoryTexts({
      input: ['short text'],
      model: 'text-embedding-3-large',
      runtime,
      source: 'test:sdk-recovered',
      userId: 'user-test',
    });
    const expectation = expect(resultPromise).resolves.toEqual([[1, 2, 3]]);

    await vi.advanceTimersByTimeAsync(0);
    await vi.runAllTimersAsync();
    await expectation;
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([400, 401, 403])(
    'does not retry HTTP %i even when its message contains network or timeout words',
    async (status) => {
      vi.useFakeTimers();
      const fetch = vi.fn(async () => errorResponse(status));
      const runtime = createRuntimeWithFetch(fetch);

      const resultPromise = embedUserMemoryTexts({
        input: ['short text'],
        model: 'text-embedding-3-large',
        runtime,
        source: `test:http-${status}`,
        userId: 'user-test',
      });
      const expectation = expect(resultPromise).rejects.toBeDefined();

      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(5000);
      await expectation;
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('logs a sanitized error after retry exhaustion and returns an empty vector for lexical search', async () => {
    vi.useFakeTimers();
    const error = Object.assign(
      new Error(
        'Client network socket disconnected before secure TLS connection was established: apiKey=sk-secret',
      ),
      { code: 'ECONNRESET' },
    );
    const runtime = {
      embeddings: vi.fn().mockRejectedValue(error),
    } satisfies UserMemoryEmbeddingRuntime;

    const resultPromise = embedUserMemoryTextsForSearch({
      input: ['short text'],
      model: 'text-embedding-3-large',
      runtime,
      source: 'test:fallback',
      userId: 'user-test',
    });
    const expectation = expect(resultPromise).resolves.toEqual([undefined]);

    await vi.advanceTimersByTimeAsync(0);
    await vi.runAllTimersAsync();
    await expectation;
    expect(runtime.embeddings).toHaveBeenCalledTimes(3);

    const fallbackLog = vi
      .mocked(console.warn)
      .mock.calls.find(([message]) => String(message).includes('embedding unavailable'));
    expect(fallbackLog).toBeDefined();
    expect(fallbackLog?.[1]).toMatchObject({
      error: { kind: 'network' },
      inputCount: 1,
      retryable: true,
      source: 'test:fallback',
    });
    expect(JSON.stringify(fallbackLog)).not.toContain('sk-secret');
  });
});
