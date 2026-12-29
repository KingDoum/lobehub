import { describe, expect, it } from 'vitest';

import type {
  DesktopPetInterventionRow,
  DesktopPetOperationRow,
  DesktopPetPersonalSnapshot,
} from '@/database/models/desktopPet';

import {
  buildDesktopPetStatus,
  classifyDesktopPetOperation,
  sanitizeDesktopPetText,
} from './index';

const generatedAt = new Date('2026-12-18T12:00:00.000Z');
const ago = (milliseconds: number) => new Date(generatedAt.getTime() - milliseconds);

const intervention = (
  values: Partial<DesktopPetInterventionRow> = {},
): DesktopPetInterventionRow => ({
  batchId: 'batch',
  createdAt: ago(60_000),
  deadline: new Date(generatedAt.getTime() + 60_000),
  itemCount: 1,
  itemIndex: 0,
  sealed: true,
  status: 'pending',
  ...values,
});

const operation = (values: Partial<DesktopPetOperationRow> = {}): DesktopPetOperationRow => ({
  agentId: 'agent',
  agentName: 'Agent name',
  completedAt: null,
  createdAt: ago(60_000),
  id: 'operation',
  interventions: [],
  isLatestRoot: true,
  provider: null,
  startedAt: ago(60_000),
  status: 'running',
  topicId: 'topic',
  topicTitle: 'Topic title',
  updatedAt: ago(10_000),
  ...values,
});

const snapshot = (operations: DesktopPetOperationRow[]): DesktopPetPersonalSnapshot => ({
  operations,
});

const build = (
  operations: DesktopPetOperationRow[],
  options: { includeAgentName?: boolean; includeTopicTitle?: boolean } = {},
) => buildDesktopPetStatus(snapshot(operations), { generatedAt, ...options });

const waiting = (values: Partial<DesktopPetOperationRow> = {}) =>
  operation({
    interventions: [intervention()],
    status: 'waiting_for_human',
    ...values,
  });

describe('desktop pet operation classification', () => {
  it('keeps channel counts separate and personal approvals first', () => {
    const channelAgents = [{ name: '  CEO  ' }];
    const live = buildDesktopPetStatus({ channelAgents, operations: [] }, { generatedAt });
    expect(live).toMatchObject({
      activity: 'running',
      summary: { channelRunning: 1, running: 0 },
      topics: [],
      totalTopics: 0,
    });
    expect(live).not.toHaveProperty('channelAgentNames');
    expect(
      buildDesktopPetStatus(
        { channelAgents, operations: [waiting()] },
        { generatedAt, includeAgentName: true },
      ),
    ).toMatchObject({ activity: 'waitingForHuman', channelAgentNames: ['CEO'] });
  });

  it.each([
    ['no persisted approval rows', []],
    [
      'all answered',
      [
        intervention({ itemCount: 2, itemIndex: 0, status: 'resolved' }),
        intervention({ itemCount: 2, itemIndex: 1, status: 'cancelled' }),
      ],
    ],
    [
      'every open item exactly expired',
      [
        intervention({ deadline: generatedAt, itemCount: 2, itemIndex: 0 }),
        intervention({
          deadline: new Date(generatedAt.getTime() - 1),
          itemCount: 2,
          itemIndex: 1,
        }),
      ],
    ],
    ['only a resolving attempt', [intervention({ status: 'resolving' })]],
    ['an unsealed batch', [intervention({ sealed: false })]],
    ['fewer rows than the declared count', [intervention({ itemCount: 2 })]],
    [
      'a gap in sealed item indexes',
      [intervention({ itemCount: 2, itemIndex: 0 }), intervention({ itemCount: 2, itemIndex: 2 })],
    ],
  ])('does not infer an approval alert from %s', (_name, interventions) => {
    const row = operation({ interventions, status: 'waiting_for_human' });
    expect(classifyDesktopPetOperation(row, generatedAt.getTime())).toBeNull();
    expect(build([row]).activity).toBe('idle');
  });

  it('keeps a mixed, sealed batch awaiting while one future item is pending', () => {
    const row = operation({
      interventions: [
        intervention({ itemCount: 2, itemIndex: 0, status: 'resolved' }),
        intervention({ itemCount: 2, itemIndex: 1, status: 'pending' }),
      ],
      status: 'waiting_for_human',
    });

    expect(classifyDesktopPetOperation(row, generatedAt.getTime())).toMatchObject({
      activity: 'waitingForHuman',
      reason: 'approvalPending',
      since: ago(60_000),
      sinceSource: 'interventionCreatedAt',
    });
  });

  it.each([
    ['native provider', 'openai', 5 * 60_000],
    ['heterogeneous provider', 'codex', 60 * 60_000],
    ['an unknown provider', 'future-cli', 5 * 60_000],
  ])('uses the expected lease window for %s', (_name, provider, boundary) => {
    const startedAt = ago(24 * 60 * 60_000);
    const stillFresh = operation({
      provider,
      startedAt,
      updatedAt: new Date(generatedAt.getTime() - boundary + 1),
    });
    const exactBoundary = operation({
      provider,
      startedAt,
      updatedAt: new Date(generatedAt.getTime() - boundary),
    });

    expect(classifyDesktopPetOperation(stillFresh, generatedAt.getTime())).toMatchObject({
      activity: 'running',
      reason: null,
      since: startedAt,
      sinceSource: 'operationStartedAt',
    });
    expect(classifyDesktopPetOperation(exactBoundary, generatedAt.getTime())).toBeNull();
  });

  it.each([
    ['waiting_for_async_tool', 'waitingForTool'],
    ['waiting_for_client', 'waitingForClient'],
  ] as const)('classifies %s with its specific reason', (status, reason) => {
    expect(
      classifyDesktopPetOperation(
        operation({ startedAt: ago(5 * 60_000), status }),
        generatedAt.getTime(),
      ),
    ).toMatchObject({
      activity: 'running',
      reason,
      since: ago(5 * 60_000),
      sinceSource: 'operationStartedAt',
    });
  });

  it('continues to show a run whose lease was renewed after 24 hours', () => {
    const row = operation({
      createdAt: ago(30 * 24 * 60 * 60_000),
      startedAt: ago(30 * 24 * 60 * 60_000),
      updatedAt: ago(1_000),
    });

    expect(build([row])).toMatchObject({
      activity: 'running',
      summary: { running: 1 },
    });
  });
});

