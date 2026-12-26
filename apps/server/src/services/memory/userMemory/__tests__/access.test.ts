import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  dispatchFilter: vi.fn(),
  getAgentToolPolicy: vi.fn(),
  resolveRunSettings: vi.fn(),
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

const {
  isPrivateHeteroMemoryConversation,
  resolveHeteroMemoryAccess,
  resolveHeteroMemoryAccessFromPolicy,
  resolveHeteroMemoryConversation,
  resolveOperationMemoryAccess,
} = await import('../access');

const allowAll = () => true;

const privateTopic = {
  agentId: 'agt_1',
  deletedAt: null,
  groupId: null,
  senderId: null,
  trigger: 'chat',
  userId: 'u_1',
  workspaceId: null,
};

const dbWithRows = (...rows: unknown[][]) => {
  let index = 0;
  return {
    select: () => {
      const result = rows[index++] ?? [];
      return {
        from: () => ({
          where: () => ({
            limit: async () => result,
          }),
        }),
      };
    },
  };
};

const privateDb = (shareRows: unknown[] = []) => dbWithRows([privateTopic], shareRows);

const expectReadOnlyApis = (allowedApis: ReadonlySet<string>) => {
  expect(allowedApis.has('searchUserMemory')).toBe(true);
  expect(allowedApis.has('queryTaxonomyOptions')).toBe(true);
  for (const writeApi of [
    'addActivityMemory',
    'addContextMemory',
    'addExperienceMemory',
    'addIdentityMemory',
    'addPreferenceMemory',
    'updateIdentityMemory',
    'removeIdentityMemory',
  ]) {
    expect(allowedApis.has(writeApi)).toBe(false);
  }
};

