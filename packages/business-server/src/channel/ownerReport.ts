import type { AgentHook } from '@/server/services/agentRuntime/hooks/types';

/**
 * Reporting what an inbox-woken run concluded to the account owner.
 *
 * Fork note: upstream replaced this with a default that has nowhere to report to
 * (lobehub/lobehub#24256); this build restores the OSS implementation.
 */
export {
  createOwnerChannelReportHook,
  OWNER_CHANNEL_INSTRUCTION,
  reportRunToOwnerChannel,
} from '@/server/services/agentIdentity/ownerChannel';
export type { OwnerChannelReportResult } from '@/server/services/agentIdentity/ownerChannel';

export type { AgentHook };
