import type {
  DesktopPetWindowConfig,
  DesktopPetWindowPlacement,
} from '@lobechat/electron-client-ipc';
import {
  desktopPetWindowDimensions,
  resolveDesktopPetSize,
} from '@lobechat/electron-client-ipc/types';
import { BrowserWindow, screen } from 'electron';

import { preloadDir } from '@/const/dir';
import {
  clampDesktopPetWindowPoint,
  desktopPetTopicPath,
  getExpandedDesktopPetBounds,
} from '@/utils/desktopPetWindow';
import { createLogger } from '@/utils/logger';
import { resolveUILocale } from '@/utils/system-language';

import { ControllerModule, IpcMethod } from './index';

const logger = createLogger('controllers:DesktopPetWindowCtr');
const SCREEN_MARGIN = 16;

type Point = { x: number; y: number };

export default class DesktopPetWindowCtr extends ControllerModule {
  static override readonly groupName = 'desktopPetWindow';

  private anchor: Point | null = null;
  private config: DesktopPetWindowConfig | null = null;
  private expanded = false;
  private window: BrowserWindow | null = null;

  private get dimensions() {
    return desktopPetWindowDimensions(this.config);
  }

  private getWorkArea(point: Point) {
    return screen.getDisplayNearestPoint(point).workArea;
  }

  private getAliveWindow() {
    return this.window && !this.window.isDestroyed() ? this.window : null;
  }

  @IpcMethod()
  configure(config: DesktopPetWindowConfig) {
    if (!config.enabled) {
      this.closeWindow();
      this.config = { ...config };
      return { visible: false };
    }

    if (
      this.config?.enabled === config.enabled &&
      this.config.alerts === config.alerts &&
      this.config.allowCelebration === config.allowCelebration &&
      this.config.includeAgentName === config.includeAgentName &&
      this.config.includeTopicTitle === config.includeTopicTitle &&
      this.dimensions.width === resolveDesktopPetSize(config.size) &&
      this.getAliveWindow()
    ) {
      return { visible: true };
    }

    const previous = this.anchor && {
      ...this.anchor,
      y: this.anchor.y + this.dimensions.height - desktopPetWindowDimensions(config).height,
    };
    this.closeWindow();
    this.config = { ...config };
    void this.createWindow(config, previous).catch((error: unknown) => {
      logger.error('Failed to create desktop pet window:', error);
    });
    return { visible: true };
  }

  @IpcMethod()
  setExpanded(expanded: boolean): DesktopPetWindowPlacement {
    const window = this.getAliveWindow();
    if (!window) return { horizontal: 'left', vertical: 'above' };

    if (!expanded) {
      const anchor =
        this.anchor ??
        clampDesktopPetWindowPoint(
          window.getBounds(),
          this.getWorkArea(window.getBounds()),
          this.dimensions,
        );
      this.anchor = anchor;
      this.expanded = false;
      window.setBounds({
        height: this.dimensions.height,
        width: this.dimensions.width,
        ...anchor,
      });
      return { horizontal: 'left', vertical: 'above' };
    }

    const current = window.getBounds();
    const anchor = this.anchor ?? { x: current.x, y: current.y };
    const { width, height } = this.dimensions;
    const sprite = { x: anchor.x, y: anchor.y + height - width };
    const next = getExpandedDesktopPetBounds(sprite, this.getWorkArea(anchor), width);
    this.anchor = anchor;
    this.expanded = true;
    window.setBounds(next.bounds);
    return next.placement;
  }

  @IpcMethod()
  move(cursor: { offsetX: number; offsetY: number; screenX: number; screenY: number }) {
    const window = this.getAliveWindow();
    if (!window || this.expanded) return;

    const proposed = {
      x: Math.round(cursor.screenX - cursor.offsetX),
      y: Math.round(cursor.screenY - cursor.offsetY),
    };
    const next = clampDesktopPetWindowPoint(proposed, this.getWorkArea(proposed), this.dimensions);
    this.anchor = next;
    window.setBounds({
      ...next,
      height: this.dimensions.height,
      width: this.dimensions.width,
    });
  }

