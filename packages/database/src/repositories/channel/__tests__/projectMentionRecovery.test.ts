// @vitest-environment node
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  channelAudit,
  channelMembers,
  channelMessages,
  channels,
  channelThreads,
} from '../../../schemas';
import { ChannelExecutionRepository } from '..';
import { createChannelFixture, jobsOf, lease } from './testUtils';

const db = await getTestDB();
const fixture = createChannelFixture(db, 'channel-project-mention-recovery');
const execution = new ChannelExecutionRepository(db);

const messageById = async (messageId: string) => {
  const [message] = await db
    .select()
    .from(channelMessages)
    .where(eq(channelMessages.id, messageId));
  return message;
};

const recover = (channelId: string, messageId: string) =>
  new ChannelExecutionRepository(db).recoverReplyMentionDelivery(channelId, messageId);

const publishProjectHandoff = async () => {
  const team = await fixture.createTeamChannel();
  const lead = await fixture.addAgent(team.channel.id, 'Codex指挥官');
  const engineer = await fixture.addAgent(team.channel.id, 'Codex工程师');
  const auditor = await fixture.addAgent(team.channel.id, 'Codex审计官');
  await db
    .update(channels)
    .set({ metadata: { inviterAgentId: lead.agentId, maxMentionHops: 10 } })
    .where(eq(channels.id, team.channel.id));
  const request = await team.asOwner.send(team.channel.id, {
    content: '@Codex指挥官 【项目：recovery】 build',
    mentions: [lead.id],
    requestKey: crypto.randomUUID(),
    routing: 'fallback',
  });
  const [job] = await jobsOf(db, request.id);
  expect(await execution.claim(team.channel.id, job.id, lease)).not.toBeNull();
  await execution.accepted(team.channel.id, job.id);
  await execution.saveDraft(team.channel.id, job.id, '【派单】 implement');
  const replyId = await execution.publish(team.channel.id, job.id, [], {
    recoverReplyMentions: true,
  });
  await execution.releaseWriter(team.channel.id, job.id);
  const [thread] = await db
    .select()
    .from(channelThreads)
    .where(eq(channelThreads.channelId, team.channel.id));
  return { team, lead, engineer, auditor, request, job, replyId, thread };
};

beforeEach(async () => {
  await fixture.setup();
});

afterEach(fixture.cleanup);

