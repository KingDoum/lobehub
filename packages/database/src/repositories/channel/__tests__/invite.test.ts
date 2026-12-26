// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  agentOperations,
  agents,
  channelMembers,
  channelMessages,
  channels,
} from '../../../schemas';
import { ChannelExecutionRepository, ChannelHistoryRepository, ChannelRepository } from '..';
import { createChannelFixture, jobsOf, lease } from './testUtils';

const db = await getTestDB();
const fixture = createChannelFixture(db, 'invite');
const repository = new ChannelRepository(db, fixture.ownerId);
const history = new ChannelHistoryRepository(db, fixture.ownerId);
beforeEach(fixture.setup);
afterEach(fixture.cleanup);

const setup = async () => {
  const { channel, member } = await repository.create({ title: 'Design review' });
  const ceo = await fixture.addAgent(channel.id, 'CEO');
  const configure = (inviterAgentId: string) =>
    db.update(channels).set({ metadata: { inviterAgentId } }).where(eq(channels.id, channel.id));
  const request = await repository.send(channel.id, {
    content: 'Please invite reviewers',
    mentions: [ceo.id],
    requestKey: 'review',
    routing: 'decision',
  });
  const [job] = await jobsOf(db, request.id);
  const claim = await new ChannelExecutionRepository(db).claim(channel.id, job.id, lease);
  const op = claim!.job.operationId!;
  await db.update(agentOperations).set({ status: 'running' }).where(eq(agentOperations.id, op));
  const targets = await db
    .insert(agents)
    .values(
      ['Critic', 'Value', 'Ideas', 'Fourth'].map((name) => ({ name, userId: fixture.ownerId })),
    )
    .returning();
  const invite = (agentId: string, reason = 'Review') =>
    history.inviteAgent(op, { agentId, question: 'Can @CEO reproduce this?', reason });
  return { ceo, channel, configure, invite, member, op, request, targets };
};

describe('Channel expert invitations', () => {
  it('requires the configured identity, an active run and a real reason', async () => {
    const { ceo, configure, invite, op, targets } = await setup();
    await expect(invite(targets[0].id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await configure(targets[1].id);
    await expect(invite(targets[0].id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await configure(ceo.agentId!);
    await expect(invite(targets[0].id, ' ')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await db.update(agentOperations).set({ status: 'completed' }).where(eq(agentOperations.id, op));
    await expect(invite(targets[0].id)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('accepts the deployment default coordinator unless the Channel opts out', async () => {
    const { ceo, channel, invite, targets } = await setup();
    vi.stubEnv('CHANNEL_DEFAULT_COORDINATOR_AGENT_ID', ceo.agentId!);
    try {
      // Nothing on the Channel itself: the deployment default coordinator invites.
      expect(await invite(targets[0].id)).toMatchObject({ status: 'queued' });
      // An explicit `null` keeps the upstream refusal even though the deployment names one.
      await db
        .update(channels)
        .set({ metadata: { inviterAgentId: null } })
        .where(eq(channels.id, channel.id));
      await expect(invite(targets[1].id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('rejects another scope, a foreign owner, self and forwarded requests without joining', async () => {
    const { ceo, channel, configure, invite, request, targets } = await setup();
    await configure(ceo.agentId!);
    const [foreign, outside] = await db
      .insert(agents)
      .values([
        { name: 'Foreign', userId: fixture.memberId },
        { name: 'Outside', userId: fixture.ownerId, workspaceId: fixture.workspaceId },
      ])
      .returning();
    await expect(invite(foreign.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(invite(outside.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(invite(ceo.agentId!)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await db
      .update(channelMessages)
      .set({
        metadata: {
          via: { agentId: ceo.agentId!, name: 'CEO' },
        },
      })
      .where(eq(channelMessages.id, request.id));
    await expect(invite(targets[0].id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(
      await db.select().from(channelMembers).where(eq(channelMembers.channelId, channel.id)),
    ).toHaveLength(2);
  });

  it('lets the invited expert claim the question and publish a main timeline reply', async () => {
    const { ceo, channel, configure, invite, targets } = await setup();
    await configure(ceo.agentId!);
    const { messageId } = await invite(targets[0].id);
    const [job] = await jobsOf(db, messageId!);
    const execution = new ChannelExecutionRepository(db);
    const claim = await execution.claim(channel.id, job.id, lease);
    expect(claim?.job.manifest).toMatchObject({ requestMessageId: messageId, threadId: null });
    await execution.accepted(channel.id, job.id);
    await execution.saveDraft(channel.id, job.id, '@CEO A counterexample');
    const reply = await execution.publish(channel.id, job.id);
    expect(
      await db.select().from(channelMessages).where(eq(channelMessages.id, reply!)),
    ).toMatchObject([
      {
        agentId: targets[0].id,
        content: '@CEO A counterexample',
        replyToId: messageId,
        threadId: null,
      },
    ]);
    // The invitation spent no hop, so the expert's own hand-off is hop 1 of the exchange.
    expect(await execution.deliverReplyMentions(channel.id, reply!)).toMatchObject({
      hopLimitReached: false,
      woke: true,
    });
    const [expertReply] = await db
      .select()
      .from(channelMessages)
      .where(eq(channelMessages.id, reply!));
    expect(expertReply.metadata).toMatchObject({ mentionHops: 1 });
  });

  it('queues one public invitation only once and limits new participants to three', async () => {
    const { ceo, channel, configure, invite, member, targets } = await setup();
    await configure(ceo.agentId!);
    const first = await invite(targets[0].id);
    expect(first.status).toBe('queued');
    expect((await invite(targets[0].id)).status).toBe('alreadyInvited');
    expect(await jobsOf(db, first.messageId!)).toMatchObject([
      { memberId: first.memberId, requesterMemberId: member.id, status: 'queued' },
    ]);
    const [post] = await db
      .select()
      .from(channelMessages)
      .where(eq(channelMessages.id, first.messageId!));
    expect(post).toMatchObject({ agentId: ceo.agentId, mentions: [first.memberId] });
    // An invitation spends no hop: the expert's own hand-off starts the exchange at hop 1.
    expect(post.metadata).not.toHaveProperty('mentionHops');
    expect(post.content).toContain('Review');
    const existing = await fixture.addAgent(channel.id, 'Member');
    expect((await invite(existing.agentId!)).status).toBe('alreadyMember');
    await invite(targets[1].id);
    await invite(targets[2].id);
    await expect(invite(targets[3].id)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(
      await db.select().from(channelMembers).where(eq(channelMembers.agentId, targets[3].id)),
    ).toEqual([]);
  });
});
