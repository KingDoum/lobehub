// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { and, eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChannelRepository } from '@/database/repositories/channel';
import { createChannelFixture, jobsOf } from '@/database/repositories/channel/__tests__/testUtils';
import { channelJobs, channelMessages, channelThreads, workspaceMembers } from '@/database/schemas';

import { ChannelRoundtableService } from './ChannelRoundtableService';

vi.mock('./queue', () => ({ registerLocalChannelAdvance: vi.fn(), wakeChannel: vi.fn() }));
vi.mock('./notify', () => ({ notifyChannel: vi.fn() }));
vi.mock('./mention', () => ({ notifyChannelMentions: vi.fn() }));
vi.mock('./directMessage', () => ({ notifyChannelDirectMessages: vi.fn() }));

const db = await getTestDB();
const fixture = createChannelFixture(db, 'channel-roundtable');

beforeEach(async () => {
  await fixture.setup();
  await db
    .insert(workspaceMembers)
    .values({ workspaceId: fixture.workspaceId, userId: fixture.ownerId });
});
afterEach(fixture.cleanup);

describe('ChannelRoundtableService', () => {
  it('runs a bounded round and asks the host to synthesize the conclusion', async () => {
    const repository = new ChannelRepository(db, fixture.ownerId, fixture.workspaceId);
    const { channel } = await repository.create({ title: 'Roundtable' });
    const architect = await fixture.addAgent(channel.id, 'Architect');
    const reviewer = await fixture.addAgent(channel.id, 'Reviewer');
    const service = new ChannelRoundtableService(db);

    const started = await service.start(fixture.ownerId, fixture.workspaceId, {
      agenda: 'Should the channel own roundtable orchestration?',
      channelId: channel.id,
      hostMemberId: reviewer.id,
      maxRounds: 1,
      participantMemberIds: [architect.id, reviewer.id],
      requestKey: 'roundtable-start',
      title: 'Channel roundtable',
    });

    const [thread] = await db
      .select()
      .from(channelThreads)
      .where(eq(channelThreads.id, started.threadId));
    expect(thread?.metadata?.roundtable).toMatchObject({
      currentRound: 1,
      hostMemberId: reviewer.id,
      maxRounds: 1,
      participantMemberIds: [architect.id, reviewer.id],
      status: 'discussing',
    });
    const view = await repository.detail(channel.id, { threadId: started.threadId });
    expect(view.threads.find((entry) => entry.id === started.threadId)?.roundtable).toMatchObject({
      hostMemberId: reviewer.id,
      status: 'discussing',
    });
    expect(view.messages.find((entry) => entry.id === started.messageId)?.roundtable).toEqual({
      maxRounds: 1,
      role: 'round',
      round: 1,
    });
    const firstRequest = view.messages.find((entry) => entry.id === started.messageId);
    expect(firstRequest?.content).toContain('Evidence checked');
    expect(firstRequest?.content).toContain('lobe-local-system');
    expect(firstRequest?.content).toContain('lobe-web-browsing');
    expect(firstRequest?.content).toContain('LIVE EVIDENCE UNAVAILABLE');
    expect(firstRequest?.content).toContain('knowledge base is background');
    expect(firstRequest?.content).toContain('under 800 Chinese characters');

    const firstJobs = await jobsOf(db, started.messageId);
    expect(firstJobs.map(({ memberId }) => memberId).sort()).toEqual(
      [architect.id, reviewer.id].sort(),
    );
    await db
      .update(channelJobs)
      .set({ status: 'completed' })
      .where(eq(channelJobs.messageId, started.messageId));

    await service.advanceAfterReply({
      channelId: channel.id,
      jobId: firstJobs[0].id,
      replyMessageId: 'first-reply',
      threadId: started.threadId,
    });

    const roundtableMessages = await db
      .select()
      .from(channelMessages)
      .where(
        and(
          eq(channelMessages.channelId, channel.id),
          eq(channelMessages.threadId, started.threadId),
        ),
      );
    const synthesis = roundtableMessages.find(
      (message) => message.metadata?.roundtable?.role === 'synthesize',
    );
    expect(synthesis).toBeDefined();
    expect(synthesis?.content).toContain('Evidence checked');
    expect(synthesis?.content).toContain('knowledge-base recollection');
    expect(await jobsOf(db, synthesis!.id)).toEqual([
      expect.objectContaining({ memberId: reviewer.id }),
    ]);

    const [synthesizingThread] = await db
      .select()
      .from(channelThreads)
      .where(eq(channelThreads.id, started.threadId));
    expect(synthesizingThread?.metadata?.roundtable?.status).toBe('synthesizing');

    const [hostJob] = await jobsOf(db, synthesis!.id);
    await db.update(channelJobs).set({ status: 'completed' }).where(eq(channelJobs.id, hostJob.id));
    await service.advanceAfterReply({
      channelId: channel.id,
      jobId: hostJob.id,
      replyMessageId: 'conclusion-message',
      threadId: started.threadId,
    });

    const [completedThread] = await db
      .select()
      .from(channelThreads)
      .where(eq(channelThreads.id, started.threadId));
    expect(completedThread?.metadata?.roundtable).toMatchObject({
      conclusionMessageId: 'conclusion-message',
      status: 'completed',
    });
  });

  it('stops before another round when the cost ceiling is spent', async () => {
    const repository = new ChannelRepository(db, fixture.ownerId, fixture.workspaceId);
    const { channel } = await repository.create({ title: 'Budgeted roundtable' });
    const first = await fixture.addAgent(channel.id, 'First');
    const second = await fixture.addAgent(channel.id, 'Second');
    const service = new ChannelRoundtableService(db);
    const started = await service.start(fixture.ownerId, fixture.workspaceId, {
      agenda: 'Bound the discussion',
      channelId: channel.id,
      hostMemberId: first.id,
      maxCostUsd: 0,
      maxRounds: 2,
      participantMemberIds: [first.id, second.id],
      requestKey: 'roundtable-budget',
      title: 'Budget',
    });
    const jobs = await jobsOf(db, started.messageId);
    await db
      .update(channelJobs)
      .set({ status: 'completed' })
      .where(eq(channelJobs.messageId, started.messageId));

    await service.advanceAfterReply({
      channelId: channel.id,
      jobId: jobs[0].id,
      replyMessageId: 'first-budget-reply',
      threadId: started.threadId,
    });

    const [thread] = await db
      .select()
      .from(channelThreads)
      .where(eq(channelThreads.id, started.threadId));
    expect(thread?.metadata?.roundtable).toMatchObject({
      currentRound: 1,
      status: 'budget_exhausted',
    });
    const messages = await db
      .select()
      .from(channelMessages)
      .where(
        and(
          eq(channelMessages.channelId, channel.id),
          eq(channelMessages.threadId, started.threadId),
        ),
      );
    expect(messages.some((message) => message.metadata?.roundtable?.role === 'synthesize')).toBe(
      false,
    );
  });

  it('does not silently re-broadcast an Agent that failed the previous round', async () => {
    const repository = new ChannelRepository(db, fixture.ownerId, fixture.workspaceId);
    const { channel } = await repository.create({ title: 'Quiet retry' });
    const first = await fixture.addAgent(channel.id, 'First');
    const second = await fixture.addAgent(channel.id, 'Second');
    const offline = await fixture.addAgent(channel.id, 'Offline');
    const service = new ChannelRoundtableService(db);
    const started = await service.start(fixture.ownerId, fixture.workspaceId, {
      agenda: 'Do not hammer a failed device',
      channelId: channel.id,
      hostMemberId: first.id,
      maxRounds: 2,
      participantMemberIds: [first.id, second.id, offline.id],
      requestKey: 'roundtable-quiet-retry',
      title: 'Quiet retry',
    });
    const jobs = await jobsOf(db, started.messageId);
    await db
      .update(channelJobs)
      .set({ status: 'completed' })
      .where(
        and(
          eq(channelJobs.messageId, started.messageId),
          inArray(channelJobs.memberId, [first.id, second.id]),
        ),
      );
    await db
      .update(channelJobs)
      .set({ status: 'failed' })
      .where(
        and(eq(channelJobs.messageId, started.messageId), eq(channelJobs.memberId, offline.id)),
      );

    await service.advanceAfterReply({
      channelId: channel.id,
      jobId: jobs[0].id,
      replyMessageId: 'first-quiet-reply',
      threadId: started.threadId,
    });

    const secondRound = await db
      .select()
      .from(channelMessages)
      .where(
        and(
          eq(channelMessages.channelId, channel.id),
          eq(channelMessages.threadId, started.threadId),
          eq(channelMessages.routingStatus, 'directed'),
        ),
      )
      .orderBy(channelMessages.sequence);
    const next = secondRound.at(-1)!;
    expect(next.metadata?.roundtable).toMatchObject({ role: 'round', round: 2 });
    expect(next.mentions.sort()).toEqual([first.id, second.id].sort());
    expect((await jobsOf(db, next.id)).map(({ memberId }) => memberId).sort()).toEqual(
      [first.id, second.id].sort(),
    );
  });

  it('only lets the roundtable requester or a Channel admin stop it', async () => {
    const repository = new ChannelRepository(db, fixture.ownerId, fixture.workspaceId);
    const { channel } = await repository.create({ title: 'Private roundtable' });
    const first = await fixture.addAgent(channel.id, 'First');
    const second = await fixture.addAgent(channel.id, 'Second');
    await fixture.addPerson(channel.id, fixture.memberId, 'member');
    const service = new ChannelRoundtableService(db);
    const started = await service.start(fixture.ownerId, fixture.workspaceId, {
      agenda: 'Keep control inside the room',
      channelId: channel.id,
      hostMemberId: first.id,
      participantMemberIds: [first.id, second.id],
      requestKey: 'roundtable-private-stop',
      title: 'Private',
    });

    await expect(
      service.stop('outside-user', fixture.workspaceId, channel.id, started.threadId),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      service.stop(fixture.memberId, fixture.workspaceId, channel.id, started.threadId),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const [thread] = await db
      .select()
      .from(channelThreads)
      .where(eq(channelThreads.id, started.threadId));
    expect(thread?.metadata?.roundtable?.status).toBe('discussing');
  });
});
