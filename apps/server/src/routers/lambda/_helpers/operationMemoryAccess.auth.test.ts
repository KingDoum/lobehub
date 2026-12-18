import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { trpc } from '@/libs/trpc/lambda/init';
import { apiKeyScopeGuard } from '@/libs/trpc/lambda/middleware/apiKeyScope';
import { oidcAuth } from '@/libs/trpc/lambda/middleware/oidcAuth';
import type * as CallerTokenModule from '@/server/services/heterogeneousAgent/callerToken';

import {
  assertOperationMemoryAccess,
  memoryAccessRequirementForProcedure,
} from './operationMemoryAccess';

const mocks = vi.hoisted(() => ({
  authorizeCaller: vi.fn(),
  dispatchFilter: vi.fn(),
  getAgentToolPolicy: vi.fn(),
  resolveRunSettings: vi.fn(),
  writeHandler: vi.fn(),
}));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(async () => ({})) }));
vi.mock('@/server/services/heterogeneousAgent/callerToken', async (importOriginal) => ({
  ...(await importOriginal<typeof CallerTokenModule>()),
  authorizeHeteroCallerToken: mocks.authorizeCaller,
}));
vi.mock('@/database/models/agent', () => ({
  AgentModel: class {
    getAgentToolPolicy = mocks.getAgentToolPolicy;
  },
}));
vi.mock('@/server/services/contextReplay/toolDispatch', () => ({
  createToolDispatchFilter: async () => mocks.dispatchFilter(),
}));
vi.mock('@/server/services/aiAgent/pipeline/runSettings', () => ({
  resolveRunSettings: mocks.resolveRunSettings,
}));
vi.mock('@/server/services/aiAgent/runFacts', () => ({ createRunFacts: () => ({}) }));

const callerToken = {
  aud: 'urn:lobehub:hetero-operation',
  capabilities: ['caller:act', 'hetero:ingest', 'hetero:finish'],
  exp: 2,
  iat: 1,
  iss: 'urn:lobehub:internal',
  jti: 'jti-1',
  operation_id: 'op-1',
  purpose: 'hetero-operation',
  sub: 'user-initiator',
  workspace_id: 'ws-team',
};

const operation = (overrides: Record<string, unknown> = {}) => ({
  agentId: 'agt_1',
  groupId: null,
  metadata: {
    personalMemoryReadApis: ['searchUserMemory'],
    personalMemoryToolsExposed: true,
  },
  topicId: 'tpc_1',
  trigger: 'chat',
  userId: 'user-initiator',
  workspaceId: 'ws-team',
  ...overrides,
});

const privateTopic = (operationRow: ReturnType<typeof operation>) => ({
  agentId: operationRow.agentId,
  deletedAt: null,
  groupId: operationRow.groupId,
  senderId: null,
  trigger: operationRow.trigger,
  userId: operationRow.userId,
  workspaceId: operationRow.workspaceId,
});

const dbFor = (operationRow: ReturnType<typeof operation>) => {
  let query = 0;
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            const rows = [[operationRow], [privateTopic(operationRow)], []][query++ % 3];
            return rows;
          },
        }),
      }),
    }),
  } as never;
};

const createCaller = (db: ReturnType<typeof dbFor>) => {
  const scopedMemoryProcedure = trpc.procedure
    .use(oidcAuth)
    .use(apiKeyScopeGuard)
    .use(async (opts) => {
      await assertOperationMemoryAccess(
        {
          heteroCallerCapabilities: opts.ctx.heteroCallerCapabilities,
          heteroCallerOperationScope: opts.ctx.heteroCallerOperationScope,
          serverDB: db,
          userId: opts.ctx.userId ?? '',
          workspaceId: opts.ctx.workspaceId,
        },
        memoryAccessRequirementForProcedure(opts.type, opts.path),
      );
      return opts.next();
    });

  const router = trpc.router({
    userMemory: trpc.router({
      createIdentity: scopedMemoryProcedure
        .input(
          z.object({
            description: z.string().optional(),
            relationship: z.string().optional(),
            role: z.string().optional(),
          }),
        )
        .mutation(() => mocks.writeHandler('createIdentity')),
      deleteAll: scopedMemoryProcedure.mutation(() => mocks.writeHandler('deleteAll')),
      deletePreference: scopedMemoryProcedure
        .input(z.object({ id: z.string() }))
        .mutation(() => mocks.writeHandler('deletePreference')),
      getPersona: scopedMemoryProcedure.query(() => 'persona'),
      updatePreference: scopedMemoryProcedure
        .input(
          z.object({
            data: z.object({
              conclusionDirectives: z.string().optional(),
              suggestions: z.string().optional(),
            }),
            id: z.string(),
          }),
        )
        .mutation(() => mocks.writeHandler('updatePreference')),
    }),
    userMemories: trpc.router({
      searchMemory: scopedMemoryProcedure.query(() => 'search-result'),
      toolAddPreferenceMemory: scopedMemoryProcedure
        .input(
          z.object({
            withPreference: z.object({
              conclusionDirectives: z.string(),
            }),
          }),
        )
        .mutation(() => mocks.writeHandler('toolAddPreferenceMemory')),
      toolRemoveIdentityMemory: scopedMemoryProcedure
        .input(z.object({ id: z.string() }))
        .mutation(() => mocks.writeHandler('toolRemoveIdentityMemory')),
    }),
  });

  return trpc.createCallerFactory(router)({
    oidcAuth: callerToken,
    workspaceId: 'ws-team',
  } as never);
};

