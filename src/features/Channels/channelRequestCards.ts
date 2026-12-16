import type {
  ChannelAgentGrantStatus,
  ChannelConnectorRequest,
  ChannelMemberGrantStatus,
} from '@lobechat/types';

export type AgentAccessCardAction = 'approve' | 'deny';
export type DeviceGrantCardAction = 'approve' | 'reject' | 'revoke';

/** Only a pending request can be answered. Decided and expired cards stay as status records. */
export const agentAccessCardActions = (
  status: ChannelAgentGrantStatus | 'expired',
): AgentAccessCardAction[] => (status === 'pending' ? ['deny', 'approve'] : []);

/** An approved device grant can be revoked; rejected, revoked and expired grants are terminal. */
export const deviceGrantCardActions = (
  status: ChannelMemberGrantStatus | 'expired',
): DeviceGrantCardAction[] =>
  status === 'pending' ? ['reject', 'approve'] : status === 'approved' ? ['revoke'] : [];

export const connectorRequestConnected = (
  request: Pick<ChannelConnectorRequest, 'identifier'>,
  connectors: Array<{ identifier: string; status?: string }>,
) =>
  connectors.some(
    (connector) => connector.identifier === request.identifier && connector.status === 'connected',
  );