describe('desktop pet representative and terminal rules', () => {
  it('counts one waiting representative when a topic also has a valid running operation', () => {
    const approval = waiting({
      createdAt: ago(120_000),
      id: 'approval',
      isLatestRoot: false,
    });
    const running = operation({
      createdAt: ago(30_000),
      id: 'run',
      topicId: approval.topicId,
    });

    const result = build([approval, running]);

    expect(result.topics).toHaveLength(1);
    expect(result.totalTopics).toBe(1);
    expect(result.summary).toEqual({ failed: 0, running: 0, waitingForHuman: 1 });
    expect(result.topics[0].item.operationId).toBe('approval');
  });

  it('retains a valid approval and suppresses completion on the same topic', () => {
    const approval = waiting({
      createdAt: ago(120_000),
      id: 'old-approval',
      isLatestRoot: false,
    });
    const completion = operation({
      completedAt: ago(1_000),
      createdAt: ago(30_000),
      id: 'retry',
      status: 'done',
      updatedAt: ago(1_000),
    });

    const result = build([completion, approval]);

    expect(result.summary.waitingForHuman).toBe(1);
    expect(result.topics[0].item.operationId).toBe('old-approval');
    expect(result.recentDone).toEqual([]);
  });

  it('lets a newer root suppress an older failure while preserving a live run', () => {
    const oldFailure = operation({
      completedAt: ago(120_000),
      id: 'old-failure',
      isLatestRoot: false,
      status: 'error',
    });
    const running = operation({
      createdAt: ago(30_000),
      id: 'current-run',
      status: 'running',
      updatedAt: ago(10_000),
    });

    const result = build([oldFailure, running]);

    expect(result.summary).toEqual({ failed: 0, running: 1, waitingForHuman: 0 });
    expect(result.topics[0].item.operationId).toBe('current-run');
  });

  it('excludes interrupted operations from both primary and completion state', () => {
    const result = build([
      operation({
        completedAt: ago(1_000),
        id: 'interrupted',
        status: 'interrupted',
      }),
    ]);

    expect(result.activity).toBe('idle');
    expect(result.topics).toEqual([]);
    expect(result.recentDone).toEqual([]);
  });

  it('expires terminal states and requires completedAt for a completion event', () => {
    const failureAtBoundary = operation({
      completedAt: ago(60 * 60_000),
      id: 'failure-boundary',
      status: 'error',
    });
    const freshFailure = operation({
      completedAt: ago(60 * 60_000 - 1),
      id: 'fresh-failure',
      status: 'abandoned',
      topicId: 'failure-topic',
    });
    const completionAtBoundary = operation({
      completedAt: ago(60_000),
      id: 'done-boundary',
      status: 'done',
      topicId: 'done-boundary-topic',
    });
    const freshCompletion = operation({
      completedAt: ago(59_999),
      id: 'fresh-done',
      status: 'done',
      topicId: 'done-topic',
    });
    const missingCompletion = operation({
      completedAt: null,
      id: 'missing-done-time',
      status: 'done',
      topicId: 'missing-time-topic',
    });

    const result = build([
      failureAtBoundary,
      freshFailure,
      completionAtBoundary,
      freshCompletion,
      missingCompletion,
    ]);

    expect(result.summary).toEqual({ failed: 1, running: 0, waitingForHuman: 0 });
    expect(result.topics[0].item).toMatchObject({
      operationId: 'fresh-failure',
      reason: 'operationAbandoned',
    });
    expect(result.recentDone.map((item) => item.operationId)).toEqual(['fresh-done']);
  });

  it('caps recent completions at ten without consuming primary topic slots', () => {
    const primary = waiting({
      createdAt: ago(30_000),
      id: 'primary',
      topicId: 'primary-topic',
    });
    const done = Array.from({ length: 12 }, (_, index) =>
      operation({
        completedAt: ago(index + 1),
        id: `done-${String(index).padStart(2, '0')}`,
        status: 'done',
        topicId: `done-topic-${index}`,
      }),
    );

    const result = build([primary, ...done]);

    expect(result.totalTopics).toBe(1);
    expect(result.topics[0].item.operationId).toBe('primary');
    expect(result.recentDone).toHaveLength(10);
    expect(result.recentDone[0].operationId).toBe('done-00');
  });

  it('orders representative states and uses the required direction for each state', () => {
    const operations = [
      operation({
        id: 'run-old',
        startedAt: ago(50_000),
        status: 'running',
        topicId: 'topic-run-old',
      }),
      operation({
        id: 'run-new',
        startedAt: ago(20_000),
        status: 'running',
        topicId: 'topic-run-new',
      }),
      operation({
        completedAt: ago(40_000),
        id: 'failure-old',
        status: 'error',
        topicId: 'topic-failure-old',
      }),
      operation({
        completedAt: ago(10_000),
        id: 'failure-new',
        status: 'error',
        topicId: 'topic-failure-new',
      }),
      waiting({
        id: 'wait-new',
        interventions: [intervention({ createdAt: ago(10_000) })],
        topicId: 'topic-wait-new',
      }),
      waiting({
        id: 'wait-old',
        interventions: [intervention({ createdAt: ago(50_000) })],
        topicId: 'topic-wait-old',
      }),
    ];

    const result = build(operations);

    expect(result.topics.map((topic) => topic.topicId)).toEqual([
      'topic-wait-old',
      'topic-wait-new',
      'topic-failure-new',
      'topic-failure-old',
      'topic-run-old',
      'topic-run-new',
    ]);
    expect(result.activity).toBe('waitingForHuman');
  });

  it('keeps the earliest-started run when more than 50 topics are running', () => {
    const running = Array.from({ length: 52 }, (_, index) =>
      operation({
        id: `running-${String(index).padStart(2, '0')}`,
        startedAt: ago((52 - index) * 1_000),
        topicId: `running-topic-${String(index).padStart(2, '0')}`,
      }),
    );

    const result = build(running);

    expect(result.topics).toHaveLength(50);
    expect(result.topics[0]).toMatchObject({
      item: { operationId: 'running-00', since: ago(52_000) },
      topicId: 'running-topic-00',
    });
    expect(result.totalTopics).toBe(52);
    expect(result.summary.running).toBe(52);
  });

  it('uses operationId rather than topicId when cross-topic start times tie', () => {
    const startedAt = ago(30_000);
    const result = build([
      operation({
        id: 'operation-b',
        startedAt,
        topicId: 'topic-a',
      }),
      operation({
        id: 'operation-a',
        startedAt,
        topicId: 'topic-z',
      }),
    ]);

    expect(result.topics.map((topic) => topic.item.operationId)).toEqual([
      'operation-a',
      'operation-b',
    ]);
  });

  it('uses operationId for the 50th and 51st ties instead of the reversed topicId', () => {
    const startedAt = ago(30_000);
    const operations = Array.from({ length: 51 }, (_, index) =>
      operation({
        id: `operation-${String(index).padStart(2, '0')}`,
        startedAt,
        topicId: `topic-${String(50 - index).padStart(2, '0')}`,
      }),
    );

    const result = build(operations);

    expect(result.topics).toHaveLength(50);
    expect(result.topics.at(-1)?.item.operationId).toBe('operation-49');
    expect(result.topics.some((topic) => topic.item.operationId === 'operation-50')).toBe(false);
    expect(result.totalTopics).toBe(51);
  });
});

