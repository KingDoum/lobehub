import { TRPCError } from '@trpc/server';

import type { LobeChatDatabase } from '@/database/type';
import { resolveOperationMemoryAccess } from '@/server/services/memory/userMemory/access';

export type MemoryAccessRequirement = 'queryTaxonomyOptions' | 'restricted' | 'searchUserMemory';

/**
 * Exact read-only procedures Codex may call through a `caller:act` operation token.
 * Every mutation, maintenance route and unknown procedure is denied by default.
 */
const SEARCH_READ_PROCEDURES = new Set([
  'userMemory.getActivities',
  'userMemory.getContexts',
  'userMemory.getContextStories',
  'userMemory.getContextStory',
  'userMemory.getExperiences',
  'userMemory.getIdentities',
  'userMemory.getPersona',
  'userMemory.getPreferences',
  'userMemory.listPersonaVersions',
  'userMemories.getMemoryDetail',
  'userMemories.queryActivities',
  'userMemories.queryExperiences',
  'userMemories.queryIdentities',
  'userMemories.queryIdentitiesForInjection',
  'userMemories.queryIdentityRoles',
  'userMemories.queryMemories',
  'userMemories.queryTags',
  'userMemories.retrieveMemoryForTopic',
  'userMemories.searchMemory',
  'userMemories.toolSearchMemory',
]);

const TAXONOMY_READ_PROCEDURES = new Set(['userMemories.queryTaxonomyOptions']);

export const memoryAccessRequirementForProcedure = (
  type: 'mutation' | 'query' | 'subscription',
  path: string,
): MemoryAccessRequirement => {
  if (type !== 'query') return 'restricted';
  if (TAXONOMY_READ_PROCEDURES.has(path)) return 'queryTaxonomyOptions';
  if (SEARCH_READ_PROCEDURES.has(path)) return 'searchUserMemory';
  return 'restricted';
};

/**
 * A Codex `caller:act` token may read personal memory only in the owner's private conversation,
 * with memory enabled and the specific read API allowed by the operation's agent policy.
 */
export const assertOperationMemoryAccess = async (
  auth: {
    heteroCallerCapabilities?: string[];
    heteroCallerOperationScope?: string;
    serverDB: LobeChatDatabase;
    userId: string;
    workspaceId?: string | null;
  },
  requirement: MemoryAccessRequirement,
) => {
  if (!auth.heteroCallerOperationScope) {
    if (auth.heteroCallerCapabilities?.includes('caller:act')) {
      throw new TRPCError({
        code: 'FORBIDDEN',
        message: 'Personal memory is not available to this operation',
      });
    }
    return;
  }
  if (!auth.heteroCallerCapabilities?.includes('caller:act')) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Personal memory is not available to this operation',
    });
  }

  const access = await resolveOperationMemoryAccess({
    db: auth.serverDB,
    operationId: auth.heteroCallerOperationScope,
    userId: auth.userId,
    workspaceId: auth.workspaceId ?? undefined,
  });
  const allowed =
    requirement !== 'restricted' && access.read && access.allowedApis.has(requirement);

  if (!allowed) {
    throw new TRPCError({
      code: 'FORBIDDEN',
      message: 'Personal memory is not available to this operation',
    });
  }
};
