import { describe, expect, it } from 'vitest';

import {
  channelCollaborationPolicy,
  channelPolicyEnv,
  DEFAULT_DISCUSSION_MINUTES,
  DEFAULT_DISCUSSION_TASKS,
  DEFAULT_MENTION_HOPS,
  mentionHopLimit,
} from './policy';

/** A normal group Channel: no Agent pair, no project, no direct conversation. */
const group = (metadata: Record<string, unknown> | null = null) =>
  ({ agentId: null, agentPairKey: null, metadata, peerUserId: null, projectId: null }) as any;

/** A Channel with a non-group kind set, for the exclusion rules. */
const subject = (overrides: Record<string, unknown>) => ({ ...group(), ...overrides }) as any;

describe('channel collaboration policy', () => {
  it('falls back to the code defaults when nothing is configured', () => {
    const policy = channelCollaborationPolicy(group(), {});
    expect(policy).toMatchObject({
      discussionEnabled: false,
      handoffDetection: false,
      mainFirst: false,
      maxDiscussionMinutes: DEFAULT_DISCUSSION_MINUTES,
      maxDiscussionTasks: DEFAULT_DISCUSSION_TASKS,
      maxMentionHops: DEFAULT_MENTION_HOPS,
      sources: { maxMentionHops: 'default', mainFirst: 'default' },
      stopRepeatedQuestions: false,
    });
  });

  it('lets the Channel override the deployment default', () => {
    const policy = channelCollaborationPolicy(
      group({ maxDiscussionMinutes: 60, maxDiscussionTasks: 80, maxMentionHops: 10, mainFirst: true }),
      { maxDiscussionMinutes: 45, maxDiscussionTasks: 50, maxMentionHops: 5, mainFirst: false },
    );
    expect(policy).toMatchObject({
      discussionEnabled: true,
      mainFirst: true,
      maxDiscussionMinutes: 60,
      maxDiscussionTasks: 80,
      maxMentionHops: 10,
      sources: {
        mainFirst: 'channel',
        maxDiscussionMinutes: 'channel',
        maxDiscussionTasks: 'channel',
        maxMentionHops: 'channel',
      },
    });
  });

  it('honours an explicit false in the Channel over a global true', () => {
    const policy = channelCollaborationPolicy(
      group({ handoffDetection: false, mainFirst: false, stopRepeatedQuestions: false }),
      { handoffDetection: true, mainFirst: true, stopRepeatedQuestions: true },
    );
    expect(policy.mainFirst).toBe(false);
    expect(policy.stopRepeatedQuestions).toBe(false);
    expect(policy.handoffDetection).toBe(false);
    expect(policy.sources.mainFirst).toBe('channel');
  });

  it('reads the deployment layer from the documented environment names', () => {
    const env = channelPolicyEnv({
      CHANNEL_DEFAULT_COORDINATOR_AGENT_ID: ' agt_default ',
      CHANNEL_HANDOFF_DETECTION: '1',
      CHANNEL_MAIN_FIRST: 'true',
      CHANNEL_MAX_DISCUSSION_MINUTES: '90',
      CHANNEL_MAX_DISCUSSION_TASKS: '60',
      CHANNEL_MAX_MENTION_HOPS: '12',
      CHANNEL_STOP_REPEATED_QUESTIONS: 'on',
    });
    expect(env).toEqual({
      coordinatorAgentId: 'agt_default',
      handoffDetection: true,
      mainFirst: true,
      maxDiscussionMinutes: 90,
      maxDiscussionTasks: 60,
      maxMentionHops: 12,
      stopRepeatedQuestions: true,
    });
    expect(channelPolicyEnv({ CHANNEL_MAIN_FIRST: 'maybe' }).mainFirst).toBeUndefined();
  });

  it('clamps or ignores an invalid Channel value instead of half-applying it', () => {
    const clamped = channelCollaborationPolicy(
      group({ maxDiscussionMinutes: 999, maxDiscussionTasks: 999, maxMentionHops: 100 }),
      {},
    );
    expect(clamped.maxMentionHops).toBe(50);
    expect(clamped.maxDiscussionMinutes).toBe(240);
    expect(clamped.maxDiscussionTasks).toBe(200);

    const raised = channelCollaborationPolicy(group({ maxMentionHops: 0 }), {});
    expect(raised.maxMentionHops).toBe(1);

    const ignored = channelCollaborationPolicy(
      group({ maxDiscussionMinutes: -5, maxDiscussionTasks: 0, maxMentionHops: 'ten' }),
      { maxMentionHops: 7 },
    );
    expect(ignored.maxDiscussionMinutes).toBe(DEFAULT_DISCUSSION_MINUTES);
    expect(ignored.maxDiscussionTasks).toBe(DEFAULT_DISCUSSION_TASKS);
    // An invalid Channel value is "not configured there", so the deployment layer applies.
    expect(ignored.maxMentionHops).toBe(7);
    expect(ignored.sources.maxMentionHops).toBe('env');
  });

  it('keeps private, project and one-Agent Channels out of discussion tracking', () => {
    const configured = { maxMentionHops: 10 };
    expect(channelCollaborationPolicy(group(configured), {}).discussionEnabled).toBe(true);
    for (const owner of ['agentPairKey', 'agentId', 'peerUserId', 'projectId']) {
      const channel = { ...group(configured), [owner]: 'x' };
      expect(channelCollaborationPolicy(channel, {}).discussionEnabled).toBe(false);
    }
  });

  it('turns tracking on when the deployment budgets a discussion', () => {
    expect(channelCollaborationPolicy(group(), { maxMentionHops: 10 }).discussionEnabled).toBe(true);
    expect(channelCollaborationPolicy(group(), { stopRepeatedQuestions: true }).discussionEnabled).toBe(
      true,
    );
    expect(channelCollaborationPolicy(group(), { mainFirst: true }).discussionEnabled).toBe(false);
  });

  it('resolves the coordinator by metadata, then deployment default, and allows an opt-out', () => {
    const byChannel = channelCollaborationPolicy(group({ inviterAgentId: 'agt_channel' }), {
      coordinatorAgentId: 'agt_env',
    });
    expect(byChannel.coordinatorAgentId).toBe('agt_channel');
    expect(byChannel.sources.coordinator).toBe('channel');

    const byEnv = channelCollaborationPolicy(group(), { coordinatorAgentId: 'agt_env' });
    expect(byEnv.coordinatorAgentId).toBe('agt_env');
    expect(byEnv.coordinatorDisabled).toBe(false);

    // An explicit null or empty string switches dynamic invitations off for that Channel.
    for (const value of [null, '']) {
      const off = channelCollaborationPolicy(group({ inviterAgentId: value }), {
        coordinatorAgentId: 'agt_env',
      });
      expect(off.coordinatorAgentId).toBeUndefined();
      expect(off.coordinatorDisabled).toBe(true);
      expect(off.sources.coordinator).toBe('channel');
    }
  });

  it('leaves hand-off detection off unless the Channel or deployment turns it on', () => {
    expect(channelCollaborationPolicy(group(), {}).handoffDetection).toBe(false);
    expect(channelCollaborationPolicy(group(), { handoffDetection: true }).handoffDetection).toBe(
      true,
    );
    expect(channelCollaborationPolicy(group({ handoffDetection: true }), {}).handoffDetection).toBe(
      true,
    );
  });

  it('only applies a hop budget outside discussion tracking as the upstream default', () => {
    const channel = group({ maxMentionHops: 10 });
    expect(mentionHopLimit(channel, { tracking: true }, {})).toBe(10);
    expect(mentionHopLimit(channel, { tracking: false }, {})).toBe(DEFAULT_MENTION_HOPS);
  });

  it('keeps the deployment layer out of a private, project or one-Agent Channel', () => {
    const env = { handoffDetection: true, mainFirst: true, maxMentionHops: 10 };
    for (const channel of [
      subject({ projectId: 'prj_1' }),
      subject({ agentId: 'agt_solo' }),
      subject({ peerUserId: 'usr_peer' }),
      subject({ agentPairKey: 'pair_1' }),
    ]) {
      const policy = channelCollaborationPolicy(channel, env);
      expect(policy.mainFirst).toBe(false);
      expect(policy.maxMentionHops).toBe(DEFAULT_MENTION_HOPS);
      expect(policy.handoffDetection).toBe(false);
      expect(policy.discussionEnabled).toBe(false);
      expect(policy.coordinatorAgentId).toBeUndefined();
    }
  });

  it('rejects an out-of-range deployment value instead of taking the maximum', () => {
    const env = channelPolicyEnv({
      CHANNEL_HANDOFF_DETECTION: 'maybe',
      CHANNEL_MAIN_FIRST: '0',
      CHANNEL_MAX_DISCUSSION_MINUTES: '999',
      CHANNEL_MAX_DISCUSSION_TASKS: '1',
      CHANNEL_MAX_MENTION_HOPS: '0',
    });
    expect(env.mainFirst).toBe(false);
    expect(env.handoffDetection).toBeUndefined();
    expect(env.maxDiscussionMinutes).toBeUndefined();
    expect(env.maxDiscussionTasks).toBeUndefined();
    expect(env.maxMentionHops).toBeUndefined();
    const policy = channelCollaborationPolicy(group(), env);
    expect(policy.maxDiscussionMinutes).toBe(DEFAULT_DISCUSSION_MINUTES);
    expect(policy.maxDiscussionTasks).toBe(DEFAULT_DISCUSSION_TASKS);
    expect(policy.maxMentionHops).toBe(DEFAULT_MENTION_HOPS);
    expect(policy.discussionEnabled).toBe(false);
  });

  it('keeps a Channel-owned small budget, which an existing Channel may rely on', () => {
    const policy = channelCollaborationPolicy(group({ maxDiscussionTasks: 1 }), {});
    expect(policy.maxDiscussionTasks).toBe(1);
    expect(policy.discussionEnabled).toBe(true);
  });
});
