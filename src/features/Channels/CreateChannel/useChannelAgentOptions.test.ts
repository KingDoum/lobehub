import { INBOX_SESSION_ID } from '@lobechat/const';
import { describe, expect, it } from 'vitest';

import { isChannelAgentOption } from './useChannelAgentOptions';

describe('Channel Agent options', () => {
  it('keeps workspace-private Agents out of a group Channel picker', () => {
    const item = { slug: 'private', type: 'agent', visibility: 'private' } as const;
    expect(isChannelAgentOption(item, true)).toBe(false);
    expect(isChannelAgentOption(item, false)).toBe(true);
  });

  it('keeps public Agents and excludes the Inbox pseudo Agent', () => {
    expect(
      isChannelAgentOption({ slug: 'worker', type: 'agent', visibility: 'public' }, true),
    ).toBe(true);
    expect(
      isChannelAgentOption({ slug: INBOX_SESSION_ID, type: 'agent', visibility: 'public' }, true),
    ).toBe(false);
  });
});
