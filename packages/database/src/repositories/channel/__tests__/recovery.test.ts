// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  agentOperations,
  channelJobs,
  channelMessages,
  channelThreads,
  channels,
} from '../../../schemas';
import { ChannelExecutionRepository } from '..';
import {
  ChannelRecoveryExecutionRepository,
  ChannelRecoveryRepository,
} from '../recoveryRepository';
import { createChannelFixture, deviceConfig, jobById, jobsOf, lease } from './testUtils';

const db = await getTestDB();
const fixture = createChannelFixture(db, 'channel-job-recovery');
const execution = new ChannelExecutionRepository(db);
const recovery = new ChannelRecoveryExecutionRepository(db);
const ownerRecovery = new ChannelRecoveryRepository(db, fixture.ownerId, fixture.workspaceId);
const memberRecovery = new ChannelRecoveryRepository(db, fixture.memberId, fixture.workspaceId);

beforeEach(fixture.setup);
afterEach(fixture.cleanup);

const failure = {
  errorMessage: 'stream disconnected before completion',
  errorType: 'ProviderStreamInterrupted',
  kind: 'network' as const,
};

const policy = { delaysMs: [15_000, 60_000, 180_000], failure, maxAttempts: 3 };

/** A claimed, accepted reply that ended in a recoverable error and has released its writer. */
const interruptedReply = async (
  config = deviceConfig('/workspace/app'),
  { released = true }: { released?: boolean } = {},
) => {
  const team = await fixture.createTeamChannel();
  const agent = await fixture.addAgent(team.channel.id, 'Coder', config);
  const request = await team.asOwner.send(team.channel.id, {
    content: 'Fix the streaming issue',
    mentions: [agent.id],
    requestKey: crypto.randomUUID(),
    routing: 'fallback',
  });
  const [queued] = await jobsOf(db, request.id);
  const claim = await execution.claim(team.channel.id, queued.id, lease);
  await execution.accepted(team.channel.id, queued.id);
  await db
    .update(agentOperations)
    .set({ error: failure, status: 'error' })
    .where(eq(agentOperations.id, claim!.job.operationId!));
  await execution.fail(team.channel.id, queued.id, {
    message: 'Agent execution ended without a reply',
  });
  if (released) await execution.releaseWriter(team.channel.id, queued.id);
  return { ...team, agent, original: claim!.job, request };
};

const failAgain = async (channelId: string, jobId: string) => {
  const claim = await execution.claim(channelId, jobId, lease);
  expect(claim?.job.status).toBe('running');
  await execution.accepted(channelId, jobId);
  await execution.fail(channelId, jobId, { message: 'Agent execution ended without a reply' });
  await execution.releaseWriter(channelId, jobId);
  return claim!;
};

/** Makes a scheduled recovery with `delayMs` already due without changing its persisted state. */
const dueAt = (delayMs = 15_000) => new Date(Date.now() - delayMs - 1000);

