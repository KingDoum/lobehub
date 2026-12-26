import {
  isExternalAgentType,
  isLocalHeterogeneousType,
  isLocalRuntimeHeterogeneousType,
} from '@lobechat/heterogeneous-agents';
import type {
  DesktopPetActivity,
  DesktopPetChild,
  DesktopPetCompletedItem,
  DesktopPetStatus,
  DesktopPetStatusActivity,
  DesktopPetStatusItem,
  DesktopPetStatusReason,
  DesktopPetSummary,
  DesktopPetTimeSource,
  DesktopPetTopicStatus,
} from '@lobechat/types';
import { DESKTOP_PET_STATUS_VERSION } from '@lobechat/types';
import { needsAuthorization } from '@lobechat/utils/autonomy';

import type {
  DesktopPetInterventionRow,
  DesktopPetOperationRow,
  DesktopPetPersonalSnapshot,
} from '@/database/models/desktopPet';
import { DesktopPetModel } from '@/database/models/desktopPet';

import {
  HETERO_OPERATION_SILENCE_MS,
  OPERATION_LEASE_STALE_MS,
} from '../agentRuntime/operationLease';
import { list } from '../autonomy/records';
import { isChannelEnabled } from '../channel/featureGate';

const TOPIC_LIMIT = 50;
const COMPLETION_WINDOW_MS = 60_000;
const COMPLETION_LIMIT = 10;
const FAILURE_WINDOW_MS = 60 * 60_000;
const AGENT_NAME_LIMIT = 40;
const TOPIC_TITLE_LIMIT = 80;
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

type ClassifiedOperation =
  | {
      activity: 'completed';
      operation: DesktopPetOperationRow;
      reason: 'completed';
      since: Date;
      sinceSource: 'operationCompletedAt';
    }
  | {
      activity: DesktopPetStatusActivity;
      operation: DesktopPetOperationRow;
      reason: DesktopPetStatusReason | null;
      since: Date;
      sinceSource: DesktopPetTimeSource;
    };

const itemPriority: Record<DesktopPetStatusActivity, number> = {
  waitingForHuman: 3,
  failed: 2,
  running: 1,
};

/** Remove control/bidi characters, collapse whitespace and bound graphemes. */
export const sanitizeDesktopPetText = (value: string | null, limit: number): string | null => {
  if (!value) return null;

  let cleaned = '';
  let pendingSpace = false;

  for (const character of value.normalize('NFKC')) {
    if (/^\s$/u.test(character)) {
      pendingSpace = cleaned.length > 0;
      continue;
    }

    const codePoint = character.codePointAt(0)!;
    const control =
      codePoint <= 0x1f ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      (codePoint >= 0x202a && codePoint <= 0x202e) ||
      (codePoint >= 0x2066 && codePoint <= 0x2069) ||
      codePoint === 0x200e ||
      codePoint === 0x200f;
    if (control) continue;

    if (pendingSpace) cleaned += ' ';
    pendingSpace = false;
    cleaned += character;
  }

  let result = '';
  let graphemes = 0;
  for (const { segment } of graphemeSegmenter.segment(cleaned)) {
    if (graphemes >= limit) break;
    result += segment;
    graphemes += 1;
  }

  const sanitized = result.trimEnd();
  return sanitized || null;
};

const isHeterogeneousProvider = (provider: string | null): boolean =>
  !!provider &&
  (isLocalHeterogeneousType(provider) ||
    isExternalAgentType(provider) ||
    isLocalRuntimeHeterogeneousType(provider));

const leaseWindow = (provider: string | null): number =>
  isHeterogeneousProvider(provider) ? HETERO_OPERATION_SILENCE_MS : OPERATION_LEASE_STALE_MS;

const hasFreshLease = (operation: DesktopPetOperationRow, now: number): boolean =>
  now - operation.updatedAt.getTime() < leaseWindow(operation.provider);

const completeBatch = (rows: DesktopPetInterventionRow[]): boolean => {
  const expectedCount = rows[0]?.itemCount;
  const sorted = [...rows].sort((left, right) => left.itemIndex - right.itemIndex);

  return Boolean(
    expectedCount &&
    expectedCount > 0 &&
    rows.length === expectedCount &&
    rows.every((row) => row.itemCount === expectedCount && row.sealed) &&
    sorted.every((row, index) => row.itemIndex === index),
  );
};

