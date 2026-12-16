import { describe, expect, it } from 'vitest';

import { resolveToolDeviceContext } from './resolveRunActiveDeviceId';

describe('resolveToolDeviceContext', () => {
  it('keeps an approved call on its captured offline device instead of the run’s new target', () => {
    const state = {
      binding: { device: { id: 'work', systemInfo: { workingDirectory: '/srv/work' } } },
      plan: {
        execution: {
          deviceId: 'work',
          deviceSwitching: 'allowed',
          kind: 'device',
          target: 'auto',
        },
      },
      principal: {
        actor: { deviceScope: 'workspace' },
        policy: { deviceAccess: { canUseDevice: true } },
      },
    } as any;

    expect(
      resolveToolDeviceContext(state, {
        deviceId: 'nas',
        deviceScope: 'personal',
        workingDirectory: '/vol1/1000/docker',
      }),
    ).toEqual({
      activeDeviceId: 'nas',
      activeDeviceScope: 'personal',
      workingDirectory: '/vol1/1000/docker',
    });
  });
});
