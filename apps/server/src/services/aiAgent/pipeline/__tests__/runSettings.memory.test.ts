import { describe, expect, it, vi } from 'vitest';

import type { RunFacts } from '../../runFacts';
import type { RunSettingsInput } from '../runSettings';
import { resolveRunSettings } from '../runSettings';

const runFacts = (settings: unknown): RunFacts =>
  ({
    deviceSystemInfo: vi.fn(),
    userPreference: vi.fn().mockResolvedValue(null),
    userSettings: vi.fn().mockResolvedValue(settings),
  }) as unknown as RunFacts;

const input = (agentEnabled: boolean | undefined, settings: unknown): RunSettingsInput => ({
  agentConfig: {
    chatConfig: agentEnabled === undefined ? {} : { memory: { enabled: agentEnabled } },
    id: 'agent-1',
  } as RunSettingsInput['agentConfig'],
  runFacts: runFacts(settings),
});

describe('resolveRunSettings personal memory gate', () => {
  it('keeps the global memory switch authoritative over an agent-level opt-in', async () => {
    const result = await resolveRunSettings(
      input(true, {
        general: {},
        memory: { enabled: false },
        tool: {},
      }),
    );

    expect(result.globalMemoryEnabled).toBe(false);
  });

  it('fails closed when user settings cannot confirm the memory switch', async () => {
    const facts = runFacts({});
    vi.mocked(facts.userSettings).mockRejectedValueOnce(new Error('settings unavailable'));

    const result = await resolveRunSettings({
      agentConfig: {
        chatConfig: { memory: { enabled: true } },
        id: 'agent-1',
      } as RunSettingsInput['agentConfig'],
      runFacts: facts,
    });

    expect(result.globalMemoryEnabled).toBe(false);
  });

  it('still lets an agent disable memory when the member enables it globally', async () => {
    const result = await resolveRunSettings(
      input(false, {
        general: {},
        memory: { enabled: true },
        tool: {},
      }),
    );

    expect(result.globalMemoryEnabled).toBe(false);
  });

  it('opens memory only when both the global and agent settings allow it', async () => {
    const result = await resolveRunSettings(
      input(true, {
        general: {},
        memory: { enabled: true },
        tool: {},
      }),
    );

    expect(result.globalMemoryEnabled).toBe(true);
  });
});
