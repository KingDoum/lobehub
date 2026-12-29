import type { DesktopPetStatus } from '@lobechat/types';
import { expect, it } from 'vitest';

import { filterLegacyPetAlerts, sanitizeDesktopPetStatus } from './privacy';

it('redacts child and channel labels and clears work when running alerts are off', () => {
  const children = [{ id: 'child', depth: 1, agentName: 'private child' }];
  const status: DesktopPetStatus = {
    activity: 'running',
    generatedAt: new Date(),
    recentDone: [],
    version: 1,
    truncated: false,
    totalTopics: 1,
    channels: [
      {
        id: 'job',
        channelId: 'room',
        projectId: null,
        threadId: null,
        agentName: 'private member',
        title: 'private channel',
        children,
      },
    ],
    summary: { channelRunning: 1, running: 1, failed: 0, waitingForHuman: 0 },
    topics: [
      {
        topicId: 'topic',
        children,
        item: {
          activity: 'running',
          agentId: 'agent',
          topicId: 'topic',
          operationId: 'op',
          since: new Date(),
          sinceSource: 'operationStartedAt',
          reason: 'reviewing',
        },
      },
    ],
  };
  const clean = sanitizeDesktopPetStatus(status, {
    includeAgentName: false,
    includeTopicTitle: false,
  });
  expect(JSON.stringify(clean)).not.toContain('private');
  expect(clean.channels?.[0].children).toEqual([{ id: 'child', depth: 1 }]);
  const review = filterLegacyPetAlerts(status, 'review');
  expect(review.channels).toBeUndefined();
  expect(review.topics[0].children).toBeUndefined();
  expect(status.channels?.[0].title).toBe('private channel');
});
