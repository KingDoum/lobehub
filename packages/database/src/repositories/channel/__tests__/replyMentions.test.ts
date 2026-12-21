// @vitest-environment node
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { channelAudit, channelJobs, channelMessages, channels } from '../../../schemas';
import { ChannelExecutionRepository } from '..';
import { MAX_REPLY_MENTION_HOPS } from '../replyMentions';
import { createChannelFixture, jobsOf, lease } from './testUtils';

const db = await getTestDB();
const fixture = createChannelFixture(db, 'channel-reply-mentions');
const execution = new ChannelExecutionRepository(db);
beforeEach(fixture.setup);
afterEach(fixture.cleanup);

const setup = async () => {
  const team = await fixture.createTeamChannel();
  const alpha = await fixture.addAgent(team.channel.id, 'Alpha');
  const beta = await fixture.addAgent(team.channel.id, 'Beta');
  const channelId = team.channel.id;

  /** Runs the job `memberId` has on `messageId` and publishes `content` as its reply. */
  const answer = async (messageId: string, memberId: string, content: string) => {
    const job = (await jobsOf(db, messageId)).find((item) => item.memberId === memberId)!;
    await execution.claim(channelId, job.id, lease);
    await execution.accepted(channelId, job.id);
    await execution.saveDraft(channelId, job.id, content);
    const replyId = await execution.publish(channelId, job.id);
    await execution.releaseWriter(channelId, job.id);
    return replyId;
  };
  const reply = async (id: string) =>
    (await db.select().from(channelMessages).where(eq(channelMessages.id, id)))[0];

  const request = await team.asOwner.send(channelId, {
    content: '@Alpha start',
    mentions: [alpha.id],
    requestKey: 'person',
    routing: 'fallback',
  });

  return { alpha, answer, beta, channelId, reply, request, team };
};