/**
 * Only a complete, sealed batch with continuous item indexes can prove that a
 * person still has something to answer. Missing indexes are not treated as a
 * safe lower bound because the hidden item may be the one still pending.
 */
const pendingInterventionSince = (
  interventions: DesktopPetInterventionRow[],
  now: number,
): Date | null => {
  const byBatch = Map.groupBy(interventions, (row) => row.batchId);
  const pending: DesktopPetInterventionRow[] = [];

  for (const batch of byBatch.values()) {
    if (!completeBatch(batch)) continue;
    pending.push(
      ...batch.filter((row) => row.status === 'pending' && row.deadline.getTime() > now),
    );
  }

  pending.sort(
    (left, right) =>
      left.createdAt.getTime() - right.createdAt.getTime() ||
      left.batchId.localeCompare(right.batchId) ||
      left.itemIndex - right.itemIndex,
  );
  return pending[0]?.createdAt ?? null;
};

export const classifyDesktopPetOperation = (
  operation: DesktopPetOperationRow,
  now: number,
): ClassifiedOperation | null => {
  switch (operation.status) {
    case 'running': {
      const startedAt = operation.startedAt ?? operation.createdAt;
      return hasFreshLease(operation, now)
        ? {
            activity: 'running',
            operation,
            reason: null,
            since: startedAt,
            sinceSource: operation.startedAt ? 'operationStartedAt' : 'operationCreatedAt',
          }
        : null;
    }
    case 'waiting_for_async_tool':
    case 'waiting_for_client': {
      const startedAt = operation.startedAt ?? operation.createdAt;
      return now - operation.updatedAt.getTime() < HETERO_OPERATION_SILENCE_MS
        ? {
            activity: 'running',
            operation,
            reason:
              operation.status === 'waiting_for_client' ? 'waitingForClient' : 'waitingForTool',
            since: startedAt,
            sinceSource: operation.startedAt ? 'operationStartedAt' : 'operationCreatedAt',
          }
        : null;
    }
    case 'waiting_for_human': {
      const waitingSince = pendingInterventionSince(operation.interventions, now);
      return waitingSince
        ? {
            activity: 'waitingForHuman',
            operation,
            reason: 'approvalPending',
            since: waitingSince,
            sinceSource: 'interventionCreatedAt',
          }
        : null;
    }
    case 'done': {
      const completedAt = operation.completedAt;
      if (
        !completedAt ||
        !operation.isLatestRoot ||
        now - completedAt.getTime() >= COMPLETION_WINDOW_MS
      )
        return null;

      return {
        activity: 'completed',
        operation,
        reason: 'completed',
        since: completedAt,
        sinceSource: 'operationCompletedAt',
      };
    }
    case 'error':
    case 'abandoned': {
      const completedAt = operation.completedAt ?? operation.updatedAt;
      if (!operation.isLatestRoot || now - completedAt.getTime() >= FAILURE_WINDOW_MS) return null;

      return {
        activity: 'failed',
        operation,
        reason: operation.status === 'abandoned' ? 'operationAbandoned' : 'operationError',
        since: completedAt,
        sinceSource: operation.completedAt ? 'operationCompletedAt' : 'operationUpdatedAt',
      };
    }
    default: {
      return null;
    }
  }
};

const toStatusItem = (
  classified: Exclude<ClassifiedOperation, { activity: 'completed' }>,
  includeAgentName: boolean,
  includeTopicTitle: boolean,
): DesktopPetStatusItem => ({
  activity: classified.activity,
  agentId: classified.operation.agentId,
  ...(includeAgentName
    ? { agentName: sanitizeDesktopPetText(classified.operation.agentName, AGENT_NAME_LIMIT) }
    : {}),
  operationId: classified.operation.id,
  reason: classified.reason,
  since: classified.since,
  sinceSource: classified.sinceSource,
  topicId: classified.operation.topicId,
  ...(includeTopicTitle
    ? { topicTitle: sanitizeDesktopPetText(classified.operation.topicTitle, TOPIC_TITLE_LIMIT) }
    : {}),
});

