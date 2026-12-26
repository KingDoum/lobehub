// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ChannelExecutionRepository,
  PROJECT_LEARNING_CLOSE_EVENT,
} from '@/database/repositories/channel';
import {
  createChannelFixture,
  jobsOf,
  lease,
} from '@/database/repositories/channel/__tests__/testUtils';
import { channelAudit, channelMessages } from '@/database/schemas';

import { recoverChannels } from './recover';

const wakeChannel = vi.hoisted(() => vi.fn());
vi.mock('./ChannelCoordinator', () => ({}));
vi.mock('./queue', () => ({ registerLocalChannelAdvance: vi.fn(), wakeChannel }));

const db = await getTestDB();
const fixture = createChannelFixture(db, 'channel-recover-pending-reply');
const execution = new ChannelExecutionRepository(db);

beforeEach(async () => {
  wakeChannel.mockReset();
  await fixture.setup();
});

afterEach(async () => {
  delete process.env.CHANNEL_PROJECT_LEARNING_EXTRACTION_ENABLED;
  await fixture.cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Channel recovery sweep', () => {
  it('wakes an idle Channel for a pending close only while extraction is enabled', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const team = await fixture.createTeamChannel();
    const createdAt = new Date('2026-12-18T00:00:00.000Z');
    const [record] = await db
      .insert(channelAudit)
      .values({
        channelId: team.channel.id,
        details: { state: 'pending' },
        event: PROJECT_LEARNING_CLOSE_EVENT,
        targetId: 'acceptance-reply-1',
      })
      .returning({ id: channelAudit.id });
    await db.update(channelAudit).set({ createdAt }).where(eq(channelAudit.id, record.id));
    vi.setSystemTime(new Date(createdAt.getTime() + 2 * 60_000));

    delete process.env.CHANNEL_PROJECT_LEARNING_EXTRACTION_ENABLED;
    await recoverChannels(db);
    expect(wakeChannel).not.toHaveBeenCalled();

    process.env.CHANNEL_PROJECT_LEARNING_EXTRACTION_ENABLED = '1';
    await recoverChannels(db);
    expect(wakeChannel).toHaveBeenCalledWith(team.channel.id);
  });

  it('finds a quiet published reply after its wake fails and recovers it exactly once', async () => {
    const publishedAt = new Date('2026-12-18T00:00:00.000Z');
    vi.useFakeTimers({ toFake: ['Date'] });
    const team = await fixture.createTeamChannel();
    const author = await fixture.addAgent(team.channel.id, 'Author');
    const target = await fixture.addAgent(team.channel.id, 'Target');
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Author investigate',
      mentions: [author.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [authorJob] = await jobsOf(db, request.id);
    await execution.claim(team.channel.id, authorJob.id, lease);
    await execution.accepted(team.channel.id, authorJob.id);
    await execution.saveDraft(team.channel.id, authorJob.id, '@Target verify the result');
    const replyId = await execution.publish(team.channel.id, authorJob.id, [], {
      recoverReplyMentions: true,
    });
    await execution.releaseWriter(team.channel.id, authorJob.id);
    await db
      .update(channelMessages)
      .set({ createdAt: publishedAt })
      .where(eq(channelMessages.id, replyId));

    vi.setSystemTime(new Date(publishedAt.getTime() + 2 * 60_000));
    wakeChannel.mockRejectedValueOnce(new Error('queue unavailable'));
    await expect(recoverChannels(db)).rejects.toThrow(
      'Channel recovery could not enqueue every wakeup',
    );
    expect(wakeChannel).toHaveBeenCalledWith(team.channel.id);
    expect(await jobsOf(db, replyId)).toEqual([]);

    wakeChannel.mockResolvedValue(undefined);
    vi.setSystemTime(new Date(publishedAt.getTime() + 10 * 60_000));
    await recoverChannels(db);
    expect(wakeChannel).toHaveBeenCalledTimes(2);
    expect(await jobsOf(db, replyId)).toEqual([]);

    await execution.recoverReplyMentionDelivery(team.channel.id, replyId);
    const jobs = await jobsOf(db, replyId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ memberId: target.id, status: 'queued' });

    expect(await execution.claim(team.channel.id, jobs[0].id, lease)).not.toBeNull();
    expect(await execution.claim(team.channel.id, jobs[0].id, lease)).toBeNull();
    expect(
      await db
        .select()
        .from(channelAudit)
        .where(
          and(
            eq(channelAudit.channelId, team.channel.id),
            eq(channelAudit.targetId, jobs[0].id),
            eq(channelAudit.event, 'run_claimed'),
          ),
        ),
    ).toHaveLength(1);
  });
});
