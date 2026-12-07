import { describe, expect, it } from 'vitest';

import { type ElectronState, initialState } from '../../initialState';
import { electronSyncSelectors } from '../sync';

const withConfig = (dataSyncConfig: ElectronState['dataSyncConfig']): ElectronState => ({
  ...initialState,
  dataSyncConfig,
});

describe('electronSyncSelectors.isOfficialServer', () => {
  it('is official in cloud mode regardless of remoteServerUrl', () => {
    expect(
      electronSyncSelectors.isOfficialServer(
        withConfig({ remoteServerUrl: 'http://localhost:3210', storageMode: 'cloud' }),
      ),
    ).toBe(true);
  });

  it('is official when self-hosting on a lobehub.com origin', () => {
    expect(
      electronSyncSelectors.isOfficialServer(
        withConfig({ remoteServerUrl: 'https://lobehub.com', storageMode: 'selfHost' }),
      ),
    ).toBe(true);
  });

  it('is not official for a third-party self-hosted server', () => {
    expect(
      electronSyncSelectors.isOfficialServer(
        withConfig({ remoteServerUrl: 'https://chat.example.com', storageMode: 'selfHost' }),
      ),
    ).toBe(false);
  });

  it('uses the distribution remote server as the cloud-mode default', () => {
    const previous = process.env.NEXT_PUBLIC_DESKTOP_REMOTE_SERVER_URL;
    process.env.NEXT_PUBLIC_DESKTOP_REMOTE_SERVER_URL = 'https://lobe.113096.xyz:4443';

    try {
      const state = withConfig({ storageMode: 'cloud' });
      expect(electronSyncSelectors.remoteServerUrl(state)).toBe('https://lobe.113096.xyz:4443');
      expect(electronSyncSelectors.isOfficialServer(state)).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.NEXT_PUBLIC_DESKTOP_REMOTE_SERVER_URL;
      else process.env.NEXT_PUBLIC_DESKTOP_REMOTE_SERVER_URL = previous;
    }
  });
});
