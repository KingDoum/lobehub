import type { ChannelMemberConfig, ChannelVisibility } from '@lobechat/types';

import type { ChannelItem } from '../../schemas';
import type { Transaction } from '../../type';
import { addAgentMember, type ChannelAddAgentInput } from './agent';
import type { ChannelContacts } from './contacts';
import { addChannelUser } from './people';
import { sendMessage } from './send';
import type { ChannelAccess } from './types';

export interface CreateChannelInput {
  agentConfig?: ChannelMemberConfig;
  agentId?: string;
  agents?: ChannelAddAgentInput[];
  metadata?: ChannelItem['metadata'];
  /** Its Agent's owner opens it for this person by posting to them; see `requireChannelAgent`. */
  openedByOwnerId?: string;
  opening?: string;
  /** Callers check that the project is readable in this scope. */
  projectId?: string;
  proposalId?: string;
  /** The direct conversation binds another person's Agent through its live link share. */
  sharedAgent?: boolean;
  title: string;
  userIds?: string[];
  visibility?: ChannelVisibility;
}
export const initializeChannel = async (
  tx: Transaction,
  { channel, member }: ChannelAccess,
  params: CreateChannelInput,
  contacts: ChannelContacts,
) => {
  const { agentId } = params;
  if (agentId)
    await addAgentMember(tx, channel, member, { agentId, config: params.agentConfig }, params);
  for (const agent of params.agents ?? []) await addAgentMember(tx, channel, member, agent);
  const access = { channel, member } satisfies ChannelAccess;
  for (const userId of new Set(params.userIds)) await addChannelUser(tx, contacts, access, userId);

  if (params.opening)
    await sendMessage(
      tx,
      access,
      {
        content: params.opening,
        requestKey: 'channel-opening',
        routing: 'fallback',
        silent: true,
      },
      contacts,
    );
  return access;
};
