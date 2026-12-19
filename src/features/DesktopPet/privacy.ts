import type {
  DesktopPetCompletedItem,
  DesktopPetStatus,
  DesktopPetStatusItem,
} from '@lobechat/types';

export interface DesktopPetPrivacy {
  includeAgentName: boolean;
  includeTopicTitle: boolean;
}

/**
 * Privacy is enforced at every boundary that can put a response into memory or
 * rendering. The request flags describe what this client asked for; they do
 * not make an unexpected field in the response safe to retain.
 */
export const sanitizeDesktopPetItem = <T extends DesktopPetCompletedItem | DesktopPetStatusItem>(
  item: T,
  privacy: DesktopPetPrivacy,
): T => {
  if (
    (privacy.includeAgentName || !('agentName' in item)) &&
    (privacy.includeTopicTitle || !('topicTitle' in item))
  ) {
    return item;
  }

  const sanitized = { ...item };

  if (!privacy.includeAgentName) delete sanitized.agentName;
  if (!privacy.includeTopicTitle) delete sanitized.topicTitle;

  return sanitized;
};

export const sanitizeDesktopPetStatus = (
  status: DesktopPetStatus,
  privacy: DesktopPetPrivacy,
): DesktopPetStatus => {
  let changed = false;
  const recentDone = status.recentDone.map((item) => {
    const sanitized = sanitizeDesktopPetItem(item, privacy);
    changed ||= sanitized !== item;
    return sanitized;
  });
  const topics = status.topics.map((topic) => {
    const item = sanitizeDesktopPetItem(topic.item, privacy);
    if (item === topic.item) return topic;
    changed = true;
    return { ...topic, item };
  });

  if (!privacy.includeAgentName && status.channelAgentNames) {
    const sanitized = { ...status, recentDone, topics };
    delete sanitized.channelAgentNames;
    return sanitized;
  }
  return changed ? { ...status, recentDone, topics } : status;
};
