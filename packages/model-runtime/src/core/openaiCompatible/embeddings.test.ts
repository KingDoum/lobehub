// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createOpenAICompatibleRuntime } from './index';

const Runtime = createOpenAICompatibleRuntime({ provider: 'openai' });

const timeoutResponse = () =>
  Response.json({ error: { message: 'upstream timeout', type: 'server_error' } }, { status: 504 });

describe('OpenAI-compatible embeddings request options', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('applies a request-scoped maxRetries override to the SDK call', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => timeoutResponse());
    const runtime = new Runtime({
      apiKey: 'test-key',
      baseURL: 'https://embedding.example.test/v1',
      fetch,
    });

    const request = expect(
      runtime.embeddings({ input: ['hello'], model: 'text-embedding-3-small' }, { maxRetries: 0 }),
    ).rejects.toBeDefined();

    await vi.runAllTimersAsync();
    await request;
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the SDK default retry policy when no request override is supplied', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => timeoutResponse());
    const runtime = new Runtime({
      apiKey: 'test-key',
      baseURL: 'https://embedding.example.test/v1',
      fetch,
    });

    const request = expect(
      runtime.embeddings({ input: ['hello'], model: 'text-embedding-3-small' }),
    ).rejects.toBeDefined();

    await vi.runAllTimersAsync();
    await request;
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
