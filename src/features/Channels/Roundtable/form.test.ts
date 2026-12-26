import type { ChannelPublicMember } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import {
  createRoundtableDraft,
  ensureRoundtableHost,
  roundtableAgents,
  roundtableValidationKey,
} from './form';

const member = (id: string, actorType: 'agent' | 'user'): ChannelPublicMember =>
  ({
    actorType,
    agentId: actorType === 'agent' ? `agent-${id}` : null,
    id,
    name: id,
    status: 'active',
  }) as ChannelPublicMember;

describe('Channel roundtable form', () => {
  it('selects active Agents and keeps the first four as participants', () => {
    const members = [
      member('owner', 'user'),
      member('a', 'agent'),
      member('b', 'agent'),
      member('c', 'agent'),
      member('d', 'agent'),
      member('e', 'agent'),
      { ...member('removed', 'agent'), status: 'removed' as const },
    ];

    expect(roundtableAgents(members).map(({ id }) => id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(createRoundtableDraft(members, 'Pick one')).toMatchObject({
      agenda: 'Pick one',
      hostMemberId: 'a',
      participantMemberIds: ['a', 'b', 'c', 'd'],
      title: 'Pick one',
    });
  });

  it('validates participants and repairs the host after a participant is removed', () => {
    const draft = createRoundtableDraft(
      [member('a', 'agent'), member('b', 'agent')],
      'Architecture',
    );
    expect(roundtableValidationKey(draft)).toBeUndefined();
    expect(ensureRoundtableHost({ ...draft, participantMemberIds: ['b'] })).toMatchObject({
      hostMemberId: 'b',
      participantMemberIds: ['b'],
    });
    expect(roundtableValidationKey({ ...draft, participantMemberIds: ['a'] })).toBe(
      'roundtable.needParticipants',
    );
  });
});