describe('desktop pet snapshot and privacy', () => {
  it('classifies every topic before filling the cap with oldest waiting work', () => {
    const waitingTopics = Array.from({ length: 52 }, (_, index) =>
      waiting({
        id: `waiting-${index}`,
        interventions: [
          intervention({
            batchId: `batch-${index}`,
            createdAt: ago((index + 1) * 60_000),
          }),
        ],
        topicId: `waiting-topic-${String(index).padStart(2, '0')}`,
      }),
    );
    const running = ['newest', 'newer'].map((id) =>
      operation({
        createdAt: ago(1_000),
        id,
        topicId: id,
      }),
    );

    const result = build([...waitingTopics, ...running]);

    expect(result.topics).toHaveLength(50);
    expect(result.topics[0]).toMatchObject({
      item: { operationId: 'waiting-51' },
      topicId: 'waiting-topic-51',
    });
    expect(result.topics.every((topic) => topic.item.activity === 'waitingForHuman')).toBe(true);
    expect(result.totalTopics).toBe(54);
    expect(result.truncated).toBe(true);
    expect(Object.values(result.summary).reduce((sum, count) => sum + count, 0)).toBe(54);
  });

  it('omits names and titles by default and includes sanitized bounded labels on opt-in', () => {
    const family = '👨‍👩‍👧‍👦';
    const longTitle = `\u0000\u202E  ${'题'.repeat(30)}${'a'.repeat(9)}${family.repeat(42)}`;
    const longName = `Secret\u2066\n  ${'x'.repeat(32)}${family.repeat(8)}`;
    const row = operation({
      agentName: longName,
      topicTitle: longTitle,
    });

    const defaultResult = build([row]);
    const optedIn = build([row], { includeAgentName: true, includeTopicTitle: true });

    expect(defaultResult.topics[0].item).not.toHaveProperty('agentName');
    expect(defaultResult.topics[0].item).not.toHaveProperty('topicTitle');
    expect(JSON.stringify(defaultResult)).not.toContain('Secret');
    expect(optedIn.topics[0].item.agentName).toBe(`Secret ${'x'.repeat(32)}${family}`);
    expect(optedIn.topics[0].item.topicTitle).toBe(
      `${'题'.repeat(30)}${'a'.repeat(9)}${family.repeat(41)}`,
    );
    expect(sanitizeDesktopPetText('\u0000A\u202E  B\tC', 80)).toBe('A B C');
  });

  it('never serializes raw errors or caller identity', () => {
    const privateRow = {
      ...operation({
        status: 'error',
        topicId: 'private-topic',
      }),
      callerIdentity: 'Owner',
      privateError: 'Secret command output',
    } as DesktopPetOperationRow;

    const serialized = JSON.stringify(build([privateRow]));

    expect(serialized).not.toContain('Owner');
    expect(serialized).not.toContain('Secret command output');
    expect(Object.keys(build([privateRow]).topics[0].item).sort()).toEqual([
      'activity',
      'agentId',
      'operationId',
      'reason',
      'since',
      'sinceSource',
      'topicId',
    ]);
  });
});

