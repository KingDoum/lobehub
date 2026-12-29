import { z } from 'zod';

/** Suggestions never carry a device, path, permission or an execution request. */
export type ChannelProposal = z.infer<typeof channelProposalSchema>;

export interface PendingChannelProposal extends ChannelProposal {
  id: string;
  proposer: string;
}

export interface PendingChannelProposalPage {
  items: PendingChannelProposal[];
  nextCursor: string | null;
}

export const validChannelModel = (model: string) =>
  /^[\dA-Za-z][\w./:-]{0,127}$/.test(model) && model !== 'default' && model !== 'codex';

export const codexModel = z.string().trim().refine(validChannelModel);
export const channelProposalSchema = z
  .object({
    agents: z
      .array(
        z
          .object({ agentId: z.string().trim().min(1).max(128), codexModel: codexModel.optional() })
          .strict(),
      )
      .min(1)
      .max(20),
    coordinatorAgentId: z.string().trim().min(1).max(128).optional(),
    opening: z.string().trim().min(1).max(4000).optional(),
    title: z.string().trim().min(1).max(100),
  })
  .strict()
  .refine(
    (p) =>
      new Set(p.agents.map((a) => a.agentId)).size === p.agents.length &&
      (!p.coordinatorAgentId || p.agents.some((a) => a.agentId === p.coordinatorAgentId)),
  );
