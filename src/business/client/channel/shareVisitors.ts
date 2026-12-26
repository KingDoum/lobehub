import type {
  ShareVisitorConversation,
  ShareVisitorTopicDetail,
  ShareVisitorTopicGroup,
} from '@lobechat/types';

import { channelService } from '@/services/channel';

/**
 * Fork note: upstream replaced these with defaults that have no data (lobehub/lobehub#24256);
 * this build restores the OSS client that still ships in this repository.
 */
export const fetchShareVisitors = async (
  agentId: string,
): Promise<ShareVisitorConversation[]> => channelService.shareVisitors(agentId);

export const fetchShareVisitorTopics = async (
  agentId: string,
): Promise<ShareVisitorTopicGroup[]> => channelService.shareVisitorTopics(agentId);

export const fetchShareVisitorTopic = async (
  topicId: string,
): Promise<ShareVisitorTopicDetail | undefined> => channelService.shareVisitorTopic(topicId);
