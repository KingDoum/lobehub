// @vitest-environment node
import { and, eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  agents,
  channelAudit,
  channelMembers,
  channelMessages,
  channels,
  channelThreads,
} from '../../../schemas';
import { ChannelExecutionRepository, ChannelRepository } from '..';
import {
  ChannelRecoveryExecutionRepository,
  ChannelRecoveryRepository,
} from '../recoveryRepository';
import {
  createChannelFixture,
  deviceConfig,
  jobById,
  jobsOf,
  lease,
  nativeConfig,
} from './testUtils';

const db = await getTestDB();
const fixture = createChannelFixture(db, 'channel-handoff-recovery-phase-a');
const execution = new ChannelExecutionRepository(db);
const recovery = new ChannelRecoveryExecutionRepository(db);

const BASE_TIME = new Date('2026-12-18T02:00:00.000Z');
const failure = {
  errorMessage: 'stream disconnected before completion',
  errorType: 'ProviderStreamInterrupted',
  kind: 'network' as const,
};
const policy = (maxAttempts: number) => ({
  delaysMs: [15_000, 60_000],
  failure,
  maxAttempts,
});

const at = (offsetMs: number) => vi.setSystemTime(new Date(BASE_TIME.getTime() + offsetMs));

const audits = (channelId: string, event?: string) =>
  db
    .select()
    .from(channelAudit)
    .where(
      and(eq(channelAudit.channelId, channelId), event ? eq(channelAudit.event, event) : undefined),
    );

const recoveryNotices = (channelId: string) =>
  db
    .select()
    .from(channelMessages)
    .where(and(eq(channelMessages.channelId, channelId), isNull(channelMessages.threadId)))
    .then((rows) => rows.filter((row) => row.requestKey?.startsWith('recovery-commander:')));

const auditRecorder = (channelId: string) => {
  const seen = new Set<string>();
  const rows: Array<{ at: Date; event: string; step: string; targetId: string }> = [];
  return {
    capture: async (step: string) => {
      const fresh = (await audits(channelId)).filter((row) => !seen.has(row.id));
      for (const row of fresh) seen.add(row.id);
      fresh.sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.event.localeCompare(b.event),
      );
      rows.push(
        ...fresh.map((row) => ({
          at: row.createdAt,
          event: row.event,
          step,
          targetId: row.targetId,
        })),
      );
    },
    rows,
  };
};

const ordinarySetup = async (workerConfig = nativeConfig) => {
  const team = await fixture.createTeamChannel();
  const worker = await fixture.addAgent(team.channel.id, 'Worker', workerConfig);
  const commander = await fixture.addAgent(team.channel.id, 'Commander');
  await db
    .update(channels)
    .set({ metadata: { inviterAgentId: commander.agentId } })
    .where(eq(channels.id, team.channel.id));
  const request = await team.asOwner.send(team.channel.id, {
    content: 'Fix the failing synchronization',
    mentions: [worker.id],
    requestKey: crypto.randomUUID(),
    routing: 'fallback',
  });
  const [queued] = await jobsOf(db, request.id);
  return { ...team, commander, queued, request, worker };
};

const claimAndFail = async (channelId: string, jobId: string) => {
  const claim = (await execution.claim(channelId, jobId, lease))!;
  await execution.accepted(channelId, jobId);
  await execution.fail(channelId, jobId, { message: 'Agent execution ended without a reply' });
  await execution.releaseWriter(channelId, jobId);
  return claim;
};

beforeEach(async () => {
  await fixture.setup();
});

afterEach(async () => {
  await fixture.cleanup();
  vi.useRealTimers();
});

