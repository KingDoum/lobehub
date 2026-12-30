// @vitest-environment node
import {
  agentOperations,
  agents,
  autonomyExecutions,
  files,
  globalFiles,
  messagePlugins,
  messages,
  messagesFiles,
  topics,
  users,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { criteriaFor, type Criterion, review } from './index';

const judge = vi.hoisted(() => ({
  fileContent: null as string | null,
  pass: true,
  consistent: true,
}));
vi.mock('@/server/modules/AgentRuntime/llmRelay/oneShot', () => ({
  initModelRuntimeForRequest: vi.fn(async () => ({
    generateObject: async ({ messages: prompt }: { messages: { content: string }[] }) => {
      const input = JSON.parse(prompt[1].content);
      const evidence = JSON.parse(input.persistedEvidence);
      return {
        passed: judge.pass,
        replyConsistent: judge.consistent,
        reason: judge.pass
          ? 'Evidence supports the requested result.'
          : 'Required outcome is missing.',
        evidenceIndexes: judge.pass ? evidence.map(({ index }: { index: number }) => index) : [],
      };
    },
  })),
}));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    async getFileContent(_key: string, _byteLength: number) {
      if (judge.fileContent === null) throw new Error('Object not found');
      return judge.fileContent;
    }
  },
}));

const db = await getTestDB();
const userId = 'autonomy-review-user';
const agentId = 'autonomy-review-agent';
const topicId = 'autonomy-review-topic';
const executionId = 'autonomy-review-execution';
const operationId = 'autonomy-review-operation';
let startedAt = 0;
const goal = 'Create a reviewed report';
const criteria: Criterion[] = [
  {
    id: 'deliverable',
    description: 'A report file is attached to the operation.',
    required: true,
    evidenceKinds: ['artifact'],
  },
  {
    id: 'verified',
    description: 'A successful verification result is recorded.',
    required: true,
    evidenceKinds: ['tool_result'],
  },
];

const buildInput = () => ({
  userId,
  agentId,
  topicId,
  operationId,
  executionId,
  version: 1,
  goal,
  reply: 'Done, the report exists and all checks passed.',
  criteria,
  startedAt,
  reworks: 0,
  maxReworks: 2,
});

const hash = 'a'.repeat(64);

async function cleanup() {
  await db.delete(messagePlugins).where(eq(messagePlugins.userId, userId));
  await db.delete(messagesFiles).where(eq(messagesFiles.userId, userId));
  await db.delete(messages).where(eq(messages.userId, userId));
  await db.delete(files).where(eq(files.userId, userId));
  await db.delete(globalFiles).where(eq(globalFiles.hashId, hash));
  await db.delete(agentOperations).where(eq(agentOperations.id, operationId));
  await db.delete(autonomyExecutions).where(eq(autonomyExecutions.id, executionId));
  await db.delete(topics).where(eq(topics.id, topicId));
  await db.delete(agents).where(eq(agents.id, agentId));
  await db.delete(users).where(eq(users.id, userId));
}

beforeEach(async () => {
  vi.stubEnv('AUTONOMY_JUDGE', '1');
  judge.pass = true;
  judge.consistent = true;
  judge.fileContent = 'A persisted report with verified results.';
  await cleanup();
  startedAt = Date.now() - 15_000;
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
  await db.insert(topics).values({ id: topicId, userId, agentId });
  await db.insert(autonomyExecutions).values({
    agentId,
    id: executionId,
    operationId,
    state: { goal, startedAt, version: 1, criteria },
    topicId,
    userId,
  } satisfies typeof autonomyExecutions.$inferInsert);
  // The operation starts before the autonomy completion hook records its start time.
  await db.insert(agentOperations).values({
    agentId,
    id: operationId,
    startedAt: new Date(startedAt - 5_000),
    status: 'done',
    topicId,
    userId,
  } satisfies typeof agentOperations.$inferInsert);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await cleanup();
  startedAt = Date.now() - 15_000;
});

