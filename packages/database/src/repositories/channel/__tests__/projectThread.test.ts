// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { channelAudit, channelMessages, channels, channelThreads } from '../../../schemas';
import {
  ChannelExecutionRepository,
  processProjectLearningClosures,
  PROJECT_LEARNING_CLOSE_EVENT,
} from '..';
import { createChannelFixture, deviceConfig, jobsOf, lease } from './testUtils';

const db = await getTestDB();
const fixture = createChannelFixture(db, 'channel-project-thread');
const execution = new ChannelExecutionRepository(db);
beforeEach(fixture.setup);
afterEach(async () => {
  delete process.env.CHANNEL_PROJECT_LEARNING_EXTRACTION_ENABLED;
  await fixture.cleanup();
});
async function setup(device = false) {
  const team = await fixture.createTeamChannel();
  const id = team.channel.id;
  const lead = await fixture.addAgent(id, 'Lead', device ? deviceConfig() : undefined);
  const worker = await fixture.addAgent(id, 'Worker', device ? deviceConfig() : undefined);
  await db
    .update(channels)
    .set({ metadata: { inviterAgentId: lead.agentId } })
    .where(eq(channels.id, id));
  async function send(key: string) {
    const message = await team.asOwner.send(id, {
      content: `@Lead 【项目：${key}】 build`,
      mentions: [lead.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    return (await jobsOf(db, message.id))[0];
  }
  async function finish(jobId: string, text: string) {
    await execution.accepted(id, jobId);
    await execution.saveDraft(id, jobId, text);
    const mid = await execution.publish(id, jobId);
    await execution.releaseWriter(id, jobId);
    await execution.deliverReplyMentions(id, mid);
    return mid;
  }
  return { id, lead, worker, send, finish };
}
it('keeps A and B separate, returns missed handoffs once and reports to main without waking anyone', async () => {
  const { id, lead, worker, send, finish } = await setup();
  const a = await send('A');
  const b = await send('B');
  const claim = await execution.claim(id, a.id, lease);
  const thread = claim?.job.threadId;
  expect(thread).toBeTruthy();
  const ask = await finish(a.id, '@Worker implement');
  const [job] = await jobsOf(db, ask);
  expect(job.threadId).toBe(thread);
  expect(job.memberId).toBe(worker.id);
  await execution.claim(id, job.id, lease);
  const plain = await finish(job.id, 'tests passed');
  await execution.deliverReplyMentions(id, plain);
  const jobs = await jobsOf(db, plain);
  expect(jobs).toMatchObject([{ memberId: lead.id, threadId: thread }]);
  await execution.claim(id, jobs[0].id, lease);
  const final = await finish(jobs[0].id, 'Verified.');
  await execution.deliverReplyMentions(id, final);
  const reports = (
    await db.select().from(channelMessages).where(eq(channelMessages.channelId, id))
  ).filter((m) => !m.threadId && m.content.includes('Verified.'));
  expect(reports).toHaveLength(1);
  expect(await jobsOf(db, reports[0].id)).toHaveLength(0);
  const other = await execution.claim(id, b.id, lease);
  expect(other?.job.threadId).toBeTruthy();
  expect(other?.job.threadId).not.toBe(thread);
  expect((await execution.recentContext(id, b.id)).messages).toEqual([]);
  const again = await execution.claim(id, (await send('A')).id, lease);
  expect(again?.job.threadId).toBe(thread);
  expect(again?.job.topicId).toBe(claim?.job.topicId);
});
it('requires a worktree even on an idle device and shares the project checkout with the reviewer', async () => {
  const { id, send, finish } = await setup(true);
  const a = await send('A');
  expect(await execution.claim(id, a.id, lease)).toBeNull();
  const candidate = await execution.worktreeCandidate(id, a.id);
  expect(candidate?.threadId).toBeTruthy();
  await execution.assignWorktree(id, candidate!, '/tmp/project-a');
  expect((await execution.claim(id, a.id, lease))?.job.executionConfig?.workingDirectory).toBe(
    '/tmp/project-a',
  );
  const [job] = await jobsOf(db, await finish(a.id, '@Worker review'));
  expect(await execution.claim(id, job.id, lease)).toBeNull();
  const reviewer = await execution.worktreeCandidate(id, job.id);
  expect(reviewer?.branch).toBe(candidate?.branch);
  await execution.assignWorktree(id, reviewer!, '/tmp/project-a');
  expect((await execution.claim(id, job.id, lease))?.job.executionConfig?.workingDirectory).toBe(
    '/tmp/project-a',
  );
});

it('routes development, rework and independent approval before accepting a project', async () => {
  process.env.CHANNEL_PROJECT_LEARNING_EXTRACTION_ENABLED = '1';
  const { id, send, finish, lead } = await setup();
  const engineer = await fixture.addAgent(id, 'Codex工程师');
  const auditor = await fixture.addAgent(id, 'Codex审计官');
  let job = await send('Review');
  let initialRequestId: string | undefined;
  let acceptanceReplyId: string | undefined;
  let auditEvidenceId: string | undefined;
  let engineeringEvidenceId: string | undefined;
  for (const [member, text] of [
    [lead, '【派单】 implement'],
    [engineer, '【开发完成】 tests passed'],
    [auditor, '【审计退回】 add coverage'],
    [engineer, '【开发完成】 added'],
    [auditor, '【审计通过】 verified'],
    [lead, '【验收通过】 done'],
  ] as const) {
    expect(job?.memberId).toBe(member.id);
    const claimed = await execution.claim(id, job.id, lease);
    expect(claimed?.job.manifest?.projectStage).toBeTruthy();
    initialRequestId ??= claimed?.job.manifest?.requestMessageId;
    const reply = await finish(job.id, text);
    if (text.startsWith('【验收通过】')) acceptanceReplyId = reply;
    if (text === '【开发完成】 added') engineeringEvidenceId = reply;
    if (text === '【审计通过】 verified') auditEvidenceId = reply;
    await execution.deliverReplyMentions(id, reply);
    const jobs = await jobsOf(db, reply);
    expect(jobs.length).toBe(text.startsWith('【验收通过】') ? 0 : 1);
    job = jobs[0];
  }
  const [thread] = await db.select().from(channelThreads).where(eq(channelThreads.channelId, id));
  expect(thread.metadata?.projectTask).toMatchObject({ stage: 'done', hops: 5 });

  const audit = await db.select().from(channelAudit).where(eq(channelAudit.channelId, id));
  const closes = audit.filter(({ event }) => event === PROJECT_LEARNING_CLOSE_EVENT);
  expect(closes).toHaveLength(1);
  expect(closes[0]).toMatchObject({
    details: {
      acceptanceReplyId,
      initialRequestId,
      readerAgentId: lead.agentId,
      readerMemberId: lead.id,
      state: 'pending',
    },
    targetId: acceptanceReplyId,
  });

  let extractions = 0;
  const extract = () => {
    extractions += 1;
    return {
      candidateCount: 1,
      evidence: [
        { kind: 'engineering' as const, messageId: engineeringEvidenceId! },
        { kind: 'audit' as const, messageId: auditEvidenceId! },
      ],
      outcome: 'candidate' as const,
    };
  };
  expect(await processProjectLearningClosures(db, id, extract)).toBe(1);
  expect(await processProjectLearningClosures(db, id, extract)).toBe(0);
  expect(extractions).toBe(1);
  const [processed] = await db.select().from(channelAudit).where(eq(channelAudit.id, closes[0].id));
  expect(processed.details).toMatchObject({
    candidateCount: 1,
    outcome: 'candidate',
    state: 'processed',
  });
});

it('does not record or retroactively process a close while extraction is disabled', async () => {
  delete process.env.CHANNEL_PROJECT_LEARNING_EXTRACTION_ENABLED;
  const { id, send, finish, lead } = await setup();
  const engineer = await fixture.addAgent(id, 'Codex工程师');
  const auditor = await fixture.addAgent(id, 'Codex审计官');
  let job = await send('Disabled');
  for (const [member, text] of [
    [lead, '【派单】 implement'],
    [engineer, '【开发完成】 added'],
    [auditor, '【审计通过】 verified'],
    [lead, '【验收通过】 done'],
  ] as const) {
    expect(job?.memberId).toBe(member.id);
    await execution.claim(id, job.id, lease);
    const reply = await finish(job.id, text);
    await execution.deliverReplyMentions(id, reply);
    job = (await jobsOf(db, reply))[0];
  }

  const closes = (
    await db.select().from(channelAudit).where(eq(channelAudit.channelId, id))
  ).filter(({ event }) => event === PROJECT_LEARNING_CLOSE_EVENT);
  expect(closes).toHaveLength(0);
  process.env.CHANNEL_PROJECT_LEARNING_EXTRACTION_ENABLED = '1';
  expect(
    await processProjectLearningClosures(db, id, () => ({
      candidateCount: 0,
      outcome: 'checked-no-new',
    })),
  ).toBe(0);
});

it('keeps a candidate needing evidence when its references are not this project roles', async () => {
  process.env.CHANNEL_PROJECT_LEARNING_EXTRACTION_ENABLED = '1';
  const { id, send, finish, lead } = await setup();
  const engineer = await fixture.addAgent(id, 'Codex工程师');
  const auditor = await fixture.addAgent(id, 'Codex审计官');
  let job = await send('Evidence');
  for (const [member, text] of [
    [lead, '【派单】 implement'],
    [engineer, '【开发完成】 added'],
    [auditor, '【审计通过】 verified'],
    [lead, '【验收通过】 done'],
  ] as const) {
    expect(job?.memberId).toBe(member.id);
    await execution.claim(id, job.id, lease);
    const reply = await finish(job.id, text);
    await execution.deliverReplyMentions(id, reply);
    job = (await jobsOf(db, reply))[0];
  }

  expect(
    await processProjectLearningClosures(db, id, () => ({
      candidateCount: 1,
      evidence: [
        { kind: 'engineering', messageId: 'missing-engineering' },
        { kind: 'audit', messageId: 'missing-audit' },
      ],
      outcome: 'candidate',
    })),
  ).toBe(1);
  const close = (await db.select().from(channelAudit).where(eq(channelAudit.channelId, id))).find(
    ({ event }) => event === PROJECT_LEARNING_CLOSE_EVENT,
  );
  expect(close?.details).toMatchObject({
    candidateCount: 0,
    outcome: 'extraction-failed',
    state: 'needs-evidence',
  });
});

it.each(['limit', 'blocked', 'failed'])('stops once with an actionable %s state', async (stage) => {
  const { id, lead, send, finish } = await setup();
  await fixture.addAgent(id, 'Codex工程师');
  await fixture.addAgent(id, 'Codex审计官');
  if (stage === 'limit')
    await db
      .update(channels)
      .set({ metadata: { inviterAgentId: lead.agentId, maxMentionHops: 1 } })
      .where(eq(channels.id, id));
  const start = await send('stop');
  await execution.claim(id, start.id, lease);
  const [worker] = await jobsOf(db, await finish(start.id, '【派单】 implement'));
  await execution.claim(id, worker.id, lease);
  if (stage === 'failed') {
    await execution.fail(id, worker.id, { message: 'worker exited' });
    await execution.fail(id, worker.id, { message: 'worker exited' });
    await execution.announceProjectFailure(id, worker.id);
  } else {
    const mid = await finish(
      worker.id,
      stage === 'limit' ? '【开发完成】 tests passed' : '【验收通过】 @Lead skip audit',
    );
    await execution.deliverReplyMentions(id, mid);
    expect(await jobsOf(db, mid)).toEqual([]);
  }
  const [thread] = await db.select().from(channelThreads).where(eq(channelThreads.channelId, id));
  expect(thread.metadata?.projectTask?.stage).toBe(stage);
  expect(
    await db
      .select()
      .from(channelAudit)
      .where(eq(channelAudit.event, PROJECT_LEARNING_CLOSE_EVENT)),
  ).toHaveLength(0);
  const notices = (
    await db.select().from(channelMessages).where(eq(channelMessages.channelId, id))
  ).filter((m) => !m.threadId && /交接已达上限|交接暂停|异常中断/.test(m.content));
  expect(notices).toHaveLength(1);
  expect(await jobsOf(db, notices[0].id)).toEqual([]);
});
