import type { LobeChatDatabase } from '@lobechat/database';
import { getWorkingDirEffectivePath } from '@lobechat/types';

import { DeviceModel } from '@/database/models/device';
import { TopicModel } from '@/database/models/topic';
import { deviceGateway } from '@/server/services/deviceGateway';
import { getRunSelectableDevices } from '@/server/services/deviceGateway/scopedDevices';
import { resolveDeviceWorkingDirectoryConfig } from '@/server/services/aiAgent/resolveDeviceWorkingDirectory';

export interface ActivatedDeviceRecord {
  activeDeviceId: string;
  activeDeviceScope?: 'personal' | 'workspace';
  devicePlatform?: string;
  deviceSystemInfo?: Record<string, any>;
  deviceWaking?: boolean;
  operationId?: string;
}

/** The latest activation belongs to this operation, never to an earlier turn. */
export const findOperationActivation = (
  messages: any[],
  operationId: string | undefined,
): ActivatedDeviceRecord | undefined => {
  if (!operationId) return;

  let latest: ActivatedDeviceRecord | undefined;
  for (const message of messages) {
    if (message.role !== 'tool') continue;
    const metadata = message.pluginState?.metadata;
    if (metadata?.operationId !== operationId || !metadata?.activeDeviceId) continue;
    latest = {
      activeDeviceId: metadata.activeDeviceId,
      activeDeviceScope:
        metadata.activeDeviceScope === 'personal' || metadata.activeDeviceScope === 'workspace'
          ? metadata.activeDeviceScope
          : undefined,
      devicePlatform: metadata.devicePlatform,
      deviceSystemInfo: metadata.deviceSystemInfo,
      deviceWaking: metadata.deviceWaking === true,
      operationId,
    };
  }
  return latest;
};

export interface ResolveActivatedDeviceContextParams {
  db: LobeChatDatabase;
  state: any;
  userId: string;
  workspaceId?: string;
}

export type ResolvedActivatedDeviceContext =
  | {
      activeDeviceId: string;
      activeDeviceScope: 'personal' | 'workspace';
      devicePlatform?: string;
      deviceSystemInfo: Record<string, any>;
      status: 'active';
    }
  | { deviceId: string; reason: 'offline' | 'system-info'; status: 'unavailable' };

/**
 * Re-authorize and resolve the directory for a device selected in this run.
 * The live daemon cwd is never trusted as the project directory.
 */
export const resolveActivatedDeviceContext = async (
  activation: ActivatedDeviceRecord,
  { db, state, userId, workspaceId }: ResolveActivatedDeviceContextParams,
): Promise<ResolvedActivatedDeviceContext> => {
  const devices = await getRunSelectableDevices(db, userId, workspaceId);
  const device = devices.find(
    (item) =>
      item.deviceId === activation.activeDeviceId &&
      (!activation.activeDeviceScope || item.scope === activation.activeDeviceScope),
  );
  const wakingManaged = !device?.online && device?.managed && activation.deviceWaking;
  if (!device || (!device.online && !wakingManaged)) {
    return { deviceId: activation.activeDeviceId, reason: 'offline', status: 'unavailable' };
  }

  const scope: 'personal' | 'workspace' =
    activation.activeDeviceScope ?? (device.scope === 'workspace' ? 'workspace' : 'personal');
  const systemInfo = device.online
    ? await deviceGateway
        .queryDeviceSystemInfo(
          userId,
          activation.activeDeviceId,
          scope === 'workspace' ? workspaceId : undefined,
          { maxAgeMs: 0 },
        )
        .catch(() => undefined)
    : {};
  if (device.online && !systemInfo) {
    return { deviceId: activation.activeDeviceId, reason: 'system-info', status: 'unavailable' };
  }

  const deviceModel = new DeviceModel(db, userId, scope === 'workspace' ? workspaceId : undefined);
  const persisted = await (
    scope === 'workspace'
      ? deviceModel.findWorkspaceDeviceById(activation.activeDeviceId)
      : deviceModel.findByDeviceId(activation.activeDeviceId)
  ).catch(() => undefined);
  const topic = state.origin?.topicId
    ? await new TopicModel(db, userId, workspaceId)
        .findById(state.origin.topicId)
        .catch(() => undefined)
    : undefined;

  const workingDirectory = getWorkingDirEffectivePath(
    resolveDeviceWorkingDirectoryConfig({
      deviceDefaultCwd: persisted?.defaultCwd,
      deviceId: activation.activeDeviceId,
      devicePlatform: device.platform,
      repos: topic?.metadata?.repos,
      requireTopicDeviceMatch: true,
      topicDeviceId: topic?.metadata?.boundDeviceId,
      topicWorkingDirectory: topic?.metadata?.workingDirectory,
      topicWorkingDirectoryConfig: topic?.metadata?.workingDirectoryConfig,
      workingDirByDevice: state.world?.agent?.agencyConfig?.workingDirByDevice,
    }),
  );
  const { workingDirectory: _liveCwd, ...reported } = systemInfo as Record<string, any>;

  return {
    activeDeviceId: activation.activeDeviceId,
    activeDeviceScope: scope,
    devicePlatform: device.platform ?? persisted?.platform,
    deviceSystemInfo: {
      ...reported,
      ...(workingDirectory && { workingDirectory }),
    },
    status: 'active',
  };
};
