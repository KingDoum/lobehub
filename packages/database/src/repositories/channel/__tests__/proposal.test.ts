// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { NotificationModel } from '../../../models/notification';
import {
  agentOperations,
  agents,
  channelMessages,
  channels,
  notifications,
} from '../../../schemas';
import { ChannelExecutionRepository, ChannelRepository } from '..';
import { closeProposal, pendingProposalPage, pendingProposals, proposeChannel } from '../proposal';
import { createChannelFixture, deviceConfig, jobsOf, lease } from './testUtils';

const db = await getTestDB();
const f = createChannelFixture(db, 'proposal');
const { ownerId, memberId, workspaceId } = f;
const repo = new ChannelRepository(db, ownerId, workspaceId);
beforeEach(f.setup);
afterEach(f.cleanup);
async function setup() {
  const [agent] = await db
    .insert(agents)
    .values({
      name: 'CEO',
      userId: ownerId,
      workspaceId,
      model: 'codex',
      agencyConfig: { heterogeneousProvider: { type: 'codex' } },
    })
    .returning();
  const id = crypto.randomUUID();
  await db
    .insert(agentOperations)
    .values({ id, agentId: agent.id, status: 'running', userId: ownerId, workspaceId });
  const proposal = {
    title: 'Release',
    agents: [{ agentId: agent.id, codexModel: 'deepseek-flash' }],
  };
  const { id: proposalId } = await proposeChannel(db, ownerId, workspaceId, id, proposal);
  return { agent, proposalId, id, proposal };
}
describe('Channel proposals', () => {
  it('binds a draft to one operation and requester, without creating a channel', async () => {
    const { proposalId, proposal, id } = await setup();
    expect(await db.select().from(channels).where(eq(channels.userId, ownerId))).toHaveLength(0);
    expect(await pendingProposals(db, ownerId, workspaceId)).toEqual([
      { ...proposal, id: proposalId, proposer: 'CEO' },
    ]);
    expect(await pendingProposals(db, ownerId)).toEqual([]);
    expect(await pendingProposals(db, ownerId, 'another-workspace')).toEqual([]);
    expect(await pendingProposals(db, memberId, workspaceId)).toEqual([]);
    await expect(proposeChannel(db, ownerId, workspaceId, id, proposal)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await expect(
      closeProposal(db, memberId, workspaceId, proposalId, 'approved'),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      closeProposal(db, ownerId, 'another-workspace', proposalId, 'approved'),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await closeProposal(db, ownerId, workspaceId, proposalId, 'rejected');
    await expect(repo.create({ proposalId, title: 'Rejected' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });
  it('keeps proposals pending when their notification is archived', async () => {
    const { proposalId } = await setup();
    await db
      .update(notifications)
      .set({ metadata: sql`${notifications.metadata} - 'channelProposalStatus'` })
      .where(eq(notifications.id, proposalId));
    const model = new NotificationModel(db, ownerId, { workspaceId });

    await model.archive(proposalId);
    expect((await pendingProposals(db, ownerId, workspaceId)).map(({ id }) => id)).toEqual([
      proposalId,
    ]);

    await closeProposal(db, ownerId, workspaceId, proposalId, 'approved');
    expect(await pendingProposals(db, ownerId, workspaceId)).toEqual([]);
  });

  it('keeps proposals pending when all notifications are archived', async () => {
    const { proposalId } = await setup();
    await db
      .update(notifications)
      .set({ metadata: sql`${notifications.metadata} - 'channelProposalStatus'` })
      .where(eq(notifications.id, proposalId));
    const model = new NotificationModel(db, ownerId, { workspaceId });

    await model.archiveAll();
    expect((await pendingProposals(db, ownerId, workspaceId)).map(({ id }) => id)).toEqual([
      proposalId,
    ]);

    await closeProposal(db, ownerId, workspaceId, proposalId, 'rejected');
    expect(await pendingProposals(db, ownerId, workspaceId)).toEqual([]);
  });

  it('does not reopen a legacy approved proposal when its notification is archived again', async () => {
    const { agent, proposalId } = await setup();
    const input = {
      opening: 'Start',
      proposalId,
      title: 'Legacy approved',
      agents: [{ agentId: agent.id }],
    };
    const { channel } = await repo.create(input);
    await db
      .update(channels)
      .set({ metadata: sql`${channels.metadata} - 'channelProposalId'` })
      .where(eq(channels.id, channel.id));
    await db
      .update(notifications)
      .set({ metadata: sql`${notifications.metadata} - 'channelProposalStatus'` })
      .where(eq(notifications.id, proposalId));

    await new NotificationModel(db, ownerId, { workspaceId }).archive(proposalId);

    expect(await pendingProposals(db, ownerId, workspaceId)).toEqual([]);
    await expect(repo.create(input)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await db.select().from(channels).where(eq(channels.userId, ownerId))).toHaveLength(1);
  });

  it('does not reopen a legacy rejected proposal when its notification is archived again', async () => {
    const { agent, proposalId } = await setup();
    await closeProposal(db, ownerId, workspaceId, proposalId, 'rejected');
    await db
      .update(notifications)
      .set({ metadata: sql`${notifications.metadata} - 'channelProposalStatus'` })
      .where(eq(notifications.id, proposalId));

    await new NotificationModel(db, ownerId, { workspaceId }).archive(proposalId);

    expect(await pendingProposals(db, ownerId, workspaceId)).toEqual([]);
    await expect(
      repo.create({
        opening: 'Start',
        proposalId,
        title: 'Legacy rejected',
        agents: [{ agentId: agent.id }],
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await db.select().from(channels).where(eq(channels.userId, ownerId))).toHaveLength(0);
  });

  it('rolls back failed approval and recovers the same Channel on retry', async () => {
    const { proposalId, agent } = await setup();
    await expect(
      repo.create({ proposalId, title: 'Broken', agents: [{ agentId: 'missing' }] }),
    ).rejects.toThrow();
    const input = {
      proposalId,
      title: 'Approved',
      opening: '@CEO review',
      agents: [{ agentId: agent.id, config: { ...deviceConfig(), codexModel: 'deepseek-flash' } }],
    };
    const { channel } = await repo.create(input);
    const retry = await repo.create(input);
    expect(retry.channel.id).toBe(channel.id);
    expect(await db.select().from(channels).where(eq(channels.userId, ownerId))).toHaveLength(1);
    expect(
      await new ChannelRepository(db, memberId, workspaceId).findProposal(proposalId),
    ).toBeUndefined();
    expect(await new ChannelRepository(db, ownerId).findProposal(proposalId)).toBeUndefined();
    const [opening] = await db
      .select()
      .from(channelMessages)
      .where(eq(channelMessages.channelId, channel.id));
    expect(opening.content).toBe(input.opening);
    expect(await jobsOf(db, opening.id)).toHaveLength(0);
    expect(await pendingProposals(db, ownerId, workspaceId)).toEqual([]);
  });
  it('returns one Channel when two clients approve the same proposal concurrently', async () => {
    const { proposalId, agent } = await setup();
    const input = {
      opening: 'Start',
      proposalId,
      title: 'Concurrent',
      agents: [{ agentId: agent.id }],
    };

    const [first, second] = await Promise.all([repo.create(input), repo.create(input)]);
    expect(first.channel.id).toBe(second.channel.id);
    expect(await db.select().from(channels).where(eq(channels.userId, ownerId))).toHaveLength(1);
    expect(
      await db
        .select()
        .from(channelMessages)
        .where(eq(channelMessages.channelId, first.channel.id)),
    ).toHaveLength(1);
  });
  it('pages through more than fifty pending proposals', async () => {
    await setup();
    const extra = Array.from({ length: 51 }, (_, index) => {
      const agentId = `agent-${index}`;
      const title = `Proposal ${index}`;
      return {
        actionUrl: '/channels',
        category: 'channel',
        content: 'CEO',
        dedupeKey: `proposal-page-${index}`,
        metadata: {
          agent: { id: agentId, name: 'CEO' },
          channelProposal: { agents: [{ agentId }], title },
          channelProposalStatus: 'pending',
        },
        title,
        type: 'channel_proposal',
        userId: ownerId,
        workspaceId,
      };
    });
    await db.insert(notifications).values(extra);

    const first = await pendingProposalPage(db, ownerId, workspaceId);
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).toBeTruthy();
    await expect(
      pendingProposalPage(db, ownerId, workspaceId, {
        cursor: Buffer.from(JSON.stringify([new Date().toISOString(), 'not-a-uuid'])).toString(
          'base64url',
        ),
      }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    const second = await pendingProposalPage(db, ownerId, workspaceId, {
      cursor: first.nextCursor!,
    });
    expect(first.items.length + second.items.length).toBe(52);
    expect(new Set([...first.items, ...second.items].map(({ id }) => id)).size).toBe(52);
    expect(second.nextCursor).toBeNull();
  });

  it('keeps sub-millisecond timestamps at a page boundary', async () => {
    const rows = [
      ['newest', '2026-01-01T00:00:00.123789Z'],
      ['middle', '2026-01-01T00:00:00.123456Z'],
      ['oldest', '2026-01-01T00:00:00.123001Z'],
    ] as const;
    const inserted = await db
      .insert(notifications)
      .values(
        rows.map(([title]) => ({
          actionUrl: '/channels',
          category: 'channel',
          content: 'CEO',
          dedupeKey: `microseconds-${title}`,
          metadata: {
            agent: { id: `agent-${title}`, name: 'CEO' },
            channelProposal: { agents: [{ agentId: `agent-${title}` }], title },
            channelProposalStatus: 'pending' as const,
          },
          title,
          type: 'channel_proposal',
          userId: memberId,
          workspaceId,
        })),
      )
      .returning({ id: notifications.id, title: notifications.title });
    const times = new Map<string, string>(rows);
    for (const { id, title } of inserted) {
      await db
        .update(notifications)
        .set({ createdAt: sql`${times.get(title)}::timestamptz` })
        .where(eq(notifications.id, id));
    }

    const first = await pendingProposalPage(db, memberId, workspaceId, { limit: 2 });
    expect(first.items.map(({ title }) => title)).toEqual(['newest', 'middle']);
    expect(first.nextCursor).toBeTruthy();

    const second = await pendingProposalPage(db, memberId, workspaceId, {
      cursor: first.nextCursor!,
      limit: 2,
    });
    expect(second.items.map(({ title }) => title)).toEqual(['oldest']);
    expect(second.nextCursor).toBeNull();
  });
  it('hands off in one channel and sends the work back to the original model for review', async () => {
    const { agent } = await setup();
    const [worker] = await db
      .insert(agents)
      .values({
        name: 'Engineer',
        userId: ownerId,
        workspaceId,
        model: 'codex',
        agencyConfig: { heterogeneousProvider: { type: 'codex' } },
      })
      .returning();
    const { channel } = await repo.create({
      title: 'Delivery',
      metadata: { inviterAgentId: agent.id, maxMentionHops: 10 },
    });
    const lead = await repo.addAgent(channel.id, {
      agentId: agent.id,
      config: { ...deviceConfig(), codexModel: 'gpt-6.3-astra' },
    });
    const executor = await repo.addAgent(channel.id, {
      agentId: worker.id,
      config: { ...deviceConfig(), codexModel: 'deepseek-flash' },
    });
    const request = await repo.send(channel.id, {
      content: '@CEO start',
      mentions: [lead.id],
      requestKey: 'start',
      routing: 'fallback',
    });
    const execution = new ChannelExecutionRepository(db);
    let messageId = request.id;
    for (const [memberId, model, reply] of [
      [lead.id, 'gpt-6.3-astra', '@Engineer implement'],
      [executor.id, 'deepseek-flash', '@CEO ready for review'],
      [lead.id, 'gpt-6.3-astra', 'Reviewed'],
    ] as const) {
      const jobs = await jobsOf(db, messageId);
      expect(jobs).toHaveLength(1);
      const [job] = jobs;
      expect(job.memberId).toBe(memberId);
      const claim = await execution.claim(channel.id, job.id, lease);
      expect(claim?.job.executionConfig).toMatchObject({ runtime: 'codex', codexModel: model });
      await execution.accepted(channel.id, job.id);
      await execution.saveDraft(channel.id, job.id, reply);
      messageId = await execution.publish(channel.id, job.id);
      await execution.releaseWriter(channel.id, job.id);
      await execution.deliverReplyMentions(channel.id, messageId);
    }
    expect(await jobsOf(db, messageId)).toHaveLength(0);
  });
  it('keeps the Codex runtime for older Agents with no provider settings', async () => {
    const { agent } = await setup();
    await db.update(agents).set({ agencyConfig: null }).where(eq(agents.id, agent.id));
    const { channel } = await repo.create({ title: 'Legacy' });
    const member = await repo.addAgent(channel.id, {
      agentId: agent.id,
      config: { ...deviceConfig(), codexModel: 'deepseek-flash' },
    });
    const msg = await repo.send(channel.id, {
      content: 'Start',
      mentions: [member.id],
      requestKey: 'start',
      routing: 'fallback',
    });
    const [job] = await jobsOf(db, msg.id);
    const execution = new ChannelExecutionRepository(db);
    const claim = await execution.claim(channel.id, job.id, lease);
    expect(claim?.job.executionConfig).toMatchObject({
      agencyConfig: { heterogeneousProvider: { type: 'codex' } },
      codexModel: 'deepseek-flash',
    });
    await execution.releaseWriter(channel.id, job.id);
  });
  it('freezes a different Codex model per channel without changing the Agent', async () => {
    const { agent } = await setup();
    for (const codexModel of ['deepseek-flash', 'gpt-6.3-astra']) {
      const { channel } = await repo.create({ title: codexModel });
      const member = await repo.addAgent(channel.id, {
        agentId: agent.id,
        config: { ...deviceConfig(), codexModel },
      });
      const msg = await repo.send(channel.id, {
        content: 'Start',
        mentions: [member.id],
        requestKey: 'task',
        routing: 'fallback',
      });
      const [job] = await jobsOf(db, msg.id);
      const execution = new ChannelExecutionRepository(db);
      const claim = await execution.claim(channel.id, job.id, lease);
      expect(claim?.job.executionConfig).toMatchObject({ runtime: 'codex', codexModel });
      await execution.releaseWriter(channel.id, job.id);
    }
    const [source] = await db.select().from(agents).where(eq(agents.id, agent.id));
    expect(source.agencyConfig).toEqual({ heterogeneousProvider: { type: 'codex' } });
  });
});
