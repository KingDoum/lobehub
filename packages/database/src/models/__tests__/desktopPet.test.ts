// @vitest-environment node
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  agentInterventions,
  agentOperations,
  agents,
  channelJobs,
  channelMembers,
  channelMessages,
  channels,
  chatGroups,
  tasks,
  threads,
  topics,
  users,
  workspaces,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { DesktopPetModel } from '../desktopPet';

const serverDB: LobeChatDatabase = await getTestDB();
const viewer = 'desktop-pet-viewer';
const otherUser = 'desktop-pet-other';
const workspaceId = 'desktop-pet-workspace';
const now = new Date('2026-12-18T12:00:00.000Z');

const insertOperation = (id: string, values: Partial<typeof agentOperations.$inferInsert> = {}) =>
  serverDB.insert(agentOperations).values({
    agentId: 'visual-agent',
    createdAt: now,
    id,
    status: 'running',
    topicId: 'visual-topic',
    updatedAt: now,
    userId: viewer,
    ...values,
  });

const snapshot = async ({
  includeChannels = true,
  includeAgentName = false,
  includeTopicTitle = false,
}: {
  includeChannels?: boolean;
  includeAgentName?: boolean;
  includeTopicTitle?: boolean;
} = {}) =>
  new DesktopPetModel(serverDB, viewer).listPersonalSnapshot({
    generatedAt: now,
    includeChannels,
    includeAgentName,
    includeTopicTitle,
  });

const ids = async () => (await snapshot()).operations.map((row) => row.id).sort();

const intervention = (
  operationId: string,
  values: Partial<typeof agentInterventions.$inferInsert> = {},
) => {
  const identity = `${operationId}-${values.batchId ?? 'default'}-${values.userId ?? viewer}`;
  const reviewTokenHash = Buffer.from(identity).toString('hex').padEnd(64, '0').slice(0, 64);

  return {
    activityKey: `activity-${operationId}-${values.batchId ?? 'default'}`,
    allowedActions: [],
    batchId: `batch-${operationId}`,
    deadline: new Date(now.getTime() + 60_000),
    interactionKind: 'approval' as const,
    itemCount: 1,
    itemIndex: 0,
    operationId,
    requestRevisionHash: 'a'.repeat(64),
    reviewContext: {},
    reviewTokenHash,
    sanitizedRequest: {},
    source: 'server' as const,
    stepIndex: 0,
    surface: 'chat' as const,
    systemActionEligibility: 'none' as const,
    toolCallId: `call-${operationId}-${values.batchId ?? 'default'}`,
    userId: viewer,
    ...values,
  };
};

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: viewer }, { id: otherUser }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Workspace',
    primaryOwnerId: viewer,
    slug: workspaceId,
  });
  await serverDB.insert(agents).values([
    {
      id: 'visual-agent',
      name: 'Private agent name',
      title: 'Private agent title',
      userId: viewer,
      workspaceId: null,
    },
    {
      id: 'other-own-agent',
      name: 'Other own agent',
      userId: viewer,
      workspaceId: null,
    },
    {
      id: 'foreign-agent',
      name: 'Foreign agent',
      userId: otherUser,
      workspaceId: null,
    },
  ]);
  await serverDB.insert(chatGroups).values({
    id: 'personal-group',
    userId: viewer,
  });
  await serverDB.insert(tasks).values([
    {
      createdByUserId: viewer,
      id: 'personal-task',
      identifier: 'PERSONAL-1',
      instruction: 'Keep this task personal',
      seq: 1,
      workspaceId: null,
    },
    {
      createdByUserId: otherUser,
      id: 'foreign-task',
      identifier: 'FOREIGN-1',
      instruction: 'Keep this task private',
      seq: 1,
      workspaceId: null,
    },
  ]);
  await serverDB.insert(topics).values([
    {
      agentId: 'visual-agent',
      id: 'visual-topic',
      title: 'Private topic title',
      trigger: 'chat',
      userId: viewer,
      workspaceId: null,
    },
    {
      agentId: 'other-own-agent',
      id: 'other-own-topic',
      userId: viewer,
      workspaceId: null,
    },
    {
      agentId: 'foreign-agent',
      id: 'foreign-agent-topic',
      userId: viewer,
      workspaceId: null,
    },
    {
      agentId: 'foreign-agent',
      id: 'other-user-topic',
      userId: otherUser,
      workspaceId: null,
    },
    {
      agentId: 'visual-agent',
      id: 'workspace-topic',
      userId: viewer,
      workspaceId,
    },
    {
      agentId: 'visual-agent',
      id: 'visitor-topic',
      senderId: 'share-visitor',
      userId: viewer,
      workspaceId: null,
    },
    {
      agentId: 'visual-agent',
      id: 'trashed-topic',
      isDeleted: true,
      userId: viewer,
      workspaceId: null,
    } as never,
    {
      agentId: 'visual-agent',
      id: 'channel-topic',
      trigger: 'channel',
      userId: viewer,
      workspaceId: null,
    },
    {
      agentId: 'visual-agent',
      groupId: 'personal-group',
      id: 'grouped-topic',
      userId: viewer,
      workspaceId: null,
    },
  ]);
  await serverDB.insert(threads).values({
    id: 'personal-thread',
    topicId: 'visual-topic',
    type: 'continuation',
    userId: viewer,
  });
});

