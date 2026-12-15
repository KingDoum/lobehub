/** Suggestions never carry a device, path, permission or an execution request. */
export interface ChannelProposal {
  agents: { agentId: string; codexModel?: string }[];
  coordinatorAgentId?: string;
  opening?: string;
  title: string;
}

export interface PendingChannelProposal extends ChannelProposal {
  id: string;
  proposer: string;
}

export const validChannelModel = (model: string) =>
  /^[\dA-Za-z][\w./:-]{0,127}$/.test(model) && model !== 'default' && model !== 'codex';
