import { beforeEach, describe, expect, it } from 'vitest';

import {
  channelViewStateKey,
  readChannelViewState,
  rememberChannelViewState,
  resetChannelViewStates,
} from './channelViewState';

describe('Channel view state', () => {
  beforeEach(() => resetChannelViewStates());

  it('keeps the list expansion and reading position per history entry', () => {
    rememberChannelViewState('entry-list', {
      expandedChannelId: 'chn_1',
      openGroups: { people: true },
      scrollTop: 280,
    });
    rememberChannelViewState('entry-list', { scrollTop: 340 });

    expect(readChannelViewState('entry-list')).toEqual({
      expandedChannelId: 'chn_1',
      openGroups: { people: true },
      scrollTop: 340,
    });
    expect(readChannelViewState('entry-other')).toBeUndefined();
  });

  it('separates users, workspaces, surfaces and history records', () => {
    const base = {
      channelId: 'chn_1',
      historyKey: 'history-1',
      scope: 'user-1:workspace-1',
      surface: 'channel' as const,
      threadId: 'main',
    };

    expect(channelViewStateKey(base)).not.toBe(
      channelViewStateKey({ ...base, scope: 'user-2:workspace-1' }),
    );
    expect(channelViewStateKey(base)).not.toBe(
      channelViewStateKey({ ...base, scope: 'user-1:workspace-2' }),
    );
    expect(channelViewStateKey(base)).not.toBe(
      channelViewStateKey({ ...base, historyKey: 'history-2' }),
    );
    expect(channelViewStateKey(base)).not.toBe(
      channelViewStateKey({ ...base, surface: 'threads' }),
    );
    expect(channelViewStateKey(base)).not.toBe(
      channelViewStateKey({ ...base, threadId: 'cht_side' }),
    );
  });
});