describe('autonomy reminders', () => {
  type Execution = NonNullable<Parameters<typeof buildDesktopPetStatus>[1]['executions']>[number];
  const execution = (state: Partial<Execution['state']>) =>
    ({
      agentId: 'agent',
      operationId: 'operation',
      topicId: 'topic',
      updatedAt: ago(5000),
      state: { source: 'chat', status: 'decision', reason: 'approval required', ...state },
    }) as Execution;
  it('uses the personal topic title for managed work alongside regular work only when requested', () => {
    const rows = snapshot([
      operation({ topicTitle: '  Managed\nwork ' }),
      operation({ id: 'other', topicId: 'other', topicTitle: 'Regular' }),
    ]);
    const options = { executions: [execution({ status: 'running' })], generatedAt };
    const visible = buildDesktopPetStatus(rows, { ...options, includeTopicTitle: true });
    expect(visible.summary.running).toBe(2);
    expect(visible.topics.map(({ item }) => item.topicTitle).sort()).toEqual([
      'Managed work',
      'Regular',
    ]);
    expect(JSON.stringify(buildDesktopPetStatus(rows, options))).not.toContain('Managed');
  });
  it('filters before grouping and keeps optional diagnostics out of approvals', () => {
    const review = execution({ status: 'reworking' });
    const budget = execution({ reason: 'budget' });
    const status = (alerts: string[]) =>
      buildDesktopPetStatus(snapshot([waiting()]), {
        generatedAt,
        executions: [review, budget],
        alerts,
      });
    expect(status(['running']).topics).toHaveLength(0);
    expect(status(['review']).topics[0].item.reason).toBe('reworking');
    expect(status(['budget']).topics[0].item.reason).toBe('budget');
    expect(status(['budget']).summary.waitingForHuman).toBe(0);
    expect(status(['approval', 'budget', 'review']).summary.waitingForHuman).toBe(1);
    expect(status([]).summary.failed).toBe(0);
  });
  it('keeps diagnostics out of both pending and running counts', () => {
    const executions = ['budget', 'review unavailable', 'dispatch outcome unknown'].map((reason) =>
      execution({ reason }),
    );
    expect(buildDesktopPetStatus(snapshot([]), { executions, generatedAt }).activity).toBe('idle');
  });
  it('prioritizes a real authorization over running work and clears it after rejection', () => {
    const executions = [execution({ status: 'running' }), execution({})];
    expect(
      buildDesktopPetStatus(snapshot([]), { executions, generatedAt }).summary.waitingForHuman,
    ).toBe(1);
    expect(
      buildDesktopPetStatus(snapshot([]), {
        executions: [execution({ status: 'terminated' })],
        generatedAt,
      }).activity,
    ).toBe('idle');
  });
  it('counts a pending tool once and drops the stale mirror after the tool is answered', () => {
    const options = { executions: [execution({ decisionMode: 'tool' })], generatedAt };
    expect(buildDesktopPetStatus(snapshot([waiting()]), options).summary.waitingForHuman).toBe(1);
    expect(
      buildDesktopPetStatus(
        snapshot([waiting({ interventions: [intervention({ status: 'resolved' })] })]),
        options,
      ).activity,
    ).toBe('idle');
    expect(
      buildDesktopPetStatus(snapshot([waiting()]), {
        generatedAt,
        executions: [execution({ status: 'terminated' })],
      }).summary.waitingForHuman,
    ).toBe(1);
  });
});