describe('@mentions in Agent replies', () => {
  it('records them and wakes the mentioned Agent for the same requester', async () => {
    const { alpha, answer, beta, channelId, reply, request, team } = await setup();
    const replyId = await answer(request.id, alpha.id, '@Beta please review, `@Alpha` stays code');

    const result = await execution.deliverReplyMentions(channelId, replyId);
    expect(result).toMatchObject({ mentions: [beta.id], woke: true });
    expect(await reply(replyId)).toMatchObject({
      mentions: [beta.id],
      metadata: { mentionHops: 1 },
    });
    const [job] = await jobsOf(db, replyId);
    expect(job).toMatchObject({ memberId: beta.id, requesterMemberId: team.owner.id });

    // Idempotent: a retried completion queues nothing more.
    expect(await execution.deliverReplyMentions(channelId, replyId)).toMatchObject({
      mentions: [],
      woke: false,
    });
    expect(await jobsOf(db, replyId)).toHaveLength(1);
  });

  it('ignores the replying Agent naming itself', async () => {
    const { alpha, answer, channelId, request } = await setup();
    const replyId = await answer(request.id, alpha.id, 'I am @Alpha');

    expect(await execution.deliverReplyMentions(channelId, replyId)).toMatchObject({
      mentions: [],
      woke: false,
    });
  });

  it("never resolves the speaker's own name to a shorter or shared one", async () => {
    const team = await fixture.createTeamChannel();
    const speaker = await fixture.addAgent(team.channel.id, 'Sam Smith');
    // A shorter name it starts with, and another member sharing it.
    await fixture.addAgent(team.channel.id, 'Sam');
    await fixture.addAgent(team.channel.id, 'Sam Smith');
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Sam Smith start',
      mentions: [speaker.id],
      requestKey: 'person',
      routing: 'fallback',
    });
    const [job] = (await jobsOf(db, request.id)).filter((item) => item.memberId === speaker.id);
    await execution.claim(team.channel.id, job.id, lease);
    await execution.accepted(team.channel.id, job.id);
    await execution.saveDraft(team.channel.id, job.id, 'I am @Sam Smith');
    const replyId = await execution.publish(team.channel.id, job.id);

    expect(await execution.deliverReplyMentions(team.channel.id, replyId)).toMatchObject({
      mentions: [],
      woke: false,
    });
    expect(await jobsOf(db, replyId)).toEqual([]);
  });

  it('stops waking after the Channel budget but keeps the mention', async () => {
    const { alpha, answer, beta, channelId, reply, request } = await setup();
    let messageId = request.id;
    let speaker = alpha;
    for (let hop = 1; hop <= MAX_REPLY_MENTION_HOPS + 1; hop++) {
      const other = speaker.id === alpha.id ? beta : alpha;
      const replyId = await answer(messageId, speaker.id, `@${other.name} your turn`);
      const result = await execution.deliverReplyMentions(channelId, replyId);
      expect(result.mentions).toEqual([other.id]);
      expect(result.woke).toBe(hop <= MAX_REPLY_MENTION_HOPS);
      expect(result.hopLimitReached).toBe(hop > MAX_REPLY_MENTION_HOPS);
      if (hop > MAX_REPLY_MENTION_HOPS) {
        expect(await jobsOf(db, replyId)).toEqual([]);
        // The reply keeps the hop it reached and the budget that stopped it, so the interruption
        // can be read back, handed to a coordinator and resumed.
        expect((await reply(replyId)).metadata).toMatchObject({
          mentionHopLimit: MAX_REPLY_MENTION_HOPS,
          mentionHops: hop,
        });
      }
      messageId = replyId;
      speaker = other;
    }
  });

  it("honours the Channel's own budget, so a long discussion keeps waking", async () => {
    const { alpha, answer, beta, channelId, request } = await setup();
    await db
      .update(channels)
      .set({ metadata: { maxMentionHops: 10 } })
      .where(eq(channels.id, channelId));

    let messageId = request.id;
    let speaker = alpha;
    // The full ten handoffs must work.
    for (let hop = 1; hop <= 10; hop++) {
      const other = speaker.id === alpha.id ? beta : alpha;
      const replyId = await answer(messageId, speaker.id, `@${other.name} your turn`);
      expect(await execution.deliverReplyMentions(channelId, replyId)).toMatchObject({
        hopLimit: 10,
        hopLimitReached: false,
        woke: true,
      });
      messageId = replyId;
      speaker = other;
    }
    const eleventh = await answer(messageId, speaker.id, '@Beta one more');
    expect(await execution.deliverReplyMentions(channelId, eleventh)).toMatchObject({
      hopLimitReached: true,
      woke: false,
    });
  });

  it('consolidates parallel interruptions once without impersonating the owner or restarting', async () => {
    const { alpha, answer, beta, channelId, request, reply } = await setup();
    const coordinator = await fixture.addAgent(channelId, 'Coordinator');
    const gamma = await fixture.addAgent(channelId, 'Gamma');
    await db
      .update(channels)
      .set({ metadata: { inviterAgentId: coordinator.agentId, maxMentionHops: 1 } })
      .where(eq(channels.id, channelId));
    const first = await answer(request.id, alpha.id, '@Beta @Gamma review');
    await execution.deliverReplyMentions(channelId, first);
    const second = await answer(first, beta.id, '@Alpha why?');
    const third = await answer(first, gamma.id, '@Beta sources?');
    const wraps = () =>
      db
        .select()
        .from(channelMessages)
        .where(eq(channelMessages.requestKey, 'wrapup:' + request.id));
    expect(await execution.deliverReplyMentions(channelId, second)).toMatchObject({
      hopLimitReached: true,
      woke: false,
    });
    expect(await wraps()).toHaveLength(0);
    expect(await execution.deliverReplyMentions(channelId, third)).toMatchObject({
      hopLimitReached: true,
      woke: true,
    });
    await execution.deliverReplyMentions(channelId, third);
    const summary = await wraps();
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({
      userId: null,
      agentId: coordinator.agentId,
      threadId: null,
    });
    expect(summary[0].content).toContain('继续讨论');
    const conclusion = await answer(summary[0].id, coordinator.id, '@Beta follow up');
    expect((await execution.deliverReplyMentions(channelId, conclusion)).woke).toBe(false);
    expect(await jobsOf(db, conclusion)).toHaveLength(0);
    expect((await reply(second)).metadata?.mentionHopLimit).toBe(1);
  });

  it('resumes through a real message after a limit change and never replays a consumed interruption', async () => {
    const { alpha, answer, beta, channelId, request, team } = await setup();
    await db
      .update(channels)
      .set({ metadata: { maxMentionHops: 1 } })
      .where(eq(channels.id, channelId));
    const first = await answer(request.id, alpha.id, '@Beta review');
    await execution.deliverReplyMentions(channelId, first);
    const second = await answer(first, beta.id, '@Alpha I disagree');
    await execution.deliverReplyMentions(channelId, second);
    await db
      .update(channels)
      .set({ metadata: { maxMentionHops: 10 } })
      .where(eq(channels.id, channelId));
    const resume = (requestKey: string) =>
      team.asOwner.send(channelId, {
        content: '继续讨论',
        mentions: [],
        requestKey,
        routing: 'decision',
      });
    const command = await resume('continue');
    expect((await resume('continue')).id).toBe(command.id);
    const jobs = await jobsOf(db, command.id);
    expect(jobs.map((j) => j.memberId)).toEqual([alpha.id]);
    await execution.claim(channelId, jobs[0].id, lease);
    expect(await execution.recentContext(channelId, jobs[0].id)).toMatchObject({
      discussion: 'resume',
    });
    expect(
      (await execution.recentContext(channelId, jobs[0].id)).messages.map((m) => m.id),
    ).toContain(second);
    await expect(resume('again')).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('recovers pre-upgrade hop four from the audit even though the reply has no hop metadata', async () => {
    const { alpha, answer, beta, channelId, request, team } = await setup();
    const id = await answer(request.id, alpha.id, '@Beta pending');
    await db
      .update(channelMessages)
      .set({ mentions: [beta.id], metadata: {} })
      .where(eq(channelMessages.id, id));
    await db.insert(channelAudit).values({
      channelId,
      event: 'reply_mentioned',
      targetId: id,
      details: { hops: 4, woke: [], mentions: [beta.id] },
    });
    await db
      .update(channels)
      .set({ metadata: { maxMentionHops: 10 } })
      .where(eq(channels.id, channelId));
    const command = await team.asOwner.send(channelId, {
      content: '继续讨论',
      mentions: [],
      requestKey: 'resume',
      routing: 'decision',
    });
    expect((await jobsOf(db, command.id)).map((j) => j.memberId)).toEqual([beta.id]);
  });
  it('applies a task-only budget without requiring a hop override', async () => {
    const { alpha, answer, channelId, request, reply } = await setup();
    await db
      .update(channels)
      .set({ metadata: { maxDiscussionTasks: 1 } })
      .where(eq(channels.id, channelId));
    const first = await answer(request.id, alpha.id, '@Beta review');
    expect((await execution.deliverReplyMentions(channelId, first)).woke).toBe(false);
    expect((await reply(first)).metadata?.discussionStop).toBe('tasks');
  });

  it('checks elapsed time independently of the hop setting', async () => {
    const { alpha, answer, channelId, request, reply } = await setup();
    await db
      .update(channels)
      .set({ metadata: { maxDiscussionMinutes: 1 } })
      .where(eq(channels.id, channelId));
    await db
      .update(channelJobs)
      .set({ createdAt: new Date(Date.now() - 120000) })
      .where(eq(channelJobs.messageId, request.id));
    const first = await answer(request.id, alpha.id, '@Beta review');
    expect((await execution.deliverReplyMentions(channelId, first)).woke).toBe(false);
    expect((await reply(first)).metadata?.discussionStop).toBe('time');
  });

  it('stops a repeated handoff without suppressing a distinct question', async () => {
    const { alpha, beta, answer, channelId, request, reply } = await setup();
    await db
      .update(channels)
      .set({ metadata: { stopRepeatedQuestions: true } })
      .where(eq(channels.id, channelId));
    const first = await answer(request.id, alpha.id, '@Beta review');
    expect((await execution.deliverReplyMentions(channelId, first)).woke).toBe(true);
    const second = await answer(first, beta.id, '@Alpha evidence?');
    expect((await execution.deliverReplyMentions(channelId, second)).woke).toBe(true);
    const third = await answer(second, alpha.id, '@Beta review');
    expect((await execution.deliverReplyMentions(channelId, third)).woke).toBe(false);
    expect((await reply(third)).metadata?.discussionStop).toBe('repeat');
  });

  it.each(['stop', 'retire', 'isolate', 'unknown'] as const)(
    'checks final branch state on %s',
    async (action) => {
      const { alpha, answer, channelId, request, team } = await setup();
      await db
        .update(channels)
        .set({ metadata: { inviterAgentId: alpha.agentId, maxMentionHops: 10 } })
        .where(eq(channels.id, channelId));
      const first = await answer(request.id, alpha.id, '@Beta review');
      await execution.deliverReplyMentions(channelId, first);
      const [job] = await jobsOf(db, first);
      await execution.claim(channelId, job.id, lease);
      if (action === 'stop') {
        await team.asOwner.stop(channelId, { jobId: job.id });
        await execution.releaseWriter(channelId, job.id);
      } else if (action === 'retire') await execution.retireReservation(channelId, job.id);
      else if (action === 'isolate') await execution.isolate(channelId, job.id, 'lost');
      else await execution.executionUnknown(channelId, job.id, 'lost');
      const wraps = await db
        .select()
        .from(channelMessages)
        .where(eq(channelMessages.requestKey, 'wrapup:' + request.id));
      expect(wraps).toHaveLength(action === 'stop' ? 0 : 1);
    },
  );
  it('closes the discussion when its last branch fails instead of waiting for a reply', async () => {
    const { alpha, answer, beta, channelId, request } = await setup();
    const coordinator = await fixture.addAgent(channelId, 'Coordinator');
    await db
      .update(channels)
      .set({ metadata: { inviterAgentId: coordinator.agentId, maxMentionHops: 10 } })
      .where(eq(channels.id, channelId));

    // Hop 1 wakes Beta, so the discussion is still going when Beta's run is the last one left.
    const first = await answer(request.id, alpha.id, '@Beta your turn');
    expect(await execution.deliverReplyMentions(channelId, first)).toMatchObject({ woke: true });

    const job = (await jobsOf(db, first)).find((item) => item.memberId === beta.id)!;
    await execution.claim(channelId, job.id, lease);
    await execution.accepted(channelId, job.id);
    await execution.fail(channelId, job.id, { message: 'ran out of steps' });

    const wraps = await db
      .select()
      .from(channelMessages)
      .where(eq(channelMessages.requestKey, 'wrapup:' + request.id));
    expect(wraps).toHaveLength(1);
    // The summary is the coordinator's, never the owner's own message.
    expect(wraps[0]).toMatchObject({ agentId: coordinator.agentId, userId: null });
    expect(wraps[0].content).toContain('本轮讨论已结束');
    expect((await jobsOf(db, wraps[0].id)).map((item) => item.memberId)).toEqual([coordinator.id]);
  });

  it('closes the discussion when its last branch stays silent', async () => {
    const { alpha, answer, beta, channelId, request } = await setup();
    const coordinator = await fixture.addAgent(channelId, 'Coordinator');
    await db
      .update(channels)
      .set({ metadata: { inviterAgentId: coordinator.agentId, maxMentionHops: 10 } })
      .where(eq(channels.id, channelId));

    const first = await answer(request.id, alpha.id, '@Beta your turn');
    expect(await execution.deliverReplyMentions(channelId, first)).toMatchObject({ woke: true });

    // Only a `followup` wake may stay silent, so Beta is woken as one here.
    const job = (await jobsOf(db, first)).find((item) => item.memberId === beta.id)!;
    await db
      .update(channelJobs)
      .set({ wake: { followup: { participants: [] }, kind: 'followup' } })
      .where(eq(channelJobs.id, job.id));
    await execution.claim(channelId, job.id, lease);
    await execution.accepted(channelId, job.id);
    expect(await execution.silence(channelId, job.id, 'nothing to add')).toBe(true);

    const wraps = await db
      .select()
      .from(channelMessages)
      .where(eq(channelMessages.requestKey, 'wrapup:' + request.id));
    expect(wraps).toHaveLength(1);
    expect(wraps[0]).toMatchObject({ agentId: coordinator.agentId, userId: null });
    expect((await jobsOf(db, wraps[0].id)).map((item) => item.memberId)).toEqual([coordinator.id]);
  });

  it('leaves an unnamed answer to an Agent’s question alone while hand-off detection is off', async () => {
    const { alpha, beta, answer, channelId, request } = await setup();
    await db
      .update(channels)
      .set({ metadata: { maxMentionHops: 10 } })
      .where(eq(channels.id, channelId));
    const ask = await answer(request.id, alpha.id, '@Beta can you confirm the count?');
    expect((await execution.deliverReplyMentions(channelId, ask)).woke).toBe(true);

    // Beta answers Alpha's question without naming it: default off, so nobody is woken.
    const plain = await answer(ask, beta.id, 'Confirmed: 42.');
    expect(await execution.deliverReplyMentions(channelId, plain)).toMatchObject({
      mentions: [],
      woke: false,
    });
    expect(await jobsOf(db, plain)).toHaveLength(0);
  });

  it('wakes the Agent whose question a reply answers without naming it, when enabled', async () => {
    const { alpha, beta, answer, channelId, request, reply } = await setup();
    await db
      .update(channels)
      .set({ metadata: { handoffDetection: true, maxMentionHops: 10 } })
      .where(eq(channels.id, channelId));
    const ask = await answer(request.id, alpha.id, '@Beta can you confirm the count?');
    expect((await execution.deliverReplyMentions(channelId, ask)).woke).toBe(true);

    const plain = await answer(ask, beta.id, 'Confirmed: 42.');
    expect(await execution.deliverReplyMentions(channelId, plain)).toMatchObject({
      mentions: [],
      woke: true,
    });
    expect(await jobsOf(db, plain)).toMatchObject([{ memberId: alpha.id }]);

    // Idempotent: a retried completion queues nothing more, and the reply keeps its own words.
    await execution.deliverReplyMentions(channelId, plain);
    expect(await jobsOf(db, plain)).toHaveLength(1);
    expect((await reply(plain)).content).toBe('Confirmed: 42.');
    const audits = await db
      .select()
      .from(channelAudit)
      .where(
        and(eq(channelAudit.channelId, channelId), eq(channelAudit.event, 'handoff_detected')),
      );
    expect(audits).toHaveLength(1);

    // The answer to that answer names nobody, so the exchange ends instead of ping-ponging.
    const closing = await answer(plain, alpha.id, 'Noted.');
    expect(await execution.deliverReplyMentions(channelId, closing)).toMatchObject({
      mentions: [],
      woke: false,
    });
  });

  it('hands the answer back before any wrap-up can close the root', async () => {
    const { alpha, beta, answer, channelId, request } = await setup();
    const coordinator = await fixture.addAgent(channelId, 'Coordinator');
    await db
      .update(channels)
      .set({
        metadata: {
          handoffDetection: true,
          inviterAgentId: coordinator.agentId,
          maxMentionHops: 10,
        },
      })
      .where(eq(channels.id, channelId));
    const ask = await answer(request.id, alpha.id, '@Beta confirm the count?');
    await execution.deliverReplyMentions(channelId, ask);
    const plain = await answer(ask, beta.id, 'Confirmed: 42.');
    expect(await execution.deliverReplyMentions(channelId, plain)).toMatchObject({
      mentions: [],
      woke: true,
    });
    // The asking Agent got the answer, and the coordinator did not summarise the root first.
    expect((await jobsOf(db, plain)).map((job) => job.memberId)).toEqual([alpha.id]);
    const wraps = await db
      .select()
      .from(channelMessages)
      .where(eq(channelMessages.requestKey, 'wrapup:' + request.id));
    expect(wraps).toHaveLength(0);
  });

  it('keeps the hop count after a hand-off so the next hop still stops at the budget', async () => {
    const { alpha, beta, answer, channelId, request, reply } = await setup();
    await db
      .update(channels)
      .set({ metadata: { handoffDetection: true, maxMentionHops: 2 } })
      .where(eq(channels.id, channelId));
    const ask = await answer(request.id, alpha.id, '@Beta confirm?');
    await execution.deliverReplyMentions(channelId, ask);
    const plain = await answer(ask, beta.id, 'Confirmed.');
    expect(await execution.deliverReplyMentions(channelId, plain)).toMatchObject({ woke: true });
    expect((await reply(plain)).metadata).toMatchObject({ mentionHops: 2 });
    // Hop 3 is past a two-hop budget: the mention is recorded, nobody is woken.
    const third = await answer(plain, alpha.id, '@Beta one more question?');
    expect(await execution.deliverReplyMentions(channelId, third)).toMatchObject({
      woke: false,
    });
    expect((await reply(third)).metadata?.discussionStop).toBe('hops');
  });

  it('applies the task budget to a hand-off as well', async () => {
    const { alpha, beta, answer, channelId, request } = await setup();
    await db
      .update(channels)
      .set({
        metadata: { handoffDetection: true, maxDiscussionTasks: 2, maxMentionHops: 10 },
      })
      .where(eq(channels.id, channelId));
    const ask = await answer(request.id, alpha.id, '@Beta confirm?');
    await execution.deliverReplyMentions(channelId, ask);
    const plain = await answer(ask, beta.id, 'Confirmed.');
    expect(await execution.deliverReplyMentions(channelId, plain)).toMatchObject({
      mentions: [],
      woke: false,
    });
    expect(await jobsOf(db, plain)).toEqual([]);
  });

  it('takes no hand-off once the owner archived the Channel', async () => {
    const { alpha, beta, answer, channelId, request } = await setup();
    await db
      .update(channels)
      .set({ metadata: { handoffDetection: true, maxMentionHops: 10 } })
      .where(eq(channels.id, channelId));
    const ask = await answer(request.id, alpha.id, '@Beta confirm?');
    await execution.deliverReplyMentions(channelId, ask);
    const plain = await answer(ask, beta.id, 'Confirmed.');
    // The owner archived the Channel before the reply's mentions were processed.
    await db.update(channels).set({ status: 'archived' }).where(eq(channels.id, channelId));
    expect(await execution.deliverReplyMentions(channelId, plain)).toMatchObject({
      mentions: [],
      woke: false,
    });
    expect(await jobsOf(db, plain)).toEqual([]);
  });

  it('does not treat a broadcast as a pending question', async () => {
    const { alpha, beta, answer, channelId, request } = await setup();
    await fixture.addAgent(channelId, 'Gamma');
    await db
      .update(channels)
      .set({ metadata: { handoffDetection: true, maxMentionHops: 10 } })
      .where(eq(channels.id, channelId));
    const ask = await answer(request.id, alpha.id, '@Beta @Gamma check the total');
    await execution.deliverReplyMentions(channelId, ask);
    const plain = await answer(ask, beta.id, 'Confirmed.');
    expect(await execution.deliverReplyMentions(channelId, plain)).toMatchObject({
      mentions: [],
      woke: false,
    });
    expect(await jobsOf(db, plain)).toEqual([]);
  });

  it.each(['Confirmed.', '@Alpha confirmed.'])(
    'stops routing a published reply before its callback runs (%s)',
    async (content) => {
      const { alpha, answer, beta, channelId, request, team } = await setup();
      await db
        .update(channels)
        .set({
          metadata: { handoffDetection: true, inviterAgentId: alpha.agentId, maxMentionHops: 10 },
        })
        .where(eq(channels.id, channelId));
      const ask = await answer(request.id, alpha.id, '@Beta confirm?');
      await execution.deliverReplyMentions(channelId, ask);
      const plain = await answer(ask, beta.id, content);
      await team.asOwner.stop(channelId, { threadId: null });
      for (let i = 0; i < 2; i++)
        expect((await execution.deliverReplyMentions(channelId, plain)).woke).toBe(false);
      expect(await jobsOf(db, plain)).toHaveLength(0);
      expect(
        await db
          .select()
          .from(channelMessages)
          .where(eq(channelMessages.requestKey, 'wrapup:' + request.id)),
      ).toHaveLength(0);
      const next = await team.asOwner.send(channelId, {
        content: '@Alpha start again',
        mentions: [alpha.id],
        requestKey: 'new',
        routing: 'fallback',
      });
      expect(await jobsOf(db, next.id)).toHaveLength(1);
    },
  );

  it.each(['hops', 'time', 'tasks', 'repeat'] as const)(
    'audits a hand-off blocked by %s once without creating a resumable mention',
    async (reason) => {
      const { alpha, answer, beta, channelId, reply, request } = await setup();
      await db
        .update(channels)
        .set({
          metadata: {
            handoffDetection: true,
            maxDiscussionMinutes: 30,
            maxDiscussionTasks: reason === 'tasks' ? 2 : 40,
            maxMentionHops: reason === 'hops' ? 1 : 10,
            stopRepeatedQuestions: true,
          },
        })
        .where(eq(channels.id, channelId));
      let ask = await answer(request.id, alpha.id, '@Beta confirm?');
      await execution.deliverReplyMentions(channelId, ask);
      if (reason === 'repeat') {
        const first = await answer(ask, beta.id, 'Confirmed.');
        await execution.deliverReplyMentions(channelId, first);
        ask = await answer(first, alpha.id, '@Beta check the revision');
        await execution.deliverReplyMentions(channelId, ask);
      }
      const plain = await answer(ask, beta.id, 'Confirmed.');
      if (reason === 'time')
        await db
          .update(channelJobs)
          .set({ createdAt: new Date(Date.now() - 3600000) })
          .where(eq(channelJobs.messageId, request.id));
      await execution.deliverReplyMentions(channelId, plain);
      await execution.deliverReplyMentions(channelId, plain);
      expect(await jobsOf(db, plain)).toHaveLength(0);
      expect((await reply(plain)).metadata?.discussionStop).toBeUndefined();
      const events = await db
        .select()
        .from(channelAudit)
        .where(
          and(
            eq(channelAudit.channelId, channelId),
            eq(channelAudit.targetId, plain),
            eq(channelAudit.event, 'handoff_skipped'),
          ),
        );
      expect(events).toMatchObject([{ details: { reason, root: request.id, quote: ask } }]);
    },
  );

  it('leaves a pending user decision with its requester', async () => {
    const { alpha, answer, beta, channelId, request, reply } = await setup();
    await db
      .update(channels)
      .set({
        metadata: { handoffDetection: true, inviterAgentId: alpha.agentId, maxMentionHops: 10 },
      })
      .where(eq(channels.id, channelId));
    const ask = await answer(request.id, alpha.id, '@Beta confirm?');
    await execution.deliverReplyMentions(channelId, ask);
    const plain = await answer(ask, beta.id, 'Which option should I use?');
    const { metadata } = await reply(plain);
    await db
      .update(channelMessages)
      .set({ kind: 'ask', metadata: { ...metadata, ask: { status: 'pending' } } })
      .where(eq(channelMessages.id, plain));
    await execution.deliverReplyMentions(channelId, plain);
    expect(await jobsOf(db, plain)).toHaveLength(0);
    expect(
      await db
        .select()
        .from(channelMessages)
        .where(eq(channelMessages.requestKey, 'wrapup:' + request.id)),
    ).toHaveLength(0);
  });

  it.each([false, true])(
    'queues one summary for five branches and a retry (mixed: %s)',
    async (mixed) => {
      const { alpha, answer, beta, channelId, request } = await setup();
      const experts = [beta];
      for (const name of ['Gamma', 'Delta', 'Epsilon', 'Zeta'])
        experts.push(await fixture.addAgent(channelId, name));
      await db
        .update(channels)
        .set({
          metadata: {
            handoffDetection: true,
            inviterAgentId: alpha.agentId,
            maxMentionHops: 10,
          },
        })
        .where(eq(channels.id, channelId));
      const ask = await answer(request.id, alpha.id, '@Beta @Gamma @Delta @Epsilon @Zeta review');
      await execution.deliverReplyMentions(channelId, ask);
      const replies: string[] = [];
      for (const expert of experts.slice(0, mixed ? 3 : 5))
        replies.push(await answer(ask, expert.id, 'Done.'));
      if (mixed) {
        const jobs = await jobsOf(db, ask);
        const failed = jobs.find((job) => job.memberId === experts[3].id)!;
        const silent = jobs.find((job) => job.memberId === experts[4].id)!;
        await execution.claim(channelId, failed.id, lease);
        await execution.accepted(channelId, failed.id);
        await execution.fail(channelId, failed.id, { message: 'ran out of steps' });
        await db
          .update(channelJobs)
          .set({ wake: { followup: { participants: [] }, kind: 'followup' } })
          .where(eq(channelJobs.id, silent.id));
        await execution.claim(channelId, silent.id, lease);
        await execution.accepted(channelId, silent.id);
        expect(await execution.silence(channelId, silent.id, 'nothing to add')).toBe(true);
      }
      await Promise.all(
        [...replies, replies[0]].map((id) => execution.deliverReplyMentions(channelId, id)),
      );
      const wraps = await db
        .select()
        .from(channelMessages)
        .where(
          and(
            eq(channelMessages.channelId, channelId),
            eq(channelMessages.requestKey, 'wrapup:' + request.id),
          ),
        );
      expect(wraps).toHaveLength(1);
      expect(await jobsOf(db, wraps[0].id)).toMatchObject([{ memberId: alpha.id }]);
      expect(wraps[0].metadata?.discussionContext).toMatchObject({
        [alpha.id]: expect.arrayContaining(replies),
      });
    },
  );
});