const toCompletedItem = (
  classified: Extract<ClassifiedOperation, { activity: 'completed' }>,
  includeAgentName: boolean,
  includeTopicTitle: boolean,
): DesktopPetCompletedItem => ({
  activity: 'completed',
  agentId: classified.operation.agentId,
  ...(includeAgentName
    ? { agentName: sanitizeDesktopPetText(classified.operation.agentName, AGENT_NAME_LIMIT) }
    : {}),
  completionId: `${classified.operation.id}:completed`,
  operationId: classified.operation.id,
  reason: 'completed',
  since: classified.since,
  sinceSource: classified.sinceSource,
  topicId: classified.operation.topicId,
  ...(includeTopicTitle
    ? { topicTitle: sanitizeDesktopPetText(classified.operation.topicTitle, TOPIC_TITLE_LIMIT) }
    : {}),
});

const compareSince = (left: DesktopPetStatusItem, right: DesktopPetStatusItem) =>
  left.activity === 'failed'
    ? right.since.getTime() - left.since.getTime()
    : left.since.getTime() - right.since.getTime();

const compareRepresentatives = (left: DesktopPetStatusItem, right: DesktopPetStatusItem) =>
  itemPriority[right.activity] - itemPriority[left.activity] ||
  compareSince(left, right) ||
  left.operationId.localeCompare(right.operationId);

const compareTopics = (left: DesktopPetTopicStatus, right: DesktopPetTopicStatus) =>
  itemPriority[right.item.activity] - itemPriority[left.item.activity] ||
  compareSince(left.item, right.item) ||
  left.item.operationId.localeCompare(right.item.operationId);

const activityFromSummary = (
  summary: DesktopPetSummary,
  recentDone: DesktopPetCompletedItem[],
): DesktopPetActivity => {
  if (summary.waitingForHuman > 0) return 'waitingForHuman';
  if (summary.failed > 0) return 'failed';
  if (summary.running > 0 || summary.channelRunning) return 'running';
  if (recentDone.length > 0) return 'completed';
  return 'idle';
};

/**
 * Live candidates are independent: a newer completion or failure never erases
 * an older operation whose run lease is still fresh or whose complete approval
 * batch still awaits a future answer. Only terminal candidates are gated by
 * `isLatestRoot` during classification.
 */
