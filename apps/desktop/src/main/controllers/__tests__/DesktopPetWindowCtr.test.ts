import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import DesktopPetWindowCtr from '../DesktopPetWindowCtr';

const mocks = vi.hoisted(() => {
  const browserWindow = {
    destroy: vi.fn(),
    getBounds: vi.fn(() => ({ height: 128, width: 128, x: 1776, y: 936 })),
    hide: vi.fn(),
    isDestroyed: vi.fn(() => false),
    loadURL: vi.fn(async (_url: string): Promise<void> => {}),
    on: vi.fn(),
    once: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    setBounds: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    showInactive: vi.fn(),
    webContents: { setWindowOpenHandler: vi.fn() },
  };
  const BrowserWindow = vi.fn(function () {
    return browserWindow;
  });

  return { BrowserWindow, browserWindow };
});

vi.mock('electron', () => ({
  BrowserWindow: mocks.BrowserWindow,
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  screen: {
    getDisplayNearestPoint: () => ({ workArea: { height: 1080, width: 1920, x: 0, y: 0 } }),
    getPrimaryDisplay: () => ({ workArea: { height: 1080, width: 1920, x: 0, y: 0 } }),
  },
}));
vi.mock('@/const/dir', () => ({ preloadDir: '/preload' }));
vi.mock('@/utils/logger', () => ({ createLogger: () => ({ error: vi.fn() }) }));
vi.mock('@/utils/system-language', () => ({ resolveUILocale: () => 'en-US' }));

const mainWindow = {
  broadcast: vi.fn(),
  browserWindow: { focus: vi.fn() },
  show: vi.fn(),
};

const app = {
  browserManager: { getMainWindow: () => mainWindow },
  buildRendererUrl: async (path: string) => `app://renderer${path}`,
  storeManager: { get: () => 'auto' },
} as unknown as App;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.browserWindow.isDestroyed.mockReturnValue(false);
});

describe('DesktopPetWindowCtr', () => {
  it('creates a frameless transparent always-on-top window with the current privacy config', async () => {
    const controller = new DesktopPetWindowCtr(app);

    expect(
      controller.configure({
        allowCelebration: false,
        enabled: true,
        includeAgentName: false,
        includeTopicTitle: true,
      }),
    ).toEqual({ visible: true });
    await vi.waitFor(() => expect(mocks.browserWindow.loadURL).toHaveBeenCalled());

    expect(mocks.BrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        alwaysOnTop: true,
        height: 192,
        width: 128,
        frame: false,
        skipTaskbar: true,
        transparent: true,
      }),
    );
    expect(mocks.browserWindow.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating');
    expect(mocks.browserWindow.loadURL.mock.calls[0][0]).toContain(
      '/popup/desktop-pet?enabled=1&allowCelebration=0&includeAgentName=0&includeTopicTitle=1&size=128&lng=en-US',
    );

    controller.configure({
      allowCelebration: false,
      enabled: false,
      includeAgentName: false,
      includeTopicTitle: true,
    });
    expect(mocks.browserWindow.destroy).toHaveBeenCalled();
  });

  it('resizes with the title bubble and keeps the dragged anchor after expanding', () => {
    const controller = new DesktopPetWindowCtr(app);
    const config = {
      allowCelebration: false,
      enabled: true,
      includeAgentName: false,
      includeTopicTitle: true,
    };
    controller.configure(config);
    controller.configure({ ...config, size: 208 });
    expect(mocks.BrowserWindow).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: 208, height: 272, x: 1712, y: 792 }),
    );
    controller.move({ offsetX: 0, offsetY: 0, screenX: 5000, screenY: 5000 });
    controller.setExpanded(true);
    controller.setExpanded(false);
    expect(mocks.browserWindow.setBounds).toHaveBeenLastCalledWith({
      width: 208,
      height: 272,
      x: 1712,
      y: 808,
    });
  });

  it('expands around the pet, drags in screen coordinates and opens a validated topic', async () => {
    const controller = new DesktopPetWindowCtr(app);
    controller.configure({
      allowCelebration: false,
      enabled: true,
      includeAgentName: false,
      includeTopicTitle: false,
    });
    await vi.waitFor(() => expect(mocks.browserWindow.loadURL).toHaveBeenCalled());

    expect(controller.setExpanded(true)).toEqual({ horizontal: 'left', vertical: 'above' });
    expect(mocks.browserWindow.setBounds).toHaveBeenCalledWith({
      height: 520,
      width: 380,
      x: 1524,
      y: 544,
    });
    controller.setExpanded(false);
    controller.move({ offsetX: 20, offsetY: 20, screenX: 100, screenY: 120 });
    expect(mocks.browserWindow.setBounds).toHaveBeenLastCalledWith({
      height: 128,
      width: 128,
      x: 80,
      y: 100,
    });

    controller.openChannel({
      channelId: 'channel-a',
      threadId: 'thread-b',
      projectId: 'project-c',
    });
    expect(mainWindow.broadcast).toHaveBeenCalledWith('navigate', {
      path: '/project/project-c/channels/channel-a/threads/thread-b',
      reuseTab: true,
    });
    expect(() =>
      controller.openChannel({ channelId: '../settings', threadId: null, projectId: null }),
    ).toThrow();
    controller.openTopic({ agentId: 'agent-a', topicId: 'topic-b' });
    expect(mainWindow.show).toHaveBeenCalled();
    expect(mainWindow.broadcast).toHaveBeenCalledWith('navigate', {
      path: '/agent/agent-a/topic-b',
      reuseTab: true,
    });
    expect(mainWindow.browserWindow.focus).toHaveBeenCalled();
    expect(() => controller.openTopic({ agentId: 'agent/a', topicId: 'topic-b' })).toThrow(
      'Invalid desktop pet topic locator',
    );
  });

  it('recreates the window when the celebration switch changes', async () => {
    const controller = new DesktopPetWindowCtr(app);
    controller.configure({
      allowCelebration: false,
      enabled: true,
      includeAgentName: false,
      includeTopicTitle: false,
    });
    await vi.waitFor(() => expect(mocks.browserWindow.loadURL).toHaveBeenCalledTimes(1));

    controller.configure({
      allowCelebration: true,
      enabled: true,
      includeAgentName: false,
      includeTopicTitle: false,
    });
    await vi.waitFor(() => expect(mocks.browserWindow.loadURL).toHaveBeenCalledTimes(2));

    expect(mocks.browserWindow.destroy).toHaveBeenCalled();
    expect(mocks.browserWindow.loadURL.mock.calls[1][0]).toContain('allowCelebration=1');
  });
});
