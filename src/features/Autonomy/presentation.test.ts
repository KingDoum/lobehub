import { describe, expect, it } from 'vitest';

import {
  conversationIndicator,
  executionSection,
  executionTitle,
  needsAuthorization,
} from './presentation';

describe('autonomy inbox', () => {
  it('promotes authorization blockers and leaves diagnostics and reviews in execution history', () => {
    const state = { status: 'decision', reason: 'budget' } as const;
    expect(needsAuthorization(state)).toBe(false);
    expect(needsAuthorization({ ...state, decisionMode: 'review' })).toBe(false);
    expect(needsAuthorization({ ...state, reason: 'review unavailable' })).toBe(false);
    expect(needsAuthorization({ ...state, decisionMode: 'tool' })).toBe(true);
    expect(needsAuthorization({ ...state, reason: 'approval required' })).toBe(true);
    expect(
      needsAuthorization({ ...state, status: 'terminated', reason: 'approval required' }),
    ).toBe(false);
  });
  it('extracts legacy task names without displaying feedback or internal IDs', () => {
    const task =
      '<task>\n<hint>internal</hint>\nUse the task tools\nT-42 (id: task_hidden) 巡检 NAS\nStatus: running\n</task>';
    expect(executionTitle(task)).toBe('T-42 巡检 NAS');
    expect(
      executionTitle(`<user_feedback>\n<comment>private</comment>\n</user_feedback>\n${task}`),
    ).toBe('T-42 巡检 NAS');
    expect(executionTitle('<task>\n<hint>truncated')).toBe('');
    expect(executionTitle('帮我更新文档')).toBe('帮我更新文档');
  });
});

it('does not let history or hidden approvals populate the activity card', () => {
  const state = { status: 'decision', reason: 'approval required' } as const;
  expect(executionSection(state)).toBe('pendingDecisions');
  expect(executionSection(state, true)).toBe('pendingDecisions');
  expect(executionSection({ ...state, status: 'terminated' }, true)).toBe('autonomy');
  expect(executionSection({ ...state, status: 'terminated', lesson: 'pending' })).toBeUndefined();
  expect(executionSection({ ...state, status: 'completed' })).toBeUndefined();
  expect(executionSection({ ...state, status: 'completed', lesson: 'pending' })).toBe('autonomy');
  expect(executionSection({ ...state, status: 'waiting' })).toBe('autonomy');
});
it('keeps running work in the toolbar and calls out decisions, even after newer work', () => {
  expect(conversationIndicator([])).toBeUndefined();
  expect(conversationIndicator([{ status: 'terminated' }])).toBeUndefined();
  expect(conversationIndicator([{ status: 'running' }])).toBe('running');
  expect(conversationIndicator([{ status: 'running' }, { status: 'decision' }])).toBe('decision');
  expect(conversationIndicator([{ status: 'completed' }])).toBe('completed');
});

it('omits counters on older servers without limits', async () => {
  const { executionCounters } = await import('./presentation');
  expect(executionCounters({ continuations: 1, reworks: 0 })).toBeUndefined();
});

it('keeps independent requests in one topic and excludes tools and reviews from bulk rejection', async () => {
  const { canRejectContinuation, distinctApprovals } = await import('./presentation');
  const state = { source: 'chat', status: 'decision', reason: 'approval required' } as const;
  expect(canRejectContinuation(state)).toBe(true);
  for (const decisionMode of ['review', 'manual', 'tool'] as const)
    expect(canRejectContinuation({ ...state, decisionMode })).toBe(false);
  const row = { topicId: 't', operationId: 'op', state: { ...state, decisionMode: 'tool' } };
  expect(
    distinctApprovals([row, row, { ...row, operationId: 'other' }] as Parameters<
      typeof distinctApprovals
    >[0]),
  ).toHaveLength(2);
});