export const buildDesktopPetStatus = (
  snapshot: DesktopPetPersonalSnapshot,
  {
    alerts,
    executions = [],
    generatedAt,
    includeAgentName = false,
    includeTopicTitle = false,
  }: {
    executions?: Awaited<ReturnType<typeof list>>;
    alerts?: readonly string[];
    generatedAt: Date;
    includeAgentName?: boolean;
    includeTopicTitle?: boolean;
  },
): DesktopPetStatus => {
  const now = generatedAt.getTime();
  // 在话题去重和截断之前应用开关，避免隐藏的提醒挤掉其他活动。
  const visible = (kind: string) => (alerts ? alerts.includes(kind) : kind !== 'budget');
  const representativeByTopic = new Map<string, DesktopPetStatusItem>();
  const completedItems: DesktopPetCompletedItem[] = [];

  const personalOperations =
    (includeAgentName || includeTopicTitle) && executions.length
      ? new Map(snapshot.operations.map((op) => [op.id, op]))
      : undefined;
  const managed = new Set(executions.map((row) => row.operationId));
  const working = new Set<string>();
  let waiting = 0;
  let reworks = 0;
  for (const row of executions) {
    const { agentId, operationId, topicId, updatedAt: since, state } = row;
    if (state.source === 'channel' || state.status === 'paused' || state.status === 'terminated')
      continue;
    // Tool decisions mirror operations. Only the live, unexpired intervention below
    // can establish that the tool is still waiting for a response.
    const budget =
      state.status === 'decision' && state.reason === 'budget' && state.decisionMode !== 'tool';
    const review = state.status === 'reviewing' || state.status === 'reworking';
    if (
      state.status === 'decision' &&
      !budget &&
      (state.decisionMode === 'tool' || !needsAuthorization(state))
    )
      continue;
    if (state.status === 'completed') {
      if (now - Number(since) < COMPLETION_WINDOW_MS)
        completedItems.push({
          agentId,
          operationId,
          topicId,
          since,
          sinceSource: 'operationUpdatedAt',
          activity: 'completed',
          completionId: `autonomy:${row.id}`,
          reason: 'completed',
        });
      continue;
    }
    if (state.status === 'failed' && now - Number(since) >= FAILURE_WINDOW_MS) continue;
    const activity = budget
      ? 'failed'
      : state.status === 'decision'
        ? 'waitingForHuman'
        : state.status === 'failed'
          ? 'failed'
          : 'running';
    if (
      !visible(
        budget
          ? 'budget'
          : review
            ? 'review'
            : activity === 'waitingForHuman'
              ? 'approval'
              : activity === 'failed'
                ? 'failure'
                : 'running',
      )
    )
      continue;
    if (activity === 'running') working.add(agentId);
    waiting += Number(state.status === 'waiting');
    reworks += Number(state.status === 'reworking');
    const personal = personalOperations?.get(operationId);
    const item: DesktopPetStatusItem = {
      ...(personal && personal.topicId === topicId && personal.agentId === agentId
        ? {
            ...(includeTopicTitle
              ? { topicTitle: sanitizeDesktopPetText(personal.topicTitle, TOPIC_TITLE_LIMIT) }
              : {}),
            ...(includeAgentName
              ? { agentName: sanitizeDesktopPetText(personal.agentName, AGENT_NAME_LIMIT) }
              : {}),
          }
        : {}),
      agentId,
      operationId,
      topicId,
      since,
      sinceSource: 'operationUpdatedAt',
      activity,
      reason: budget
        ? 'budget'
        : review
          ? state.status === 'reviewing'
            ? 'reviewing'
            : 'reworking'
          : activity === 'waitingForHuman'
            ? 'approvalPending'
            : activity === 'failed'
              ? 'operationError'
              : state.status === 'waiting'
                ? 'waitingForTool'
                : null,
    };
    const current = representativeByTopic.get(topicId);
    if (!current || compareRepresentatives(item, current) < 0)
      representativeByTopic.set(topicId, item);
  }
  for (const operation of snapshot.operations) {
    if (managed.has(operation.id) && operation.status !== 'waiting_for_human') continue;
    const classified = classifyDesktopPetOperation(operation, now);
    if (!classified) continue;

    if (classified.activity === 'completed') {
      completedItems.push(toCompletedItem(classified, includeAgentName, includeTopicTitle));
    } else {
      if (
        !visible(
          classified.activity === 'waitingForHuman'
            ? 'approval'
            : classified.activity === 'failed'
              ? 'failure'
              : 'running',
        )
      )
        continue;
      const item = toStatusItem(classified, includeAgentName, includeTopicTitle);
      const current = representativeByTopic.get(item.topicId);
      if (!current || compareRepresentatives(item, current) < 0) {
        representativeByTopic.set(item.topicId, item);
      }
    }
  }

  const topics = [...representativeByTopic.values()]
    .map((item): DesktopPetTopicStatus => ({ item, topicId: item.topicId }))
    .sort(compareTopics);

  const jobs = visible('running') ? (snapshot.channelJobs ?? []) : [];
  const agents = new Set(jobs.map((job) => job.agentId));
  for (const { item } of topics) if (item.activity === 'running') agents.add(item.agentId);
  const activeChildren = new Set<string>();
  const childrenByParent = Map.groupBy(snapshot.children ?? [], (row) => row.parentId);
  const descendants = (root: string) => {
    const children: DesktopPetChild[] = [];
    if (visible('running')) {
      const stack = [{ id: root, depth: 0 }];
      while (stack.length) {
        const { id, depth } = stack.pop()!;
        if (depth) {
          const row = childById.get(id)!;
          if (classifyDesktopPetOperation(row, now)?.activity !== 'running') continue;
          if (activeChildren.has(id)) continue;
          activeChildren.add(id);
          agents.add(row.agentId);
          if (children.length < TOPIC_LIMIT)
            children.push({
              id,
              depth,
              ...(includeAgentName
                ? { agentName: sanitizeDesktopPetText(row.agentName, AGENT_NAME_LIMIT) }
                : {}),
            });
        }
        for (const child of childrenByParent.get(id)?.toReversed() ?? [])
          stack.push({ id: child.id, depth: depth + 1 });
      }
    }
    return children.length ? { children } : {};
  };
  const childById = new Map(snapshot.children?.map((row) => [row.id, row]));
  const channels = visible('running')
    ? jobs.map((job) => ({
        id: job.id,
        channelId: job.channelId,
        projectId: job.projectId,
        threadId: job.threadId,
        ...(includeAgentName
          ? { agentName: sanitizeDesktopPetText(job.name, AGENT_NAME_LIMIT) }
          : {}),
        ...(includeTopicTitle
          ? { title: sanitizeDesktopPetText(job.title, TOPIC_TITLE_LIMIT) }
          : {}),
        ...(job.operationId ? descendants(job.operationId) : {}),
      }))
    : undefined;
  const topicDetails = topics.map((topic) => ({
    ...topic,
    ...descendants(topic.item.operationId),
  }));
  const summary = topics.reduce<DesktopPetSummary>(
    (counts, topic) => {
      counts[topic.item.activity] += 1;
      return counts;
    },
    { failed: 0, running: 0, waitingForHuman: 0 },
  );

  if (working.size) summary.autonomy = { agents: working.size, waiting, reworks };
  const channelAgents = visible('running') ? (snapshot.channelAgents ?? []) : [];
  if (channelAgents.length) summary.channelRunning = channelAgents.length;
  const channelAgentNames = includeAgentName
    ? channelAgents.slice(0, TOPIC_LIMIT).flatMap(({ name }) => {
        const label = sanitizeDesktopPetText(name, AGENT_NAME_LIMIT);
        return label ? [label] : [];
      })
    : [];

  const recentDone = completedItems
    .filter((item) => !representativeByTopic.has(item.topicId))
    .sort(
      (left, right) =>
        right.since.getTime() - left.since.getTime() ||
        left.completionId.localeCompare(right.completionId),
    )
    .slice(0, COMPLETION_LIMIT);

  return {
    ...(channels?.length ? { channels: channels.slice(0, TOPIC_LIMIT) } : {}),
    ...(visible('running')
      ? {
          work: {
            agents: agents.size,
            channels: new Set(jobs.map((job) => job.channelId)).size,
            replies: jobs.length,
            children: activeChildren.size,
          },
        }
      : {}),
    ...(channelAgentNames.length ? { channelAgentNames } : {}),
    activity: activityFromSummary(summary, recentDone),
    generatedAt,
    recentDone,
    summary,
    topics: topicDetails.slice(0, TOPIC_LIMIT),
    totalTopics: topics.length,
    truncated: topics.length > TOPIC_LIMIT,
    version: DESKTOP_PET_STATUS_VERSION,
  };
};

