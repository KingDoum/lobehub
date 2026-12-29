export interface ChannelViewState {
  before?: number;
  expandedChannelId?: string | null;
  openGroups?: Record<string, boolean>;
  scrollTop?: number;
}

export type ChannelViewSurface = 'channel' | 'channel-list' | 'threads';

const MAX_ENTRIES = 100;
const viewStates = new Map<string, ChannelViewState>();

/** A user and workspace cannot restore one another's view, and neither can another history entry. */
export const channelViewStateKey = ({
  channelId,
  historyKey,
  scope,
  surface,
  threadId,
}: {
  channelId?: string;
  historyKey: string;
  scope: string;
  surface: ChannelViewSurface;
  threadId?: string;
}) =>
  [scope, historyKey, surface, channelId ?? '', threadId ?? ''].map(encodeURIComponent).join(':');

/** Remember a mounted page's transient reading state for its own history entry. */
export const rememberChannelViewState = (key: string, patch: ChannelViewState) => {
  if (!key) return;
  const current = viewStates.get(key) ?? {};
  viewStates.delete(key);
  viewStates.set(key, { ...current, ...patch });
  if (viewStates.size > MAX_ENTRIES) {
    viewStates.delete(viewStates.keys().next().value!);
  }
};

export const readChannelViewState = (key: string): ChannelViewState | undefined =>
  key ? viewStates.get(key) : undefined;

export const resetChannelViewStates = () => viewStates.clear();
