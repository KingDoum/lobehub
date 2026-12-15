// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agentOperations, agents, channelMessages, channels } from '../../../schemas';
import { ChannelExecutionRepository, ChannelRepository } from '..';
import { closeProposal, pendingProposals, proposeChannel } from '../proposal';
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
    expect(await pendingProposals(db, memberId, workspaceId)).toEqual([]);
    await expect(proposeChannel(db, ownerId, workspaceId, id, proposal)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await expect(closeProposal(db, memberId, workspaceId, proposalId)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await closeProposal(db, ownerId, workspaceId, proposalId);
    await expect(repo.create({ proposalId, title: 'Rejected' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });
  it('rolls back failed approval and posts a single silent opening on retry', async () => {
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
    await expect(repo.create(input)).rejects.toMatchObject({ code: 'CONFLICT' });
    const [opening] = await db
      .select()
      .from(channelMessages)
      .where(eq(channelMessages.channelId, channel.id));
    expect(opening.content).toBe(input.opening);
    expect(await jobsOf(db, opening.id)).toHaveLength(0);
    expect(await pendingProposals(db, ownerId, workspaceId)).toEqual([]);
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
