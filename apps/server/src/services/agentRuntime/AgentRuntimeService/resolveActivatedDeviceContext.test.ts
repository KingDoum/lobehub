import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  findOperationActivation,
  resolveActivatedDeviceContext,
} from './resolveActivatedDeviceContext';

const mocks = vi.hoisted(() => ({
  queryDeviceSystemInfo: vi.fn(),
  selectableDevices: vi.fn(),
  topicFindById: vi.fn(),
}));

vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    findByDeviceId = vi.fn().mockResolvedValue({ defaultCwd: '/default', platform: 'linux' });
    findWorkspaceDeviceById = vi.fn().mockResolvedValue(undefined);
  },
}));

vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    findById = mocks.topicFindById;
  },
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { queryDeviceSystemInfo: mocks.queryDeviceSystemInfo },
}));

vi.mock('@/server/services/deviceGateway/scopedDevices', () => ({
  getRunSelectableDevices: mocks.selectableDevices,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.topicFindById.mockResolvedValue(undefined);
  mocks.selectableDevices.mockResolvedValue([
    { deviceId: 'nas', online: true, platform: 'linux', scope: 'personal' },
  ]);
  mocks.queryDeviceSystemInfo.mockResolvedValue({
    supportedTools: ['lobe-auv'],
    workingDirectory: '/',
  });
});

describe('findOperationActivation', () => {
  it('ignores activation rows from earlier operations', () => {
    const activation = findOperationActivation(
      [
        {
          pluginState: { metadata: { activeDeviceId: 'old', operationId: 'op-old' } },
          role: 'tool',
        },
        {
          pluginState: { metadata: { activeDeviceId: 'work', operationId: 'op-current' } },
          role: 'tool',
        },
      ],
      'op-current',
    );

    expect(activation).toMatchObject({
      activeDeviceId: 'work',
      operationId: 'op-current',
    });
  });
});

describe('resolveActivatedDeviceContext', () => {
  it('restores the configured NAS directory instead of the daemon cwd', async () => {
    const result = await resolveActivatedDeviceContext(
      { activeDeviceId: 'nas', activeDeviceScope: 'personal', operationId: 'op-current' },
      {
        db: {} as never,
        state: {
          world: {
            agent: {
              agencyConfig: {
                workingDirByDevice: { nas: { path: '/vol1/1000/docker' } },
              },
            },
          },
        },
        userId: 'user-1',
      },
    );

    expect(result).toMatchObject({
      activeDeviceId: 'nas',
      deviceSystemInfo: {
        supportedTools: ['lobe-auv'],
        workingDirectory: '/vol1/1000/docker',
      },
      status: 'active',
    });
  });

  it('restores the configured directory when an unbound topic still carries another machine cwd', async () => {
    mocks.topicFindById.mockResolvedValue({
      metadata: { workingDirectory: '/srv/work' },
    });

    const result = await resolveActivatedDeviceContext(
      { activeDeviceId: 'nas', activeDeviceScope: 'personal', operationId: 'op-current' },
      {
        db: {} as never,
        state: {
          origin: { topicId: 'topic-1' },
          world: {
            agent: {
              agencyConfig: {
                workingDirByDevice: { nas: { path: '/vol1/1000/docker' } },
              },
            },
          },
        },
        userId: 'user-1',
      },
    );

    expect(result).toMatchObject({
      deviceSystemInfo: { workingDirectory: '/vol1/1000/docker' },
      status: 'active',
    });
  });

  it('fails closed when live system information cannot be loaded', async () => {
    mocks.queryDeviceSystemInfo.mockRejectedValue(new Error('offline'));

    await expect(
      resolveActivatedDeviceContext(
        { activeDeviceId: 'nas', activeDeviceScope: 'personal', operationId: 'op-current' },
        { db: {} as never, state: {}, userId: 'user-1' },
      ),
    ).resolves.toEqual({
      deviceId: 'nas',
      reason: 'system-info',
      status: 'unavailable',
    });
  });
});
