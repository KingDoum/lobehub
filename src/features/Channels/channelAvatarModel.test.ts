import type { ChannelListItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { channelAvatarSource } from './channelAvatarModel';

const channel = (patch: Partial<ChannelListItem> = {}) =>
  ({
    agentId: null,
    canDelete: true,
    createdAt: new Date(0),
    displayTitle: 'Channel',
    id: 'channel',
    peerUserId: null,
    projectId: null,
    title: 'Channel',
    visibility: 'private',
    workspaceId: null,
    ...patch,
  }) as ChannelListItem;

describe('channelAvatarSource', () => {
  it('uses the Channel picture first', () => {
    expect(channelAvatarSource(channel({ avatar: 'https://example.com/channel.png' }))).toEqual({
      avatar: 'https://example.com/channel.png',
      name: 'Channel',
      type: 'channel',
    });
  });

  it('falls back to the direct Agent even without an image', () => {
    expect(
      channelAvatarSource(
        channel({
          agentId: 'agent-1',
          memberAvatars: [
            {
              actorType: 'agent',
              avatar: 'https://example.com/agent.png',
              backgroundColor: null,
              id: 'agent-1',
              name: 'Builder',
            },
          ],
        }),
      ),
    ).toEqual({
      agentId: 'agent-1',
      avatar: 'https://example.com/agent.png',
      name: 'Builder',
      type: 'agent',
    });
  });

  it('uses a person member avatar for a direct conversation', () => {
    expect(
      channelAvatarSource(
        channel({
          memberAvatars: [
            {
              actorType: 'user',
              avatar: null,
              backgroundColor: null,
              id: 'user-2',
              name: 'Mia',
            },
          ],
          peerUserId: 'user-2',
        }),
      ),
    ).toEqual({
      avatar: null,
      backgroundColor: null,
      name: 'Mia',
      type: 'member',
    });
  });

  it('keeps the kind icon for a group without a usable member portrait', () => {
    expect(channelAvatarSource(channel())).toEqual({ type: 'icon' });
  });
});
