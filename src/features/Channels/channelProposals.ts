import type { PendingChannelProposalPage } from '@lobechat/types';

import { getActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { mutate } from '@/libs/swr';

export const CHANNEL_PROPOSALS_REFRESH_INTERVAL = 15_000;

/**
 * The shared SWR helper augments this key with the active workspace. Keep the base
 * key in one place so every entry reads, updates, and revalidates the same cache row.
 */
export const CHANNEL_PROPOSALS_KEY = ['channel/proposals'] as const;

export const refreshChannelProposals = () => mutate(CHANNEL_PROPOSALS_KEY);

/**
 * Apply a confirmed decision to every mounted entry immediately, then confirm the
 * settled server state in the background. A failed follow-up refresh must not make
 * a successful approval look failed to its caller.
 */
export const markChannelProposalResolved = (workspaceId: string | null, proposalId: string) => {
  // A switch while the modal was open must not remove a row from the new workspace.
  if (getActiveWorkspaceId() !== workspaceId) return Promise.resolve();

  const update = mutate(
    CHANNEL_PROPOSALS_KEY,
    (page: PendingChannelProposalPage | undefined) =>
      page && {
        ...page,
        items: page.items.filter((proposal) => proposal.id !== proposalId),
      },
    { revalidate: false },
  ).catch(() => {});

  void update.then(() => refreshChannelProposals()).catch(() => {});
  return update;
};
