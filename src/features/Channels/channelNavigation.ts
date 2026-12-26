import { channelBasePath } from './paths';

export type ChannelReturnKind = 'channel' | 'channel-list' | 'threads';

export interface ChannelReturnTarget {
  key: string;
  kind: ChannelReturnKind;
}

export interface ChannelNavigationState {
  channelReturn?: ChannelReturnTarget;
}

const RETURN_KINDS = new Set<ChannelReturnKind>(['channel', 'channel-list', 'threads']);

export const channelReturnState = (
  kind: ChannelReturnKind,
  key: string,
): ChannelNavigationState => ({
  channelReturn: { key, kind },
});

export const readChannelReturnTarget = (state: unknown): ChannelReturnTarget | undefined => {
  if (!state || typeof state !== 'object' || !('channelReturn' in state)) return;
  const target = (state as ChannelNavigationState).channelReturn;
  if (!target || typeof target.key !== 'string' || !RETURN_KINDS.has(target.kind)) return;
  return target;
};

export const channelThreadsPath = (pathname: string) => {
  const base = channelBasePath(pathname);
  return base ? `${base}/threads` : undefined;
};

export const channelThreadPath = (pathname: string, threadId: string) => {
  const base = channelBasePath(pathname);
  return base ? `${base}/threads/${encodeURIComponent(threadId)}` : undefined;
};

/**
 * The page outside a Channel. Projects have no standalone Channel list, so their Channel returns
 * to the project home; personal and workspace Channels return to their Channel list.
 */
export const channelParentPath = (pathname: string) => {
  const base = channelBasePath(pathname);
  if (!base) return '/channels';

  const project = base.match(/^(.*\/project\/[^/]+)\/channels\/[^/]+$/)?.[1];
  if (project) return project;

  const workspace = base.match(/^(\/[^/]+)?\/channels\/[^/]+$/)?.[1];
  return workspace ? `${workspace}/channels` : '/channels';
};

export type ChannelBackAction = { kind: 'history' } | { kind: 'replace'; to: string };

/** Thread pages only use browser history when this app recorded where the user came from. */
export const resolveChannelThreadBack = (
  pathname: string,
  state: unknown,
  canGoBack: boolean,
): ChannelBackAction => {
  if (canGoBack && readChannelReturnTarget(state)) return { kind: 'history' };
  return {
    kind: 'replace',
    to: channelBasePath(pathname) ?? channelParentPath(pathname),
  };
};

export const resolveChannelMainBack = (pathname: string, canGoBack: boolean): ChannelBackAction =>
  canGoBack ? { kind: 'history' } : { kind: 'replace', to: channelParentPath(pathname) };
