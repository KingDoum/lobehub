import type { ChannelDetail } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { activeThreadItems, threadReplyState } from './threadList';

const thread = (index: number, patch: Record<string, unknown> = {}) => ({
  followerMemberIds: [],
  id: `cht_${index}`,
  rootMessageId: `msg_${index}`,
  rootSequence: index,
  status: 'active',
  ...patch,
});

const detail = {
  messages: [],
  threads: [
    ...Array.from({ length: 8 }, (_, index) =>
      thread(index + 1, {
        ...(index === 0
          ? {
              lastReply: {
                author: { id: 'agt_1', name: 'Agent', type: 'agent' },
                content: 'Done',
                createdAt: new Date(1),
                id: 'msg_reply',
              },
              replyCount: 0,
            }
          : {}),
        ...(index === 1 ? { replyCount: 3 } : {}),
      }),
    ),
    thread(9, { status: 'archived' }),
  ],
} as unknown as ChannelDetail;

describe('mobile Channel thread list', () => {
  it('keeps all eight active rows and leaves unknown summaries unknown', () => {
    const items = activeThreadItems(detail);

    expect(items).toHaveLength(8);
    expect(items.map((item) => item.replyCount)).toEqual([
      0,
      3,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(items.map((item) => threadReplyState(item.replyCount))).toEqual([
      'none',
      'replies',
      'unknown',
      'unknown',
      'unknown',
      'unknown',
      'unknown',
      'unknown',
    ]);
  });

  it('does not turn an unknown count into either zero or a positive count', () => {
    expect(threadReplyState(undefined)).toBe('unknown');
    expect(threadReplyState(0)).toBe('none');
    expect(threadReplyState(1)).toBe('replies');
  });
});
