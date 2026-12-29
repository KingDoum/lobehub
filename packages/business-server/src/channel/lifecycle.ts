/**
 * Opening and cleaning up the conversations that belong to a workspace, a project or an Agent.
 *
 * Fork note: upstream replaced these with defaults that do nothing (lobehub/lobehub#24256 /
 * #24320); this build restores the OSS implementations.
 */
export {
  createAgentDirectChannel,
  createDefaultChannel,
} from '@/server/services/channel/defaultChannel';
export type {
  AgentDirectChannelParams,
  DefaultChannelParams,
} from '@/server/services/channel/defaultChannel';
export {
  deleteProjectKeepingChannels,
  leaveProjectChannels,
} from '@/server/services/channel/projectMembership';
