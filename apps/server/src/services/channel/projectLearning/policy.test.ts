import { describe, expect, it } from 'vitest';

import {
  canEnqueueProjectLearningClose,
  nextProjectLearningCloseState,
} from '@/database/repositories/channel/projectLearningState';

import { extractProjectLearningClose } from './closeSummary';
import {
  canReadProjectLearning,
  normalizeProjectLearningResult,
  projectLearningCloseKey,
  projectLearningFlags,
  projectLearningScopeKey,
  redactProjectLearningQuery,
  searchProjectLearning,
} from './policy';
import type { ProjectLearningSearchAdapter } from './types';

const scope = {
  channelId: 'chn_1',
  initialRequestId: 'msg_initial',
  threadId: 'cht_1',
  workspaceId: 'ws_1',
};
const scopeKey = projectLearningScopeKey(scope);
const readerAgentId = 'agt_reader';

describe('project learning policy', () => {
  it('is disabled unless each independent switch is explicitly enabled', () => {
    expect(projectLearningFlags({})).toEqual({ extraction: false, retrieval: false });
    expect(
      projectLearningFlags({
        CHANNEL_PROJECT_LEARNING_EXTRACTION_ENABLED: '1',
        CHANNEL_PROJECT_LEARNING_RETRIEVAL_ENABLED: '1',
      }),
    ).toEqual({ extraction: true, retrieval: true });
  });

  it('rejects results from another project scope', () => {
    expect(
      normalizeProjectLearningResult(
        {
          hits: [],
          readerAgentId,
          scopeKey: projectLearningScopeKey({ ...scope, initialRequestId: 'msg_other' }),
          status: 'hit',
        },
        scopeKey,
        readerAgentId,
      ),
    ).toEqual({ hits: [], readerAgentId, scopeKey, status: 'denied' });
  });

  it('rejects malformed adapter data instead of putting it in the prompt', () => {
    expect(
      normalizeProjectLearningResult(
        {
          hits: [{ id: 'rule', version: 'v1' }] as never,
          readerAgentId,
          scopeKey,
          status: 'hit',
        },
        scopeKey,
        readerAgentId,
      ),
    ).toEqual({ hits: [], readerAgentId, scopeKey, status: 'invalid' });
  });

  it('rejects a result returned for a different reader identity', () => {
    expect(
      normalizeProjectLearningResult(
        { hits: [], readerAgentId: 'agt_other', scopeKey, status: 'no-hit' },
        scopeKey,
        readerAgentId,
      ),
    ).toEqual({ hits: [], readerAgentId, scopeKey, status: 'denied' });
  });

  it('redacts credentials, paths, code blocks and long identifiers before querying', () => {
    const query = redactProjectLearningQuery(
      [
        'Fix timeout fallback for channel retries',
        'password=hunter2 token: abcdef',
        'see https://internal.example/path and user@example.com',
        '```ts\nconst secret = process.env.TOKEN\n```',
        'file /home/admin/private-project/file.ts',
      ].join('\n'),
    );

    expect(query).toContain('timeout fallback for channel retries');
    expect(query).not.toMatch(/hunter2|internal\.example|user@|TOKEN|home\/admin|abcdef/);
  });

  it('rechecks the owner and active reader on every handoff', () => {
    const task = {
      initialRequestId: 'msg_initial',
      owner: 'mem_reader',
      stage: 'audit',
    };
    expect(
      canReadProjectLearning({
        member: { agentId: 'agt_reader', id: 'mem_reader', status: 'active' },
        projectStage: 'audit',
        task,
      }),
    ).toBe(true);
    expect(
      canReadProjectLearning({
        member: { agentId: 'agt_reader', id: 'mem_reader', status: 'removed' },
        projectStage: 'audit',
        task,
      }),
    ).toBe(false);
    expect(
      canReadProjectLearning({
        member: { agentId: 'agt_replacement', id: 'mem_reader', status: 'active' },
        projectStage: 'acceptance',
        task,
      }),
    ).toBe(false);
  });

  it('keeps a replay close key stable and separates a new project run', () => {
    expect(projectLearningCloseKey(scope, 'msg_accept')).toBe(
      projectLearningCloseKey({ ...scope }, 'msg_accept'),
    );
    expect(projectLearningCloseKey(scope, 'msg_accept')).not.toBe(
      projectLearningCloseKey({ ...scope, initialRequestId: 'msg_next' }, 'msg_accept'),
    );
  });

  it('bounds the result to three rules and 300-character summaries', () => {
    const hit = (id: string) => ({
      applicability: 'applies',
      checks: ['counterexample'],
      exclusions: 'none',
      id,
      source: 'isolated test',
      summary: 'x'.repeat(400),
      version: 'v1',
    });
    const result = normalizeProjectLearningResult(
      {
        hits: [hit('one'), hit('two'), hit('three'), hit('four')],
        readerAgentId,
        scopeKey,
        status: 'hit',
      },
      scopeKey,
      readerAgentId,
    );

    expect(result.hits).toHaveLength(3);
    expect(result.hits[0].summary).toHaveLength(300);
  });

  it('returns timeout once and keeps the original assignment without retrying', async () => {
    let calls = 0;
    const adapter: ProjectLearningSearchAdapter = {
      search: async () => {
        calls += 1;
        return await new Promise(() => {});
      },
    };
    const result = await searchProjectLearning(
      adapter,
      {
        principal: { agentId: 'agt_1', memberId: 'mem_1', userId: 'usr_1' },
        query: { failures: [], goal: 'goal', modules: [] },
        scope,
        signal: new AbortController().signal,
      },
      10,
    );

    expect(result.status).toBe('timeout');
    expect(calls).toBe(1);
  });
});