it('attaches nested live children to the correct topic or channel without disclosing private locators', () => {
  const data: DesktopPetPersonalSnapshot = {
    operations: [operation()],
    channelAgents: [{ name: 'CEO' }],
    channelJobs: [
      {
        id: 'job',
        agentId: 'ceo',
        channelId: 'room',
        operationId: 'private',
        projectId: null,
        threadId: null,
        title: ' Team ',
        name: ' CEO ',
      },
    ],
    children: [
      { ...operation({ id: 'a' }), parentId: 'operation' },
      { ...operation({ id: 'b' }), parentId: 'a' },
      { ...operation({ id: 'c' }), parentId: 'private' },
      { ...operation({ id: 'stale', updatedAt: ago(86400000) }), parentId: 'a' },
    ],
  };
  const result = buildDesktopPetStatus(data, { generatedAt });
  expect(result.work).toEqual({ agents: 2, channels: 1, replies: 1, children: 3 });
  expect(result.topics[0].children).toEqual([
    { id: 'a', depth: 1 },
    { id: 'b', depth: 2 },
  ]);
  expect(result.channels).toEqual([
    {
      id: 'job',
      channelId: 'room',
      projectId: null,
      threadId: null,
      children: [{ id: 'c', depth: 1 }],
    },
  ]);
  expect(
    buildDesktopPetStatus(data, { generatedAt, includeAgentName: true, includeTopicTitle: true })
      .channels,
  ).toMatchObject([{ title: 'Team', agentName: 'CEO', children: [{ agentName: 'Agent name' }] }]);
  expect(
    buildDesktopPetStatus(data, { generatedAt, alerts: ['approval'] }).channels,
  ).toBeUndefined();
});

it('counts distinct channels, agents and all descendants beyond the detail limit', () => {
  const channelJobs = Array.from({ length: 52 }, (_, i) => ({
    id: `job${i}`,
    channelId: `room${i % 2}`,
    agentId: 'ceo',
    operationId: `root${i}`,
    name: null,
    title: null,
    projectId: null,
    threadId: null,
  }));
  const children = channelJobs.map((job) => ({
    ...operation({ id: `child${job.id}` }),
    parentId: job.operationId,
  }));
  const result = buildDesktopPetStatus(
    { operations: [], channelJobs, children, channelAgents: [{ name: null }] },
    { generatedAt },
  );
  expect(result.channels).toHaveLength(50);
  expect(result.work).toEqual({ agents: 2, channels: 2, replies: 52, children: 52 });
});
