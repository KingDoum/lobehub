import type { LobeChatDatabase } from '@lobechat/database';
import type { InboundWebhookChannelDelivery, InboundWebhookDeliveryTargets } from '@lobechat/types';

import { ChannelRepository } from '@/database/repositories/channel';

import type { ChannelDeliveryScope } from './runDelivery';

/**
 * Delivery targets a webhook can post a run's answer to.
 *
 * Fork note: upstream leaves both slots empty (lobehub/lobehub#24355) because Cloud owns the
 * implementation, which leaves a self-hosted deployment with no target picker and no default
 * delivery. This build answers from the restored Channel data instead: a new webhook defaults to
 * the creator's direct Channel with the Agent, and the picker lists the Channels the Agent is in.
 */
export const resolveDefaultChannelDelivery = async (
  db: LobeChatDatabase,
  scope: ChannelDeliveryScope,
  agentId: string,
): Promise<InboundWebhookChannelDelivery | undefined> => {
  const access = await new ChannelRepository(
    db,
    scope.userId,
    scope.workspaceId,
  ).findDirectAccess(agentId);
  return access ? { channelId: access.channel.id } : undefined;
};

/** The caller's available delivery targets for this Agent. */
export const listAgentDeliveryTargets = async (
  db: LobeChatDatabase,
  scope: ChannelDeliveryScope,
  agentId: string,
): Promise<InboundWebhookDeliveryTargets> => {
  const repository = new ChannelRepository(db, scope.userId, scope.workspaceId);
  const [directory, direct] = await Promise.all([
    repository.directory(),
    repository.findDirectAccess(agentId),
  ]);

  return {
    available: true,
    channels: directory
      .filter((entry) => entry.agents.some((agent) => agent.agentId === agentId))
      .map((entry) => ({
        channelId: entry.channel.id,
        // Threads are read when a route is edited; naming the Channel is what the picker needs.
        threads: [],
        title: entry.channel.title ?? '',
      })),
    directChannel: direct
      ? { channelId: direct.channel.id, title: direct.channel.title ?? null }
      : null,
  };
};