describe('read-only personal memory for real caller middleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.writeHandler.mockImplementation((action: string) => action);
    mocks.authorizeCaller.mockResolvedValue({
      operationId: 'op-1',
      userId: 'user-initiator',
    });
    mocks.dispatchFilter.mockReturnValue(
      ({ apiName }: { apiName: string }) => apiName === 'searchUserMemory',
    );
    mocks.getAgentToolPolicy.mockResolvedValue({
      chatConfig: { memory: { enabled: true, toolPermission: 'read-write' } },
      plugins: [],
    });
    mocks.resolveRunSettings.mockResolvedValue({
      globalMemoryEnabled: true,
      uninstalledBuiltinIds: [],
    });
  });

  it('allows only an explicitly granted read API in the owner private conversation', async () => {
    const caller = createCaller(dbFor(operation()));

    await expect(caller.userMemory.getPersona()).resolves.toBe('persona');
    await expect(caller.userMemories.searchMemory()).resolves.toBe('search-result');
    expect(mocks.writeHandler).not.toHaveBeenCalled();
  });

  it.each([
    [
      'createIdentity',
      (caller: ReturnType<typeof createCaller>) => caller.userMemory.createIdentity({}),
    ],
    [
      'deletePreference',
      (caller: ReturnType<typeof createCaller>) =>
        caller.userMemory.deletePreference({ id: 'mem_1' }),
    ],
    [
      'updatePreference',
      (caller: ReturnType<typeof createCaller>) =>
        caller.userMemory.updatePreference({
          data: { conclusionDirectives: 'please overwrite this value' },
          id: 'mem_1',
        }),
    ],
    [
      'toolAddPreferenceMemory',
      (caller: ReturnType<typeof createCaller>) =>
        caller.userMemories.toolAddPreferenceMemory({
          withPreference: { conclusionDirectives: 'please add this value' },
        }),
    ],
    [
      'toolRemoveIdentityMemory',
      (caller: ReturnType<typeof createCaller>) =>
        caller.userMemories.toolRemoveIdentityMemory({ id: 'mem_1' }),
    ],
    ['deleteAll', (caller: ReturnType<typeof createCaller>) => caller.userMemory.deleteAll()],
  ])('rejects %s before its handler even when the agent policy allows writes', async (_, call) => {
    await expect(call(createCaller(dbFor(operation())))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(mocks.writeHandler).not.toHaveBeenCalled();
  });

  it.each([
    ['shared channel', { trigger: 'channel' }],
    ['group chat', { groupId: 'grp_1' }],
    [
      'shared-agent visitor',
      {
        metadata: {
          agentShareVisitor: { shareId: 'shr_1', visitorUserId: 'visitor_1' },
        },
      },
    ],
  ])('rejects reads in a %s', async (_, overrides) => {
    const caller = createCaller(dbFor(operation(overrides)));

    await expect(caller.userMemory.getPersona()).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('denies reads when the global switch overrides a writable agent setting', async () => {
    mocks.resolveRunSettings.mockResolvedValue({
      globalMemoryEnabled: false,
      uninstalledBuiltinIds: [],
    });

    await expect(createCaller(dbFor(operation())).userMemory.getPersona()).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('denies a read API that the agent policy did not grant', async () => {
    mocks.dispatchFilter.mockReturnValue(() => false);

    await expect(
      createCaller(dbFor(operation())).userMemories.searchMemory(),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('fails closed when caller authorization returns no operation scope', async () => {
    mocks.authorizeCaller.mockResolvedValueOnce({ operationId: '', userId: 'user-initiator' });

    await expect(createCaller(dbFor(operation())).userMemory.getPersona()).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});