describe('heterogeneous personal-memory access', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dispatchFilter.mockReturnValue(allowAll);
    mocks.getAgentToolPolicy.mockResolvedValue({
      chatConfig: { memory: { enabled: true, toolPermission: 'read-write' } },
      plugins: [],
    });
    mocks.resolveRunSettings.mockResolvedValue({
      globalMemoryEnabled: true,
      uninstalledBuiltinIds: [],
    });
  });

  it('allows only explicit read APIs in a server-verified private conversation', () => {
    const access = resolveHeteroMemoryAccessFromPolicy({
      conversation: { trigger: 'chat', verified: true },
      dispatchAllows: allowAll,
      enabled: true,
    });

    expect(access.read).toBe(true);
    expectReadOnlyApis(access.allowedApis);
  });

  it('checks each memory read API independently', () => {
    const access = resolveHeteroMemoryAccessFromPolicy({
      conversation: { trigger: 'chat', verified: true },
      dispatchAllows: (apiName) => apiName === 'queryTaxonomyOptions',
      enabled: true,
    });

    expect(access.read).toBe(true);
    expect(access.allowedApis).toEqual(new Set(['queryTaxonomyOptions']));
  });

  it('denies memory reads when the agent allows neither read API', () => {
    const access = resolveHeteroMemoryAccessFromPolicy({
      conversation: { trigger: 'chat', verified: true },
      dispatchAllows: () => false,
      enabled: true,
    });

    expect(access).toMatchObject({ read: false, reason: 'agent-policy' });
    expect(access.allowedApis.size).toBe(0);
  });

  it.each([
    ['missing verification', { trigger: 'chat' }],
    ['missing source', { verified: true }],
    ['unknown source', { trigger: 'unknown', verified: true }],
    ['shared channel', { trigger: 'channel', verified: true }],
    ['group chat', { groupId: 'group_1', trigger: 'chat', verified: true }],
    ['shared agent', { shareVisitor: true, trigger: 'chat', verified: true }],
    ['bot', { trigger: 'bot', verified: true }],
    ['scheduled background', { trigger: 'scheduled', verified: true }],
  ])('denies %s without consulting memory settings', (_, conversation) => {
    const access = resolveHeteroMemoryAccessFromPolicy({
      conversation: conversation as never,
      dispatchAllows: allowAll,
      enabled: true,
    });

    expect(isPrivateHeteroMemoryConversation(conversation)).toBe(false);
    expect(access).toMatchObject({ read: false, reason: 'private-chat-only' });
  });

  it.each([
    ['another member owns the topic', { ...privateTopic, userId: 'u_2' }],
    ['the agent binding differs', { ...privateTopic, agentId: 'agt_2' }],
    ['the topic is deleted', { ...privateTopic, deletedAt: new Date() }],
    ['the topic belongs to a group', { ...privateTopic, groupId: 'group_1' }],
    ['a visitor owns the source', { ...privateTopic, senderId: 'visitor_1' }],
    ['the trigger is unknown', { ...privateTopic, trigger: null }],
  ])('denies a topic when %s', async (_, topic) => {
    await expect(
      resolveHeteroMemoryConversation({
        agentId: 'agt_1',
        db: dbWithRows([topic], []) as never,
        operationTrigger: 'chat',
        topicId: 'tpc_1',
        userId: 'u_1',
      }),
    ).resolves.toEqual({ ok: false, reason: 'private-chat-only' });
  });

  it('denies a topic that has a public share record', async () => {
    await expect(
      resolveHeteroMemoryConversation({
        agentId: 'agt_1',
        db: privateDb([{ id: 'share_1' }]) as never,
        operationTrigger: 'chat',
        topicId: 'tpc_1',
        userId: 'u_1',
      }),
    ).resolves.toEqual({ ok: false, reason: 'private-chat-only' });
  });

  it('denies missing topics and workspace mismatches', async () => {
    await expect(
      resolveHeteroMemoryAccess({
        agentId: 'agt_1',
        db: dbWithRows([]) as never,
        operationTrigger: 'chat',
        userId: 'u_1',
      }),
    ).resolves.toMatchObject({ read: false, reason: 'unavailable' });

    await expect(
      resolveHeteroMemoryConversation({
        agentId: 'agt_1',
        db: privateDb() as never,
        operationTrigger: 'chat',
        topicId: 'tpc_1',
        userId: 'u_1',
        workspaceId: 'ws_1',
      }),
    ).resolves.toEqual({ ok: false, reason: 'private-chat-only' });
  });

  it('binds memory to the current operation source instead of the topic creation source', async () => {
    await expect(
      resolveHeteroMemoryConversation({
        agentId: 'agt_1',
        db: privateDb() as never,
        operationTrigger: 'scheduled',
        topicId: 'tpc_1',
        userId: 'u_1',
      }),
    ).resolves.toEqual({ ok: false, reason: 'private-chat-only' });
  });

  it('refuses an operation whose current source was not recorded', async () => {
    await expect(
      resolveHeteroMemoryConversation({
        agentId: 'agt_1',
        db: privateDb() as never,
        topicId: 'tpc_1',
        userId: 'u_1',
      }),
    ).resolves.toEqual({ ok: false, reason: 'private-chat-only' });
  });

  it('refuses a private topic when the current operation belongs to a group', async () => {
    await expect(
      resolveHeteroMemoryConversation({
        agentId: 'agt_1',
        db: privateDb() as never,
        operationGroupId: 'group-current',
        operationTrigger: 'chat',
        topicId: 'tpc_1',
        userId: 'u_1',
      }),
    ).resolves.toEqual({ ok: false, reason: 'private-chat-only' });
  });

  it('combines memory switches, installation state and the agent dispatch filter', async () => {
    mocks.dispatchFilter.mockReturnValue(
      (tool: { apiName: string }) => tool.apiName === 'searchUserMemory',
    );

    const access = await resolveHeteroMemoryAccess({
      agentId: 'agt_1',
      db: privateDb() as never,
      operationTrigger: 'chat',
      topicId: 'tpc_1',
      userId: 'u_1',
    });

    expect(access.read).toBe(true);
    expect(access.allowedApis).toEqual(new Set(['searchUserMemory']));
  });

  it.each([
    { globalMemoryEnabled: false, uninstalledBuiltinIds: [] },
    { globalMemoryEnabled: true, uninstalledBuiltinIds: ['lobe-user-memory'] },
  ])('denies memory when the switch or installation check fails', async (settings) => {
    mocks.resolveRunSettings.mockResolvedValue(settings);

    await expect(
      resolveHeteroMemoryAccess({
        agentId: 'agt_1',
        db: privateDb() as never,
        operationTrigger: 'chat',
        topicId: 'tpc_1',
        userId: 'u_1',
      }),
    ).resolves.toMatchObject({ read: false, reason: 'memory-disabled' });
  });

  it('re-checks the global switch so a resumed turn cannot regain revoked access', async () => {
    await expect(
      resolveHeteroMemoryAccess({
        agentId: 'agt_1',
        db: privateDb() as never,
        operationTrigger: 'chat',
        topicId: 'tpc_1',
        userId: 'u_1',
      }),
    ).resolves.toMatchObject({ read: true });

    mocks.resolveRunSettings.mockResolvedValueOnce({
      globalMemoryEnabled: false,
      uninstalledBuiltinIds: [],
    });

    await expect(
      resolveHeteroMemoryAccess({
        agentId: 'agt_1',
        db: privateDb() as never,
        operationTrigger: 'chat',
        topicId: 'tpc_1',
        userId: 'u_1',
      }),
    ).resolves.toMatchObject({ read: false, reason: 'memory-disabled' });
  });

  it('binds an operation lookup to both the operation id and the authenticated member', async () => {
    let where: SQL | undefined;
    const db = {
      select: () => ({
        from: () => ({
          where: (condition: SQL) => {
            where = condition;
            return { limit: async () => [] };
          },
        }),
      }),
    };

    await expect(
      resolveOperationMemoryAccess({
        db: db as never,
        operationId: 'op_1',
        userId: 'u_1',
      }),
    ).resolves.toMatchObject({ read: false, reason: 'unavailable' });

    const query = new PgDialect().sqlToQuery(where!);
    expect(query.sql).toContain('"agent_operations"."id" =');
    expect(query.sql).toContain('"agent_operations"."user_id" =');
    expect(query.params).toEqual(expect.arrayContaining(['op_1', 'u_1']));
  });

  it('keeps shared-agent visitor operations out of personal memory on caller routes', async () => {
    const db = dbWithRows(
      [
        {
          agentId: 'agt_1',
          metadata: {
            agentShareVisitor: { shareId: 'shr_1', visitorUserId: 'visitor_1' },
          },
          topicId: 'tpc_1',
          userId: 'u_1',
          workspaceId: null,
        },
      ],
      [privateTopic],
      [],
    );

    await expect(
      resolveOperationMemoryAccess({
        db: db as never,
        operationId: 'op_visitor',
        userId: 'u_1',
      }),
    ).resolves.toMatchObject({ read: false, reason: 'private-chat-only' });
    expect(mocks.getAgentToolPolicy).not.toHaveBeenCalled();
  });

  it('does not let an operation gain memory access when the setting is enabled mid-run', async () => {
    const db = dbWithRows(
      [
        {
          agentId: 'agt_1',
          chatGroupId: null,
          metadata: { personalMemoryToolsExposed: false, personalMemoryReadApis: [] },
          topicId: 'tpc_1',
          trigger: 'chat',
          userId: 'u_1',
          workspaceId: null,
        },
      ],
      [privateTopic],
      [],
    );

    await expect(
      resolveOperationMemoryAccess({
        db: db as never,
        operationId: 'op_initially_denied',
        userId: 'u_1',
      }),
    ).resolves.toMatchObject({ read: false });
    expect(mocks.getAgentToolPolicy).not.toHaveBeenCalled();
  });

  it('requires an initial durable grant even when current memory policy would allow the read', async () => {
    const db = dbWithRows(
      [
        {
          agentId: 'agt_1',
          chatGroupId: null,
          metadata: {},
          topicId: 'tpc_1',
          trigger: 'chat',
          userId: 'u_1',
          workspaceId: null,
        },
      ],
      [privateTopic],
      [],
    );

    await expect(
      resolveOperationMemoryAccess({
        db: db as never,
        operationId: 'op_without_grant',
        userId: 'u_1',
      }),
    ).resolves.toMatchObject({ read: false });
    expect(mocks.getAgentToolPolicy).not.toHaveBeenCalled();
  });
});
