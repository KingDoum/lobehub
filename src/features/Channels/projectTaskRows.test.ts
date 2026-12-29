import type { ChannelProjectTask, ChannelPublicThread } from '@lobechat/types';
import { expect, it } from 'vitest';

import { projectTaskRows } from './projectTaskRows';

const thread = (stage: ChannelProjectTask['stage']): ChannelPublicThread => ({
  id: stage,
  status: 'active',
  rootMessageId: 'root',
  rootSequence: 1,
  followerMemberIds: [],
  projectTask: {
    owner: 'worker',
    lead: 'lead',
    engineer: 'worker',
    auditor: 'auditor',
    requestId: 'req',
    hops: 1,
    limit: 10,
    updatedAt: new Date(0).toISOString(),
    stage,
  },
});
it('prioritizes slow tasks at 30 minutes and omits archived threads', () => {
  const detail = {
    jobs: [],
    members: [],
    threads: [
      thread('done'),
      thread('development'),
      { ...thread('audit'), status: 'archived' as const },
    ],
  };
  expect(projectTaskRows(detail, 1799999).rows.every((row) => !row.slow)).toBe(true);
  const { rows, monitoring } = projectTaskRows(detail, 1800000);
  expect(monitoring).toBe(true);
  expect(rows.map((row) => [row.thread.id, row.slow])).toEqual([
    ['development', true],
    ['done', false],
  ]);
});
it('does not monitor terminal stages', () => {
  expect(
    projectTaskRows(
      {
        jobs: [],
        members: [],
        threads: [thread('failed'), thread('done'), thread('blocked'), thread('limit')],
      },
      1800000,
    ).monitoring,
  ).toBe(false);
});