describe('autonomy review evidence (PGlite)', () => {
  it('T09 rejects a report claim when the linked artifact is absent', async () => {
    const result = await review(db, buildInput());

    expect(result.action).toBe('rework');
    expect(result.reason).toContain('deliverable');
    expect(result.reason).toContain('No matching persisted evidence');
  });

  it('T10 rejects a self-reported pass when there is no persisted verification result', async () => {
    await addArtifact();
    const result = await review(db, buildInput());

    expect(result.action).toBe('rework');
    expect(result.reason).toContain('verified');
  });

  it('does not treat file metadata as an artifact when the stored object is missing', async () => {
    judge.fileContent = null;
    await addArtifact();

    const result = await review(db, buildInput());

    expect(result.action).toBe('rework');
    expect(result.reason).toContain('deliverable');
    expect(result.evidence.some(({ criterionId }) => criterionId === 'deliverable')).toBe(false);
  });

  it('T11 passes only when the version-matched run has a linked artifact and successful tool result', async () => {
    await addArtifact();
    await addSuccessfulToolResult();

    const result = await review(db, buildInput());

    expect(result.action).toBe('passed');
    expect(result.evidence.map(({ criterionId }) => criterionId)).toEqual(
      expect.arrayContaining(['deliverable', 'verified']),
    );
  });

  it('routes disabled judging to a human without consuming the rework budget', async () => {
    vi.stubEnv('AUTONOMY_JUDGE', '0');
    await addArtifact();
    await addSuccessfulToolResult();

    const result = await review(db, buildInput());

    expect(result.action).toBe('decision');
    expect(result.reason).toContain('Independent reviewer is disabled');
  });

  it('does not allow an invalidated version to review an older delivery', async () => {
    await addArtifact();
    await addSuccessfulToolResult();

    const result = await review(db, { ...buildInput(), version: 0 });

    expect(result.action).toBe('decision');
    expect(result.reason).toContain('No current autonomy execution record');
  });
});

async function addArtifact() {
  await db.insert(globalFiles).values({
    creator: userId,
    fileType: 'text/plain',
    hashId: hash,
    size: 48,
    url: 'report.txt',
  } satisfies typeof globalFiles.$inferInsert);
  await db.insert(files).values({
    fileHash: hash,
    fileType: 'text/plain',
    id: 'autonomy-review-file',
    name: 'report.txt',
    size: 48,
    url: 'report.txt',
    userId,
  } satisfies typeof files.$inferInsert);
  await db.insert(messages).values({
    agentId,
    content: 'Report is attached.',
    id: 'autonomy-review-assistant',
    role: 'assistant',
    topicId,
    metadata: { operationId },
    userId,
  } satisfies typeof messages.$inferInsert);
  await db.insert(messagesFiles).values({
    fileId: 'autonomy-review-file',
    messageId: 'autonomy-review-assistant',
    userId,
  } satisfies typeof messagesFiles.$inferInsert);
}

async function addSuccessfulToolResult() {
  await db.insert(messages).values({
    agentId,
    content: 'All report rows were verified successfully.',
    id: 'autonomy-review-tool-result',
    role: 'tool',
    topicId,
    metadata: { operationId },
    parentId: 'autonomy-review-assistant',
    userId,
  } satisfies typeof messages.$inferInsert);
  await db.insert(messagePlugins).values({
    apiName: 'verifyReport',
    id: 'autonomy-review-tool-result',
    identifier: 'test-tool',
    state: { success: true },
    toolCallId: 'autonomy-review-tool-call',
    userId,
  } satisfies typeof messagePlugins.$inferInsert);
}
it('T11 accepts a persisted verification command only with an explicit successful exit', async () => {
  await addArtifact();
  await addSuccessfulToolResult();
  const where = eq(messagePlugins.id, 'autonomy-review-tool-result');
  await db
    .update(messagePlugins)
    .set({
      apiName: 'runCommand',
      arguments: JSON.stringify({ command: 'bunx vitest run report.test.ts' }),
      state: { exitCode: 1 },
    })
    .where(where);
  expect((await review(db, buildInput())).action).toBe('rework');
  await db
    .update(messagePlugins)
    .set({ state: { exitCode: 0 } })
    .where(where);
  expect((await review(db, buildInput())).action).toBe('passed');
});
it('T12 escalates repeated missing evidence at the configured rework limit', async () => {
  const result = await review(db, { ...buildInput(), reworks: 2 });
  expect(result.action).toBe('decision');
  expect(result.reason).toContain('Automatic rework limit reached');
});
it('T10 refuses tool evidence explicitly attributed to another operation', async () => {
  await addArtifact();
  await addSuccessfulToolResult();
  await db
    .update(messages)
    .set({ metadata: { operationId: 'other' } })
    .where(eq(messages.id, 'autonomy-review-tool-result'));
  expect((await review(db, buildInput())).action).toBe('rework');
});

