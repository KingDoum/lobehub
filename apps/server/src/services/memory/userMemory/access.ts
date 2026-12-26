import {
  MEMORY_READ_API_NAMES,
  MemoryIdentifier,
  MemoryManifest,
} from '@lobechat/builtin-tool-memory';
import { RequestTrigger } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';

import { AgentModel } from '@/database/models/agent';
import { agentOperations, topics, topicShares } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { resolveRunSettings } from '@/server/services/aiAgent/pipeline/runSettings';
import { createRunFacts } from '@/server/services/aiAgent/runFacts';
import { createToolDispatchFilter } from '@/server/services/contextReplay/toolDispatch';

export type HeteroMemoryAccessDenyReason =
  'agent-policy' | 'memory-disabled' | 'private-chat-only' | 'unavailable';

export interface HeteroMemoryAccess {
  allowedApis: ReadonlySet<string>;
  read: boolean;
  reason?: HeteroMemoryAccessDenyReason;
}

export interface HeteroMemoryConversation {
  groupId?: null;
  shareVisitor?: boolean;
  trigger: string;
  /** Set only after the server has checked the topic row and its ownership. */
  verified: true;
}

const deny = (reason: HeteroMemoryAccessDenyReason): HeteroMemoryAccess => ({
  allowedApis: new Set(),
  read: false,
  reason,
});
const MEMORY_READ_API_SET = new Set<string>(MEMORY_READ_API_NAMES);

/**
 * Personal memory is only available in a member's own private conversation. Shared channels,
 * group chats, visitors and externally-triggered runs do not inherit access merely because the
 * operation was created under the member's account.
 */
export const isPrivateHeteroMemoryConversation = (input: {
  channel?: boolean;
  groupId?: string | null;
  shareVisitor?: boolean;
  trigger?: string;
  verified?: boolean;
}) => {
  if (input.shareVisitor || input.groupId || input.channel) return false;
  if (!input.trigger || input.verified !== true) return false;
  return input.trigger === RequestTrigger.Chat || input.trigger === RequestTrigger.Cli;
};

/**
 * Establish the conversation from server-owned rows before any caller can use the pure policy.
 * Topic ownership, agent binding, deletion, group membership, creation trigger and sharing are
 * checked here, so missing or client-supplied conversation hints can never default to private.
 */
export const resolveHeteroMemoryConversation = async (input: {
  agentId: string;
  db: LobeChatDatabase;
  operationGroupId?: string | null;
  operationTrigger?: string;
  shareVisitor?: boolean;
  topicId?: string;
  userId: string;
  workspaceId?: string;
}): Promise<
  | { conversation: HeteroMemoryConversation; ok: true }
  | { ok: false; reason: HeteroMemoryAccessDenyReason }
