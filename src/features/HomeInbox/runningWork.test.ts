import type { DesktopPetStatus } from '@lobechat/types';
import { expect, it } from 'vitest';

import { runningWork } from './runningWork';

it('counts optimistic and server topics once and includes each channel reply and child', () => {
  const live = {
    channels: [{ id: 'first', children: [{ id: 'c' }] }, { id: 'second' }],
    topics: [
      { topicId: 'existing', item: { activity: 'running' }, children: [{ id: 'a' }] },
      { topicId: 'new', item: { activity: 'running' } },
      { topicId: 'failed', item: { activity: 'failed' } },
    ],
  } as DesktopPetStatus;
  const work = runningWork([{ id: 'existing' }], live);
  expect(work.count).toBe(6);
  expect(work.childCount).toBe(2);
  expect(work.children.get('existing')).toEqual([{ id: 'a' }]);
  expect(work.extra.map((row) => row.topicId)).toEqual(['new']);
  expect(runningWork([]).count).toBe(0);
});

it('uses totals before detail limits without double counting unseen topics', () => {
  const live = {
    topics: [],
    truncated: true,
    summary: { running: 52 },
    work: { agents: 3, channels: 2, replies: 51, children: 60 },
  } as unknown as DesktopPetStatus;
  expect(runningWork([{ id: 'outside' }], live).count).toBe(163);
});