it('uses the final write time of a chat placeholder without accepting stale answers', async () => {
  const goal = '请检查以下等式并只回复正确或错误 7+5=12';
  const criteria = criteriaFor(goal);
  await db
    .update(autonomyExecutions)
    .set({ state: { goal, criteria, startedAt, version: 1 } })
    .where(eq(autonomyExecutions.id, executionId));
  const input = { ...buildInput(), goal, criteria, reply: '正确' };
  const beforeOperation = new Date(startedAt - 5100);
  await db.insert(messages).values({
    id: 'placeholder',
    userId,
    topicId,
    agentId,
    role: 'assistant',
    content: input.reply,
    createdAt: beforeOperation,
    updatedAt: beforeOperation,
    metadata: { operationId },
  });
  expect((await review(db, input)).action).not.toBe('passed');
  const finalized = new Date(startedAt + 1000);
  await db
    .update(messages)
    .set({ content: input.reply, updatedAt: finalized })
    .where(eq(messages.id, 'placeholder'));
  const result = await review(db, input);
  expect(result.action).toBe('passed');
  expect(result.evidence).toContainEqual(
    expect.objectContaining({ criterionId: 'text-answer', observedAt: finalized.getTime() }),
  );
});

it('requires the persisted text answer and rejects wrong arithmetic even with a permissive judge', async () => {
  const goal = '请检查以下等式并只回复正确或错误 7+5=13';
  const criteria = criteriaFor(goal);
  await db
    .update(autonomyExecutions)
    .set({ state: { goal, criteria, startedAt, version: 1 } })
    .where(eq(autonomyExecutions.id, executionId));
  const input = { ...buildInput(), goal, criteria, reply: '错误' };
  expect((await review(db, input)).action).not.toBe('passed');
  await db.insert(messages).values({
    id: 'answer',
    userId,
    topicId,
    agentId,
    role: 'assistant',
    content: '错误',
    metadata: { operationId },
  });
  expect((await review(db, input)).action).toBe('passed');
  await db.update(messages).set({ isDeleted: true }).where(eq(messages.id, 'answer'));
  expect((await review(db, input)).action).not.toBe('passed');
  await db
    .update(messages)
    .set({ isDeleted: false, content: '正确' })
    .where(eq(messages.id, 'answer'));
  expect((await review(db, { ...input, reply: '正确' })).action).toBe('rework');
});

