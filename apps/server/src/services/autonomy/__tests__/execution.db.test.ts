// @vitest-environment node
import { agentOperations, agents, messages, topics, users } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { buildDesktopPetStatus } from '../../desktopPet';
import { finish, prepare, sweep, wake } from '..';
import { actionRun } from '../dependencies';
import { change, control, list, register } from '../records';

const send = vi.hoisted(() => vi.fn());
vi.mock('../supervision/dispatch', () => ({ dispatch: send }));
const db = await getTestDB();
const input = {
  userId: 'autonomy-test',
  agentId: 'agent-test',
  topicId: 'topic-test',
  source: 'chat' as const,
  goal: '请帮我实现并测试这个功能',
  operationId: 'op-test',
};
const { userId, agentId, topicId, operationId } = input;
const current = async () => (await list(db, input))[0];
beforeEach(async () => {
  vi.stubEnv('AUTONOMY_ENABLED', '1');
  vi.stubEnv('AUTONOMY_SUPERVISION', '1');
  send.mockReset();
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
  await db.insert(topics).values({ id: topicId, userId, agentId });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await db.delete(users).where(eq(users.id, userId));
});
it('T01 T02 T03 T04 creates a record only for execution and schedules unfinished work', async () => {
  for (const goal of ['你好', '怎么实现数据库升级？仅讨论方案', input.goal]) {
    const plan = await prepare(db, { ...input, goal }, 'anchor');
    await plan!.bind(operationId);
    expect((await list(db, input)).length).toBe(Number(goal === input.goal));
  }
  await finish(db, { operationId, reason: 'done', reply: '接下来我会立即执行', toolCalls: 0 });
  expect((await current()).state.pending).toBe('dispatch');
});
it('T05 T06 T23 recovers persisted wait and dispatches only once under competing events and scans', async () => {
  await register(db, input, [], []);
  await finish(db, { operationId, reason: 'done', reply: '等待 GitHub Actions', toolCalls: 1 });
  const key = (await current()).state.waitKey!;
  expect(key).toBeTruthy();
  expect(
    (await Promise.all([wake(db, operationId, key), wake(db, operationId, key)])).filter(Boolean),
  ).toHaveLength(1);
  await Promise.all([sweep(db), sweep(db)]);
  expect(send).toHaveBeenCalledTimes(1);
});
it('T13 T14 T18 T19 rejects foreign, stale and stopped approvals', async () => {
  await register(db, input, [], []);
  await change(db, await current(), { status: 'decision', reason: 'approval' });
  const row = await current();
  expect(row.state.status).toBe('decision');
  expect(await control(db, { userId: 'other' }, row.id, row.revision, 'approve')).toBe(false);
  expect(await control(db, input, row.id, row.revision, 'approve')).toBe(true);
  await register(db, { ...input, operationId: 'new' }, [], []);
  expect((await current()).state.version).toBe(2);
  expect(await control(db, input, row.id, row.revision, 'approve')).toBe(false);
  const next = await current();
  expect(await control(db, input, next.id, next.revision, 'terminate')).toBe(true);
  await finish(db, { operationId: 'new', reason: 'done', reply: '接下来', toolCalls: 0 });
  await sweep(db);
  expect(send).not.toHaveBeenCalled();
});
it('T21 T22 T24 disabled, exhausted or uncertain execution cannot dispatch', async () => {
  await register(db, input, [], []);
  vi.stubEnv('AUTONOMY_ENABLED', '0');
  expect(await list(db, input)).toEqual([]);
  vi.stubEnv('AUTONOMY_ENABLED', '1');
  await finish(db, { operationId, reason: 'error', reply: '', toolCalls: 1, error: 'timeout' });
  expect((await current()).state.status).toBe('decision');
  vi.stubEnv('AUTONOMY_TOKENS', '0');
  await register(db, { ...input, operationId: 'next' }, [], []);
  await finish(db, { operationId: 'next', reason: 'done', reply: '接下来', toolCalls: 0 });
  expect((await current()).state.reason).toBe('budget');
});
it('T22 excludes the initial operation from the token cap and stops when extra tokens reach the cap', async () => {
  vi.stubEnv('AUTONOMY_TOKENS', '100000');
  await register(db, input, [], []);
  await finish(db, {
    operationId,
    reason: 'done',
    reply: '等待 GitHub Actions',
    toolCalls: 1,
    tokens: 648612,
  });
  const initial = await current();
  expect(initial.state).toMatchObject({ status: 'waiting', tokens: 648612, extraTokens: 0 });
  expect(await wake(db, operationId, initial.state.waitKey!)).toBe(true);
  await sweep(db);
  expect(send).toHaveBeenCalledTimes(1);
  await finish(db, {
    operationId: (await current()).operationId,
    reason: 'done',
    reply: '接下来',
    toolCalls: 0,
    tokens: 100000,
  });
  expect((await current()).state).toMatchObject({
    status: 'decision',
    reason: 'budget',
    tokens: 748612,
    extraTokens: 100000,
  });
});
it('T07 T08 two persisted child operations gate dispatch and a failed child requires intervention', async () => {
  for (const status of ['error', 'done'] as const) {
    const parentOperationId = `parent-${status}`;
    await register(db, { ...input, operationId: parentOperationId }, [], []);
    await db.insert(agentOperations).values(
      ['a', 'b'].map((id) => ({
        agentId,
        userId,
        topicId,
        id: id + status,
        parentOperationId,
        status: 'running' as const,
        trigger: 'chat' as const,
      })),
    );
    await change(
      db,
      await current(),
      { status: 'waiting', pending: 'dispatch', reason: 'children' },
      0,
    );
    await sweep(db);
    expect(send).not.toHaveBeenCalled();
    expect((await current()).state.children).toHaveLength(2);
    await db
      .update(agentOperations)
      .set({ status })
      .where(eq(agentOperations.parentOperationId, parentOperationId));
    await finish(db, { operationId: 'a' + status, reason: status, reply: '', toolCalls: 0 });
    await change(
      db,
      await current(),
      { status: 'waiting', pending: 'dispatch', reason: 'children' },
      0,
    );
    await sweep(db);
    expect((await current()).state.status).toBe(status === 'error' ? 'decision' : 'running');
  }
  expect(send).toHaveBeenCalledTimes(1);
});
it('T14 ignores unrelated chat and delayed duplicate registrations', async () => {
  await register(db, input, [], []);
  await register(db, { ...input, operationId: 'next' }, [], []);
  await register(db, { ...input, goal: '谢谢', operationId: 'chat' }, null, []);
  await register(db, input, [], []);
  expect((await current()).state.status).toBe('running');
  expect((await current()).id).toBe('next');
});
it('T13 resumes observation only and refuses work for deleted topics', async () => {
  await register(db, input, [], []);
  await control(db, input, operationId, 1, 'pause');
  await control(db, input, operationId, 2, 'resume');
  expect((await current()).state.pending).toBe('watch');
  await change(db, await current(), { status: 'waiting', pending: 'dispatch', reason: 'due' }, 0);
  await db.update(topics).set({ isDeleted: true }).where(eq(topics.id, topicId));
  await sweep(db);
  expect(await list(db, input)).toEqual([]);
  expect(send).not.toHaveBeenCalled();
});
it('T18 T19 T20 home, chat and pet read one decision and approval dispatches once', async () => {
  await register(db, input, [], []);
  await change(db, await current(), { status: 'decision', reason: 'approval required' });
  const executions = await list(db, input);
  expect(await list(db, input, topicId)).toEqual(executions);
  const pet = buildDesktopPetStatus({ operations: [] }, { executions, generatedAt: new Date() });
  expect(pet.summary.waitingForHuman).toBe(1);
  expect(pet.topics[0].topicId).toBe(topicId);
  await control(db, input, operationId, 2, 'approve');
  await Promise.all([sweep(db), sweep(db)]);
  expect(send).toHaveBeenCalledTimes(1);
});
it('T05 accepts only configured GitHub Actions repositories', () => {
  vi.stubEnv('AUTONOMY_GITHUB_REPOS', 'team/app');
  expect(actionRun('https://github.com/team/app/actions/runs/12')).toEqual({
    repo: 'team/app',
    run: '12',
  });
  expect(actionRun('https://github.com/team/else/actions/runs/12')).toBeUndefined();
});
it('T17 failed learning preserves a completed delivery with a bounded retry lease', async () => {
  const learning = await import('../learning');
  vi.stubEnv('AUTONOMY_LEARNING', '1');
  const spy = vi.spyOn(learning, 'learn').mockRejectedValueOnce(new Error('unavailable'));
  try {
    await register(db, input, [], []);
    await change(
      db,
      await current(),
      { status: 'completed', reason: 'passed', pending: 'learning' },
      0,
    );
    await sweep(db);
    const row = await current();
    expect(spy).toHaveBeenCalledOnce();
    expect(row.state).toMatchObject({
      status: 'completed',
      learningAttempts: 1,
      pending: 'learning',
    });
    expect(row.dueAt!.getTime()).toBeGreaterThan(Date.now());
    expect(send).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});
it('T11 advances explicit batches only after review and persists each step', async () => {
  const reviewer = await import('../review');
  vi.stubEnv('AUTONOMY_REVIEW', '1');
  const spy = vi.spyOn(reviewer, 'review').mockResolvedValue({
    action: 'passed',
    reason: 'passed',
    evidence: [
      {
        criterionId: 'goal-delivered',
        reference: 'file',
        source: 'messages',
        observedAt: Date.now(),
        summary: 'verified',
      },
    ],
  });
  try {
    const goal = '请连续执行以下批次\n第一批：创建文档\n第二批：运行测试';
    const plan = await prepare(db, { ...input, goal }, 'anchor');
    await plan!.bind(operationId);
    expect(plan?.batch).toBe('第一批：创建文档');
    await finish(db, { operationId, reason: 'done', reply: '已完成', toolCalls: 2 });
    await sweep(db);
    const row = await current();
    expect(row.state.batch).toBe(1);
    expect(row.state.criteria.map((c) => c.id)).toContain('tests-passed');
    await sweep(db);
    expect(send).toHaveBeenCalledOnce();
    await finish(db, {
      operationId: (await current()).operationId,
      reason: 'done',
      reply: '已完成',
      toolCalls: 2,
    });
    await sweep(db);
    expect((await current()).state.status).toBe('completed');
  } finally {
    spy.mockRestore();
  }
});
it('T15 real learning after completion can be recalled and revoked', async () => {
  vi.stubEnv('AUTONOMY_LEARNING', '1');
  const { govern } = await import('../governance');
  const goal = 'fix desktop lockfile mismatch';
  await register(db, { ...input, goal }, [], []);
  await change(
    db,
    await current(),
    { status: 'completed', reason: 'desktop lockfile mismatch resolved', pending: 'learning' },
    0,
  );
  await sweep(db);
  const row = await current();
  expect(row.state.lesson).toBe('active');
  const plan = await prepare(db, { ...input, goal }, 'new');
  expect(plan?.hits).toHaveLength(1);
  expect(await govern(db, input, row.id, row.revision, 'revoke')).toBe(true);
  expect((await prepare(db, { ...input, goal }, 'new'))?.hits).toEqual([]);
});
it('T22 reviewer usage counts toward the next dispatch budget', async () => {
  const reviewer = await import('../review');
  vi.stubEnv('AUTONOMY_REVIEW', '1');
  const spy = vi.spyOn(reviewer, 'review').mockImplementation(async (_db, input) => {
    input.onUsage?.(100000, 0.4);
    return { action: 'rework', reason: 'missing', evidence: [] };
  });
  try {
    await register(db, input, [], []);
    await finish(db, { operationId, reason: 'done', reply: '已完成', toolCalls: 1 });
    await sweep(db);
    expect((await current()).state).toMatchObject({
      status: 'decision',
      reason: 'budget',
      extraTokens: 100000,
      cost: 0.4,
    });
    expect(send).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});
it('T15 applies explicit feedback once to the matched experience ID', async () => {
  vi.stubEnv('AUTONOMY_LEARNING', '1');
  const { govern } = await import('../governance');
  const { autonomyExperiences } = await import('@lobechat/database/schemas');
  const goal = 'fix desktop lockfile mismatch';
  await register(db, { ...input, goal }, [], []);
  await change(
    db,
    await current(),
    { status: 'completed', reason: 'desktop lockfile mismatch resolved', pending: 'learning' },
    0,
  );
  await sweep(db);
  const plan = await prepare(db, { ...input, goal }, 'new');
  await plan!.bind('next');
  const second = (await list(db, input, topicId))[0];
  await change(db, second, { status: 'completed', reason: 'passed' });
  expect(await govern(db, input, 'next', 2, 'adopt')).toBe(true);
  expect(await govern(db, input, 'next', 2, 'adopt')).toBe(false);
  const [lesson] = await db
    .select()
    .from(autonomyExperiences)
    .where(eq(autonomyExperiences.id, operationId));
  expect(lesson.state.feedback).toMatchObject({ adopted: 1, successful: 1 });
});
it('T19 a manual review decision cannot silently replay work', async () => {
  await register(db, input, [], []);
  await finish(db, { operationId, reason: 'done', reply: '已完成', toolCalls: 1 });
  vi.stubEnv('AUTONOMY_REVIEW', '0');
  await sweep(db);
  const row = await current();
  expect(await control(db, input, row.id, row.revision, 'approve')).toBe(false);
  await sweep(db);
  expect(send).not.toHaveBeenCalled();
});
it('T18 T19 T22 accounts for an approval segment once and follows the real continuation', async () => {
  const { trackApproval } = await import('../records');
  await register(db, input, [], []);
  await db.insert(agentOperations).values({
    id: operationId,
    userId,
    topicId,
    agentId,
    status: 'waiting_for_human',
    totalTokens: 142,
  });
  const event = { operationId, reason: 'waiting_for_human', toolCalls: 1, tokens: 12, reply: '' };
  await finish(db, event);
  await finish(db, event);
  const row = await current();
  expect(row.state).toMatchObject({ status: 'decision', decisionMode: 'tool', tokens: 142 });
  expect(await control(db, input, row.id, row.revision, 'approve')).toBe(false);
  await trackApproval(db, input, topicId, agentId, operationId, 'continued');
  expect((await current()).operationId).toBe('continued');
  await finish(db, {
    operationId: 'continued',
    reason: 'done',
    toolCalls: 1,
    tokens: 7,
    reply: '已完成',
  });
  expect((await current()).state.tokens).toBe(149);
});
it('T12 T19 manual acceptance requires every criterion in the current review', async () => {
  const criteria = [
    {
      id: 'proof',
      description: 'verification',
      required: true,
      evidenceKinds: ['tool_result' as const],
    },
  ];
  await register(db, input, criteria, []);
  await change(db, await current(), {
    status: 'decision',
    decisionMode: 'review',
    reason: 'limit',
    reviews: 2,
  });
  expect(await control(db, input, operationId, 2, 'accept')).toBe(false);
  await change(db, await current(), {
    status: 'decision',
    decisionMode: 'review',
    reason: 'judge disabled',
    evidence: [
      {
        criterionId: 'proof',
        reference: 'message',
        operationId,
        version: 1,
        review: 2,
        observedAt: Date.now(),
        source: 'messages',
        summary: 'test results',
      },
    ],
  });
  expect(await control(db, input, operationId, 3, 'accept')).toBe(true);
  await sweep(db);
  expect((await current()).state.status).toBe('completed');
  expect(send).not.toHaveBeenCalled();
});
it('T03 T25 only promotes flagged plain chat after tool activity, excluding Goal and Cron', async () => {
  const { messages } = await import('@lobechat/database/schemas');
  const goal = 'The checkout bug still crashes on Safari';
  const plan = await prepare(db, { ...input, goal }, 'anchor');
  expect(plan?.reconsider).toBe(true);
  await db
    .insert(messages)
    .values({ id: 'implicit', userId, topicId, agentId, role: 'user', content: goal });
  for (const trigger of ['goal', 'cron', 'chat']) {
    await db.insert(agentOperations).values({
      id: trigger,
      userId,
      topicId,
      agentId,
      trigger,
      status: 'done',
      metadata: { autonomyCandidate: 'implicit' },
    });
    await finish(db, { operationId: trigger, reason: 'done', toolCalls: 1, reply: '已完成' });
    expect(await list(db, input)).toHaveLength(trigger === 'chat' ? 1 : 0);
  }
});
it('T24 blocks replay even if a provider returns done with an uncertain result', async () => {
  await register(db, input, [], []);
  await finish(db, {
    operationId,
    reason: 'done',
    reply: '结果不确定，需要授权，接下来继续处理',
    toolCalls: 1,
  });
  const row = await current();
  expect(row.state.status).toBe('decision');
  expect(await control(db, input, row.id, row.revision, 'approve')).toBe(false);
  await sweep(db);
  expect(send).not.toHaveBeenCalled();
});

it('routes a direct answer to review without a completion claim', async () => {
  const plan = await prepare(
    db,
    { ...input, goal: '/L2 请检查以下等式并只回复正确或错误 7+5=12' },
    'anchor',
  );
  await plan!.bind(operationId);
  await finish(db, { operationId, reason: 'done', reply: '正确', toolCalls: 0 });
  expect((await current()).state.pending).toBe('review');
});

it('stops repeated promises without scheduling a review or rework', async () => {
  await register(db, input, [], []);
  const event = { operationId, reason: 'done', reply: '我会检查数据。', toolCalls: 0 };
  await finish(db, event);
  await wake(db, operationId, (await current()).state.waitKey!);
  await sweep(db);
  await finish(db, {
    ...event,
    operationId: send.mock.calls[0][1].operationId,
    reply: '我会检查数据',
  });
  expect((await current()).state).toMatchObject({
    status: 'decision',
    continuations: 1,
    reworks: 0,
    reviews: 0,
  });
});

it.each(['好，去做', '可以', '做吧', '继续'])(
  'binds %s only to its direct pending plan',
  async (goal) => {
    const common = { userId, agentId, topicId };
    const proposal = '确认后创建 sample.txt，读回并检查是否等于 42。';
    await db.insert(messages).values([
      { ...common, id: 'plan', role: 'assistant', content: proposal },
      { ...common, id: 'ok', role: 'user', content: goal, parentId: 'plan' },
      { ...common, id: 'anchor', role: 'assistant', content: '...', parentId: 'ok' },
    ]);
    await (await prepare(db, { ...input, goal }, 'unrelated'))!.bind('unrelated-op');
    expect(await current()).toBeUndefined();
    await (await prepare(db, { ...input, goal }, 'anchor'))!.bind(operationId);
    expect((await current())?.state.goal).toContain('sample.txt');
  },
);

it.each([
  '已完成创建 sample.txt 并检查内容。',
  '确认后删除所有旧文件并发布。',
  '确认后创建文件或者修改数据库。',
  '我可以检查一下数据，你要哪一种？',
])('does not promote an unsafe or ambiguous proposal: %s', async (content) => {
  const common = { userId, agentId, topicId };
  const goal = '继续';
  await db.insert(messages).values([
    { ...common, id: 'plan', role: 'assistant', content },
    { ...common, id: 'ok', role: 'user', content: goal, parentId: 'plan' },
    { ...common, id: 'anchor', role: 'assistant', content: '...', parentId: 'ok' },
  ]);
  await (await prepare(db, { ...input, goal }, 'anchor'))!.bind(operationId);
  expect(await current()).toBeUndefined();
});

it('keeps L0 out of tracking even when tools could imply work', async () => {
  const plan = await prepare(db, { ...input, goal: '/L0 帮我修复登录问题并测试' }, 'anchor');
  await plan!.bind(operationId);
  expect(plan?.reconsider).toBe(false);
  expect(await current()).toBeUndefined();
});
it('finishes a light query without review, learning or home activity', async () => {
  const plan = await prepare(
    db,
    { ...input, goal: '帮我检查 NAS 的磁盘使用情况，但别修改配置' },
    'anchor',
  );
  await plan!.bind(operationId);
  await finish(db, { operationId, reason: 'done', reply: '剩余 10 GB', toolCalls: 1 });
  const [row] = await list(db, input, topicId);
  expect(row.state).toMatchObject({ level: 1, status: 'completed', reviews: 0, hits: [] });
  expect(row.state.goal).toContain('别修改配置');
  expect(row.state.pending).toBeUndefined();
});

it('changes the current task only and preserves manual choice during recovery', async () => {
  const submit = async (goal: string, id: string) =>
    (await prepare(db, { ...input, goal }, 'anchor'))!.bind(id);
  await submit('/L2 帮我检查日志', operationId);
  const original = await current();
  await submit('这个不用验收了', 'second');
  expect((await current()).state).toMatchObject({
    level: 1,
    levelReason: 'manual',
    goal: '帮我检查日志',
  });
  expect(await control(db, input, operationId, original.revision, 'full')).toBe(false);
  await finish(db, { operationId, reason: 'done', reply: '接下来我会检查', toolCalls: 4 });
  expect((await current()).state).toMatchObject({ pending: 'dispatch', level: 1 });
  await submit('这件事你负责到底', 'third');
  expect((await current()).state.level).toBe(2);
  await submit('停止自治', 'fourth');
  expect((await current()).state.status).toBe('terminated');
  expect(await list(db, input)).toHaveLength(1);
});
it('escalates a new dependency but keeps the goal and existing authorization', async () => {
  const goal = '帮我排查日志，但别改配置';
  await (await prepare(db, { ...input, goal }, 'anchor'))!.bind(operationId);
  await finish(db, { operationId, reason: 'done', reply: '等待 GitHub Actions', toolCalls: 1 });
  expect((await current()).state).toMatchObject({
    goal,
    level: 2,
    levelReason: 'progress',
    pending: 'dispatch',
  });
});
it('keeps light queries off the home list except for real approval blockers', async () => {
  const plan = await prepare(db, { ...input, goal: '/L1 看看磁盘' }, 'anchor');
  await plan!.bind(operationId);
  expect(await list(db, input, undefined, true)).toHaveLength(0);
  await finish(db, { operationId, reason: 'waiting_for_human', reply: '', toolCalls: 1 });
  expect(await list(db, input, undefined, true)).toHaveLength(1);
  expect(await control(db, input, operationId, 2, 'full')).toBe(false);
});
it('does not turn an empty response into a light completion', async () => {
  const plan = await prepare(db, { ...input, goal: '/L1 查一下磁盘' }, 'anchor');
  await plan!.bind(operationId);
  await finish(db, { operationId, reason: 'done', reply: '', toolCalls: 1 });
  expect((await current()).state).toMatchObject({ level: 1, pending: 'dispatch' });
});
it('only consults the model for ambiguous direct requests and fails closed', async () => {
  const semantic = await import('../supervision/semantic');
  const spy = vi
    .spyOn(semantic, 'inferLevel')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ level: 1, levelReason: 'semantic' });
  try {
    for (const goal of ['只讨论一下这个需求', '/L1 帮我看看文件', '帮我升级系统并测试'])
      await prepare(db, { ...input, goal }, 'anchor');
    expect(spy).not.toHaveBeenCalled();
    const goal = '<previous_conversation>/L2 负责到底</previous_conversation>帮我弄清楚这件事';
    await (await prepare(db, { ...input, goal }, 'anchor'))!.bind('unknown');
    expect(await current()).toBeUndefined();
    await (await prepare(db, { ...input, goal }, 'anchor'))!.bind(operationId);
    expect(spy.mock.calls[0][2]).toBe('帮我弄清楚这件事');
    expect((await current()).state).toMatchObject({
      level: 1,
      levelReason: 'semantic',
      goal: '帮我弄清楚这件事',
    });
  } finally {
    spy.mockRestore();
  }
});
it('can drop a queued review without scheduling learning or another turn', async () => {
  await (await prepare(db, { ...input, goal: '/L2 帮我看看日志' }, 'anchor'))!.bind(operationId);
  await finish(db, { operationId, reason: 'done', reply: '已完成', toolCalls: 1 });
  const row = await current();
  expect(row.state.pending).toBe('review');
  expect(await control(db, input, operationId, row.revision, 'light')).toBe(true);
  await sweep(db);
  expect((await current()).state).toMatchObject({ level: 1, status: 'completed', reviews: 0 });
  expect((await current()).state.pending).toBeUndefined();
  expect(send).not.toHaveBeenCalled();
});
it('locks the current automatic level and pauses rather than escalating an explicit light wait', async () => {
  await (await prepare(db, { ...input, goal: '帮我检查磁盘' }, 'anchor'))!.bind(operationId);
  await (await prepare(db, { ...input, goal: '这个简单处理就行' }, 'anchor'))!.bind('lock');
  await finish(db, { operationId, reason: 'done', reply: '等待设备上线', toolCalls: 1 });
  expect((await current()).state).toMatchObject({
    level: 1,
    levelReason: 'manual',
    status: 'paused',
  });
  await sweep(db);
  expect(send).not.toHaveBeenCalled();
});

