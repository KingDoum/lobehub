// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createChannelFixture } from '@/database/repositories/channel/__tests__/testUtils';
import { autonomyExperiences } from '@/database/schemas';

import { govern, recordFeedback } from './governance';
import { learn, recall, recallChannel } from './index';

const db = await getTestDB();
const fixture = createChannelFixture(db, 'autonomy-learning');

beforeEach(async () => {
  await fixture.setup();
  vi.stubEnv('AUTONOMY_ENABLED', '1');
  vi.stubEnv('AUTONOMY_LEARNING', '1');
});

afterEach(async () => {
  await fixture.cleanup();
  vi.unstubAllEnvs();
});

describe('autonomy learning storage and isolation', () => {
  it('reuses a verified experience across topics while isolating user, workspace and Agent', async () => {
    const { channel } = await fixture.createTeamChannel();
    const agentA = await fixture.addAgent(channel.id, 'Learning Agent');
    const agentB = await fixture.addAgent(channel.id, 'Other Agent');
    const executionId = crypto.randomUUID();
    const input = {
      agentId: agentA.agentId!,
      executionId,
      goal: 'Fix the dependency lockfile mismatch',
      topicId: 'topic-first-run',
      userId: fixture.ownerId,
      workspaceId: fixture.workspaceId,
    };

    await learn(db, {
      ...input,
      evidence: [
        { kind: 'audit', verified: true, messageId: 'audit-message' },
        { criterionId: 'result-verified', toolName: 'verifyFile', summary: 'token=hidden' },
        { kind: 'engineering', verified: true, messageId: 'engineering-message' },
        { text: 'private raw transcript and token=hidden' },
      ],
      hits: ['Regenerate the lockfile after changing the CLI dependency class.'],
      reason: 'Desktop build failed because dependency metadata changed.',
      reworks: 1,
      version: 2,
    });

    const [lesson] = await db.select().from(autonomyExperiences);
    expect(lesson.state.resolution).toContainEqual(expect.stringContaining('verifyFile'));
    await expect(
      recall(db, {
        ...input,
        executionId: 'next-execution',
        goal: 'The lockfile mismatch appeared again during the dependency update.',
        topicId: 'topic-next-run',
      }),
    ).resolves.toEqual([
      expect.stringContaining('Regenerate the lockfile after changing the CLI dependency class.'),
    ]);

    await expect(
      recall(db, {
        ...input,
        agentId: agentB.agentId!,
        goal: 'lockfile dependency mismatch',
        topicId: 'topic-next-run',
      }),
    ).resolves.toEqual([]);
    await expect(
      recall(db, {
        ...input,
        goal: 'Please help fix this task.',
        topicId: 'topic-next-run',
      }),
    ).resolves.toEqual([]);
    await expect(
      recall(db, {
        ...input,
        userId: fixture.memberId,
        goal: 'lockfile dependency mismatch',
        topicId: 'topic-next-run',
      }),
    ).resolves.toEqual([]);
    await expect(
      recall(db, {
        ...input,
        workspaceId: undefined,
        goal: 'lockfile dependency mismatch',
        topicId: 'topic-next-run',
      }),
    ).resolves.toEqual([]);

    await recordFeedback(db, {
      ...input,
      adopted: true,
      corrected: false,
      successful: true,
    });
    await learn(db, {
      ...input,
      evidence: [
        { kind: 'audit', verified: true, messageId: 'audit-message' },
        { kind: 'engineering', verified: true, messageId: 'engineering-message' },
        { text: 'private raw transcript and token=hidden' },
      ],
      hits: ['Regenerate the lockfile after changing the CLI dependency class.'],
      reason: 'Desktop build failed because dependency metadata changed.',
      reworks: 1,
      version: 2,
    });
    const [stored] = await db
      .select({ state: autonomyExperiences.state })
      .from(autonomyExperiences);
    expect(stored.state).toMatchObject({
      feedback: { adopted: 1, corrected: 0, successful: 1, total: 1 },
      status: 'active',
    });
    expect(JSON.stringify(stored.state)).not.toContain('private raw transcript');
    expect(JSON.stringify(stored.state)).not.toContain('hidden');
  });

  it('does not read or write when the feature flag is off', async () => {
    const { channel } = await fixture.createTeamChannel();
    const agent = await fixture.addAgent(channel.id, 'Disabled Agent');
    vi.stubEnv('AUTONOMY_LEARNING', '0');

    await learn(db, {
      agentId: agent.agentId!,
      evidence: [],
      executionId: crypto.randomUUID(),
      goal: 'A goal',
      hits: [],
      reason: 'A reason',
      reworks: 0,
      topicId: 'topic-disabled',
      userId: fixture.ownerId,
      version: 1,
      workspaceId: fixture.workspaceId,
    });

    await expect(
      recall(db, {
        agentId: agent.agentId!,
        executionId: 'next',
        goal: 'A reason',
        topicId: 'topic-disabled',
        userId: fixture.ownerId,
        workspaceId: fixture.workspaceId,
      }),
    ).resolves.toEqual([]);
    await expect(db.select().from(autonomyExperiences)).resolves.toEqual([]);
  });

  it('requires both autonomy feature flags', async () => {
    const { channel } = await fixture.createTeamChannel();
    const agent = await fixture.addAgent(channel.id, 'Disabled Agent');
    vi.stubEnv('AUTONOMY_ENABLED', '0');

    await learn(db, {
      agentId: agent.agentId!,
      evidence: [],
      executionId: crypto.randomUUID(),
      goal: 'A goal',
      hits: [],
      reason: 'A reason',
      reworks: 0,
      topicId: 'topic-disabled',
      userId: fixture.ownerId,
      version: 1,
      workspaceId: fixture.workspaceId,
    });

    await expect(
      recall(db, {
        agentId: agent.agentId!,
        executionId: 'next',
        goal: 'A reason',
        topicId: 'topic-disabled',
        userId: fixture.ownerId,
        workspaceId: fixture.workspaceId,
      }),
    ).resolves.toEqual([]);
  });

  it('keeps pending channel experience invisible until review and confines it to its channel', async () => {
    const { channel } = await fixture.createTeamChannel();
    const agent = await fixture.addAgent(channel.id, 'Channel Learning Agent');
    const input = {
      agentId: agent.agentId!,
      executionId: crypto.randomUUID(),
      goal: 'The dependency lockfile mismatch keeps breaking Desktop builds.',
      topicId: 'topic-one',
      userId: fixture.ownerId,
      workspaceId: fixture.workspaceId,
    };
    await learn(db, {
      ...input,
      evidence: [
        {
          criterionId: 'build-passes',
          observedAt: '2026-12-20T00:00:00Z',
          reference: 'acceptance-run-12',
          source: 'acceptance',
          verified: true,
        },
      ],
      hits: ['Regenerate the dependency lockfile after the CLI dependency changes.'],
      reason: 'The lockfile missed a dependency metadata change.',
      reworks: 0,
      version: 1,
      scope: { channelId: channel.id, reviewed: false, type: 'channel' },
    });
    const governed = await govern(db, {
      ...input,
      action: 'approve',
      reason: 'Engineering and acceptance evidence were verified.',
      scope: { channelId: channel.id, type: 'channel' },
    });
    expect(governed).toBe(true);

    const recallInput = { ...input, executionId: 'later', topicId: 'topic-two' };
    await expect(recall(db, recallInput)).resolves.toEqual([]);
    await expect(recallChannel(db, { ...recallInput, channelId: channel.id })).resolves.toEqual([
      expect.stringContaining(
        'Regenerate the dependency lockfile after the CLI dependency changes.',
      ),
    ]);

    await expect(
      recallChannel(db, { ...recallInput, channelId: `${channel.id}-other` }),
    ).resolves.toEqual([]);
    await expect(recall(db, recallInput)).resolves.toEqual([]);
  });
});
