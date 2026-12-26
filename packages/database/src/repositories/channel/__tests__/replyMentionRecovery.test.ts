// @vitest-environment node
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  channelAudit,
  channelJobs,
  channelMessages,
  channels,
  channelThreads,
} from '../../../schemas';
import { ChannelExecutionRepository } from '..';
import { ChannelRecoveryExecutionRepository } from '../recoveryRepository';
import { createChannelFixture, jobsOf, lease } from './testUtils';

const db = await getTestDB();
const fixture = createChannelFixture(db, 'channel-reply-mention-recovery');
const execution = new ChannelExecutionRepository(db);

const messageById = async (messageId: string) => {
  const [message] = await db
    .select()
    .from(channelMessages)
    .where(eq(channelMessages.id, messageId));
  return message;
};

const publishReply = async (
  channelId: string,
  jobId: string,
  content: string,
  recoverReplyMentions = true,
) => {
  const claim = await execution.claim(channelId, jobId, lease);
  expect(claim).not.toBeNull();
  await execution.accepted(channelId, jobId);
  await execution.saveDraft(channelId, jobId, content);
  const replyId = await execution.publish(channelId, jobId, [], {
    recoverReplyMentions,
  });
  await execution.releaseWriter(channelId, jobId);
  return replyId;
};

const recoverAcrossRestarts = async (channelId: string, replyId: string) => {
  const results = await Promise.all(
    Array.from({ length: 4 }, () =>
      new ChannelExecutionRepository(db).recoverReplyMentionDelivery(channelId, replyId),
    ),
  );
  expect(results.filter((result) => result.woke)).toHaveLength(1);
  return results;
};

beforeEach(async () => {
  await fixture.setup();
});

afterEach(async () => {
  await fixture.cleanup();
  vi.useRealTimers();
});