> => {
  if (!input.operationTrigger || input.operationGroupId) {
    return { ok: false, reason: 'private-chat-only' };
  }
  if (!input.topicId) return { ok: false, reason: 'unavailable' };

  try {
    const [topic] = await input.db
      .select({
        agentId: topics.agentId,
        deletedAt: topics.deletedAt,
        groupId: topics.groupId,
        senderId: topics.senderId,
        trigger: topics.trigger,
        userId: topics.userId,
        workspaceId: topics.workspaceId,
      })
      .from(topics)
      .where(and(eq(topics.id, input.topicId), eq(topics.userId, input.userId)))
      .limit(1);

    if (
      !topic ||
      topic.deletedAt ||
      topic.agentId !== input.agentId ||
      topic.userId !== input.userId ||
      (input.workspaceId ?? null) !== (topic.workspaceId ?? null) ||
      topic.groupId ||
      !isPrivateHeteroMemoryConversation({
        trigger: topic.trigger ?? '',
        verified: true,
      }) ||
      (topic.senderId && topic.senderId !== input.userId)
    ) {
      return { ok: false, reason: 'private-chat-only' };
    }

    const [shared] = await input.db
      .select({ id: topicShares.id })
      .from(topicShares)
      .where(eq(topicShares.topicId, input.topicId))
      .limit(1);
    if (shared) return { ok: false, reason: 'private-chat-only' };

    const conversation: HeteroMemoryConversation = {
      groupId: null,
      shareVisitor: input.shareVisitor,
      trigger: input.operationTrigger,
      verified: true,
    };
    if (!isPrivateHeteroMemoryConversation(conversation)) {
      return { ok: false, reason: 'private-chat-only' };
    }

    return { conversation, ok: true };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
};

/**
 * Shared policy for the MCP bridge and server-side auto injection. `dispatchAllows` comes from
 * the same per-agent tool filter native runs use, while `enabled` combines the user's memory
 * switch, agent setting, feature gate and tool installation.
 */
export const resolveHeteroMemoryAccessFromPolicy = (input: {
  conversation: HeteroMemoryConversation;
  dispatchAllows: (apiName: string) => boolean;
  enabled: boolean;
}): HeteroMemoryAccess => {
  if (!isPrivateHeteroMemoryConversation(input.conversation)) return deny('private-chat-only');
  if (!input.enabled) return deny('memory-disabled');

  const allowedApis = new Set<string>();
  for (const apiName of MEMORY_READ_API_NAMES) {
    if (input.dispatchAllows(apiName)) allowedApis.add(apiName);
  }

  const read = allowedApis.size > 0;

  return {
    allowedApis,
    read,
    ...(!read && { reason: 'agent-policy' as const }),
  };
};

/**
 * Resolve from server-owned operation, agent, topic and settings rows. This is used before a
 * run is dispatched and by operation-token routes that access memory without the MCP bridge.
 */
export const resolveHeteroMemoryAccess = async (input: {
  agentId: string;
  db: LobeChatDatabase;
  operationGroupId?: string | null;
  operationTrigger: string;
  shareVisitor?: boolean;
  topicId?: string;
  userId: string;
  workspaceId?: string;
}): Promise<HeteroMemoryAccess> => {
  const resolved = await resolveHeteroMemoryConversation(input);
  if (!resolved.ok) return deny(resolved.reason);

  try {
    const [dispatchAllows, policy] = await Promise.all([
      createToolDispatchFilter({
        agentId: input.agentId,
        db: input.db,
        topicId: input.topicId,
        userId: input.userId,
        workspaceId: input.workspaceId,
      }),
      new AgentModel(input.db, input.userId, input.workspaceId).getAgentToolPolicy(input.agentId),
    ]);
    if (!policy) return deny('agent-policy');

    const agentConfig = {
      chatConfig: policy.chatConfig,
      id: input.agentId,
    } as unknown as Parameters<typeof resolveRunSettings>[0]['agentConfig'];
    const settings = await resolveRunSettings({
      agentConfig,
      runFacts: createRunFacts({
        db: input.db,
        userId: input.userId,
        workspaceId: input.workspaceId,
      }),
      workspaceId: input.workspaceId,
    });
    const enabled =
      settings.globalMemoryEnabled && !settings.uninstalledBuiltinIds.includes(MemoryIdentifier);

    return resolveHeteroMemoryAccessFromPolicy({
      conversation: resolved.conversation,
      dispatchAllows: (apiName) =>
        dispatchAllows({
          apiName,
          identifier: MemoryIdentifier,
          manifest: MemoryManifest,
        }),
      enabled,
    });
  } catch {
    return deny('unavailable');
  }
};

/** Resolve a `caller:act` operation token without trusting client-supplied agent or topic ids. */
export const resolveOperationMemoryAccess = async (input: {
  db: LobeChatDatabase;
  operationId: string;
  userId: string;
  workspaceId?: string;
}): Promise<HeteroMemoryAccess> => {
  const [operation] = await input.db
    .select({
      agentId: agentOperations.agentId,
      chatGroupId: agentOperations.chatGroupId,
      metadata: agentOperations.metadata,
      topicId: agentOperations.topicId,
      trigger: agentOperations.trigger,
      userId: agentOperations.userId,
      workspaceId: agentOperations.workspaceId,
    })
    .from(agentOperations)
    .where(and(eq(agentOperations.id, input.operationId), eq(agentOperations.userId, input.userId)))
    .limit(1);

  if (!operation?.agentId) return deny('unavailable');
  if (operation.metadata?.agentShareVisitor) return deny('private-chat-only');
  const initialApis = operation.metadata?.personalMemoryReadApis;
  if (!Array.isArray(initialApis) || initialApis.length === 0) return deny('memory-disabled');

  const current = await resolveHeteroMemoryAccess({
    agentId: operation.agentId,
    db: input.db,
    operationGroupId: operation.chatGroupId,
    operationTrigger: operation.trigger ?? '',
    shareVisitor: false,
    topicId: operation.topicId ?? undefined,
    userId: input.userId,
    workspaceId: operation.workspaceId ?? input.workspaceId,
  });
  const initiallyAllowed = new Set(
    initialApis.filter(
      (apiName): apiName is string =>
        typeof apiName === 'string' && MEMORY_READ_API_SET.has(apiName),
    ),
  );
  const allowedApis = new Set(
    [...current.allowedApis].filter((apiName) => initiallyAllowed.has(apiName)),
  );

  return {
    allowedApis,
    read: current.read && allowedApis.size > 0,
    ...(!allowedApis.size && {
      reason: current.reason ?? ('memory-disabled' as const),
    }),
  };
};
