import type { ChannelListItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { groupMobileChannels } from './channelListModel';

const channel = (id: string, patch: Partial<ChannelListItem> = {}) =>
  ({
    agentId: null,
    canDelete: true,
    createdAt: new Date(0),
    displayTitle: id,
    id,
    peerUserId: null,
    pinnedAt: null,
    projectId: null,
    title: id,
    visibility: 'private',
    workspaceId: null,
    ...patch,
  }) as ChannelListItem;

describe('groupMobileChannels', () => {
  it('moves eligible pinned channels into one deduplicated group', () => {
    const community = channel('community', {
      mentionCount: 2,
      pinnedAt: new Date(2),
      unreadCount: 4,
    });
    const direct = channel('direct', {
      agentId: 'agt_1',
      lastMessage: {
        attachments: null,
        author: { id: 'user_1', name: 'Ann', type: 'user' },
        content: 'Hello',
        createdAt: new Date(1),
        thread: null,
      },
      pinnedAt: new Date(1),
      unreadCount: 1,
      updatedAt: new Date(100),
    });

    const groups = groupMobileChannels([community, direct], [community]);

    expect(groups.pinned.channels.map((item) => item.id)).toEqual(['community', 'direct']);
    expect(groups.community.channels).toEqual([]);
    expect(groups.directs.channels).toEqual([]);
    expect(groups.pinned).toMatchObject({ mentionCount: 2, unreadCount: 5 });
  });

  it('orders pinned rows by pin time while ordinary rows use activity time', () => {
    const firstPinned = channel('first-pinned', {
      pinnedAt: new Date(30),
      updatedAt: new Date(10),
    });
    const secondPinned = channel('second-pinned', {
      pinnedAt: new Date(20),
      updatedAt: new Date(100),
    });
    const recent = channel('recent', { updatedAt: new Date(50) });
    const older = channel('older', { updatedAt: new Date(40) });

    const groups = groupMobileChannels([secondPinned, older, firstPinned, recent]);

    expect(groups.pinned.channels.map((item) => item.id)).toEqual([
      'first-pinned',
      'second-pinned',
    ]);
    expect(groups.community.channels.map((item) => item.id)).toEqual(['recent', 'older']);
  });

  it('keeps hidden, archived and empty direct conversations out of pinned', () => {
    const hidden = channel('hidden', {
      hidden: true,
      pinnedAt: new Date(5),
      unreadCount: 8,
    });
    const archived = channel('archived', {
      pinnedAt: new Date(4),
      status: 'archived',
      unreadCount: 4,
    });
    const emptyDirect = channel('empty-direct', {
      agentId: 'agt_1',
      pinnedAt: new Date(3),
      unreadCount: 2,
    });

    const groups = groupMobileChannels([hidden, archived, emptyDirect]);

    expect(groups.pinned.channels).toEqual([]);
    expect(groups.directs.channels).toEqual([]);
    expect(groups.archived.channels.map((item) => item.id)).toEqual(['archived']);
    expect(groups.archived.unreadCount).toBe(4);
  });

  it('separates people, agents, pairs and archived channels without leaking hidden pairs', () => {
    const people = channel('people', { peerUserId: 'usr_2', unreadCount: 2 });
    const direct = channel('direct', {
      agentId: 'agt_2',
      lastMessage: {
        attachments: null,
        author: { id: 'agt_2', name: 'Agent', type: 'agent' },
        content: 'Ready',
        createdAt: new Date(1),
        thread: null,
      },
    });
    const pair = channel('pair', { agentPairKey: 'a:b', unreadCount: 3 });
    const hiddenPair = channel('hidden-pair', { agentPairKey: 'c:d', hidden: true });
    const archivedPair = channel('archived-pair', {
      agentPairKey: 'e:f',
      status: 'archived',
    });

    const groups = groupMobileChannels([people, direct], [pair, hiddenPair, archivedPair, pair]);

    expect(groups.people.channels.map((item) => item.id)).toEqual(['people']);
    expect(groups.directs.channels.map((item) => item.id)).toEqual(['direct']);
    expect(groups.pairs.channels.map((item) => item.id)).toEqual(['pair']);
    expect(groups.archived.channels).toEqual([]);
    expect(groups.pairs.unreadCount).toBe(3);
  });

  it('does not count hidden or duplicate unread records twice', () => {
    const visible = channel('same', {
      mentionCount: 1,
      unreadCount: 3,
      updatedAt: new Date(2),
    });
    const hiddenDuplicate = { ...visible, hidden: true, unreadCount: 99 };

    const groups = groupMobileChannels([visible], [hiddenDuplicate]);

    expect(groups.community.channels).toEqual([visible]);
    expect(groups.community).toMatchObject({ mentionCount: 1, unreadCount: 3 });
  });
});
