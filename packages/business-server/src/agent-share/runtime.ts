import type { AgentShareVisitorContext } from '@lobechat/types';

import { AgentShareModel } from '@/database/models/agentShare';
import { resolveShareAutoAgentGrants } from '@/server/services/aiAgent/shareGate/autoGrants';
import { resolveShareVisitorDeviceAccess } from '@/server/services/aiAgent/shareGate/deviceAccess';
import type { AgentShareGate } from '@/server/services/aiAgent/shareGate/types';

export { resolveShareAutoAgentGrants };
export {
  reserveShareVisitorTopic,
  reserveShareVisitorTurn,
} from '@/server/services/aiAgent/shareVisitorAbuseGuards';

export const isShareRunStillAuthorized = AgentShareModel.isRunStillAuthorized;

/** Re-check a deferred Channel run against the live share, including changes to device access. */
export const restoreShareGate = async (
  visitor: AgentShareVisitorContext,
  scope: Parameters<typeof resolveShareAutoAgentGrants>[1],
): Promise<AgentShareGate> => {
  const share = await AgentShareModel.findByShareId(scope.db, visitor.shareId);
  if (
    !share ||
    share.agentId !== visitor.agentId ||
    share.ownerId !== scope.userId ||
    (share.workspaceId ?? null) !== (scope.workspaceId ?? null) ||
    !(await AgentShareModel.admitsVisitor(scope.db, share, visitor.visitorUserId))
  ) {
    throw new Error(`Share ${visitor.shareId} no longer authorizes this run`);
  }

  return resolveShareAutoAgentGrants(
    {
      agentId: share.agentId,
      canUseDevice: await resolveShareVisitorDeviceAccess(scope.db, share, visitor.visitorUserId),
      shareConfig: share.shareConfig,
      shareId: share.shareId,
      visitorScope: visitor.visitorScope,
      visitorUserId: visitor.visitorUserId,
    },
    scope,
  );
};
