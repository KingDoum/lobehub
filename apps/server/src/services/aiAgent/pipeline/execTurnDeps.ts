import type { SandboxStorageClaim } from '@lobechat/builtin-tool-cloud-sandbox';
import type { LobeChatDatabase } from '@lobechat/database';
import type { AgentSenderMetadata } from '@lobechat/types';

import type { AgentModel } from '@/database/models/agent';
import type { AgentOperationModel } from '@/database/models/agentOperation';
import type { ConnectorModel } from '@/database/models/connector';
import type { ConnectorToolModel } from '@/database/models/connectorTool';
import type { MessageModel } from '@/database/models/message';
import type { PluginModel } from '@/database/models/plugin';
import type { TopicModel } from '@/database/models/topic';
import type { AgentConfigWithId } from '@/server/services/agent';
import type { AgentDocumentsService } from '@/server/services/agentDocuments';
import type { AgentRuntimeService } from '@/server/services/agentRuntime';
import type { ComposioService } from '@/server/services/composio';
import type { MarketService } from '@/server/services/market';

import type { RunFacts } from '../runFacts';

/**
 * Everything one {@link execAgentTurn} reads from its owning `AiAgentService`:
 * the user/workspace-scoped models and services, plus the service methods the
 * turn calls back into.
 */
export interface ExecAgentTurnDeps {
  agentDocumentsService: AgentDocumentsService;
  agentModel: AgentModel;
  agentOperationModel: AgentOperationModel;
  agentRuntimeService: AgentRuntimeService;
  composioService: ComposioService;
  connectorModel: ConnectorModel;
  connectorToolModel: ConnectorToolModel;
  db: LobeChatDatabase;
  getMarketService: (
    runFacts?: RunFacts,
    options?: { sandboxStorage: SandboxStorageClaim },
  ) => Promise<MarketService>;
  messageModel: MessageModel;
  pluginModel: PluginModel;
  resolveAgentConfigOrThrow: (
    identifier: string,
    runFacts?: Pick<RunFacts, 'userSettings'>,
  ) => Promise<AgentConfigWithId>;
  resolveDeviceWorkspaceId: (deviceId: string | undefined) => Promise<string | undefined>;
  resolveOperationTaskId: (idOrIdentifier?: string | null) => Promise<string | undefined>;
  resolveSourceAgentSnapshot: (
    destinationAgentId: string,
    sourceOperationId?: string,
  ) => Promise<AgentSenderMetadata | undefined>;
  retirePendingApprovalOperation: (operationId: string) => Promise<void>;
  topicModel: TopicModel;
  userId: string;
  withholdGatewayToken: boolean;
  workspaceId?: string;
}
