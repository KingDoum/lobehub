import { describe, expect, it, vi } from 'vitest';

import { projectDefaultChannel } from './useProjectDefaultChannel';

vi.mock('@/store/channel', () => ({}));
vi.mock('@/hooks/useChannelsEnabled', () => ({}));
const channel = {
  agentIds: ['main'],
  id: 'c1',
  projectDefault: true,
  projectId: 'p1',
  status: 'active' as const,
};
describe('project default channel', () => {
  it('opens the marked channel with the main agent', () =>
    expect(projectDefaultChannel([channel], 'p1', 'main')).toBe(channel));
  it.each([
    { projectId: 'p2' },
    { hidden: true },
    { projectDefault: false },
    { joined: false },
    { status: 'archived' as const },
    { agentIds: ['other'] },
  ])('keeps the project home for %o', (override) =>
    expect(projectDefaultChannel([{ ...channel, ...override }], 'p1', 'main')).toBeUndefined(),
  );
});