afterEach(async () => {
  await serverDB.update(channelJobs).set({ writerHeld: false });
  await serverDB.delete(channels);
  await serverDB.delete(agentInterventions);
  await serverDB.delete(agentOperations);
  await serverDB.delete(threads);
  await serverDB.delete(workspaces);
  await serverDB.delete(users);
});

describe('DesktopPetModel.listPersonalSnapshot', () => {
  it('counts live personal channel agents once, only for active members', async () => {
    for (const channelId of ['first', 'second']) {
      await serverDB.insert(channels).values({ id: channelId, title: 'Private', userId: viewer });
      const [human, agent] = await serverDB
        .insert(channelMembers)
        .values([
          { channelId, actorType: 'user', userId: viewer, role: 'owner' },
          { channelId, actorType: 'agent', config: {}, name: 'Member', agentId: 'visual-agent' },
        ])
        .returning();
      const [message] = await serverDB
        .insert(channelMessages)
        .values({
          channelId,
          sequence: 1,
          content: 'Private',
          requestKey: channelId,
          routingStatus: 'assigned',
          userId: viewer,
        })
        .returning();
      await serverDB.insert(channelJobs).values({
        channelId,
        memberId: agent.id,
        messageId: message.id,
        requesterMemberId: human.id,
        status: 'running',
        writerHeld: true,
        leaseExpiresAt: new Date(now.getTime() + 10000),
      });
    }
    expect(await snapshot({ includeChannels: false })).toMatchObject({
      channelAgents: [],
      channelJobs: [],
    });
    expect((await snapshot({ includeTopicTitle: true })).channelJobs).toMatchObject([
      { channelId: 'first', title: 'Private' },
      { channelId: 'second', title: 'Private' },
    ]);
    expect(await snapshot()).toMatchObject({ channelAgents: [{ name: null }], operations: [] });
    expect((await snapshot({ includeAgentName: true })).channelAgents).toEqual([
      { name: 'Private agent name' },
    ]);
    await serverDB
      .update(channelMembers)
      .set({ status: 'left' })
      .where(eq(channelMembers.userId, viewer));
    expect((await snapshot()).channelAgents).toEqual([]);
    await serverDB.update(channelMembers).set({ status: 'active' });
    await serverDB.update(channels).set({ workspaceId });
    expect((await snapshot()).channelAgents).toEqual([]);
    await serverDB.update(channels).set({ workspaceId: null });
    await serverDB.update(channelJobs).set({ status: 'queued' });
    expect((await snapshot()).channelAgents).toEqual([]);
    await serverDB.update(channelJobs).set({ status: 'running', leaseExpiresAt: now });
    expect((await snapshot()).channelAgents).toEqual([]);
  });

  it('loads titles for managed work outside the live window with the same personal scope', async () => {
    const old = new Date(now.getTime() - 7200000);
    await insertOperation('managed', { status: 'done', completedAt: old, updatedAt: old });
    await insertOperation('private', {
      status: 'done',
      completedAt: old,
      updatedAt: old,
      topicId: 'channel-topic',
    });
    const read = (includeTopicTitle: boolean) =>
      new DesktopPetModel(serverDB, viewer).listPersonalSnapshot({
        generatedAt: now,
        includeTopicTitle,
        includeAgentName: false,
        managedOperationIds: ['managed', 'private'],
      });
    expect((await read(false)).operations).toEqual([]);
    expect((await read(true)).operations).toMatchObject([
      { id: 'managed', topicTitle: 'Private topic title' },
    ]);
  });

  it('returns only root operations with matching personal agent and topic ownership', async () => {
    await insertOperation('visible');
    await insertOperation('valid-personal-task', { taskId: 'personal-task' });
    await insertOperation('empty-agent', { agentId: null });
    await insertOperation('mismatched-agent', {
      agentId: 'other-own-agent',
      topicId: 'visual-topic',
    });
    await insertOperation('foreign-agent', {
      agentId: 'foreign-agent',
      topicId: 'foreign-agent-topic',
    });
    await insertOperation('other-user', {
      agentId: 'foreign-agent',
      topicId: 'other-user-topic',
      userId: otherUser,
    });
    await insertOperation('workspace', { topicId: 'workspace-topic', workspaceId });
    await insertOperation('child', { parentOperationId: 'visible' });
    await insertOperation('thread', { threadId: 'personal-thread' });
    await insertOperation('group', { chatGroupId: 'personal-group', topicId: 'grouped-topic' });
    await insertOperation('share-visitor', { topicId: 'visitor-topic' });
    await insertOperation('trashed', { topicId: 'trashed-topic' });
    await insertOperation('channel', { topicId: 'channel-topic' });
    await insertOperation('foreign-task', { taskId: 'foreign-task' });

    await insertOperation('grandchild', {
      parentOperationId: 'child',
      threadId: 'personal-thread',
    });
    await insertOperation('wrong-topic', {
      parentOperationId: 'visible',
      topicId: 'channel-topic',
    });
    expect((await snapshot()).children?.map((row) => row.id)).toEqual(['child', 'grandchild']);
    expect(await ids()).toEqual(['valid-personal-task', 'visible']);
  });

  it('excludes the operation when even one intervention has mixed ownership', async () => {
    await insertOperation('valid-wait', { status: 'waiting_for_human' });
    await insertOperation('mixed-wait', { status: 'waiting_for_human' });
    await insertOperation('foreign-wait', { status: 'waiting_for_human' });
    await insertOperation('workspace-wait', { status: 'waiting_for_human' });
    await serverDB.insert(agentInterventions).values([
      intervention('valid-wait'),
      intervention('mixed-wait', { batchId: 'valid' }),
      intervention('mixed-wait', {
        batchId: 'foreign',
        reviewTokenHash: 'c'.repeat(64),
        userId: otherUser,
      }),
      intervention('foreign-wait', {
        batchId: 'foreign',
        reviewTokenHash: 'd'.repeat(64),
        userId: otherUser,
      }),
      intervention('workspace-wait', {
        batchId: 'workspace',
        reviewTokenHash: 'e'.repeat(64),
        workspaceId,
      }),
    ]);

    const { operations } = await snapshot();
    const valid = operations.find((row) => row.id === 'valid-wait');
    const [stored] = await serverDB
      .select({ status: agentInterventions.status })
      .from(agentInterventions)
      .where(
        and(
          eq(agentInterventions.operationId, 'valid-wait'),
          eq(agentInterventions.batchId, 'batch-valid-wait'),
        ),
      );

    expect(operations.map((row) => row.id)).toEqual(['valid-wait']);
    expect(valid?.interventions).toHaveLength(1);
    expect(valid?.interventions[0]).toMatchObject({
      itemIndex: 0,
      status: 'pending',
    });
    expect(stored?.status).toBe('pending');
  });

  it('keeps a valid older approval while marking only the newer root terminal', async () => {
    await insertOperation('old-approval', {
      createdAt: new Date(now.getTime() - 120_000),
      status: 'waiting_for_human',
      updatedAt: new Date(now.getTime() - 120_000),
    });
    await insertOperation('new-completion', {
      completedAt: new Date(now.getTime() - 1_000),
      createdAt: new Date(now.getTime() - 30_000),
      status: 'done',
      updatedAt: new Date(now.getTime() - 1_000),
    });
    await serverDB.insert(agentInterventions).values(intervention('old-approval'));

    const { operations } = await snapshot();
    const byId = new Map(operations.map((row) => [row.id, row]));

    expect(byId.get('old-approval')).toMatchObject({ isLatestRoot: false });
    expect(byId.get('new-completion')).toMatchObject({ isLatestRoot: true });
  });

  it('bounds terminal history and excludes stale updated rows in SQL', async () => {
    await insertOperation('current');
    await insertOperation('old-run', {
      id: 'old-run',
      updatedAt: new Date(now.getTime() - 61 * 60_000),
    });
    await insertOperation('old-done', {
      completedAt: new Date(now.getTime() - 61_000),
      id: 'old-done',
      status: 'done',
    });
    await insertOperation('old-error', {
      completedAt: new Date(now.getTime() - 61 * 60_000),
      id: 'old-error',
      status: 'error',
    });
    await insertOperation('done-without-completion-time', {
      completedAt: null,
      id: 'done-without-completion-time',
      status: 'done',
    });

    expect(await ids()).toEqual(['current']);
  });

  it('does not select agent names unless the caller explicitly opts in', async () => {
    await insertOperation('visible');

    const [withoutName] = (await snapshot()).operations;
    const [withName] = (await snapshot({ includeAgentName: true, includeTopicTitle: true }))
      .operations;

    expect(withoutName.agentName).toBeNull();
    expect(withoutName.topicTitle).toBeNull();
    expect(withName.agentName).toBe('Private agent name');
    expect(withName.topicTitle).toBe('Private topic title');
    expect(JSON.stringify(withoutName)).not.toContain('Private agent name');
    expect(JSON.stringify(withoutName)).not.toContain('Private topic title');
  });
});
