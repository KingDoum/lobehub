import type { ChannelListItem } from '@lobechat/types';

export type MobileChannelGroupKey =
  'archived' | 'community' | 'directs' | 'pairs' | 'people' | 'pinned';

export interface MobileChannelGroup {
  channels: ChannelListItem[];
  mentionCount: number;
  unreadCount: number;
}

export type MobileChannelGroups = Record<MobileChannelGroupKey, MobileChannelGroup>;

export type MobileChannelKind = Exclude<MobileChannelGroupKey, 'pinned'>;

const byActivity = (a: ChannelListItem, b: ChannelListItem) =>
  (b.updatedAt?.getTime() ?? b.createdAt.getTime()) -
  (a.updatedAt?.getTime() ?? a.createdAt.getTime());

const summarize = (
  items: ChannelListItem[],
  compare: (a: ChannelListItem, b: ChannelListItem) => number = byActivity,
): MobileChannelGroup => ({
  channels: [...items].sort(compare),
  mentionCount: items.reduce((total, item) => total + (item.mentionCount ?? 0), 0),
  unreadCount: items.reduce((total, item) => total + (item.unreadCount ?? 0), 0),
});

export const mobileChannelKind = (channel: ChannelListItem): MobileChannelKind => {
  if (channel.status === 'archived') return 'archived';
  if (channel.agentPairKey) return 'pairs';
  if (channel.peerUserId) return 'people';
  if (channel.agentId) return 'directs';
  return 'community';
};

/**
 * The phone list keeps the desktop list's membership rules, then explains the result in larger
 * sections. Pinned is a view of eligible active rows, so a hidden, archived or empty direct chat
 * cannot re-enter through pinning and no unread count is counted in two groups.
 */
export const groupMobileChannels = (
  channels: ChannelListItem[] | undefined,
  pairs: ChannelListItem[] | undefined,
): MobileChannelGroups => {
  const suppressed = new Set<string>();
  const byId = new Map<string, ChannelListItem>();

  for (const channel of channels ?? []) {
    if (channel.hidden) suppressed.add(channel.id);
    // Agent pairs come from the dedicated pair request. Keeping that rule avoids showing an
    // incomplete pair while its request is still loading.
    else if (!channel.agentPairKey && !byId.has(channel.id)) byId.set(channel.id, channel);
  }
  for (const channel of pairs ?? []) {
    if (!channel.agentPairKey) continue;
    if (channel.hidden) suppressed.add(channel.id);
    else if (!byId.has(channel.id)) byId.set(channel.id, channel);
  }

  const groups: Record<MobileChannelKind, ChannelListItem[]> = {
    archived: [],
    community: [],
    directs: [],
    pairs: [],
    people: [],
  };

  for (const channel of byId.values()) {
    if (suppressed.has(channel.id)) continue;
    const kind = mobileChannelKind(channel);
    if (kind === 'archived' && channel.agentPairKey) continue;
    if (kind === 'directs' && !channel.lastMessage) continue;
    groups[kind].push(channel);
  }

  const pinned = Object.values(groups)
    .flat()
    .filter((channel) => channel.status !== 'archived' && !!channel.pinnedAt);
  const pinnedIds = new Set(pinned.map((channel) => channel.id));

  return {
    archived: summarize(groups.archived),
    community: summarize(groups.community.filter((channel) => !pinnedIds.has(channel.id))),
    directs: summarize(groups.directs.filter((channel) => !pinnedIds.has(channel.id))),
    pairs: summarize(groups.pairs.filter((channel) => !pinnedIds.has(channel.id))),
    people: summarize(groups.people.filter((channel) => !pinnedIds.has(channel.id))),
    pinned: summarize(
      pinned,
      (a, b) => (b.pinnedAt?.getTime() ?? 0) - (a.pinnedAt?.getTime() ?? 0) || byActivity(a, b),
    ),
  };
};
