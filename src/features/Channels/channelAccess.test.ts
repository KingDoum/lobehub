import type { ChannelDetail } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { canInviteMembers, canReplyInConversation, visibleChannelDetail } from './channelAccess';

describe('Channel access after revalidation', () => {
  const cached = { channel: { title: 'Previously accessible' } } as ChannelDetail;
  it.each(['NOT_FOUND', 'FORBIDDEN', 'UNAUTHORIZED'])('hides retained content after %s', (code) => {
    expect(visibleChannelDetail(cached, { data: { code } })).toBeUndefined();
  });
  it('retains content on transient transport failures', () => {
    expect(visibleChannelDetail(cached, new Error('network unavailable'))).toBe(cached);
    expect(visibleChannelDetail(cached, undefined)).toBe(cached);
  });
});

describe('inviting members', () => {
  const open = { canDelete: true, status: 'active' } as const;
  it('lets an admin invite from an open Channel', () => {
    expect(canInviteMembers(open)).toBe(true);
  });
  it.each([
    ['a plain member', { canDelete: false }],
    ['an archived Channel', { status: 'archived' as const }],
  ])('offers no invite to %s', (_, override) => {
    expect(canInviteMembers({ ...open, ...override })).toBe(false);
  });
});

describe('replying in a Channel conversation', () => {
  const activeChannel = { agentPairKey: null, status: 'active' } as ChannelDetail['channel'];
  const conversation = (patch: Partial<ChannelDetail> = {}) =>
    ({
      channel: activeChannel,
      joined: false,
      threads: [
        { id: 'cht_open', status: 'active' },
        { id: 'cht_archived', status: 'archived' },
      ],
      ...patch,
    }) as ChannelDetail;

  it('keeps sending available to a reader who has not joined an open Channel', () => {
    expect(canReplyInConversation(conversation(), null)).toBe(true);
    expect(canReplyInConversation(conversation(), 'cht_open')).toBe(true);
  });

  it.each([
    ['read-only shared conversation', conversation({ readOnly: true })],
    ['Agent pair', conversation({ channel: { ...activeChannel, agentPairKey: 'pair' } })],
    ['archived Channel', conversation({ channel: { ...activeChannel, status: 'archived' } })],
  ])('removes reply actions in an %s', (_, detail) => {
    expect(canReplyInConversation(detail, null)).toBe(false);
  });

  it('blocks the archived thread without blocking its open siblings', () => {
    expect(canReplyInConversation(conversation(), 'cht_archived')).toBe(false);
    expect(canReplyInConversation(conversation(), 'cht_open')).toBe(true);
  });
});
