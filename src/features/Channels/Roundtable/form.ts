import type { ChannelPublicMember, ChannelRoundtableMode } from '@lobechat/types';

export interface RoundtableDraft {
  agenda: string;
  hostMemberId: string;
  maxCostUsd?: number;
  maxDurationMinutes: number;
  maxRounds: number;
  mode: ChannelRoundtableMode;
  participantMemberIds: string[];
  title: string;
}

export const roundtableAgents = (members: ChannelPublicMember[]) =>
  members.filter((member) => member.actorType === 'agent' && member.status === 'active');

export const createRoundtableDraft = (
  members: ChannelPublicMember[],
  agenda = '',
): RoundtableDraft => {
  const agents = roundtableAgents(members);
  const participantMemberIds = agents.slice(0, 4).map((member) => member.id);
  return {
    agenda,
    hostMemberId: participantMemberIds[0] ?? '',
    maxDurationMinutes: 15,
    maxRounds: 3,
    mode: 'discussion',
    participantMemberIds,
    title: agenda.trim().split('\n')[0]?.slice(0, 100) ?? '',
  };
};

export const roundtableValidationKey = (draft: RoundtableDraft) => {
  if (!draft.agenda.trim()) return 'roundtable.needAgenda';
  if (draft.participantMemberIds.length < 2) return 'roundtable.needParticipants';
  if (!draft.participantMemberIds.includes(draft.hostMemberId)) return 'roundtable.needHost';
  return;
};

export const ensureRoundtableHost = (draft: RoundtableDraft): RoundtableDraft =>
  draft.participantMemberIds.includes(draft.hostMemberId)
    ? draft
    : { ...draft, hostMemberId: draft.participantMemberIds[0] ?? '' };