describe('project reply mention recovery', () => {
  it('keeps an ordinary empty target snapshot inert', async () => {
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
    expect(await execution.claim(team.channel.id, job.id, lease)).not.toBeNull();
    await execution.accepted(team.channel.id, job.id);
    await execution.saveDraft(team.channel.id, job.id, 'The result is ready without a mention');
    const replyId = await execution.publish(team.channel.id, job.id, [], {
      recoverReplyMentions: true,
    });
    await execution.releaseWriter(team.channel.id, job.id);

    expect(await recover(team.channel.id, replyId)).toMatchObject({
      state: 'delivered',
      woke: false,
    });
    expect(await jobsOf(db, replyId)).toEqual([]);
    expect((await jobsOf(db, replyId)).filter((item) => item.memberId === target.id)).toEqual([]);
  });

  it('creates and claims a valid project handoff exactly once', async () => {
    const { team, engineer, replyId } = await publishProjectHandoff();

    const results = await Promise.all(
      Array.from({ length: 4 }, () => recover(team.channel.id, replyId)),
    );
    expect(results.filter((result) => result.woke)).toHaveLength(1);
    expect(results.filter((result) => result.state === 'delivered')).toHaveLength(1);

    const jobs = await jobsOf(db, replyId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ memberId: engineer.id, status: 'queued' });
    expect(await execution.claim(team.channel.id, jobs[0].id, lease)).not.toBeNull();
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

  it('rejects a valid project target when the explicit snapshot also contains an unknown id', async () => {
    const { team, engineer, replyId, thread, request } = await publishProjectHandoff();
    const message = await messageById(replyId);
    await db
      .update(channelMessages)
      .set({
        metadata: {
          ...message.metadata,
          mentionDeliveryTargets: [engineer.id, 'not-a-member-id'],
        },
      })
      .where(eq(channelMessages.id, replyId));

    expect(await recover(team.channel.id, replyId)).toMatchObject({
      state: 'stopped',
      woke: false,
    });
    expect(await jobsOf(db, replyId)).toEqual([]);
    const [current] = await db
      .select()
      .from(channelThreads)
      .where(eq(channelThreads.id, thread.id));
    expect(current.metadata?.projectTask).toMatchObject({
      owner: thread.metadata?.projectTask?.owner,
      requestId: request.id,
      stage: 'planning',
    });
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
        details: expect.objectContaining({ reason: 'invalid_target_snapshot' }),
      }),
    ]);
  });

  it('does not replace a project role with a same-name member after publication', async () => {
    const { team, engineer, replyId, thread } = await publishProjectHandoff();
    await team.asOwner.removeMember(team.channel.id, engineer.id);
    await fixture.addAgent(team.channel.id, 'Codex工程师');

    expect(await recover(team.channel.id, replyId)).toMatchObject({
      state: 'stopped',
      woke: false,
    });
    expect(await jobsOf(db, replyId)).toEqual([]);
    const [current] = await db
      .select()
      .from(channelThreads)
      .where(eq(channelThreads.id, thread.id));
    expect(current.metadata?.projectTask).toMatchObject({
      owner: thread.metadata?.projectTask?.owner,
      stage: 'planning',
    });
  });

  it('does not deliver a project handoff after its stage becomes stale', async () => {
    const { team, replyId, thread } = await publishProjectHandoff();
    const task = thread.metadata!.projectTask!;
    await db
      .update(channelThreads)
      .set({ metadata: { ...thread.metadata, projectTask: { ...task, stage: 'development' } } })
      .where(eq(channelThreads.id, thread.id));

    expect(await recover(team.channel.id, replyId)).toMatchObject({
      state: 'stopped',
      woke: false,
    });
    expect(await jobsOf(db, replyId)).toEqual([]);
  });

  it('does not deliver a project handoff after its original request changes', async () => {
    const { team, replyId, thread } = await publishProjectHandoff();
    const task = thread.metadata!.projectTask!;
    await db
      .update(channelThreads)
      .set({ metadata: { ...thread.metadata, projectTask: { ...task, requestId: replyId } } })
      .where(eq(channelThreads.id, thread.id));

    expect(await recover(team.channel.id, replyId)).toMatchObject({ state: 'stopped' });
    expect(await jobsOf(db, replyId)).toEqual([]);
  });

  it('does not deliver a project handoff after its original request is deleted', async () => {
    const { team, replyId, request } = await publishProjectHandoff();
    await db
      .update(channelMessages)
      .set({ metadata: { deletedAt: new Date().toISOString() } })
      .where(eq(channelMessages.id, request.id));

    expect(await recover(team.channel.id, replyId)).toMatchObject({ state: 'stopped' });
    expect(await jobsOf(db, replyId)).toEqual([]);
  });

  it('rejects an inapplicable project snapshot that retains ready-only fields', async () => {
    const { team, replyId } = await publishProjectHandoff();
    const message = await messageById(replyId);
    const snapshot = message.metadata!.projectTaskRoute!;
    expect(snapshot.state).toBe('ready');
    const claimsBefore = (
      await db
        .select()
        .from(channelAudit)
        .where(
          and(eq(channelAudit.channelId, team.channel.id), eq(channelAudit.event, 'run_claimed')),
        )
    ).length;
    await db
      .update(channelMessages)
      .set({
        metadata: {
          ...message.metadata,
          projectTaskRoute: { ...snapshot, state: 'inapplicable' },
        },
      })
      .where(eq(channelMessages.id, replyId));

    expect(await recover(team.channel.id, replyId)).toMatchObject({
      state: 'stopped',
      woke: false,
    });
    expect(await jobsOf(db, replyId)).toEqual([]);
    expect(
      await db
        .select()
        .from(channelAudit)
        .where(
          and(eq(channelAudit.channelId, team.channel.id), eq(channelAudit.event, 'run_claimed')),
        ),
    ).toHaveLength(claimsBefore);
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
        details: expect.objectContaining({ reason: 'invalid_project_route_snapshot' }),
      }),
    ]);
  });

  it.each([
    ['deleted', 'original_request_deleted'],
    ['changed', 'original_request_changed'],
  ] as const)(
    'does not downgrade a contradictory project snapshot when its original request is %s',
    async (change, reason) => {
      const { team, replyId, request } = await publishProjectHandoff();
      const message = await messageById(replyId);
      const snapshot = message.metadata!.projectTaskRoute!;
      const claimsBefore = (
        await db
          .select()
          .from(channelAudit)
          .where(
            and(eq(channelAudit.channelId, team.channel.id), eq(channelAudit.event, 'run_claimed')),
          )
      ).length;
      await db
        .update(channelMessages)
        .set({
          metadata: {
            ...message.metadata,
            projectTaskRoute: { ...snapshot, state: 'inapplicable' },
          },
        })
        .where(eq(channelMessages.id, replyId));

      if (change === 'deleted') {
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

      expect(await recover(team.channel.id, replyId)).toMatchObject({
        state: 'stopped',
        woke: false,
      });
      expect(await jobsOf(db, replyId)).toEqual([]);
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
    },
  );

  it('does not deliver a project handoff after its owner changes', async () => {
    const { team, auditor, replyId, thread } = await publishProjectHandoff();
    const task = thread.metadata!.projectTask!;
    await db
      .update(channelThreads)
      .set({ metadata: { ...thread.metadata, projectTask: { ...task, owner: auditor.id } } })
      .where(eq(channelThreads.id, thread.id));

    expect(await recover(team.channel.id, replyId)).toMatchObject({ state: 'stopped' });
    expect(await jobsOf(db, replyId)).toEqual([]);
  });

  it('does not deliver a project handoff after the publishing owner is revoked', async () => {
    const { team, lead, replyId } = await publishProjectHandoff();
    await db
      .update(channelMembers)
      .set({ config: { muted: true } })
      .where(eq(channelMembers.id, lead.id));

    expect(await recover(team.channel.id, replyId)).toMatchObject({ state: 'stopped' });
    expect(await jobsOf(db, replyId)).toEqual([]);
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
        details: expect.objectContaining({ reason: 'project_owner_changed' }),
      }),
    ]);
  });

  it('does not deliver a project handoff after the hop budget changes', async () => {
    const { team, lead, replyId } = await publishProjectHandoff();
    await db
      .update(channels)
      .set({ metadata: { inviterAgentId: lead.agentId, maxMentionHops: 1 } })
      .where(eq(channels.id, team.channel.id));

    expect(await recover(team.channel.id, replyId)).toMatchObject({
      state: 'stopped',
      woke: false,
    });
    expect(await jobsOf(db, replyId)).toEqual([]);
  });

  it('rejects a cross-channel member in a mixed explicit snapshot', async () => {
    const { team, engineer, replyId } = await publishProjectHandoff();
    const other = await fixture.createTeamChannel();
    const outsider = await fixture.addAgent(other.channel.id, 'Outsider');
    const message = await messageById(replyId);
    await db
      .update(channelMessages)
      .set({
        metadata: {
          ...message.metadata,
          mentionDeliveryTargets: [engineer.id, outsider.id],
        },
      })
      .where(eq(channelMessages.id, replyId));

    expect(await recover(team.channel.id, replyId)).toMatchObject({ state: 'stopped' });
    expect(await jobsOf(db, replyId)).toEqual([]);
  });

  it('rejects a mixed snapshot after one captured member is no longer active', async () => {
    const { team, engineer, replyId } = await publishProjectHandoff();
    const spectator = await fixture.addAgent(team.channel.id, 'Spectator');
    const message = await messageById(replyId);
    await db
      .update(channelMessages)
      .set({
        metadata: {
          ...message.metadata,
          mentionDeliveryTargets: [engineer.id, spectator.id],
        },
      })
      .where(eq(channelMessages.id, replyId));
    await db
      .update(channelMembers)
      .set({ status: 'left' })
      .where(eq(channelMembers.id, spectator.id));

    expect(await recover(team.channel.id, replyId)).toMatchObject({ state: 'stopped' });
    expect(await jobsOf(db, replyId)).toEqual([]);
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
        details: expect.objectContaining({ reason: 'invalid_target_snapshot' }),
      }),
    ]);
  });
});