// A coordinator hands work to a member by posting `@Name` in the project's group Channel
// (`postMessage`); the post wakes the member there like a reply's mention would.
describe('@mentions in Agent posts', () => {
  const post = (
    team: Awaited<ReturnType<typeof setup>>['team'],
    agentId: string,
    content: string,
  ) =>
    team.asOwner.postAgentMessage(team.channel.id, {
      agentId,
      content,
      metadata: { source: 'agent-post' },
      requestKey: `post:${content}`,
    });

  it('records them and wakes the mentioned Agent for the given requester', async () => {
    const { alpha, beta, channelId, reply, team } = await setup();
    const posted = await post(team, alpha.agentId!, '@Beta please fix the build');

    const result = await execution.deliverPostMentions(channelId, posted.id, {
      hops: 1,
      requesterMemberId: team.owner.id,
    });
    expect(result).toMatchObject({ mentions: [beta.id], woke: true });
    expect(await reply(posted.id)).toMatchObject({
      mentions: [beta.id],
      metadata: { mentionHops: 1 },
    });
    const [job] = await jobsOf(db, posted.id);
    expect(job).toMatchObject({ memberId: beta.id, requesterMemberId: team.owner.id });

    expect(
      await execution.deliverPostMentions(channelId, posted.id, {
        hops: 1,
        requesterMemberId: team.owner.id,
      }),
    ).toMatchObject({ mentions: [], woke: false });
    expect(await jobsOf(db, posted.id)).toHaveLength(1);
  });

  it('keeps the ping-pong limit carried over from the posting run', async () => {
    const { alpha, beta, channelId, team } = await setup();
    const posted = await post(team, alpha.agentId!, '@Beta your turn');

    const result = await execution.deliverPostMentions(channelId, posted.id, {
      hops: MAX_REPLY_MENTION_HOPS + 1,
      requesterMemberId: team.owner.id,
    });
    expect(result).toMatchObject({ mentions: [beta.id], woke: false });
    expect(await jobsOf(db, posted.id)).toEqual([]);
  });

  it("counts a person's request as no hop and an Agent's as at least one", async () => {
    const { alpha, answer, channelId, request } = await setup();
    expect(await execution.requestMentionHops(channelId, request.id)).toBe(0);
    const replyId = await answer(request.id, alpha.id, 'done');
    expect(await execution.requestMentionHops(channelId, replyId)).toBe(1);
  });
});

it('T07 joins two completed assignments exactly once for the configured coordinator', async () => {
  vi.stubEnv('AUTONOMY_ENABLED', '1');
  vi.stubEnv('AUTONOMY_SUPERVISION', '1');
  try {
    const { alpha, beta, answer, channelId, request } = await setup();
    const gamma = await fixture.addAgent(channelId, 'Gamma');
    await db
      .update(channels)
      .set({
        metadata: { handoffDetection: true, inviterAgentId: alpha.agentId, maxMentionHops: 10 },
      })
      .where(eq(channels.id, channelId));
    const ask = await answer(request.id, alpha.id, '@Beta @Gamma check these results');
    await execution.deliverReplyMentions(channelId, ask);
    const one = await answer(ask, beta.id, 'First result');
    await execution.deliverReplyMentions(channelId, one);
    expect(await jobsOf(db, one)).toEqual([]);
    const two = await answer(ask, gamma.id, 'Second result');
    await execution.deliverReplyMentions(channelId, two);
    await execution.deliverReplyMentions(channelId, two);
    expect(await jobsOf(db, two)).toMatchObject([{ memberId: alpha.id }]);
  } finally {
    vi.unstubAllEnvs();
  }
});