describe('Reply mention delivery recovery', () => {
  it('persists a pending delivery, recovers it once across restarts and leaves the default off', async () => {
    const team = await fixture.createTeamChannel();
    const author = await fixture.addAgent(team.channel.id, 'Author');
    const target = await fixture.addAgent(team.channel.id, 'Target');
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Author investigate',
      mentions: [author.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [job] = await jobsOf(db, request.id);

    const replyId = await publishReply(team.channel.id, job.id, '@Target please verify the result');
    expect(await messageById(replyId)).toMatchObject({
      mentions: [],
      metadata: { mentionDelivery: 'pending' },
    });
    expect(await execution.pendingReplyMentionDeliveries(team.channel.id)).toEqual([
      { id: replyId },
    ]);
    expect(await jobsOf(db, replyId)).toEqual([]);

    const attempts = await Promise.all(
      Array.from({ length: 4 }, () =>
        new ChannelExecutionRepository(db).recoverReplyMentionDelivery(team.channel.id, replyId),
      ),
    );
    expect(attempts.filter((attempt) => attempt.woke)).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.state === 'delivered')).toHaveLength(1);
    expect(await execution.pendingReplyMentionDeliveries(team.channel.id)).toEqual([]);
    expect(await messageById(replyId)).toMatchObject({
      mentions: [target.id],
      metadata: { mentionDelivery: 'delivered' },
    });
    const [recoveredJob] = await jobsOf(db, replyId);
    expect(recoveredJob).toMatchObject({ memberId: target.id, status: 'queued' });

    await publishReply(team.channel.id, recoveredJob.id, 'Recovery completed once', false);
    expect(await execution.pendingReplyMentionDeliveries(team.channel.id)).toEqual([]);
    expect(
      (
        await db
          .select()
          .from(channelAudit)
          .where(
            and(
              eq(channelAudit.channelId, team.channel.id),
              eq(channelAudit.targetId, recoveredJob.id),
              eq(channelAudit.event, 'run_claimed'),
            ),
          )
      ).length,
    ).toBe(1);

    const secondRequest = await team.asOwner.send(team.channel.id, {
      content: '@Author check again',
      mentions: [author.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [secondJob] = await jobsOf(db, secondRequest.id);
    const defaultReply = await publishReply(
      team.channel.id,
      secondJob.id,
      '@Target default delivery',
      false,
    );
    expect((await messageById(defaultReply)).metadata?.mentionDelivery).toBeUndefined();
    expect(await execution.pendingReplyMentionDeliveries(team.channel.id)).toEqual([]);
  });

  it('creates only missing mention jobs while preserving an existing task', async () => {
    const team = await fixture.createTeamChannel();
    const author = await fixture.addAgent(team.channel.id, 'Author');
    const alpha = await fixture.addAgent(team.channel.id, 'Alpha');
    const beta = await fixture.addAgent(team.channel.id, 'Beta');
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Author coordinate',
      mentions: [author.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [job] = await jobsOf(db, request.id);
    const replyId = await publishReply(team.channel.id, job.id, '@Alpha @Beta please check');
    const [existing] = await db
      .insert(channelJobs)
      .values({
        channelId: team.channel.id,
        memberId: alpha.id,
        messageId: replyId,
        requesterMemberId: team.owner.id,
      })
      .returning();

    const [first, ...rest] = await Promise.all(
      Array.from({ length: 3 }, () =>
        new ChannelExecutionRepository(db).recoverReplyMentionDelivery(team.channel.id, replyId),
      ),
    );
    expect(first.state).toBe('delivered');
    expect(rest.every((result) => result.state === 'ignored')).toBe(true);

    const jobs = await jobsOf(db, replyId);
    expect(jobs).toHaveLength(2);
    expect(jobs.find((item) => item.memberId === alpha.id)?.id).toBe(existing.id);
    expect(jobs.find((item) => item.memberId === beta.id)?.status).toBe('queued');
    expect(await messageById(replyId)).toMatchObject({
      mentions: [alpha.id, beta.id],
      metadata: { mentionDelivery: 'delivered' },
    });

    await new ChannelExecutionRepository(db).recoverReplyMentionDelivery(team.channel.id, replyId);
    expect(await jobsOf(db, replyId)).toHaveLength(2);

    await publishReply(team.channel.id, existing.id, 'Alpha done', false);
    const betaJob = jobs.find((item) => item.memberId === beta.id)!;
    await publishReply(team.channel.id, betaJob.id, 'Beta done', false);
    const claimed = await db
      .select()
      .from(channelAudit)
      .where(
        and(eq(channelAudit.channelId, team.channel.id), eq(channelAudit.event, 'run_claimed')),
      );
    expect(claimed.filter((row) => row.targetId === existing.id)).toHaveLength(1);
    expect(claimed.filter((row) => row.targetId === betaJob.id)).toHaveLength(1);
  });

  it('stops a pending mention when its publication-time member is no longer active', async () => {
    const team = await fixture.createTeamChannel();
    const author = await fixture.addAgent(team.channel.id, 'Author');
    const original = await fixture.addAgent(team.channel.id, 'Target');
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Author investigate',
      mentions: [author.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [job] = await jobsOf(db, request.id);
    const replyId = await publishReply(team.channel.id, job.id, '@Target verify the result');

    await team.asOwner.removeMember(team.channel.id, original.id);
    const replacement = await fixture.addAgent(team.channel.id, 'Target');

    expect(
      await new ChannelExecutionRepository(db).recoverReplyMentionDelivery(
        team.channel.id,
        replyId,
      ),
    ).toMatchObject({ state: 'stopped', woke: false });

    expect(await messageById(replyId)).toMatchObject({
      mentions: [],
      metadata: { mentionDelivery: 'stopped' },
    });
    expect(await jobsOf(db, replyId)).toEqual([]);
    expect(
      await db
        .select()
        .from(channelAudit)
        .where(
          and(
            eq(channelAudit.channelId, team.channel.id),
            eq(channelAudit.targetId, replacement.id),
            eq(channelAudit.event, 'run_claimed'),
          ),
        ),
    ).toHaveLength(0);

    await new ChannelExecutionRepository(db).deliverReplyMentions(team.channel.id, replyId);
    expect(await jobsOf(db, replyId)).toEqual([]);
  });

  it('ignores a late recovery after normal delivery cleared the pending marker', async () => {
    const team = await fixture.createTeamChannel();
    const author = await fixture.addAgent(team.channel.id, 'Author');
    const originalAlpha = await fixture.addAgent(team.channel.id, 'Target');
    const originalBeta = await fixture.addAgent(team.channel.id, 'Target');
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Author investigate',
      mentions: [author.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [job] = await jobsOf(db, request.id);
    const replyId = await publishReply(team.channel.id, job.id, '@Target verify the result');
    await new ChannelExecutionRepository(db).deliverReplyMentions(team.channel.id, replyId);
    expect(await jobsOf(db, replyId)).toEqual([]);
    await team.asOwner.removeMember(team.channel.id, originalAlpha.id);
    await team.asOwner.removeMember(team.channel.id, originalBeta.id);
    const replacement = await fixture.addAgent(team.channel.id, 'Target');

    expect(
      await new ChannelExecutionRepository(db).recoverReplyMentionDelivery(
        team.channel.id,
        replyId,
      ),
    ).toMatchObject({ state: 'ignored', woke: false });

    expect((await jobsOf(db, replyId)).filter((item) => item.memberId === replacement.id)).toEqual(
      [],
    );
    expect(
      await db
        .select()
        .from(channelAudit)
        .where(
          and(
            eq(channelAudit.channelId, team.channel.id),
            eq(channelAudit.targetId, replacement.id),
            eq(channelAudit.event, 'run_claimed'),
          ),
        ),
    ).toHaveLength(0);
  });

  it('keeps normal delivery idempotent after compensation handles an ambiguous snapshot first', async () => {
    const team = await fixture.createTeamChannel();
    const author = await fixture.addAgent(team.channel.id, 'Author');
    const originalAlpha = await fixture.addAgent(team.channel.id, 'Target');
    const originalBeta = await fixture.addAgent(team.channel.id, 'Target');
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Author investigate',
      mentions: [author.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [job] = await jobsOf(db, request.id);
    const replyId = await publishReply(team.channel.id, job.id, '@Target verify the result');
    await team.asOwner.removeMember(team.channel.id, originalAlpha.id);
    await team.asOwner.removeMember(team.channel.id, originalBeta.id);
    const replacement = await fixture.addAgent(team.channel.id, 'Target');

    expect(
      await new ChannelExecutionRepository(db).recoverReplyMentionDelivery(
        team.channel.id,
        replyId,
      ),
    ).toMatchObject({ state: 'delivered', woke: false });
    await new ChannelExecutionRepository(db).deliverReplyMentions(team.channel.id, replyId);

    expect(await jobsOf(db, replyId)).toEqual([]);
    expect(
      await db
        .select()
        .from(channelAudit)
        .where(
          and(
            eq(channelAudit.channelId, team.channel.id),
            eq(channelAudit.targetId, replacement.id),
            eq(channelAudit.event, 'run_claimed'),
          ),
        ),
    ).toHaveLength(0);
  });

  it.each([
    ['missing', undefined],
    ['damaged', ['not-a-member-id', 42]],
  ])(
    'stops recovery with a %s target snapshot instead of resolving current names',
    async (_, targets) => {
      const team = await fixture.createTeamChannel();
      const author = await fixture.addAgent(team.channel.id, 'Author');
      const original = await fixture.addAgent(team.channel.id, 'Target');
      const request = await team.asOwner.send(team.channel.id, {
        content: '@Author investigate',
        mentions: [author.id],
        requestKey: crypto.randomUUID(),
        routing: 'fallback',
      });
      const [job] = await jobsOf(db, request.id);
      const replyId = await publishReply(team.channel.id, job.id, '@Target verify the result');
      await db
        .update(channelMessages)
        .set({
          metadata: {
            mentionDelivery: 'pending',
            ...(targets && { mentionDeliveryTargets: targets as unknown as string[] }),
          },
        })
        .where(eq(channelMessages.id, replyId));
      await team.asOwner.removeMember(team.channel.id, original.id);
      const replacement = await fixture.addAgent(team.channel.id, 'Target');

      expect(
        await new ChannelExecutionRepository(db).recoverReplyMentionDelivery(
          team.channel.id,
          replyId,
        ),
      ).toMatchObject({ state: 'stopped', woke: false });

      expect(await jobsOf(db, replyId)).toEqual([]);
      expect((await messageById(replyId)).metadata?.mentionDelivery).toBe('stopped');
      expect(
        await db
          .select()
          .from(channelAudit)
          .where(
            and(
              eq(channelAudit.channelId, team.channel.id),
              eq(channelAudit.targetId, replyId),
              eq(channelAudit.event, 'reply_mention_delivery_stopped'),
            ),
          ),
      ).toEqual([
        expect.objectContaining({
          details: expect.objectContaining({
            reason: targets === undefined ? 'missing_target_snapshot' : 'invalid_target_snapshot',
          }),
        }),
      ]);
      expect(
        (await jobsOf(db, replyId)).filter((item) => item.memberId === replacement.id),
      ).toEqual([]);
    },
  );

  it.each([
    ['missing', 'original_request_missing'],
    ['deleted', 'original_request_deleted'],
    ['changed', 'original_request_changed'],
  ] as const)(
    'stops ordinary mention recovery when its original request is %s',
    async (change, reason) => {
      const team = await fixture.createTeamChannel();
      const author = await fixture.addAgent(team.channel.id, 'Author');
      await fixture.addAgent(team.channel.id, 'Target');
      const request = await team.asOwner.send(team.channel.id, {
        content: '@Author investigate',
        mentions: [author.id],
        requestKey: crypto.randomUUID(),
        routing: 'fallback',
      });
      const [job] = await jobsOf(db, request.id);
      const replyId = await publishReply(team.channel.id, job.id, '@Target verify the result');
      const claimsBefore = (
        await db
          .select()
          .from(channelAudit)
          .where(
            and(eq(channelAudit.channelId, team.channel.id), eq(channelAudit.event, 'run_claimed')),
          )
      ).length;

      if (change === 'missing') {
        await db
          .update(channelMessages)
          .set({ replyToId: null })
          .where(eq(channelMessages.id, replyId));
      } else if (change === 'deleted') {
        await db
          .update(channelMessages)
          .set({ metadata: { deletedAt: new Date().toISOString() } })
          .where(eq(channelMessages.id, request.id));
      } else {
        const other = await team.asOwner.send(team.channel.id, {
          content: 'Another request',
          requestKey: crypto.randomUUID(),
          routing: 'fallback',
        });
        await db
          .update(channelMessages)
          .set({ replyToId: other.id })
          .where(eq(channelMessages.id, replyId));
      }

      expect(
        await new ChannelExecutionRepository(db).recoverReplyMentionDelivery(
          team.channel.id,
          replyId,
        ),
      ).toMatchObject({ state: 'stopped', woke: false });

      expect(await jobsOf(db, replyId)).toEqual([]);
      expect((await messageById(replyId)).metadata?.mentionDelivery).toBe('stopped');
      expect(
        await db
          .select()
          .from(channelAudit)
          .where(
            and(
              eq(channelAudit.channelId, team.channel.id),
              eq(channelAudit.targetId, replyId),
              eq(channelAudit.event, 'reply_mention_delivery_stopped'),
            ),
          ),
      ).toEqual([expect.objectContaining({ details: expect.objectContaining({ reason }) })]);
      expect(
        (
          await db
            .select()
            .from(channelAudit)
            .where(
              and(
                eq(channelAudit.channelId, team.channel.id),
                eq(channelAudit.event, 'run_claimed'),
              ),
            )
        ).length,
      ).toBe(claimsBefore);
    },
  );

  it('only re-wakes jobs when the pending reply already has every mention task', async () => {
    const team = await fixture.createTeamChannel();
    const author = await fixture.addAgent(team.channel.id, 'Author');
    const alpha = await fixture.addAgent(team.channel.id, 'Alpha');
    const beta = await fixture.addAgent(team.channel.id, 'Beta');
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Author coordinate',
      mentions: [author.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [job] = await jobsOf(db, request.id);
    const replyId = await publishReply(team.channel.id, job.id, '@Alpha @Beta please check');
    const inserted = await db
      .insert(channelJobs)
      .values(
        [alpha, beta].map((member) => ({
          channelId: team.channel.id,
          memberId: member.id,
          messageId: replyId,
          requesterMemberId: team.owner.id,
        })),
      )
      .returning();

    const result = await new ChannelExecutionRepository(db).recoverReplyMentionDelivery(
      team.channel.id,
      replyId,
    );
    expect(result).toMatchObject({ state: 'existing', woke: true });
    expect((await jobsOf(db, replyId)).map((item) => item.id).sort()).toEqual(
      inserted.map((item) => item.id).sort(),
    );
    expect(await messageById(replyId)).toMatchObject({
      mentions: [alpha.id, beta.id],
      metadata: { mentionDelivery: 'delivered' },
    });
  });

  it('recovers two repair failures, one help, one decision and one recovery without another human message', async () => {
    const team = await fixture.createTeamChannel();
    const root = await team.asOwner.send(team.channel.id, {
      content: 'Thread root',
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const thread = await team.asOwner.createThread(team.channel.id, {
      rootMessageId: root.id,
    });
    const engineer = await fixture.addAgent(team.channel.id, 'Engineer');
    const auditor = await fixture.addAgent(team.channel.id, 'Auditor');
    const lead = await fixture.addAgent(team.channel.id, 'Lead');
    await db
      .update(channels)
      .set({ metadata: { inviterAgentId: lead.agentId, maxMentionHops: 5 } })
      .where(eq(channels.id, team.channel.id));

    const initial = await team.asOwner.send(team.channel.id, {
      content: '@Engineer fix the failing sync',
      mentions: [engineer.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
      threadId: thread.id,
    });
    const [initialJob] = await jobsOf(db, initial.id);

    const firstFailure = await publishReply(
      team.channel.id,
      initialJob.id,
      '@Auditor first repair failed',
    );
    await recoverAcrossRestarts(team.channel.id, firstFailure);
    const [auditJob] = await jobsOf(db, firstFailure);
    expect(auditJob.memberId).toBe(auditor.id);

    const retry = await publishReply(team.channel.id, auditJob.id, '@Engineer retry the repair');
    await recoverAcrossRestarts(team.channel.id, retry);
    const [secondRepairJob] = await jobsOf(db, retry);
    expect(secondRepairJob.memberId).toBe(engineer.id);

    const secondFailure = await publishReply(
      team.channel.id,
      secondRepairJob.id,
      '@Lead two repair attempts failed, decide',
    );
    await recoverAcrossRestarts(team.channel.id, secondFailure);
    const [helpJob] = await jobsOf(db, secondFailure);
    expect(helpJob.memberId).toBe(lead.id);

    const decision = await publishReply(
      team.channel.id,
      helpJob.id,
      '@Engineer recover in the original thread',
    );
    await recoverAcrossRestarts(team.channel.id, decision);
    const [recoveryJob] = await jobsOf(db, decision);
    expect(recoveryJob.memberId).toBe(engineer.id);

    const recovered = await publishReply(
      team.channel.id,
      recoveryJob.id,
      '@Lead recovery completed',
    );
    await recoverAcrossRestarts(team.channel.id, recovered);
    const [finalLeadJob] = await jobsOf(db, recovered);
    expect(finalLeadJob.memberId).toBe(lead.id);
    await publishReply(team.channel.id, finalLeadJob.id, 'Lead acknowledged', false);

    const replies = await Promise.all(
      [firstFailure, retry, secondFailure, decision, recovered].map(messageById),
    );
    expect(replies.map((reply) => reply.metadata?.mentionHops)).toEqual([1, 2, 3, 4, 5]);
    expect(replies.every((reply) => reply.metadata?.mentionDelivery === 'delivered')).toBe(true);
    expect(replies.every((reply) => reply.threadId === thread.id)).toBe(true);

    const allJobs = await db
      .select()
      .from(channelJobs)
      .where(eq(channelJobs.channelId, team.channel.id));
    const claims = await db
      .select()
      .from(channelAudit)
      .where(
        and(eq(channelAudit.channelId, team.channel.id), eq(channelAudit.event, 'run_claimed')),
      );
    expect(allJobs).toHaveLength(6);
    for (const item of allJobs) {
      expect(claims.filter((claim) => claim.targetId === item.id)).toHaveLength(1);
    }
    expect(
      (
        await db
          .select()
          .from(channelMessages)
          .where(eq(channelMessages.channelId, team.channel.id))
      ).filter((message) => message.threadId === thread.id && message.userId === fixture.ownerId),
    ).toHaveLength(1);
    expect(
      await db
        .select()
        .from(channelAudit)
        .where(
          and(
            eq(channelAudit.channelId, team.channel.id),
            eq(channelAudit.event, 'job_recovery_scheduled'),
          ),
        ),
    ).toEqual([]);
  });

  it('auto requeues the same engineer job twice before it actively asks for help', async () => {
    const team = await fixture.createTeamChannel();
    const engineer = await fixture.addAgent(team.channel.id, 'Engineer');
    const lead = await fixture.addAgent(team.channel.id, 'Lead');
    const recovery = new ChannelRecoveryExecutionRepository(db);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-18T00:00:00.000Z'));

    const initial = await team.asOwner.send(team.channel.id, {
      content: '@Engineer fix the failing sync',
      mentions: [engineer.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [engineerJob] = await jobsOf(db, initial.id);
    await execution.claim(team.channel.id, engineerJob.id, lease);
    await execution.accepted(team.channel.id, engineerJob.id);
    await execution.fail(team.channel.id, engineerJob.id, { message: 'first repair failed' });
    await execution.releaseWriter(team.channel.id, engineerJob.id);
    await recovery.scheduleRecovery(team.channel.id, engineerJob.id, {
      delaysMs: [1000],
      failure: { message: 'first repair failed' },
      maxAttempts: 1,
    });

    vi.setSystemTime(new Date(Date.now() + 1000));
    const retried = await execution.claim(team.channel.id, engineerJob.id, lease);
    expect(retried?.job).toMatchObject({
      id: engineerJob.id,
      memberId: engineer.id,
      recoveryAttempt: 1,
    });
    await execution.accepted(team.channel.id, engineerJob.id);
    await execution.saveDraft(
      team.channel.id,
      engineerJob.id,
      '@Lead two repair attempts failed, decide',
    );
    const help = await execution.publish(team.channel.id, engineerJob.id, [], {
      recoverReplyMentions: true,
    });
    await execution.releaseWriter(team.channel.id, engineerJob.id);
    await recoverAcrossRestarts(team.channel.id, help);

    const [helpJob] = await jobsOf(db, help);
    expect(helpJob).toMatchObject({ memberId: lead.id, status: 'queued' });
    await execution.claim(team.channel.id, helpJob.id, lease);
    await execution.accepted(team.channel.id, helpJob.id);
    await execution.saveDraft(team.channel.id, helpJob.id, '@Engineer recover the original thread');
    const decision = await execution.publish(team.channel.id, helpJob.id, [], {
      recoverReplyMentions: true,
    });
    await execution.releaseWriter(team.channel.id, helpJob.id);
    await recoverAcrossRestarts(team.channel.id, decision);

    const [recoveryJob] = await jobsOf(db, decision);
    expect(recoveryJob).toMatchObject({ memberId: engineer.id, status: 'queued' });
    expect(await execution.claim(team.channel.id, recoveryJob.id, lease)).not.toBeNull();

    const allJobs = await db
      .select()
      .from(channelJobs)
      .where(eq(channelJobs.channelId, team.channel.id));
    expect(allJobs).toHaveLength(3);
    const claims = await db
      .select()
      .from(channelAudit)
      .where(
        and(eq(channelAudit.channelId, team.channel.id), eq(channelAudit.event, 'run_claimed')),
      );
    expect(claims.filter((claim) => claim.targetId === engineerJob.id)).toHaveLength(2);
    expect(claims.filter((claim) => claim.targetId === helpJob.id)).toHaveLength(1);
    expect(claims.filter((claim) => claim.targetId === recoveryJob.id)).toHaveLength(1);
    expect(
      (
        await db
          .select()
          .from(channelMessages)
          .where(eq(channelMessages.channelId, team.channel.id))
      ).filter((message) => message.userId === fixture.ownerId),
    ).toHaveLength(1);
  });

  it('reports help from one claimed run after two simulated targeted repair failures', async () => {
    const team = await fixture.createTeamChannel();
    const engineer = await fixture.addAgent(team.channel.id, 'Engineer');
    const lead = await fixture.addAgent(team.channel.id, 'Lead');
    const initial = await team.asOwner.send(team.channel.id, {
      content: '@Engineer fix the failing sync',
      mentions: [engineer.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [engineerJob] = await jobsOf(db, initial.id);
    expect(await execution.claim(team.channel.id, engineerJob.id, lease)).not.toBeNull();
    await execution.accepted(team.channel.id, engineerJob.id);

    // These are deterministic in-test stand-ins for two targeted attempts inside one Agent run.
    const targetedRepairs = [
      { area: 'scheduler', passed: false },
      { area: 'worker', passed: false },
    ];
    expect(targetedRepairs.filter((attempt) => !attempt.passed)).toHaveLength(2);

    await execution.saveDraft(
      team.channel.id,
      engineerJob.id,
      '@Lead both targeted repairs failed, decide',
    );
    const help = await execution.publish(team.channel.id, engineerJob.id, [], {
      recoverReplyMentions: true,
    });
    await execution.releaseWriter(team.channel.id, engineerJob.id);
    await recoverAcrossRestarts(team.channel.id, help);

    const [helpJob] = await jobsOf(db, help);
    expect(helpJob).toMatchObject({ memberId: lead.id, status: 'queued' });
    await execution.claim(team.channel.id, helpJob.id, lease);
    await execution.accepted(team.channel.id, helpJob.id);
    await execution.saveDraft(team.channel.id, helpJob.id, '@Engineer recover the original thread');
    const decision = await execution.publish(team.channel.id, helpJob.id, [], {
      recoverReplyMentions: true,
    });
    await execution.releaseWriter(team.channel.id, helpJob.id);
    await recoverAcrossRestarts(team.channel.id, decision);

    const [recoveryJob] = await jobsOf(db, decision);
    expect(recoveryJob).toMatchObject({ memberId: engineer.id, status: 'queued' });
    expect(await execution.claim(team.channel.id, recoveryJob.id, lease)).not.toBeNull();

    const claims = await db
      .select()
      .from(channelAudit)
      .where(
        and(eq(channelAudit.channelId, team.channel.id), eq(channelAudit.event, 'run_claimed')),
      );
    expect(claims.filter((claim) => claim.targetId === engineerJob.id)).toHaveLength(1);
    expect(claims.filter((claim) => claim.targetId === helpJob.id)).toHaveLength(1);
    expect(claims.filter((claim) => claim.targetId === recoveryJob.id)).toHaveLength(1);
    expect(
      await db
        .select()
        .from(channelAudit)
        .where(
          and(
            eq(channelAudit.channelId, team.channel.id),
            eq(channelAudit.event, 'job_recovery_scheduled'),
          ),
        ),
    ).toEqual([]);
    expect(
      (
        await db
          .select()
          .from(channelMessages)
          .where(eq(channelMessages.channelId, team.channel.id))
      ).filter((message) => message.userId === fixture.ownerId),
    ).toHaveLength(1);
  });

  it('stops pending delivery after cancellation and does not revive it after restart', async () => {
    const team = await fixture.createTeamChannel();
    const author = await fixture.addAgent(team.channel.id, 'Author');
    const target = await fixture.addAgent(team.channel.id, 'Target');
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Author work',
      mentions: [author.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [job] = await jobsOf(db, request.id);
    const replyId = await publishReply(team.channel.id, job.id, '@Target do not run');

    await team.asOwner.stop(team.channel.id, { jobId: job.id });
    expect((await messageById(replyId)).metadata?.mentionDelivery).toBe('stopped');
    expect(
      await new ChannelExecutionRepository(db).recoverReplyMentionDelivery(
        team.channel.id,
        replyId,
      ),
    ).toMatchObject({ state: 'stopped', woke: false });
    expect((await jobsOf(db, replyId)).filter((item) => item.memberId === target.id)).toEqual([]);
  });

  it('does not revive pending delivery after the author is removed or the requester leaves', async () => {
    const removed = await fixture.createTeamChannel();
    const removedAuthor = await fixture.addAgent(removed.channel.id, 'Author');
    const removedTarget = await fixture.addAgent(removed.channel.id, 'Target');
    const removedRequest = await removed.asOwner.send(removed.channel.id, {
      content: '@Author work',
      mentions: [removedAuthor.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [removedJob] = await jobsOf(db, removedRequest.id);
    const removedReply = await publishReply(
      removed.channel.id,
      removedJob.id,
      '@Target should not run',
    );
    await removed.asOwner.removeMember(removed.channel.id, removedAuthor.id);
    expect(
      await new ChannelExecutionRepository(db).recoverReplyMentionDelivery(
        removed.channel.id,
        removedReply,
      ),
    ).toMatchObject({ state: 'stopped', woke: false });
    expect(
      (await jobsOf(db, removedReply)).filter((item) => item.memberId === removedTarget.id),
    ).toEqual([]);
    expect((await messageById(removedReply)).metadata?.mentionDelivery).toBe('stopped');

    const left = await fixture.createTeamChannel();
    const leftAuthor = await fixture.addAgent(left.channel.id, 'Author');
    const leftTarget = await fixture.addAgent(left.channel.id, 'Target');
    const leftRequest = await left.asMember.send(left.channel.id, {
      content: '@Author work',
      mentions: [leftAuthor.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [leftJob] = await jobsOf(db, leftRequest.id);
    const leftReply = await publishReply(left.channel.id, leftJob.id, '@Target should not run');
    await left.asMember.leave(left.channel.id);
    expect(
      await new ChannelExecutionRepository(db).recoverReplyMentionDelivery(
        left.channel.id,
        leftReply,
      ),
    ).toMatchObject({ state: 'stopped', woke: false });
    expect((await jobsOf(db, leftReply)).filter((item) => item.memberId === leftTarget.id)).toEqual(
      [],
    );
  });

  it('does not revive a delivery after its discussion budget is exhausted', async () => {
    const team = await fixture.createTeamChannel();
    const author = await fixture.addAgent(team.channel.id, 'Author');
    const target = await fixture.addAgent(team.channel.id, 'Target');
    await db
      .update(channels)
      .set({ metadata: { maxDiscussionTasks: 1 } })
      .where(eq(channels.id, team.channel.id));
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Author work',
      mentions: [author.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [job] = await jobsOf(db, request.id);
    const replyId = await publishReply(team.channel.id, job.id, '@Target should stop');

    const result = await new ChannelExecutionRepository(db).recoverReplyMentionDelivery(
      team.channel.id,
      replyId,
    );
    expect(result).toMatchObject({ woke: false });
    expect(await messageById(replyId)).toMatchObject({
      mentions: [target.id],
      metadata: { discussionStop: 'tasks', mentionDelivery: 'delivered' },
    });
    expect((await messageById(replyId)).metadata?.mentionDelivery).toBe('delivered');
    expect(await jobsOf(db, replyId)).toEqual([]);
    await new ChannelExecutionRepository(db).recoverReplyMentionDelivery(team.channel.id, replyId);
    expect(await jobsOf(db, replyId)).toEqual([]);
  });

  it('does not revive a stopped thread decision', async () => {
    const team = await fixture.createTeamChannel();
    const root = await team.asOwner.send(team.channel.id, {
      content: 'Decision root',
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const thread = await team.asOwner.createThread(team.channel.id, {
      rootMessageId: root.id,
    });
    const author = await fixture.addAgent(team.channel.id, 'Author');
    const target = await fixture.addAgent(team.channel.id, 'Target');
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Author prepare decision',
      mentions: [author.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
      threadId: thread.id,
    });
    const [job] = await jobsOf(db, request.id);
    const replyId = await publishReply(team.channel.id, job.id, '@Target apply decision');

    await team.asOwner.stop(team.channel.id, { threadId: thread.id });
    expect((await messageById(replyId)).metadata).toMatchObject({
      mentionDelivery: 'stopped',
    });
    expect(
      await new ChannelExecutionRepository(db).recoverReplyMentionDelivery(
        team.channel.id,
        replyId,
      ),
    ).toMatchObject({ woke: false });
    expect((await jobsOf(db, replyId)).filter((item) => item.memberId === target.id)).toEqual([]);
    expect(
      (await db.select().from(channelThreads).where(eq(channelThreads.id, thread.id)))[0],
    ).toMatchObject({ status: 'active' });
  });

  it('does not revive a decision after its thread is archived', async () => {
    const team = await fixture.createTeamChannel();
    const root = await team.asOwner.send(team.channel.id, {
      content: 'Decision root',
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const thread = await team.asOwner.createThread(team.channel.id, {
      rootMessageId: root.id,
    });
    const author = await fixture.addAgent(team.channel.id, 'Author');
    const target = await fixture.addAgent(team.channel.id, 'Target');
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Author prepare decision',
      mentions: [author.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
      threadId: thread.id,
    });
    const [job] = await jobsOf(db, request.id);
    const replyId = await publishReply(team.channel.id, job.id, '@Target apply decision');

    await team.asOwner.archiveThread(team.channel.id, thread.id);

    expect((await messageById(replyId)).metadata?.mentionDelivery).toBe('stopped');
    expect(
      await new ChannelExecutionRepository(db).recoverReplyMentionDelivery(
        team.channel.id,
        replyId,
      ),
    ).toMatchObject({ state: 'stopped', woke: false });
    expect((await jobsOf(db, replyId)).filter((item) => item.memberId === target.id)).toEqual([]);
  });
});
