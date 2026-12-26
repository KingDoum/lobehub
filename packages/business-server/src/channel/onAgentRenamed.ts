import type { LobeChatDatabase } from '@lobechat/database';

import { followAgentRename } from '@/database/repositories/channel/agentRename';

export interface OnAgentRenamedParams {
  agentId: string;
  db: LobeChatDatabase;
  /** The Agent's profile fields before the change. */
  previous: {
    avatar?: string | null;
    name: string | null;
    slug: string | null;
    title: string | null;
  };
}

/**
 * Follow-up for an Agent whose `name`, `title` or `avatar` changed, called after the change has
 * been committed. An implementation can carry the new name into conversations that still show the
 * old one, and tell their synced copies the avatar changed. A failure is logged and never fails the
 * change.
 */
export async function onAgentRenamed({ agentId, db, previous }: OnAgentRenamedParams) {
  await followAgentRename(db, agentId, previous);
}
