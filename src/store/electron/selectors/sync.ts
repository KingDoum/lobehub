import { isOfficialCloudServer, OFFICIAL_CLOUD_URL } from '@lobechat/const';

import { type ElectronState } from '../initialState';

const isSyncActive = (s: ElectronState) => s.dataSyncConfig.active ?? false;

const storageMode = (s: ElectronState) => s.dataSyncConfig.storageMode;
const defaultRemoteServerUrl = () =>
  process.env.NEXT_PUBLIC_DESKTOP_REMOTE_SERVER_URL?.trim() || OFFICIAL_CLOUD_URL;

/**
 * Returns the effective remote server URL based on storage mode:
 * - Cloud mode: returns the distribution's configured default remote server. The
 *   main process uses the same value as `OFFICIAL_CLOUD_SERVER`.
 * - SelfHost mode: returns the configured remoteServerUrl
 */
const remoteServerUrl = (s: ElectronState) =>
  s.dataSyncConfig.storageMode === 'cloud'
    ? defaultRemoteServerUrl()
    : s.dataSyncConfig.remoteServerUrl || '';

/**
 * Returns the raw remoteServerUrl from config without transformation.
 * Use this when you need the original configured value (e.g., for editing forms).
 */
const rawRemoteServerUrl = (s: ElectronState) => s.dataSyncConfig.remoteServerUrl || '';

const isOfficialServer = (s: ElectronState) => isOfficialCloudServer(remoteServerUrl(s));

export const electronSyncSelectors = {
  isOfficialServer,
  isSyncActive,
  rawRemoteServerUrl,
  remoteServerUrl,
  storageMode,
};
