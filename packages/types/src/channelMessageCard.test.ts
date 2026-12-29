import { describe, expect, it } from 'vitest';

import { channelMessageConnector, visibleChannelConnectorRequest } from './channelMessageCard';

const connector = {
  agentId: 'agt_1',
  auth: null,
  identifier: 'github',
  name: 'GitHub',
  reason: 'Read pull requests',
  requesterUserId: 'user_1',
  source: 'lobehub',
  url: null,
} as const;

describe('Channel connector request cards', () => {
  it('keeps the requester when reading the stored metadata', () => {
    expect(channelMessageConnector({ connector })).toMatchObject({
      identifier: 'github',
      requesterUserId: 'user_1',
    });
  });

  it('shows the action only to the requester', () => {
    expect(visibleChannelConnectorRequest(connector, 'user_1')).toEqual(connector);
    expect(visibleChannelConnectorRequest(connector, 'user_2')).toBeUndefined();
    expect(
      visibleChannelConnectorRequest({ ...connector, requesterUserId: null }, 'user_2'),
    ).toBeUndefined();
  });
});