describe('Bounded automatic Channel recovery', () => {
  it('persists the delay and resumes the original conversation and environment', async () => {
    const { channel, original } = await interruptedReply();

    const scheduled = await recovery.scheduleRecovery(channel.id, original.id, {
      ...policy,
      now: dueAt(),
    });
    expect(scheduled).toMatchObject({
      attempt: 1,
      delayMs: 15_000,
      state: 'scheduled',
      job: {
        deviceId: original.deviceId,
        executionConfig: original.executionConfig,
        operationId: null,
        recoveryState: 'scheduled',
        status: 'queued',
        topicId: original.topicId,
        workingDirectory: original.workingDirectory,
      },
    });

    // A new repository instance represents a worker process reading the persisted schedule.
    const restarted = new ChannelExecutionRepository(db);
    const claim = await restarted.claim(channel.id, original.id, lease);
    expect(claim?.job).toMatchObject({
      deviceId: original.deviceId,
      executionConfig: original.executionConfig,
      recoveryAttempt: 1,
      recoveryLastAttemptAt: expect.any(Date),
      recoveryNextAt: null,
      recoveryState: 'active',
      topicId: original.topicId,
      workingDirectory: original.workingDirectory,
    });
    expect(claim?.topic.id).toBe(original.topicId);
    expect(claim?.job.operationId).not.toBe(original.operationId);
  });

  it('does not claim before the persisted retry time', async () => {
    const { channel, original } = await interruptedReply();
    await recovery.scheduleRecovery(channel.id, original.id, {
      ...policy,
      now: new Date(),
    });

    expect(await execution.claim(channel.id, original.id, lease)).toBeNull();
    expect(await jobById(db, original.id)).toMatchObject({
      recoveryAttempt: 1,
      recoveryState: 'scheduled',
      status: 'queued',
    });
  });

  it('keeps recovery intent durable if the process stops before writer release completes', async () => {
    const { channel, original } = await interruptedReply(undefined, { released: false });

    const scheduled = await recovery.scheduleRecovery(channel.id, original.id, {
      ...policy,
      now: new Date(),
    });
    expect(scheduled).toMatchObject({
      state: 'scheduled',
      job: {
        operationId: original.operationId,
        recoveryAttempt: 1,
        recoveryNextAt: expect.any(Date),
        recoveryState: 'scheduled',
        status: 'failed',
        writerHeld: true,
      },
    });
    expect(
      await recovery.scheduleRecovery(channel.id, original.id, {
        ...policy,
        now: new Date(),
      }),
    ).toEqual({ reason: 'already_scheduled', state: 'skipped' });

    // This is the transaction a restarted worker performs after confirming the old process is
    // gone. No second failure report is needed to make the saved recovery claimable.
    await execution.releaseWriter(channel.id, original.id);
    expect(await jobById(db, original.id)).toMatchObject({
      operationId: null,
      recoveryAttempt: 1,
      recoveryState: 'scheduled',
      status: 'queued',
      writerHeld: false,
    });
  });

  it('lets a person stop recovery saved while the old writer is still held', async () => {
    const { asOwner, channel, original } = await interruptedReply(undefined, {
      released: false,
    });
    await recovery.scheduleRecovery(channel.id, original.id, policy);

    await asOwner.stop(channel.id, { jobId: original.id });
    expect(await jobById(db, original.id)).toMatchObject({
      recoveryNextAt: null,
      recoveryState: 'stopped',
      recoveryStoppedAt: expect.any(Date),
    });

    await execution.releaseWriter(channel.id, original.id);
    expect(await jobById(db, original.id)).toMatchObject({
      recoveryNextAt: null,
      recoveryState: 'stopped',
      status: 'failed',
      writerHeld: false,
    });
    expect(await execution.claim(channel.id, original.id, lease)).toBeNull();
  });

  it('persists permanent failure of a retry before the commander can be woken', async () => {
    const { channel, original } = await interruptedReply(undefined, { released: false });
    const commander = await fixture.addAgent(channel.id, 'Commander');
    await db
      .update(channels)
      .set({ metadata: { inviterAgentId: commander.agentId } })
      .where(eq(channels.id, channel.id));
    await db
      .update(channelJobs)
      .set({ recoveryAttempt: 1, recoveryMaxAttempts: 3, recoveryState: 'active' })
      .where(eq(channelJobs.id, original.id));

    await expect(
      recovery.exhaustRecovery(channel.id, original.id, { failure, maxAttempts: 3 }),
    ).resolves.toMatchObject({ changed: true });
    await expect(
      recovery.notifyRecoveryCommander(channel.id, original.id, { automatic: true }),
    ).resolves.toMatchObject({ reason: 'ineligible', notified: false });

    await execution.releaseWriter(channel.id, original.id);
    await expect(
      recovery.notifyRecoveryCommander(channel.id, original.id, { automatic: true }),
    ).resolves.toMatchObject({ notified: true });
  });

  it('recovers ordinary Channel Threads in their original branch', async () => {
    const team = await fixture.createTeamChannel();
    const agent = await fixture.addAgent(team.channel.id, 'Coder');
    const root = await team.asOwner.send(team.channel.id, {
      content: 'Root topic',
      mentions: [team.member.id],
      requestKey: crypto.randomUUID(),
      routing: 'decision',
    });
    const thread = await team.asOwner.createThread(team.channel.id, { rootMessageId: root.id });
    const request = await team.asOwner.send(team.channel.id, {
      content: 'Continue here',
      mentions: [agent.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
      threadId: thread.id,
    });
    const [queued] = await jobsOf(db, request.id);
    const original = (await execution.claim(team.channel.id, queued.id, lease))!.job;
    await execution.accepted(team.channel.id, queued.id);
    await execution.fail(team.channel.id, queued.id, { message: 'stream disconnected' });
    await execution.releaseWriter(team.channel.id, queued.id);
    await recovery.scheduleRecovery(team.channel.id, queued.id, {
      ...policy,
      now: dueAt(),
    });

    const recovered = (await execution.claim(team.channel.id, queued.id, lease))!.job;
    expect(recovered).toMatchObject({
      executionConfig: original.executionConfig,
      threadId: thread.id,
      topicId: original.topicId,
    });
  });

  it('serializes competing schedulers into one queued attempt', async () => {
    const { channel, original } = await interruptedReply();

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        recovery.scheduleRecovery(channel.id, original.id, {
          ...policy,
          now: dueAt(),
        }),
      ),
    );

    expect(results.filter((result) => result.state === 'scheduled')).toHaveLength(1);
    expect(results.filter((result) => result.state === 'skipped')).toHaveLength(4);
    expect(await jobById(db, original.id)).toMatchObject({
      recoveryAttempt: 1,
      recoveryState: 'scheduled',
      status: 'queued',
    });
  });

  it('stops after three delayed attempts and wakes one commander idempotently', async () => {
    const { channel, original } = await interruptedReply();
    const commander = await fixture.addAgent(channel.id, 'Commander');
    await db
      .update(channels)
      .set({ metadata: { inviterAgentId: commander.agentId } })
      .where(eq(channels.id, channel.id));

    for (let attempt = 1; attempt <= 3; attempt++) {
      const scheduled = await recovery.scheduleRecovery(channel.id, original.id, {
        ...policy,
        now: dueAt(policy.delaysMs[attempt - 1]),
      });
      expect(scheduled).toMatchObject({ attempt, state: 'scheduled' });
      if (attempt === 1) {
        await expect(
          recovery.notifyRecoveryCommander(channel.id, original.id, { automatic: true }),
        ).resolves.toMatchObject({ notified: false, reason: 'ineligible' });
      }
      await failAgain(channel.id, original.id);
    }

    expect(
      await recovery.scheduleRecovery(channel.id, original.id, {
        ...policy,
        now: new Date(),
      }),
    ).toMatchObject({ attempt: 3, state: 'exhausted' });
    expect(await jobById(db, original.id)).toMatchObject({
      recoveryAttempt: 3,
      recoveryExhaustedAt: expect.any(Date),
      recoveryNextAt: null,
      recoveryState: 'exhausted',
      status: 'failed',
    });

    const first = await recovery.notifyRecoveryCommander(channel.id, original.id, {
      automatic: true,
    });
    const repeated = await recovery.notifyRecoveryCommander(channel.id, original.id, {
      automatic: true,
    });
    expect(first).toMatchObject({ commanderMemberId: commander.id, notified: true });
    expect(repeated).toMatchObject({ notified: false, reason: 'already_notified' });

    const notices = (
      await db.select().from(channelMessages).where(eq(channelMessages.channelId, channel.id))
    ).filter((message) => message.metadata?.recoveryNotice);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      mentions: [commander.id],
      metadata: {
        recoveryNotice: {
          attempt: 3,
          automatic: true,
          jobId: original.id,
        },
      },
    });

    // A notice is an ordinary delivery for the commander, so it has its own job.
    expect((await jobsOf(db, notices[0].id)).map((job) => job.memberId)).toEqual([commander.id]);

    // Admin bypasses the requester check when acting on another member's reply.
    await expect(ownerRecovery.stopRecovery(channel.id, original.id)).resolves.toMatchObject({
      recoveryState: 'stopped',
    });
  });

  it('lets requester or admin stop and continue, preserving saved settings', async () => {
    const { channel, original } = await interruptedReply();
    await recovery.scheduleRecovery(channel.id, original.id, policy);

    await expect(memberRecovery.stopRecovery(channel.id, original.id)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(await ownerRecovery.stopRecovery(channel.id, original.id)).toMatchObject({
      executionConfig: original.executionConfig,
      recoveryNextAt: null,
      recoveryState: 'stopped',
      status: 'failed',
    });

    const continued = await ownerRecovery.continueRecovery(channel.id, original.id);
    expect(continued).toMatchObject({
      deviceId: original.deviceId,
      executionConfig: original.executionConfig,
      recoveryNextAt: null,
      recoveryState: 'scheduled',
      status: 'queued',
      topicId: original.topicId,
      workingDirectory: original.workingDirectory,
    });
    expect((await execution.claim(channel.id, original.id, lease))?.topic.id).toBe(
      original.topicId,
    );
  });

  it('marks a recovered reply successful and lets its mentions continue normally', async () => {
    const { channel, original } = await interruptedReply();
    const reviewer = await fixture.addAgent(channel.id, 'Reviewer');
    await recovery.scheduleRecovery(channel.id, original.id, {
      ...policy,
      now: dueAt(),
    });
    await execution.claim(channel.id, original.id, lease);
    await execution.accepted(channel.id, original.id);
    await execution.saveDraft(
      channel.id,
      original.id,
      '@Reviewer the recovered reply is ready for review',
    );

    const replyId = await execution.publish(channel.id, original.id);
    await execution.releaseWriter(channel.id, original.id);
    await execution.deliverReplyMentions(channel.id, replyId);

    expect(await jobById(db, original.id)).toMatchObject({
      publishedMessageId: replyId,
      recoveryNextAt: null,
      recoveryState: 'succeeded',
      status: 'completed',
    });
    expect((await jobsOf(db, replyId)).map((job) => job.memberId)).toEqual([reviewer.id]);
  });

  it('does not let a failed recovery notice wake itself again', async () => {
    const { channel, original, request } = await interruptedReply();
    await db
      .update(channelMessages)
      .set({
        metadata: {
          recoveryNotice: {
            attempt: 3,
            automatic: true,
            jobId: 'original-recovery',
          },
        },
      })
      .where(eq(channelMessages.id, request.id));
    await db
      .update(channelJobs)
      .set({
        recoveryAttempt: 3,
        recoveryMaxAttempts: 3,
        recoveryState: 'exhausted',
        status: 'failed',
      })
      .where(eq(channelJobs.id, original.id));

    await expect(recovery.notifyRecoveryCommander(channel.id, original.id)).resolves.toMatchObject({
      notified: false,
      reason: 'nested_notice',
    });
    await expect(
      recovery.notifyRecoveryCommander(channel.id, original.id, { automatic: true }),
    ).resolves.toMatchObject({ notified: false, reason: 'nested_notice' });
    const notices = (
      await db.select().from(channelMessages).where(eq(channelMessages.channelId, channel.id))
    ).filter((message) => message.requestKey?.startsWith('recovery-commander:'));
    expect(notices).toEqual([]);
  });

  it('recovers a project Thread without losing its worktree or task stage', async () => {
    const team = await fixture.createTeamChannel();
    const lead = await fixture.addAgent(team.channel.id, 'Lead');
    await fixture.addAgent(team.channel.id, 'Codex工程师');
    await fixture.addAgent(team.channel.id, 'Codex审计官');
    await db
      .update(channels)
      .set({ metadata: { coordinatorAgentId: lead.agentId, inviterAgentId: lead.agentId } })
      .where(eq(channels.id, team.channel.id));
    const request = await team.asOwner.send(team.channel.id, {
      content: '【项目：Recovery】 continue the migration',
      mentions: [lead.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [queued] = await jobsOf(db, request.id);
    const original = (await execution.claim(team.channel.id, queued.id, lease))!.job;
    expect(original.threadId).toBeTruthy();
    expect(original.manifest?.projectStage).toBeTruthy();
    await execution.accepted(team.channel.id, queued.id);
    await execution.fail(team.channel.id, queued.id, { message: 'stream disconnected' });
    await execution.releaseWriter(team.channel.id, queued.id);

    const [failedThread] = await db
      .select()
      .from(channelThreads)
      .where(eq(channelThreads.id, original.threadId!));
    expect(failedThread.metadata?.projectTask?.stage).toBe('failed');

    await recovery.scheduleRecovery(team.channel.id, queued.id, {
      ...policy,
      now: dueAt(),
    });
    const recovered = (await execution.claim(team.channel.id, queued.id, lease))!.job;
    const [thread] = await db
      .select()
      .from(channelThreads)
      .where(eq(channelThreads.id, original.threadId!));

    expect(recovered).toMatchObject({
      executionConfig: original.executionConfig,
      threadId: original.threadId,
      topicId: original.topicId,
      workingDirectory: original.workingDirectory,
    });
    expect(thread.metadata?.projectTask?.stage).toBe(original.manifest?.projectStage);
  });
});
