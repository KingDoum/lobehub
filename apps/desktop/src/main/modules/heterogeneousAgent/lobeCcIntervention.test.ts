import { describe, expect, it, vi } from 'vitest';

import { setupLobeCcIntervention, setupNativeAcpIntervention } from './lobeCcIntervention';

describe('setupLobeCcIntervention', () => {
  it('returns the same lobe_cc URL to Codex and removes the operation on cleanup', async () => {
    const bridge = { cancelAll: vi.fn(), events: vi.fn() };
    const server = {
      registerOperation: vi.fn(() => bridge),
      unregisterOperation: vi.fn(),
      urlForOperation: vi.fn((operationId: string) => `http://127.0.0.1:1/mcp?op=${operationId}`),
    };
    const interventions = new Map();
    const browserBindings = new Map();

    const intervention = await setupLobeCcIntervention({
      browserBindings,
      browserBinding: { agentId: 'agt_1', topicId: 'tpc_1' },
      interventions,
      operationId: 'op_1',
      provider: 'codex',
      server: server as never,
    });

    expect(intervention.mcpUrl).toBe('http://127.0.0.1:1/mcp?op=op_1');
    expect(intervention.tmpConfigPath).toBeUndefined();
    expect(server.registerOperation).toHaveBeenCalledWith('op_1', expect.anything());
    expect(browserBindings.get('op_1')).toEqual({ agentId: 'agt_1', topicId: 'tpc_1' });

    await intervention.cleanup();
    await intervention.cleanup();
    expect(intervention.pumpClaimed).toBe(true);
    expect(server.unregisterOperation).toHaveBeenCalledWith('op_1');
    expect(server.unregisterOperation).toHaveBeenCalledTimes(1);
    expect(interventions.has('op_1')).toBe(false);
    expect(browserBindings.has('op_1')).toBe(false);
  });

  it('refuses a concurrent second bridge and releases the sole registration after cleanup', async () => {
    const bridge = { cancelAll: vi.fn(), events: vi.fn() };
    const server = {
      registerOperation: vi.fn(() => bridge),
      unregisterOperation: vi.fn(),
      urlForOperation: vi.fn(() => 'http://127.0.0.1:1/mcp?op=op_same'),
    };
    const interventions = new Map();
    const browserBindings = new Map();
    const options = {
      browserBindings,
      browserBinding: { agentId: 'agt_1', topicId: 'tpc_1' },
      interventions,
      operationId: 'op_same',
      provider: 'codex' as const,
      server: server as never,
    };

    const [first, second] = await Promise.allSettled([
      setupLobeCcIntervention(options),
      setupLobeCcIntervention(options),
    ]);

    expect(first.status).toBe('fulfilled');
    expect(second.status).toBe('rejected');
    expect(server.registerOperation).toHaveBeenCalledTimes(1);

    expect(first.status).toBe('fulfilled');
    if (first.status !== 'fulfilled') throw new Error('expected the first setup to resolve');
    await first.value.cleanup();
    expect(server.unregisterOperation).toHaveBeenCalledTimes(1);
    expect(interventions.has('op_same')).toBe(false);
    expect(browserBindings.has('op_same')).toBe(false);
  });

  it('unregisters and removes ownership when writing the temporary config fails', async () => {
    const bridge = { cancelAll: vi.fn(), events: vi.fn() };
    const server = {
      registerOperation: vi.fn(() => bridge),
      unregisterOperation: vi.fn(),
      urlForOperation: vi.fn(() => 'http://127.0.0.1:1/mcp?op=nested/op'),
    };
    const interventions = new Map();
    const browserBindings = new Map();

    await expect(
      setupLobeCcIntervention({
        browserBindings,
        interventions,
        operationId: 'nested/op',
        provider: 'claude-code',
        server: server as never,
      }),
    ).rejects.toThrow();

    expect(server.unregisterOperation).toHaveBeenCalledWith('nested/op');
    expect(interventions.has('nested/op')).toBe(false);
    expect(browserBindings.has('nested/op')).toBe(false);
  });

  it('releases the first registration even when a concurrent setup is rejected', async () => {
    const bridge = { cancelAll: vi.fn(), events: vi.fn() };
    const server = {
      registerOperation: vi.fn(() => bridge),
      unregisterOperation: vi.fn(),
      urlForOperation: vi.fn(() => 'http://127.0.0.1:1/mcp?op=nested/concurrent'),
    };
    const interventions = new Map();
    const browserBindings = new Map();
    const options = {
      browserBindings,
      interventions,
      operationId: 'nested/concurrent',
      provider: 'claude-code' as const,
      server: server as never,
    };

    const results = await Promise.allSettled([
      setupLobeCcIntervention(options),
      setupLobeCcIntervention(options),
    ]);

    expect(results.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    expect(server.unregisterOperation).toHaveBeenCalledTimes(1);
    expect(interventions.has('nested/concurrent')).toBe(false);
    expect(browserBindings.has('nested/concurrent')).toBe(false);
  });

  it('prevents a second native ACP bridge from replacing the first one', async () => {
    const interventions = new Map();
    const input = {
      broadcast: vi.fn(),
      interventions,
      onError: vi.fn(),
      operationId: 'op-native',
      provider: 'cursor' as const,
    };
    const first = setupNativeAcpIntervention(input);

    expect(() => setupNativeAcpIntervention(input)).toThrow('already exists');
    expect(interventions.get('op-native')?.bridge).toBe(first.bridge);

    await first.cleanup();
    expect(interventions.has('op-native')).toBe(false);
  });
});
