import { describe, expect, it } from 'vitest';

import { unavailableChannelAgentIds } from './proposalAvailability';

describe('proposal agent availability', () => {
  it('waits for the Agent options before reporting a proposal Agent as unavailable', () => {
    expect(unavailableChannelAgentIds([{ agentId: 'private-agent' }], undefined)).toEqual([]);
  });

  it('reports Agents excluded from the workspace picker, including private Agents', () => {
    expect(
      unavailableChannelAgentIds(
        [{ agentId: 'public-agent' }, { agentId: 'private-agent' }],
        [{ id: 'public-agent' }],
      ),
    ).toEqual(['private-agent']);
  });
});