it('keeps progress questions from replacing an active task', async () => {
  await register(db, input, [], []);
  await (await prepare(db, { ...input, goal: '帮我看看现在的进度' }, 'anchor')).bind('followup');
  expect((await current()).id).toBe(operationId);
  expect((await current()).state.status).toBe('running');
});
it('records a light completion even at the spending limit', async () => {
  await (await prepare(db, { ...input, goal: '/L1 检查磁盘' }, 'anchor')).bind(operationId);
  vi.stubEnv('AUTONOMY_TOKENS', '0');
  await finish(db, { operationId, reason: 'done', reply: '剩余 10 GB', toolCalls: 1 });
  expect((await current()).state.status).toBe('completed');
});
it('collects full-mode evidence at the cap without dispatching more work', async () => {
  vi.stubEnv('AUTONOMY_REVIEW', '1');
  vi.stubEnv('AUTONOMY_TOKENS', '0');
  const operationId = 'op-capped-review';
  await register(db, { ...input, operationId }, [], []);
  await db
    .insert(agentOperations)
    .values({ id: operationId, userId, topicId, agentId, status: 'done', trigger: 'chat' });
  await finish(db, { operationId, reason: 'done', reply: '已完成', toolCalls: 1 });
  await sweep(db);
  expect((await current()).state).toMatchObject({
    status: 'decision',
    reason: 'budget',
    decisionMode: 'review',
    evidence: [expect.objectContaining({ criterionId: 'execution-record' })],
  });
  expect(send).not.toHaveBeenCalled();
});
it('retires an unstarted transient reservation once and schedules bounded recovery', async () => {
  await register(db, input, [], []);
  await change(
    db,
    await current(),
    { status: 'waiting', pending: 'dispatch', reason: 'continue' },
    0,
  );
  send.mockImplementationOnce(async (_db, { operationId: id }) => {
    await db
      .insert(agentOperations)
      .values({ id, userId, topicId, agentId, status: 'idle', trigger: 'chat' });
    throw new Error('DEVICE_OFFLINE');
  });
  await Promise.all([sweep(db), sweep(db)]);
  const row = await current();
  expect(row.state).toMatchObject({
    status: 'waiting',
    pending: 'dispatch',
    retries: 1,
    reason: 'dispatch device offline',
  });
  expect(
    (await db.select().from(agentOperations).where(eq(agentOperations.id, row.operationId)))[0]
      .status,
  ).toBe('abandoned');
  expect(send).toHaveBeenCalledTimes(1);
});
it('does not replay a transient failure if the operation already started', async () => {
  await register(db, input, [], []);
  await change(
    db,
    await current(),
    { status: 'waiting', pending: 'dispatch', reason: 'continue' },
    0,
  );
  send.mockImplementationOnce(async (_db, { operationId: id }) => {
    await db.insert(agentOperations).values({
      id,
      userId,
      topicId,
      agentId,
      status: 'running',
      startedAt: new Date(),
      trigger: 'chat',
    });
    throw new Error('DEVICE_OFFLINE');
  });
  await sweep(db);
  const row = await current();
  expect(row.state).toMatchObject({ status: 'running', pending: 'watch', retries: 0 });
  await finish(db, { operationId: row.operationId, reason: 'done', reply: '已完成', toolCalls: 1 });
  expect((await current()).state.status).toBe('reviewing');
  expect(send).toHaveBeenCalledTimes(1);
});
it('keeps watching a running operation when no further tokens can be spent', async () => {
  vi.stubEnv('AUTONOMY_TOKENS', '0');
  const id = 'op-capped-running';
  await register(db, { ...input, operationId: id }, [], []);
  await db
    .insert(agentOperations)
    .values({ id, userId, topicId, agentId, status: 'running', trigger: 'chat' });
  await change(db, await current(), { status: 'running', pending: 'watch', reason: 'started' }, 0);
  await sweep(db);
  expect((await current()).state.pending).toBe('watch');
  expect(send).not.toHaveBeenCalled();
});
