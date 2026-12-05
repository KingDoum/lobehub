import type { LobeChatDatabase } from '@lobechat/database';
import type {
  ChannelMessageMetadata,
  InboundWebhookChannelDelivery,
  InboundWebhookChannelRoute,
} from '@lobechat/types';

import { MessageModel } from '@/database/models/message';
import { ChannelError, ChannelRepository } from '@/database/repositories/channel';
import type { AgentHook } from '@/server/services/agentRuntime/hooks/types';
import { notifyChannel } from '@/server/services/channel/notify';
import { unpostedRunSurfaces } from '@/server/services/channel/runSurfaces';

/**
 * Delivering what a run concluded into the conversation it answers.
 *
 * Fork note: upstream replaced the implementation with a default that has nowhere to post
 * (lobehub/lobehub#24256 / #24320) and later added two more slots for routed webhook delivery
 * (lobehub/lobehub#24355). This build restores the OSS implementation behind the slots and fills
 * those two slots on top of it, so a self-hosted deployment can actually post into a Channel.
 */
export {
  assertChannelDelivery,
  CHANNEL_DELIVERY_INSTRUCTION,
  ChannelDeliveryError,
  channelOriginOfRun,
  createWebhookChannelReportHook,
  postRunAnswerToChannel,
  reportWebhookRunToChannel,
} from '@/server/services/inboundWebhook/channelDelivery';
export type {
  RunChannelPostResult,
  WebhookChannelReportResult,
} from '@/server/services/inboundWebhook/channelDelivery';

export interface ChannelDeliveryScope {
  userId: string;
  workspaceId?: string;
}

/** Whether this deployment can post a run's answer into a Channel (fork: it can). */
export const isChannelDeliveryAvailable = (): boolean => true;

export interface WebhookRouteDeliveryParams {
  agentId: string;
  content: string;
  includeCards?: boolean;
  operationId: string;
  requestKey: string;
  route: InboundWebhookChannelRoute;
  scope: ChannelDeliveryScope;
  surfaceIds?: string[];
  topicId?: string;
  webhookId: string;
}

export interface WebhookRouteDeliveryResult {
  error?: Error;
  messageId?: string;
  result: 'posted' | 'silent' | 'unavailable';
}

/**
 * Posts one routed message (and the cards the run drew, when it drew any) into a Layer 2 webhook
 * route's Channel or Thread, as the route's Agent. Idempotent per `requestKey`, so a retried tool
 * call returns the message already posted instead of posting twice.
 */
export const deliverWebhookRouteToChannel = async (
  db: LobeChatDatabase,
  params: WebhookRouteDeliveryParams,
): Promise<WebhookRouteDeliveryResult> => {
  const content = params.content?.trim() ?? '';
  const surfaces =
    params.includeCards === false || !params.topicId
      ? []
      : await unpostedRunSurfaces(
          new MessageModel(db, params.scope.userId, params.scope.workspaceId),
          params.operationId,
          params.topicId,
        );

  // Like a Channel reply, a card with no words after it is still worth posting.
  if (!content && surfaces.length === 0) return { result: 'silent' };

  const metadata: ChannelMessageMetadata = {
    operationId: params.operationId,
    routeId: params.route.id,
    webhookId: params.webhookId,
    ...(params.topicId && { topicId: params.topicId }),
  };

  try {
    const message = await new ChannelRepository(
      db,
      params.scope.userId,
      params.scope.workspaceId,
    ).postAgentMessage(params.route.channelId, {
      agentId: params.agentId,
      content,
      metadata,
      requestKey: params.requestKey,
      ...(surfaces.length > 0 && { surfaces }),
      threadId: params.route.threadId ?? null,
    });
    await notifyChannel(db, params.route.channelId);
    return { messageId: message.id, result: 'posted' };
  } catch (error) {
    if (!(error instanceof ChannelError)) throw error;
    return { error, result: 'unavailable' };
  }
};

export type { AgentHook };
