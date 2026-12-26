import { channelService } from '@/services/channel';

import { markChannelProposalResolved } from './channelProposals';

type ProposalAction = 'approve' | 'reject';

const inFlight = new Map<string, Promise<unknown>>();

/**
 * A proposal decision can be initiated from the home card, either PC entry, or the
 * mobile list. Share one promise for an identical decision so a double click cannot
 * create two Channels. Competing approve / reject decisions still meet the server's
 * atomic proposal claim.
 */
export const runChannelProposalAction = <T>({
  action,
  execute,
  proposalId,
  workspaceId,
}: {
  action: ProposalAction;
  execute: () => Promise<T>;
  proposalId: string;
  workspaceId: string | null;
}): Promise<T> => {
  const scope = workspaceId === null ? 'personal' : `workspace:${workspaceId}`;
  const key = `${scope}:${proposalId}:${action}`;
  const running = inFlight.get(key);
  if (running) return running as Promise<T>;

  const promise = new Promise<T>((resolve) => resolve(execute()))
    .then(async (result) => {
      await markChannelProposalResolved(workspaceId, proposalId);
      return result;
    })
    .finally(() => {
      if (inFlight.get(key) === promise) inFlight.delete(key);
    });

  inFlight.set(key, promise);
  return promise;
};

export const declineChannelProposal = (proposalId: string, workspaceId: string | null) =>
  runChannelProposalAction({
    action: 'reject',
    execute: () => channelService.rejectProposal(proposalId),
    proposalId,
    workspaceId,
  });
