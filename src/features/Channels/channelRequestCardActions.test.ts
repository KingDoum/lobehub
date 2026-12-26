import { describe, expect, it } from 'vitest';

import {
  agentAccessCardActions,
  connectorRequestConnected,
  deviceGrantCardActions,
} from './channelRequestCardActions';

describe('channel request cards', () => {
  it('offers decisions only while an Agent access request is pending', () => {
    expect(agentAccessCardActions('pending')).toEqual(['deny', 'approve']);
    expect(agentAccessCardActions('approved')).toEqual([]);
    expect(agentAccessCardActions('rejected')).toEqual([]);
    expect(agentAccessCardActions('expired')).toEqual([]);
  });

  it('lets a device owner revoke an approved grant and ignores terminal states', () => {
    expect(deviceGrantCardActions('pending')).toEqual(['reject', 'approve']);
    expect(deviceGrantCardActions('approved')).toEqual(['revoke']);
    expect(deviceGrantCardActions('rejected')).toEqual([]);
    expect(deviceGrantCardActions('revoked')).toEqual([]);
    expect(deviceGrantCardActions('expired')).toEqual([]);
  });

  it('marks a connector request satisfied only by a connected matching connector', () => {
    expect(
      connectorRequestConnected({ identifier: 'github' }, [
        { identifier: 'github', status: 'disconnected' },
        { identifier: 'notion', status: 'connected' },
      ]),
    ).toBe(false);
    expect(
      connectorRequestConnected({ identifier: 'github' }, [
        { identifier: 'github', status: 'connected' },
      ]),
    ).toBe(true);
  });
});
