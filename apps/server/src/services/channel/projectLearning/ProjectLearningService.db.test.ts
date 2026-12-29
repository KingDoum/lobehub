// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChannelExecutionRepository } from '@/database/repositories/channel';
import {
  createChannelFixture,
  jobsOf,
  lease,
} from '@/database/repositories/channel/__tests__/testUtils';
import { channels, channelThreads } from '@/database/schemas';

import { learn } from '../../autonomy/learning';
import { govern } from '../../autonomy/learning/governance';
import { projectLearningScopeKey } from './policy';
import { ProjectLearningService } from './ProjectLearningService';
import type { ProjectLearningSearchAdapter } from './types';

const db = await getTestDB();
const fixture = createChannelFixture(db, 'project-learning-service');
const execution = new ChannelExecutionRepository(db);

beforeEach(fixture.setup);
afterEach(async () => {
  await fixture.cleanup();
  vi.restoreAllMocks();
});

describe('ProjectLearningService authorization', () => {
  it('does not query while retrieval is disabled', async () => {
    const adapter = { search: vi.fn() };
    const service = new ProjectLearningService(db, adapter, () => ({
      extraction: false,
      retrieval: false,
    }));

    await expect(
      service.retrieve({
        channelId: 'chn_unused',
        executionUserId: 'usr_unused',
        memberId: 'mem_unused',
        projectStage: 'planning',
        requestContent: 'private request',
        targetId: 'job_unused',
        threadId: 'cht_unused',
      }),
    ).resolves.toEqual({ status: 'disabled' });
    expect(adapter.search).not.toHaveBeenCalled();
  });

  it('redacts the query and drops results when the task scope changes during the search', async () => {
    const team = await fixture.createTeamChannel();
    const lead = await fixture.addAgent(team.channel.id, 'Lead');
    await fixture.addAgent(team.channel.id, 'Codex工程师');
    await fixture.addAgent(team.channel.id, 'Codex审计官');
    await db
      .update(channels)
      .set({ metadata: { inviterAgentId: lead.agentId } })
      .where(eq(channels.id, team.channel.id));
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Lead 【项目：Learning】\nFix timeout fallback\nTOKEN=TOP_SECRET',
      mentions: [lead.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [job] = await jobsOf(db, request.id);
    const claim = await execution.claim(team.channel.id, job.id, lease);
    let queryGoal: string | undefined;
    const adapter: ProjectLearningSearchAdapter = {
      search: async (input) => {
        queryGoal = input.query.goal;
        const [thread] = await db
          .select()
          .from(channelThreads)
          .where(eq(channelThreads.id, input.scope.threadId));
        await db
          .update(channelThreads)
          .set({
            metadata: {
              ...thread.metadata,
              projectTask: {
                ...thread.metadata?.projectTask,
                initialRequestId: 'changed-request',
              },
            },
          })
          .where(eq(channelThreads.id, input.scope.threadId));
        return {
          hits: [
            {
              applicability: 'applies',
              checks: ['check'],
              exclusions: 'none',
              id: 'rule-1',
              source: 'isolated',
              summary: 'must not be exposed after revocation',
              version: 'v1',
            },
          ],
          readerAgentId: input.principal.agentId,
          scopeKey: projectLearningScopeKey(input.scope),
          status: 'hit' as const,
        };
      },
    };
    const service = new ProjectLearningService(db, adapter, () => ({
      extraction: false,
      retrieval: true,
    }));

    const result = await service.retrieve({
      channelId: team.channel.id,
      executionUserId: fixture.ownerId,
      memberId: lead.id,
      projectStage: 'planning',
      requestContent: request.content,
      targetId: job.id,
      threadId: claim?.job.threadId ?? null,
    });

    expect(queryGoal).toContain('timeout fallback');
    expect(queryGoal).not.toContain('TOP_SECRET');
    expect(result.status).toBe('denied');
    expect(result.prompt).not.toContain('must not be exposed');
  });

  it('retrieves verified autonomy experience through its default adapter', async () => {
    vi.stubEnv('AUTONOMY_ENABLED', '1');
    vi.stubEnv('AUTONOMY_LEARNING', '1');
    const team = await fixture.createTeamChannel();
    const lead = await fixture.addAgent(team.channel.id, 'Lead');
    await fixture.addAgent(team.channel.id, 'Codex工程师');
    await fixture.addAgent(team.channel.id, 'Codex审计官');
    await db
      .update(channels)
      .set({ metadata: { inviterAgentId: lead.agentId } })
      .where(eq(channels.id, team.channel.id));
    const request = await team.asOwner.send(team.channel.id, {
      content: '@Lead 【项目：Learning】\nFix dependency lockfile mismatch',
      mentions: [lead.id],
      requestKey: crypto.randomUUID(),
      routing: 'fallback',
    });
    const [job] = await jobsOf(db, request.id);
    const claim = await execution.claim(team.channel.id, job.id, lease);
    const threadId = claim?.job.threadId;
    expect(threadId).toBeTruthy();
    await db
      .update(channelThreads)
      .set({
        metadata: {
          projectTask: {
            auditor: 'auditor-member',
            engineer: 'engineer-member',
            initialRequestId: request.id,
            owner: lead.id,
            stage: 'planning',
          },
        },
      })
      .where(eq(channelThreads.id, threadId!));

    const executionId = crypto.randomUUID();
    await learn(db, {
      agentId: lead.agentId!,
      evidence: [{ kind: 'engineering', verified: true, messageId: request.id }],
      executionId,
      goal: 'Fix dependency lockfile mismatch',
      hits: ['Regenerate the lockfile after changing dependency metadata.'],
      reason: 'Desktop builds fail when dependency metadata is stale.',
      reworks: 1,
      topicId: 'previous-thread',
      userId: fixture.ownerId,
      version: 1,
      workspaceId: fixture.workspaceId,
      scope: { channelId: team.channel.id, reviewed: true, type: 'channel' },
    });
    await govern(db, {
      agentId: lead.agentId!,
      action: 'approve',
      executionId,
      goal: 'Fix dependency lockfile mismatch',
      reason: 'Evidence was reviewed.',
      topicId: 'previous-thread',
      userId: fixture.ownerId,
      workspaceId: fixture.workspaceId,
      scope: { channelId: team.channel.id, type: 'channel' },
    });
    const service = new ProjectLearningService(db, undefined, () => ({
      extraction: false,
      retrieval: true,
    }));

    const result = await service.retrieve({
      channelId: team.channel.id,
      executionUserId: fixture.ownerId,
      memberId: lead.id,
      projectStage: 'planning',
      requestContent: request.content,
      targetId: job.id,
      threadId: threadId!,
    });

    expect(result.status).toBe('hit');
    expect(result.prompt).toContain('Regenerate the lockfile after changing dependency metadata.');
  });
});
