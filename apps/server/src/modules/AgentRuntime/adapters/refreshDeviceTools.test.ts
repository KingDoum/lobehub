import { AuvIdentifier, AuvManifest } from '@lobechat/builtin-tool-auv';
import { LocalSystemIdentifier, LocalSystemManifest } from '@lobechat/builtin-tool-local-system';
import { RemoteDeviceIdentifier, RemoteDeviceManifest } from '@lobechat/builtin-tool-remote-device';
import { generateToolsFromManifest, type ResolvedToolSet } from '@lobechat/context-engine';
import { describe, expect, it } from 'vitest';

import { refreshDeviceTools } from './refreshDeviceTools';

const state = (supportedTools: string[]) =>
  ({
    binding: { device: { id: 'work', systemInfo: { supportedTools } } },
    plan: {
      execution: {
        deviceId: 'work',
        deviceSwitching: 'allowed',
        kind: 'device',
        target: 'auto',
      },
    },
    principal: { policy: { deviceAccess: { canUseDevice: true } } },
    world: {
      agent: {
        chatConfig: { toolMode: 'agent' },
        plugins: [AuvIdentifier],
      },
    },
  }) as any;

const resolvedWithAuv = (): ResolvedToolSet => ({
  enabledToolIds: [AuvIdentifier],
  executorMap: {},
  manifestMap: { [AuvIdentifier]: AuvManifest },
  promptManifestMap: { [AuvIdentifier]: AuvManifest },
  sourceMap: { [AuvIdentifier]: 'builtin' },
  tools: generateToolsFromManifest(AuvManifest),
});

const resolvedWithoutAuv = (): ResolvedToolSet => ({
  enabledToolIds: [],
  executorMap: {},
  manifestMap: {},
  promptManifestMap: {},
  sourceMap: {},
  tools: [],
});

const resolvedWithLocalSystem = (): ResolvedToolSet => ({
  enabledToolIds: [LocalSystemIdentifier],
  executorMap: {},
  manifestMap: { [LocalSystemIdentifier]: LocalSystemManifest },
  promptManifestMap: { [LocalSystemIdentifier]: LocalSystemManifest },
  sourceMap: { [LocalSystemIdentifier]: 'builtin' },
  tools: generateToolsFromManifest(LocalSystemManifest),
});

const resolvedWithLocalAndRemote = (): ResolvedToolSet => ({
  enabledToolIds: [LocalSystemIdentifier, RemoteDeviceIdentifier],
  executorMap: {},
  manifestMap: {
    [LocalSystemIdentifier]: LocalSystemManifest,
    [RemoteDeviceIdentifier]: RemoteDeviceManifest,
  },
  promptManifestMap: {
    [LocalSystemIdentifier]: LocalSystemManifest,
    [RemoteDeviceIdentifier]: RemoteDeviceManifest,
  },
  sourceMap: {
    [LocalSystemIdentifier]: 'builtin',
    [RemoteDeviceIdentifier]: 'builtin',
  },
  tools: [
    ...generateToolsFromManifest(LocalSystemManifest),
    ...generateToolsFromManifest(RemoteDeviceManifest),
  ],
});

describe('refreshDeviceTools', () => {
  it('does not restore device tools after forceFinish removed them', () => {
    const result = refreshDeviceTools(resolvedWithoutAuv(), {
      ...state([AuvIdentifier]),
      forceFinish: true,
    } as any);

    expect(result.enabledToolIds).toEqual([]);
    expect(result.tools).toEqual([]);
    expect(result.promptManifestMap).toEqual({});
  });

  it('restricts a newly available device tool to the current tool-name allowlist', () => {
    const result = refreshDeviceTools(resolvedWithoutAuv(), state([AuvIdentifier]), [
      'another-tool',
    ]);

    expect(result.enabledToolIds).toEqual([]);
    expect(result.tools).toEqual([]);
    expect(result.promptManifestMap[AuvIdentifier]).toBeUndefined();
  });

  it('does not restore a device tool disabled for the run', () => {
    const result = refreshDeviceTools(resolvedWithoutAuv(), {
      ...state([AuvIdentifier]),
      world: {
        agent: {
          chatConfig: { toolMode: 'agent' },
          plugins: [AuvIdentifier],
        },
        disabledPluginIds: [AuvIdentifier],
      },
    } as any);

    expect(result.enabledToolIds).toEqual([]);
    expect(result.tools).toEqual([]);
    expect(result.promptManifestMap[AuvIdentifier]).toBeUndefined();
  });

  it('keeps startup-disabled local-system and AUV off after switching devices', () => {
    const result = refreshDeviceTools(resolvedWithoutAuv(), {
      ...state([AuvIdentifier]),
      principal: {
        policy: {
          deviceAccess: { canUseDevice: true },
          disableLocalSystem: true,
        },
      },
      world: {
        agent: {
          chatConfig: { toolMode: 'agent' },
          plugins: [LocalSystemIdentifier, AuvIdentifier],
        },
      },
    } as any);

    expect(result.enabledToolIds).toEqual([]);
    expect(result.tools).toEqual([]);
    expect(result.promptManifestMap[LocalSystemIdentifier]).toBeUndefined();
    expect(result.promptManifestMap[AuvIdentifier]).toBeUndefined();
  });

  it('removes a device tool the newly selected device does not support', () => {
    const result = refreshDeviceTools(resolvedWithAuv(), state([]));

    expect(result.enabledToolIds).not.toContain(AuvIdentifier);
    expect(result.manifestMap[AuvIdentifier]).toBeUndefined();
    expect(result.promptManifestMap[AuvIdentifier]).toBeUndefined();
    expect(result.tools).toEqual([]);
  });

  it('adds an opted-in device tool when the newly selected device supports it', () => {
    const result = refreshDeviceTools(resolvedWithoutAuv(), state([AuvIdentifier]));

    expect(result.enabledToolIds).toContain(AuvIdentifier);
    expect(result.promptManifestMap[AuvIdentifier]).toBe(AuvManifest);
    expect(result.tools.length).toBeGreaterThan(0);
  });

  it('keeps local-system tools when the verified target changes devices', () => {
    const result = refreshDeviceTools(resolvedWithLocalSystem(), {
      ...state([]),
      world: {
        agent: {
          chatConfig: { toolMode: 'agent' },
          plugins: [LocalSystemIdentifier],
        },
      },
    } as any);

    expect(result.enabledToolIds).toContain(LocalSystemIdentifier);
    expect(result.manifestMap[LocalSystemIdentifier]).toBe(LocalSystemManifest);
    expect(result.tools.length).toBeGreaterThan(0);
  });

  it('removes the unavailable target but keeps the picker so the model can recover', () => {
    const result = refreshDeviceTools(resolvedWithLocalAndRemote(), {
      ...state([]),
      binding: {},
    } as any);

    expect(result.enabledToolIds).toEqual([RemoteDeviceIdentifier]);
    expect(result.manifestMap[LocalSystemIdentifier]).toBeUndefined();
    expect(result.manifestMap[RemoteDeviceIdentifier]).toBe(RemoteDeviceManifest);
  });

  it('does not restore the picker when the resolved target is still locked', () => {
    const lockedState = state([]);
    lockedState.plan.execution = {
      deviceId: 'work',
      deviceSwitching: 'allowed',
      kind: 'device-wakeable',
      target: 'auto',
    };

    const result = refreshDeviceTools(resolvedWithLocalAndRemote(), lockedState);

    expect(result.enabledToolIds).toEqual([LocalSystemIdentifier]);
    expect(result.manifestMap[RemoteDeviceIdentifier]).toBeUndefined();
  });
});