  @IpcMethod()
  openTopic(params: { agentId: string; topicId: string }) {
    if (
      !params.agentId ||
      !params.topicId ||
      params.agentId.includes('/') ||
      params.topicId.includes('/')
    )
      throw new Error('Invalid desktop pet topic locator');

    return this.navigate(desktopPetTopicPath(params.agentId, params.topicId));
  }

  @IpcMethod()
  openChannel({
    channelId,
    threadId,
    projectId,
  }: {
    channelId: string;
    threadId: string | null;
    projectId: string | null;
  }) {
    if (
      !channelId ||
      [channelId, threadId, projectId].some(
        (id) => id != null && (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)),
      )
    )
      throw new Error('Invalid desktop pet channel locator');
    return this.navigate(
      `${projectId ? `/project/${projectId}` : ''}/channels/${channelId}${threadId ? `/threads/${threadId}` : ''}`,
    );
  }

  private navigate(path: string) {
    const mainWindow = this.app.browserManager.getMainWindow();
    mainWindow.show();
    mainWindow.broadcast('navigate', {
      path,
      reuseTab: true,
    });
    mainWindow.browserWindow.focus();
    this.setExpanded(false);
    return { success: true };
  }

  private closeWindow() {
    const window = this.getAliveWindow();
    if (!window) return;
    this.window = null;
    this.anchor = null;
    this.expanded = false;
    window.destroy();
  }

  private async createWindow(config: DesktopPetWindowConfig, previous: Point | null) {
    const { width, height } = this.dimensions;
    const workArea = screen.getPrimaryDisplay().workArea;
    const anchor = previous
      ? clampDesktopPetWindowPoint(previous, this.getWorkArea(previous), this.dimensions)
      : {
          x: workArea.x + workArea.width - width - SCREEN_MARGIN,
          y: workArea.y + workArea.height - height - SCREEN_MARGIN,
        };
    const window = new BrowserWindow({
      alwaysOnTop: true,
      frame: false,
      fullscreenable: false,
      hasShadow: false,
      height: this.dimensions.height,
      maximizable: false,
      minimizable: false,
      resizable: false,
      show: false,
      skipTaskbar: true,
      transparent: true,
      width: this.dimensions.width,
      x: anchor.x,
      y: anchor.y,
      webPreferences: {
        backgroundThrottling: false,
        contextIsolation: true,
        preload: `${preloadDir}/index.js`,
        sandbox: false,
        webviewTag: false,
      },
    });
    this.window = window;
    this.anchor = anchor;
    window.setAlwaysOnTop(true, 'floating');
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.on('closed', () => {
      if (this.window === window) {
        this.window = null;
        this.anchor = null;
        this.expanded = false;
      }
    });
    window.once('ready-to-show', () => {
      if (this.window === window && this.config?.enabled) window.showInactive();
    });

    const url = new URL(await this.app.buildRendererUrl('/popup/desktop-pet'));
    if (this.window !== window) return;
    url.searchParams.set('enabled', '1');
    url.searchParams.set('allowCelebration', config.allowCelebration ? '1' : '0');
    url.searchParams.set('includeAgentName', config.includeAgentName ? '1' : '0');
    url.searchParams.set('includeTopicTitle', config.includeTopicTitle ? '1' : '0');
    if (config.alerts !== undefined) url.searchParams.set('alerts', config.alerts);
    url.searchParams.set('size', String(width));
    url.searchParams.set('lng', resolveUILocale(this.app.storeManager.get('locale', 'auto')));
    try {
      await window.loadURL(url.toString());
    } catch (error) {
      if (this.window === window) {
        this.window = null;
        this.anchor = null;
        this.expanded = false;
        window.destroy();
      }
      throw error;
    }
  }
}