/** Owns the personal query boundary for one authenticated viewer. */
export class DesktopPetService {
  private readonly model: DesktopPetModel;

  constructor(
    private readonly db: ConstructorParameters<typeof DesktopPetModel>[0],
    private readonly userId: string,
  ) {
    this.model = new DesktopPetModel(db, userId);
  }

  getStatus = async ({
    alerts,
    generatedAt = new Date(),
    includeAgentName = false,
    includeTopicTitle = false,
  }: {
    alerts?: readonly string[];
    generatedAt?: Date;
    includeAgentName?: boolean;
    includeTopicTitle?: boolean;
  } = {}): Promise<DesktopPetStatus> => {
    const executions =
      process.env.AUTONOMY_ENABLED === '1'
        ? await list(this.db, { userId: this.userId }).catch(() => [])
        : [];
    const managedOperationIds =
      includeTopicTitle || includeAgentName
        ? executions
            .filter(
              ({ state }) =>
                state.source !== 'channel' &&
                ['running', 'waiting', 'reviewing', 'reworking', 'decision', 'failed'].includes(
                  state.status,
                ),
            )
            .map(({ operationId }) => operationId)
        : undefined;
    const includeChannels =
      (!alerts || alerts.includes('running')) && (await isChannelEnabled(this.userId));
    const snapshot = await this.model.listPersonalSnapshot({
      includeChannels,
      generatedAt,
      includeAgentName,
      includeTopicTitle,
      managedOperationIds,
    });
    return buildDesktopPetStatus(snapshot, {
      alerts,
      generatedAt,
      includeAgentName,
      includeTopicTitle,
      executions,
    });
  };
}
