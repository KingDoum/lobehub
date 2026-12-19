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
import { channelMembers, channels } from '@/database/schemas';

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

  it('redacts the query and drops results when the reader is revoked during the search', async () => {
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
        await db
          .update(channelMembers)
          .set({ status: 'removed' })
          .where(eq(channelMembers.id, lead.id));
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
});
