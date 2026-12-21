import { describe, expect, it } from 'vitest';

import { decide, eligibleTrigger, isExecution } from './policy';

describe('supervision policy', () => {
  it('T25 excludes headless Goal, Cron and orchestrated composer calls', () => {
    for (const trigger of [undefined, 'goal', 'cron', 'bot'])
      expect(eligibleTrigger(trigger, false)).toBe(false);
    expect(eligibleTrigger('chat', true)).toBe(false);
    expect(eligibleTrigger('chat', false)).toBe(true);
    expect(eligibleTrigger('task', false)).toBe(true);
    expect(eligibleTrigger('channel', true)).toBe(true);
  });
  it('recognizes assigned work and concrete execution requests', () => {
    expect(isExecution({ goal: 'anything', toolCalls: 0, assigned: true })).toBe(true);
    expect(isExecution({ goal: 'Deploy the staging image and verify health', toolCalls: 0 })).toBe(
      true,
    );
    expect(isExecution({ goal: '帮我修复登录页面并提交改动', toolCalls: 0 })).toBe(true);
    expect(isExecution({ goal: 'Can you deploy the staging image?', toolCalls: 0 })).toBe(true);
    expect(isExecution({ goal: 'The checkout bug still crashes on Safari', toolCalls: 1 })).toBe(
      true,
    );
  });

  it('keeps discussion and ordinary questions out of execution', () => {
    expect(isExecution({ goal: 'How do I deploy a staging image?', toolCalls: 1 })).toBe(false);
    expect(isExecution({ goal: 'Should we deploy a staging image?', toolCalls: 2 })).toBe(false);
    expect(isExecution({ goal: 'Do not deploy the staging image', toolCalls: 0 })).toBe(false);
    expect(isExecution({ goal: '不要部署当前版本', toolCalls: 0 })).toBe(false);
    expect(isExecution({ goal: 'A harmless sentence', toolCalls: 12 })).toBe(false);
    expect(isExecution({ goal: 'Explain how this code works', toolCalls: 0 })).toBe(false);
    expect(isExecution({ goal: '', toolCalls: 0 })).toBe(false);
  });

  it('routes uncertain results and authorization blockers to a decision', () => {
    expect(
      decide({
        reply: 'The operation may or may not have completed.',
        toolCalls: 1,
        continuations: 0,
        retries: 0,
        maxRetries: 3,
        maxContinuations: 2,
        uncertain: true,
      }).action,
    ).toBe('decision');
    expect(
      decide({
        reply: '',
        error: 'Permission denied',
        toolCalls: 0,
        continuations: 0,
        retries: 0,
        maxRetries: 3,
        maxContinuations: 2,
        uncertain: false,
      }).action,
    ).toBe('decision');
  });

  it('waits with bounded backoff for transient errors and fails after the retry limit', () => {
    const input = {
      reply: '',
      error: 'Request timed out',
      toolCalls: 0,
      continuations: 0,
      retries: 1,
      maxRetries: 3,
      maxContinuations: 2,
      uncertain: false,
    };
    expect(decide(input)).toMatchObject({ action: 'wait', delayMs: 30_000 });
    expect(decide({ ...input, retries: 3 }).action).toBe('failed');
  });

  it('reviews completion claims and bounds automatic continuations', () => {
    const input = {
      reply: 'Completed successfully.',
      toolCalls: 1,
      continuations: 0,
      retries: 0,
      maxRetries: 3,
      maxContinuations: 2,
      uncertain: false,
    };
    expect(decide(input).action).toBe('review');
    expect(decide({ ...input, reply: 'Still need to finish the report.' }).action).toBe('continue');
    expect(
      decide({ ...input, reply: 'Still need to finish the report.', continuations: 2 }).action,
    ).toBe('review');
    expect(decide({ ...input, reply: '我会立即处理', toolCalls: 0 }).action).toBe('continue');
    expect(decide({ ...input, reply: 'Looks good.', toolCalls: 1 }).action).toBe('review');
  });
});
it('T02 avoids common consultation requests and prioritizes unfinished work', () => {
  expect(isExecution({ goal: '请问如何升级数据库？', toolCalls: 0 })).toBe(false);
  expect(isExecution({ goal: '请介绍一下这个系统的特点', toolCalls: 0 })).toBe(false);
  expect(
    decide({
      reply: '第一项已完成，接下来我会检查第二项',
      toolCalls: 1,
      continuations: 0,
      retries: 0,
      maxRetries: 3,
      maxContinuations: 2,
      uncertain: false,
    }).action,
  ).toBe('continue');
});

it('leaves native task runs to their own lifecycle and keeps explicit assignments', () => {
  expect(eligibleTrigger('task', false, 'task_native')).toBe(false);
  expect(eligibleTrigger('task', false)).toBe(true);
  expect(eligibleTrigger('chat', false, 'task_native')).toBe(true);
});

it.each([
  '之前的更新有啥变化？',
  '看视频时声音卡顿，不知道咋回事。之前没出现这个问题',
  '12/17 更新 AMD 显卡音频驱动：AMD Software',
  '这个问题怎么回事？',
])('does not supervise a conversation about past work: %s', (goal) => {
  expect(isExecution({ goal, toolCalls: 1 })).toBe(false);
});
