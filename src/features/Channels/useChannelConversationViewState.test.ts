import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  channelViewStateKey,
  readChannelViewState,
  rememberChannelViewState,
  resetChannelViewStates,
} from './channelViewState';
import { useChannelConversationViewState } from './useChannelConversationViewState';

const feed = {
  clientHeight: 300,
  scrollHeight: 1000,
  scrollTop: 0,
} as unknown as HTMLDivElement;

describe('useChannelConversationViewState', () => {
  beforeEach(() => {
    resetChannelViewStates();
    feed.scrollTop = 0;
  });

  it('restores the historical page together with its reading position', () => {
    const key = channelViewStateKey({
      channelId: 'chn_1',
      historyKey: 'history-1',
      scope: 'user-1:workspace-1',
      surface: 'channel',
      threadId: 'main',
    });
    rememberChannelViewState(key, { before: 42, scrollTop: 180 });

    const { result } = renderHook(() =>
      useChannelConversationViewState({
        channelId: 'chn_1',
        historyKey: 'history-1',
        scope: 'user-1:workspace-1',
        threadId: null,
      }),
    );

    expect(result.current.before).toBe(42);
    expect(result.current.shouldFollowLatest()).toBe(false);
    expect(result.current.restoreScroll(feed)).toBe(true);
    expect(feed.scrollTop).toBe(180);
    expect(result.current.restoreScroll(feed)).toBe(false);
  });

  it('remembers pagination changes and the latest scroll for this history entry', () => {
    const key = channelViewStateKey({
      channelId: 'chn_1',
      historyKey: 'history-1',
      scope: 'user-1:workspace-1',
      surface: 'channel',
      threadId: 'main',
    });
    const { result, unmount } = renderHook(() =>
      useChannelConversationViewState({
        channelId: 'chn_1',
        historyKey: 'history-1',
        scope: 'user-1:workspace-1',
        threadId: null,
      }),
    );

    act(() => result.current.setBefore(25));
    act(() => result.current.rememberScroll(320));
    unmount();

    expect(readChannelViewState(key)).toMatchObject({ before: 25, scrollTop: 320 });
  });

  it('does not restore a view recorded for another user or workspace', () => {
    const key = channelViewStateKey({
      channelId: 'chn_1',
      historyKey: 'history-1',
      scope: 'user-1:workspace-1',
      surface: 'channel',
      threadId: 'main',
    });
    rememberChannelViewState(key, { before: 42, scrollTop: 180 });

    const { result } = renderHook(() =>
      useChannelConversationViewState({
        channelId: 'chn_1',
        historyKey: 'history-1',
        scope: 'user-1:workspace-2',
        threadId: null,
      }),
    );

    expect(result.current.before).toBeUndefined();
    expect(result.current.shouldFollowLatest()).toBe(true);
    expect(result.current.restoreScroll(feed)).toBe(false);
    expect(feed.scrollTop).toBe(0);
  });
});