describe('project learning close summaries', () => {
  it('queues only an applied done transition with a stable initial request', () => {
    expect(canEnqueueProjectLearningClose({ initialRequestId: 'msg_initial', stage: 'done' })).toBe(
      true,
    );
    for (const stage of ['blocked', 'failed', 'limit', 'acceptance'])
      expect(canEnqueueProjectLearningClose({ initialRequestId: 'msg_initial', stage })).toBe(
        false,
      );
    expect(canEnqueueProjectLearningClose({ stage: 'done' })).toBe(false);
  });

  it('does not replay an already settled close after a restart', () => {
    expect(nextProjectLearningCloseState('pending', 'checked-no-new')).toBe('processed');
    expect(nextProjectLearningCloseState('pending', 'extraction-failed')).toBe('needs-evidence');
    expect(nextProjectLearningCloseState('processed', 'candidate')).toBe('processed');
    expect(nextProjectLearningCloseState('needs-evidence', 'checked-no-new')).toBe(
      'needs-evidence',
    );
  });

  it('distinguishes checked-no-new from a missing extraction', () => {
    expect(
      extractProjectLearningClose(
        '【验收通过】完成\n<project_experience_summary>{"outcome":"checked-no-new"}</project_experience_summary>',
      ),
    ).toMatchObject({ candidateCount: 0, outcome: 'checked-no-new' });
    expect(extractProjectLearningClose('【验收通过】完成')).toMatchObject({
      candidateCount: 0,
      outcome: 'extraction-failed',
    });
  });

  it('accepts a candidate as data without approving it', () => {
    const candidate = {
      acceptanceItems: ['A-1'],
      applicability: 'response lost after a write',
      checks: ['response timeout, assert one write'],
      counterexample: 'switch entries and write twice',
      evidence: [
        { kind: 'engineering', messageId: 'msg_engineering', verified: true },
        { kind: 'audit', messageId: 'msg_audit', verified: true },
      ],
      management: 'candidate only',
      rule: 'query the receipt before any retry',
      source: 'isolated project',
      version: 'v1',
    };
    expect(
      extractProjectLearningClose(
        `<project_experience_summary>${JSON.stringify({ candidates: [candidate], outcome: 'candidate' })}</project_experience_summary>`,
      ),
    ).toMatchObject({ candidateCount: 1, outcome: 'candidate' });
  });

  it('rejects duplicate, trailing, summary-only and unverified evidence', () => {
    const candidate = {
      acceptanceItems: ['A-1'],
      applicability: 'applicable',
      checks: ['one check'],
      counterexample: 'one counterexample',
      evidence: [{ kind: 'engineering', messageId: 'summary', verified: true }],
      management: 'pending review',
      rule: 'a rule',
      source: 'one summary',
      version: 'v1',
    };
    const summary = JSON.stringify({ candidates: [candidate], outcome: 'candidate' });
    expect(
      extractProjectLearningClose(
        `<project_experience_summary>${summary}</project_experience_summary>`,
      ).outcome,
    ).toBe('extraction-failed');
    expect(
      extractProjectLearningClose(
        `<project_experience_summary>${summary}</project_experience_summary><project_experience_summary>${summary}</project_experience_summary>`,
      ).outcome,
    ).toBe('extraction-failed');
    expect(
      extractProjectLearningClose(
        `<project_experience_summary>${summary}</project_experience_summary> trailing`,
      ).outcome,
    ).toBe('extraction-failed');
    expect(
      extractProjectLearningClose(
        `<project_experience_summary>{"outcome":"checked-no-new"}</project_experience_summary>`,
      ).outcome,
    ).toBe('checked-no-new');
    const unverified = structuredClone(candidate);
    unverified.evidence[0].verified = false;
    expect(
      extractProjectLearningClose(
        `<project_experience_summary>${JSON.stringify({ candidates: [unverified], outcome: 'candidate' })}</project_experience_summary>`,
      ).outcome,
    ).toBe('extraction-failed');
  });
});
