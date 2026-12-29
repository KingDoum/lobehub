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
  const cleanChildren = (rows: DesktopPetStatus['topics'][number]['children']) =>
    rows?.map(({ id, depth }) => ({ id, depth }));
  if (status.channels && (!privacy.includeAgentName || !privacy.includeTopicTitle)) {
    status = {
      ...status,
      channels: status.channels.map((row) => {
        const clean = { ...row };
        if (!privacy.includeAgentName) {
          delete clean.agentName;
          clean.children = cleanChildren(row.children);
        }
        if (!privacy.includeTopicTitle) delete clean.title;
        return clean;
      }),
    };
  }
  const recentDone = status.recentDone.map((item) => {
    const sanitized = sanitizeDesktopPetItem(item, privacy);
    changed ||= sanitized !== item;
    return sanitized;
  });
  const topics = status.topics.map((topic) => {
    const item = sanitizeDesktopPetItem(topic.item, privacy);
    if (!privacy.includeAgentName && topic.children) {
      changed = true;
      return { ...topic, item, children: cleanChildren(topic.children) };
    }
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

// 旧服务会忽略 alerts 参数。客户端再次屏蔽关闭的类别，尤其是静音中的审批。
export const filterLegacyPetAlerts = (data: DesktopPetStatus, alerts: string) => {
  const enabled = new Set(alerts.split(','));
  const summary = { ...data.summary };
  const running = enabled.has('running');
  const review = enabled.has('review');
  const topics = data.topics.filter(({ item }) => {
    if (item.activity === 'waitingForHuman') return enabled.has('approval');
    if (item.reason === 'budget') return enabled.has('budget');
    if (item.activity === 'failed') return enabled.has('failure');
    if (item.reason === 'reviewing' || item.reason === 'reworking') return review;
    return running;
  });
  if (!enabled.has('approval')) summary.waitingForHuman = 0;
  if (!enabled.has('failure') && !enabled.has('budget')) summary.failed = 0;
  if (!running) {
    delete summary.channelRunning;
    if (!review) {
      summary.running = 0;
      delete summary.autonomy;
    }
  }
  if (
    topics.length === data.topics.length &&
    summary.waitingForHuman === data.summary.waitingForHuman &&
    summary.failed === data.summary.failed &&
    summary.running === data.summary.running &&
    summary.channelRunning === data.summary.channelRunning &&
    (running ||
      (!data.work &&
        !data.channelAgentNames &&
        !data.channels &&
        !topics.some((row) => row.children)))
  )
    return data;
  if (!data.truncated) {
    summary.running = topics.filter(({ item }) => item.activity === 'running').length;
    summary.failed = topics.filter(({ item }) => item.activity === 'failed').length;
  }
  const totalTopics = summary.running + summary.failed + summary.waitingForHuman;
  const activity = summary.waitingForHuman
    ? 'waitingForHuman'
    : summary.failed
      ? 'failed'
      : summary.running || summary.channelRunning
        ? 'running'
        : data.recentDone.length
          ? 'completed'
          : 'idle';
  return {
    ...data,
    activity,
    work: running ? data.work : undefined,
    channels: running ? data.channels : undefined,
    channelAgentNames: running ? data.channelAgentNames : undefined,
    summary,
    topics: running ? topics : topics.map(({ item, topicId }) => ({ item, topicId })),
    totalTopics,
    truncated: totalTopics > topics.length,
  } satisfies DesktopPetStatus;
};