it('blocks a wrong readback claim even when the judge approves', async () => {
  await addArtifact();
  await addSuccessfulToolResult();
  await db
    .update(messages)
    .set({ content: 'Actual content: 42' })
    .where(eq(messages.id, 'autonomy-review-tool-result'));
  const result = await review(db, { ...buildInput(), reply: '已完成，sample.txt 读回结果为 43。' });
  expect(result.action).toBe('rework');
});
it('vetoes a positive verdict when the reply contradicts evidence', async () => {
  await addArtifact();
  await addSuccessfulToolResult();
  judge.consistent = false;
  expect((await review(db, buildInput())).action).toBe('rework');
});
it('recognizes successful foreground Codex checks but rejects shell chains and background jobs', async () => {
  await addArtifact();
  await addSuccessfulToolResult();
  for (const [command, isBackground, action] of [
    ["/usr/bin/zsh -lc 'bunx vitest run report.test.ts'", false, 'passed'],
    ['vitest run; true', false, 'rework'],
    ['vitest run', true, 'rework'],
  ] as const) {
    await db
      .update(messagePlugins)
      .set({
        apiName: 'command_execution',
        identifier: 'codex',
        arguments: JSON.stringify({ command }),
        state: { exitCode: 0, success: true, isBackground },
      })
      .where(eq(messagePlugins.id, 'autonomy-review-tool-result'));
    expect((await review(db, buildInput())).action).toBe(action);
  }
});
it('keeps evidence for human acceptance without a model call at the cap', async () => {
  await addArtifact();
  await addSuccessfulToolResult();
  const { initModelRuntimeForRequest } =
    await import('@/server/modules/AgentRuntime/llmRelay/oneShot');
  vi.mocked(initModelRuntimeForRequest).mockClear();
  const result = await review(db, { ...buildInput(), evidenceOnly: true });
  expect(result.action).toBe('decision');
  expect(result.evidence.map((e) => e.criterionId)).toEqual(
    expect.arrayContaining(['deliverable', 'verified']),
  );
  expect(initModelRuntimeForRequest).not.toHaveBeenCalled();
});
it('requires a matching persisted answer and an inspection for diagnostic work', async () => {
  const goal = '请排查日志并分析根因';
  const criteria = criteriaFor(goal);
  const input = { ...buildInput(), criteria, goal, reply: '日志显示磁盘已满' };
  await db
    .update(autonomyExecutions)
    .set({ state: { goal, criteria, startedAt, version: 1 } })
    .where(eq(autonomyExecutions.id, executionId));
  await db.insert(messages).values({
    id: 'autonomy-review-assistant',
    userId,
    topicId,
    agentId,
    role: 'assistant',
    content: input.reply,
    metadata: { operationId },
  });
  expect((await review(db, input)).action).toBe('rework');
  await addSuccessfulToolResult();
  await db
    .update(messages)
    .set({ content: 'disk full' })
    .where(eq(messages.id, 'autonomy-review-tool-result'));
  await db
    .update(messagePlugins)
    .set({
      apiName: 'command_execution',
      identifier: 'codex',
      arguments: JSON.stringify({ command: "/usr/bin/zsh -lc 'rg disk server.log'" }),
      state: { exitCode: 0, success: true, isBackground: false },
    })
    .where(eq(messagePlugins.id, 'autonomy-review-tool-result'));
  expect((await review(db, input)).action).toBe('passed');
  expect((await review(db, { ...input, reply: '别的结论' })).action).toBe('rework');
  await db
    .update(messages)
    .set({ content: 'Authorization: Bearer private-value' })
    .where(eq(messages.id, 'autonomy-review-tool-result'));
  expect((await review(db, input)).action).toBe('rework');
});
it('requires completed Codex file changes for delivery evidence', async () => {
  const goal = '修复登录';
  const criteria = criteriaFor(goal);
  const input = { ...buildInput(), goal, criteria };
  await db
    .update(autonomyExecutions)
    .set({ state: { goal, criteria, startedAt, version: 1 } })
    .where(eq(autonomyExecutions.id, executionId));
  await db.insert(messages).values({
    id: 'autonomy-review-assistant',
    userId,
    topicId,
    agentId,
    role: 'assistant',
    metadata: { operationId },
  });
  await addSuccessfulToolResult();
  await db.insert(messages).values({
    id: 'file-result',
    userId,
    topicId,
    agentId,
    role: 'tool',
    parentId: 'autonomy-review-assistant',
    content: 'File changes failed.',
  });
  await db.insert(messagePlugins).values({
    id: 'file-result',
    apiName: 'file_change',
    identifier: 'codex',
    toolCallId: 'change',
    userId,
    state: { changes: [{ kind: 'update', path: 'login.ts' }] },
  });
  expect((await review(db, input)).action).toBe('rework');
  await db
    .update(messages)
    .set({ content: 'File changes applied.' })
    .where(eq(messages.id, 'file-result'));
  expect((await review(db, input)).action).toBe('passed');
});
