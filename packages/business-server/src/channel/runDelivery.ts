import type { AgentHook } from '@/server/services/agentRuntime/hooks/types';

/**
 * Delivering what a run concluded into the conversation it answers.
 *
 * Fork note: upstream replaced this with a default that has nowhere to post
 * (lobehub/lobehub#24256 / #24320); this build restores the OSS implementation.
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

export type { AgentHook };