describe('Phase A: Channel handoff recovery', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(BASE_TIME);
  });

  it('records two failures, one help request, no agent decision binding, and one manual resume', async () => {
    const { channel, commander, queued, worker } = await ordinarySetup(deviceConfig('/repo'));
    const ownerRecovery = new ChannelRecoveryRepository(db, fixture.ownerId, fixture.workspaceId);
    const persisted = auditRecorder(channel.id);
    await persisted.capture('request');

    const first = (await execution.claim(channel.id, queued.id, lease))!;
    await persisted.capture('claim:1');
    expect(first.job).toMatchObject({ recoveryAttempt: 0, status: 'running' });

    await execution.accepted(channel.id, queued.id);
    await execution.fail(channel.id, queued.id, { message: 'first stream interruption' });
    await execution.releaseWriter(channel.id, queued.id);
    await persisted.capture('failure:1');
    const firstSchedule = await recovery.scheduleRecovery(channel.id, queued.id, policy(1));
    await persisted.capture('schedule:1');
    expect(firstSchedule).toMatchObject({
      attempt: 1,
      delayMs: 15_000,
      state: 'scheduled',
      job: { recoveryNextAt: new Date(BASE_TIME.getTime() + 15_000), status: 'queued' },
    });
    expect(await recoveryNotices(channel.id)).toHaveLength(0);

    at(14_999);
    expect(await execution.claim(channel.id, queued.id, lease)).toBeNull();
    at(15_000);
    const second = (await execution.claim(channel.id, queued.id, lease))!;
    await persisted.capture('claim:2');
    expect(second.job).toMatchObject({
      recoveryAttempt: 1,
      recoveryState: 'active',
      status: 'running',
    });

    await execution.accepted(channel.id, queued.id);
    await execution.fail(channel.id, queued.id, { message: 'second stream interruption' });
    await execution.releaseWriter(channel.id, queued.id);
    await persisted.capture('failure:2');
    const exhausted = await recovery.scheduleRecovery(channel.id, queued.id, policy(1));
    await persisted.capture('exhausted');
    expect(exhausted).toMatchObject({
      attempt: 1,
      commanderNotified: true,
      state: 'exhausted',
    });

    const notices = await recoveryNotices(channel.id);
    expect(notices).toHaveLength(1);
    await persisted.capture('help');
    expect(notices[0]).toMatchObject({
      mentions: [commander.id],
      metadata: { recoveryNotice: { attempt: 1, automatic: true, jobId: queued.id } },
      threadId: null,
    });
    const [noticeJob] = await jobsOf(db, notices[0].id);
    expect(noticeJob).toMatchObject({ memberId: commander.id, threadId: null });

    const coordinatorClaim = (await execution.claim(channel.id, noticeJob.id, lease))!;
    await persisted.capture('help:claim');
    expect(coordinatorClaim.job.memberId).toBe(commander.id);
    await execution.accepted(channel.id, noticeJob.id);
    await execution.saveDraft(channel.id, noticeJob.id, '@Worker resume the original job');
    const decision = await execution.publish(channel.id, noticeJob.id);
    await execution.releaseWriter(channel.id, noticeJob.id);
    await execution.deliverReplyMentions(channel.id, decision);
    await persisted.capture('decision:publish');

    // A coordinator's ordinary reply starts a fresh job on that reply. It does not resume the
    // exhausted job or bind a decision to the original work.
    expect(await jobById(db, queued.id)).toMatchObject({
      recoveryAttempt: 1,
      recoveryState: 'exhausted',
      status: 'failed',
    });
    const [decisionJob] = await jobsOf(db, decision);
    expect(decisionJob).toMatchObject({
      memberId: worker.id,
      recoveryAttempt: 0,
      threadId: null,
    });
    expect(decisionJob.id).not.toBe(queued.id);

    // Both the decision-created task and a resumed original task can exist. Execute the first
    // while holding its writer, then prove the second cannot enter the same work directory.
    const decisionClaim = await execution.claim(channel.id, decisionJob.id, lease);
    expect(decisionClaim?.job).toMatchObject({
      deviceId: 'device-1',
      status: 'running',
      workingDirectory: '/repo',
      writerHeld: true,
    });
    await persisted.capture('decision:claim');
    await ownerRecovery.continueRecovery(channel.id, queued.id);
    expect(await execution.claim(channel.id, queued.id, lease)).toBeNull();
    expect(await jobById(db, queued.id)).toMatchObject({
      blockedCode: 'member_busy',
      status: 'queued',
      writerHeld: false,
    });
    await persisted.capture('resume:blocked');

    await execution.accepted(channel.id, decisionJob.id);
    await execution.saveDraft(channel.id, decisionJob.id, 'Decision task completed');
    await execution.publish(channel.id, decisionJob.id);
    await execution.releaseWriter(channel.id, decisionJob.id);
    await persisted.capture('decision:complete');

    const resumed = await Promise.all(
      Array.from({ length: 5 }, () => execution.claim(channel.id, queued.id, lease)),
    );
    const winners = resumed.filter(Boolean);
    expect(winners).toHaveLength(1);
    await persisted.capture('claim:resumed');
    expect(winners[0]!.job).toMatchObject({
      recoveryAttempt: 1,
      recoveryState: 'active',
      status: 'running',
    });

    await execution.accepted(channel.id, queued.id);
    await execution.saveDraft(channel.id, queued.id, 'Recovered result');
    await execution.publish(channel.id, queued.id);
    await execution.releaseWriter(channel.id, queued.id);
    await persisted.capture('publish:resumed');

    expect([...new Set(persisted.rows.map(({ step }) => step))]).toEqual([
      'request',
      'claim:1',
      'failure:1',
      'schedule:1',
      'claim:2',
      'failure:2',
      'exhausted',
      'help:claim',
      'decision:publish',
      'decision:claim',
      'resume:blocked',
      'decision:complete',
      'claim:resumed',
      'publish:resumed',
    ]);
    expect(persisted.rows.every((row) => row.at instanceof Date)).toBe(true);
    expect(
      persisted.rows.every(
        (row, index) => index === 0 || row.at.getTime() >= persisted.rows[index - 1].at.getTime(),
      ),
    ).toBe(true);
    expect(
      persisted.rows
        .filter(({ targetId }) => targetId === decisionJob.id)
        .filter(({ event }) => event === 'run_claimed'),
    ).toHaveLength(1);
    expect(
      persisted.rows
        .filter(({ targetId }) => targetId === queued.id)
        .filter(({ event }) => event === 'run_claimed'),
    ).toHaveLength(3);
    expect(await jobsOf(db, decision)).toEqual([
      expect.objectContaining({
        id: decisionJob.id,
        publishedMessageId: expect.any(String),
        status: 'completed',
        writerHeld: false,
      }),
    ]);
    expect(await audits(channel.id, 'job_recovery_commander_notified')).toHaveLength(1);
    expect(await audits(channel.id, 'job_recovery_exhausted')).toHaveLength(1);
    expect(await audits(channel.id, 'job_recovery_continued')).toHaveLength(1);
    expect(await jobById(db, queued.id)).toMatchObject({
      recoveryState: 'succeeded',
      status: 'completed',
    });
  });

  it('continues the original project thread after two published repair failures, help and decision', async () => {
    const team = await fixture.createTeamChannel();
    const lead = await fixture.addAgent(team.channel.id, 'Lead');
    const engineer = await fixture.addAgent(team.channel.id, 'Codex工程师', deviceConfig('/repo'));
    await fixture.addAgent(team.channel.id, 'Codex审计官');
    await db
      .update(channels)
      .set({ metadata: { coordinatorAgentId: lead.agentId, inviterAgentId: lead.agentId } })
      .where(eq(channels.id, team.channel.id));
    const persisted = auditRecorder(team.channel.id);

    const request = await team.asOwner.send(team.channel.id, {
      content: '@Lead 【项目：ActiveHandoff】 fix the synchronization',
      mentions: [lead.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [leadJob] = await jobsOf(db, request.id);
    await execution.claim(team.channel.id, leadJob.id, lease);
    await execution.accepted(team.channel.id, leadJob.id);
    await execution.saveDraft(
      team.channel.id,
      leadJob.id,
      '【派单】 @Codex工程师 implement the fix',
    );
    const handoff = await execution.publish(team.channel.id, leadJob.id);
    await execution.releaseWriter(team.channel.id, leadJob.id);
    await execution.deliverReplyMentions(team.channel.id, handoff);
    const [firstRepair] = await jobsOf(db, handoff);

    expect(await execution.claim(team.channel.id, firstRepair.id, lease)).toBeNull();
    const candidate = await execution.worktreeCandidate(team.channel.id, firstRepair.id);
    await execution.assignWorktree(
      team.channel.id,
      candidate!,
      '/worktrees/channel-handoff-active',
    );
    const firstClaim = await execution.claim(team.channel.id, firstRepair.id, lease);
    expect(firstClaim?.job).toMatchObject({
      threadId: candidate?.threadId,
      workingDirectory: '/worktrees/channel-handoff-active',
    });
    const threadId = firstClaim!.job.threadId!;
    const worktreeBranch = firstClaim!.job.executionConfig?.worktreeBranch;
    await execution.accepted(team.channel.id, firstRepair.id);
    await execution.saveDraft(team.channel.id, firstRepair.id, '修复失败：第 1 次，根因仍未定位');
    const firstFailure = await execution.publish(team.channel.id, firstRepair.id);
    await execution.releaseWriter(team.channel.id, firstRepair.id);
    await execution.deliverReplyMentions(team.channel.id, firstFailure);
    await persisted.capture('failure:1:publish');
    expect(await jobsOf(db, firstFailure)).toEqual([]);

    const followUp = await team.asOwner.send(team.channel.id, {
      content: '@Codex工程师 继续修复',
      mentions: [engineer.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
      threadId,
    });
    const [secondRepair] = await jobsOf(db, followUp.id);
    const secondClaim = await execution.claim(team.channel.id, secondRepair.id, lease);
    expect(secondClaim?.job).toMatchObject({
      executionConfig: { worktreeBranch },
      threadId,
      workingDirectory: '/worktrees/channel-handoff-active',
    });
    await execution.accepted(team.channel.id, secondRepair.id);
    await execution.saveDraft(team.channel.id, secondRepair.id, '@Lead 连续两次修复失败，请裁决');
    const help = await execution.publish(team.channel.id, secondRepair.id);
    await execution.releaseWriter(team.channel.id, secondRepair.id);
    await execution.deliverReplyMentions(team.channel.id, help);
    await persisted.capture('failure:2:help');

    const helpJobs = await jobsOf(db, help);
    expect(helpJobs).toEqual([
      expect.objectContaining({ memberId: lead.id, threadId, recoveryAttempt: 0 }),
    ]);
    const helpJob = helpJobs[0];
    const helpClaim = await execution.claim(team.channel.id, helpJob.id, lease);
    expect(helpClaim?.job.memberId).toBe(lead.id);
    await execution.accepted(team.channel.id, helpJob.id);
    await execution.saveDraft(team.channel.id, helpJob.id, '@Codex工程师 按方案 A 在原线程继续');
    const decision = await execution.publish(team.channel.id, helpJob.id);
    await execution.releaseWriter(team.channel.id, helpJob.id);
    await execution.deliverReplyMentions(team.channel.id, decision);
    await persisted.capture('decision:publish');

    const decisionJobs = await jobsOf(db, decision);
    expect(decisionJobs).toEqual([
      expect.objectContaining({ memberId: engineer.id, threadId, recoveryAttempt: 0 }),
    ]);
    const decisionJob = decisionJobs[0];

    const parallelRequest = await team.asOwner.send(team.channel.id, {
      content: '@Codex工程师 复查同一个工作树',
      mentions: [engineer.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
      threadId,
    });
    const [parallelJob] = await jobsOf(db, parallelRequest.id);
    const decisionClaim = await execution.claim(team.channel.id, decisionJob.id, lease);
    expect(decisionClaim?.job).toMatchObject({
      executionConfig: { worktreeBranch },
      threadId,
      workingDirectory: '/worktrees/channel-handoff-active',
      writerHeld: true,
    });
    await persisted.capture('decision:claim');

    expect(await execution.claim(team.channel.id, parallelJob.id, lease)).toBeNull();
    expect(await jobById(db, parallelJob.id)).toMatchObject({
      blockedCode: 'member_busy',
      writerHeld: false,
    });
    await persisted.capture('parallel:blocked');
    await execution.accepted(team.channel.id, decisionJob.id);
    await execution.saveDraft(team.channel.id, decisionJob.id, '方案 A 已完成');
    const decisionResult = await execution.publish(team.channel.id, decisionJob.id);
    await execution.releaseWriter(team.channel.id, decisionJob.id);
    await persisted.capture('decision:complete');

    const parallelClaim = await execution.claim(team.channel.id, parallelJob.id, lease);
    expect(parallelClaim?.job).toMatchObject({
      executionConfig: { worktreeBranch },
      threadId,
      workingDirectory: '/worktrees/channel-handoff-active',
      writerHeld: true,
    });
    await execution.accepted(team.channel.id, parallelJob.id);
    await execution.saveDraft(team.channel.id, parallelJob.id, '复查完成');
    const parallelResult = await execution.publish(team.channel.id, parallelJob.id);
    await execution.releaseWriter(team.channel.id, parallelJob.id);
    await persisted.capture('parallel:complete');

    for (const jobId of [
      firstRepair.id,
      secondRepair.id,
      helpJob.id,
      decisionJob.id,
      parallelJob.id,
    ]) {
      expect(
        (await audits(team.channel.id, 'run_claimed')).filter((row) => row.targetId === jobId),
      ).toHaveLength(1);
    }
    expect(await audits(team.channel.id, 'execution_failed')).toEqual([]);
    expect(await audits(team.channel.id, 'job_recovery_scheduled')).toEqual([]);
    expect(await recoveryNotices(team.channel.id)).toEqual([]);
    expect(decisionResult).not.toBe(parallelResult);
    expect(
      [...new Set(persisted.rows.map(({ step }) => step))].filter((step) =>
        [
          'failure:1:publish',
          'failure:2:help',
          'decision:publish',
          'decision:claim',
          'parallel:blocked',
          'decision:complete',
          'parallel:complete',
        ].includes(step),
      ),
    ).toEqual([
      'failure:1:publish',
      'failure:2:help',
      'decision:publish',
      'decision:claim',
      'parallel:blocked',
      'decision:complete',
      'parallel:complete',
    ]);

    const [thread] = await db.select().from(channelThreads).where(eq(channelThreads.id, threadId));
    expect(thread.metadata?.projectTask?.stage).toBe('blocked');
    expect(
      (
        await db
          .select()
          .from(channelMessages)
          .where(eq(channelMessages.channelId, team.channel.id))
      )
        .filter((message) => message.threadId === threadId && message.agentId === engineer.agentId)
        .sort((a, b) => a.sequence - b.sequence)
        .map(({ content }) => content),
    ).toEqual([
      '修复失败：第 1 次，根因仍未定位',
      '@Lead 连续两次修复失败，请裁决',
      '方案 A 已完成',
      '复查完成',
    ]);
  });

  it('preserves a project worktree, task stage and original branch across recovery', async () => {
    const team = await fixture.createTeamChannel();
    const lead = await fixture.addAgent(team.channel.id, 'Lead');
    const engineer = await fixture.addAgent(team.channel.id, 'Codex工程师', deviceConfig('/repo'));
    await fixture.addAgent(team.channel.id, 'Codex审计官');
    await db
      .update(channels)
      .set({ metadata: { coordinatorAgentId: lead.agentId, inviterAgentId: lead.agentId } })
      .where(eq(channels.id, team.channel.id));

    const request = await team.asOwner.send(team.channel.id, {
      content: '@Lead 【项目：PhaseA】 fix the synchronization',
      mentions: [lead.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [leadJob] = await jobsOf(db, request.id);
    await execution.claim(team.channel.id, leadJob.id, lease);
    await execution.accepted(team.channel.id, leadJob.id);
    await execution.saveDraft(
      team.channel.id,
      leadJob.id,
      '【派单】 @Codex工程师 implement the fix',
    );
    const handoff = await execution.publish(team.channel.id, leadJob.id);
    await execution.releaseWriter(team.channel.id, leadJob.id);
    await execution.deliverReplyMentions(team.channel.id, handoff);
    const [workerJob] = await jobsOf(db, handoff);

    // A project checkout waits until its branch has a dedicated worktree.
    expect(await execution.claim(team.channel.id, workerJob.id, lease)).toBeNull();
    const candidate = await execution.worktreeCandidate(team.channel.id, workerJob.id);
    await execution.assignWorktree(
      team.channel.id,
      candidate!,
      '/worktrees/channel-handoff-phase-a',
    );
    const original = (await execution.claim(team.channel.id, workerJob.id, lease))!.job;
    const worktreeBranch = original.executionConfig?.worktreeBranch;
    const { workingDirectory, threadId, topicId } = original;
    expect(original).toMatchObject({
      threadId: expect.any(String),
      workingDirectory: '/worktrees/channel-handoff-phase-a',
      executionConfig: {
        worktreeBranch: expect.any(String),
        workingDirectory: '/worktrees/channel-handoff-phase-a',
      },
    });

    await execution.accepted(team.channel.id, workerJob.id);
    await execution.fail(team.channel.id, workerJob.id, { message: 'first interruption' });
    await execution.releaseWriter(team.channel.id, workerJob.id);
    await recovery.scheduleRecovery(team.channel.id, workerJob.id, policy(1));
    at(15_000);
    const retried = (await execution.claim(team.channel.id, workerJob.id, lease))!.job;
    expect(retried).toMatchObject({
      executionConfig: { worktreeBranch },
      threadId,
      topicId,
      workingDirectory,
    });
    await execution.accepted(team.channel.id, workerJob.id);
    await execution.fail(team.channel.id, workerJob.id, { message: 'second interruption' });
    await execution.releaseWriter(team.channel.id, workerJob.id);
    await expect(
      recovery.scheduleRecovery(team.channel.id, workerJob.id, policy(1)),
    ).resolves.toMatchObject({ commanderNotified: true, state: 'exhausted' });

    const [failedThread] = await db
      .select()
      .from(channelThreads)
      .where(eq(channelThreads.id, threadId!));
    expect(failedThread.metadata?.projectTask?.stage).toBe('failed');
    const notices = await recoveryNotices(team.channel.id);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      mentions: [lead.id],
      threadId: null,
      content: expect.stringContaining(`<#${threadId}>`),
    });
    const projectWarnings = (
      await db.select().from(channelMessages).where(eq(channelMessages.channelId, team.channel.id))
    ).filter((message) => message.requestKey?.startsWith('project-failure:'));
    expect(projectWarnings).toEqual([]);

    const ownerRecovery = new ChannelRecoveryRepository(db, fixture.ownerId, fixture.workspaceId);
    await ownerRecovery.continueRecovery(team.channel.id, workerJob.id);
    const resumed = (await execution.claim(team.channel.id, workerJob.id, lease))!.job;
    expect(resumed).toMatchObject({
      executionConfig: { worktreeBranch },
      threadId,
      topicId,
      workingDirectory,
    });
    const [resumedThread] = await db
      .select()
      .from(channelThreads)
      .where(eq(channelThreads.id, threadId!));
    expect(resumedThread.metadata?.projectTask?.stage).toBe('development');

    const [member] = await db
      .select()
      .from(channelMembers)
      .where(eq(channelMembers.id, engineer.id));
    expect(member.metadata?.worktrees?.[threadId!]).toMatchObject({
      branch: resumed.executionConfig?.worktreeBranch,
      path: workingDirectory,
    });
  });

  it('keeps direct conversations out of collaboration and does not invent a recovery helper', async () => {
    const [source] = await db
      .insert(agents)
      .values({
        model: nativeConfig.model,
        name: 'Direct helper',
        provider: nativeConfig.provider,
        userId: fixture.ownerId,
        workspaceId: fixture.workspaceId,
      })
      .returning();
    const repository = new ChannelRepository(db, fixture.ownerId, fixture.workspaceId);
    const { channel } = await repository.create({
      agentConfig: { ...deviceConfig() },
      agentId: source.id,
      title: 'Direct helper',
    });
    expect(channel.agentId).toBe(source.id);

    const request = await repository.send(channel.id, {
      content: 'Please fix this',
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [queued] = await jobsOf(db, request.id);
    await claimAndFail(channel.id, queued.id);
    await expect(
      recovery.scheduleRecovery(channel.id, queued.id, policy(1)),
    ).resolves.toMatchObject({ commanderNotified: false, state: 'scheduled' });
    at(15_000);
    await claimAndFail(channel.id, queued.id);
    await expect(
      recovery.scheduleRecovery(channel.id, queued.id, policy(1)),
    ).resolves.toMatchObject({ commanderNotified: false, state: 'exhausted' });

    expect(await recoveryNotices(channel.id)).toHaveLength(0);
    expect(await jobById(db, queued.id)).toMatchObject({
      recoveryState: 'exhausted',
      status: 'failed',
    });
    const ownerRecovery = new ChannelRecoveryRepository(db, fixture.ownerId, fixture.workspaceId);
    await ownerRecovery.continueRecovery(channel.id, queued.id);
    expect(await execution.claim(channel.id, queued.id, lease)).not.toBeNull();
  });

  it('keeps a live slow run while allowing its later recovery to publish and survive a restart', async () => {
    const { channel, queued } = await ordinarySetup();
    await execution.claim(channel.id, queued.id, lease);

    at(45_000);
    expect(await execution.heartbeat(queued.id, lease)).toBe(true);
    at(61_000);
    expect(await execution.revokeExpiredLease(channel.id, queued.id)).toBe('live');

    at(90_000);
    await execution.accepted(channel.id, queued.id);
    await execution.fail(channel.id, queued.id, { message: 'stream interrupted' });
    await execution.releaseWriter(channel.id, queued.id);
    await recovery.scheduleRecovery(channel.id, queued.id, policy(3));
    at(105_000);
    const restartedBeforeRun = new ChannelExecutionRepository(db);
    expect(await restartedBeforeRun.claim(channel.id, queued.id, lease)).not.toBeNull();
    await restartedBeforeRun.accepted(channel.id, queued.id);
    await restartedBeforeRun.saveDraft(channel.id, queued.id, 'Recovered once');
    const replyId = await restartedBeforeRun.publish(channel.id, queued.id);

    // The process restarts after publication but before the old callback and writer release.
    const restartedAfterPublish = new ChannelExecutionRepository(db);
    await restartedAfterPublish.fail(channel.id, queued.id, {
      message: 'late callback from the previous process',
    });
    await restartedAfterPublish.releaseWriter(channel.id, queued.id);
    expect(await restartedAfterPublish.publish(channel.id, queued.id)).toBe(replyId);
    expect(await jobById(db, queued.id)).toMatchObject({
      publishedMessageId: replyId,
      recoveryAttempt: 1,
      recoveryState: 'succeeded',
      status: 'completed',
    });
    expect(await jobsOf(db, replyId)).toEqual([]);
    expect(await audits(channel.id, 'job_recovery_scheduled')).toHaveLength(1);
  });

  it('persists a reply whose post-publish mention delivery failed and retries that delivery once', async () => {
    const { channel, commander, queued } = await ordinarySetup();
    await execution.claim(channel.id, queued.id, lease);
    await execution.accepted(channel.id, queued.id);
    await execution.saveDraft(channel.id, queued.id, '@Commander please review the result');
    const replyId = await execution.publish(channel.id, queued.id);
    await execution.releaseWriter(channel.id, queued.id);

    // This is the durable state when the coordinator's post-publish delivery call throws.
    const [persisted] = await db
      .select()
      .from(channelMessages)
      .where(eq(channelMessages.id, replyId));
    expect(persisted).toMatchObject({
      content: '@Commander please review the result',
      mentions: [],
    });
    expect(await jobsOf(db, replyId)).toEqual([]);
    expect(await jobById(db, queued.id)).toMatchObject({
      publishedMessageId: replyId,
      status: 'completed',
      writerHeld: false,
    });

    const restarted = new ChannelExecutionRepository(db);
    await expect(restarted.deliverReplyMentions(channel.id, replyId)).resolves.toMatchObject({
      mentions: [commander.id],
      woke: true,
    });
    expect(await jobsOf(db, replyId)).toEqual([
      expect.objectContaining({ memberId: commander.id, status: 'queued' }),
    ]);
    await restarted.deliverReplyMentions(channel.id, replyId);
    expect(await jobsOf(db, replyId)).toHaveLength(1);
  });

  it('stops recovery on explicit cancellation and removed members', async () => {
    const { asOwner, channel, queued } = await ordinarySetup();
    await claimAndFail(channel.id, queued.id);
    await recovery.scheduleRecovery(channel.id, queued.id, policy(3));

    await asOwner.stop(channel.id, { jobId: queued.id });
    expect(await jobById(db, queued.id)).toMatchObject({
      recoveryNextAt: null,
      recoveryState: 'stopped',
    });
    at(20_000);
    expect(await execution.claim(channel.id, queued.id, lease)).toBeNull();

    const second = await ordinarySetup();
    await claimAndFail(second.channel.id, second.queued.id);
    await recovery.scheduleRecovery(second.channel.id, second.queued.id, policy(3));
    await second.asOwner.removeMember(second.channel.id, second.worker.id);
    expect(await jobById(db, second.queued.id)).toMatchObject({
      recoveryState: 'stopped',
      status: 'cancelled',
    });
    at(40_000);
    expect(await execution.claim(second.channel.id, second.queued.id, lease)).toBeNull();

    const third = await fixture.createTeamChannel();
    const thirdWorker = await fixture.addAgent(third.channel.id, 'Worker');
    const thirdRequest = await third.asMember.send(third.channel.id, {
      content: 'Fix this before I leave',
      mentions: [thirdWorker.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [thirdJob] = await jobsOf(db, thirdRequest.id);
    await claimAndFail(third.channel.id, thirdJob.id);
    await recovery.scheduleRecovery(third.channel.id, thirdJob.id, policy(3));
    await third.asMember.leave(third.channel.id);
    expect(
      (
        await db
          .select({ status: channelMembers.status })
          .from(channelMembers)
          .where(eq(channelMembers.id, third.member.id))
      )[0],
    ).toEqual({ status: 'left' });
    at(60_000);
    expect(await execution.claim(third.channel.id, thirdJob.id, lease)).toBeNull();
    expect(await jobById(db, thirdJob.id)).toMatchObject({
      recoveryState: 'scheduled',
      status: 'cancelled',
    });
  });

  it('serializes automatic schedules and claims, while repeated manual decisions remain auditable twice', async () => {
    const { asOwner, channel, queued } = await ordinarySetup();
    const ownerRecovery = new ChannelRecoveryRepository(db, fixture.ownerId, fixture.workspaceId);
    await claimAndFail(channel.id, queued.id);

    const scheduled = await Promise.all(
      Array.from({ length: 6 }, () => recovery.scheduleRecovery(channel.id, queued.id, policy(1))),
    );
    expect(scheduled.filter((result) => result.state === 'scheduled')).toHaveLength(1);
    expect(scheduled.filter((result) => result.state === 'skipped')).toHaveLength(5);
    expect(await audits(channel.id, 'job_recovery_scheduled')).toHaveLength(1);

    at(15_000);
    const claims = await Promise.all(
      Array.from({ length: 6 }, () => execution.claim(channel.id, queued.id, lease)),
    );
    expect(claims.filter(Boolean)).toHaveLength(1);
    await execution.accepted(channel.id, queued.id);
    await execution.fail(channel.id, queued.id, { message: 'failure again' });
    await execution.releaseWriter(channel.id, queued.id);
    await recovery.scheduleRecovery(channel.id, queued.id, policy(1));

    const decisions = await Promise.all([
      ownerRecovery.continueRecovery(channel.id, queued.id),
      ownerRecovery.continueRecovery(channel.id, queued.id),
    ]);
    expect(decisions).toHaveLength(2);
    expect(await audits(channel.id, 'job_recovery_continued')).toHaveLength(2);
    expect(await jobById(db, queued.id)).toMatchObject({
      recoveryAttempt: 1,
      recoveryState: 'scheduled',
      status: 'queued',
    });
    const resumed = await Promise.all(
      Array.from({ length: 4 }, () => execution.claim(channel.id, queued.id, lease)),
    );
    expect(resumed.filter(Boolean)).toHaveLength(1);
    await asOwner.stop(channel.id, { jobId: queued.id });
  });
});
