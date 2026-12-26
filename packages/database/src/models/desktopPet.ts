import type { AgentOperationStatus } from '@lobechat/types';
import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import {
  agentInterventions,
  agentOperations,
  agents,
  channelJobs,
  channelMembers,
  channels,
  tasks,
  topics,
} from '../schemas';
import type { LobeChatDatabase, Transaction } from '../type';
import { notTrashed } from '../utils/softDelete';
import { notChannelTopic } from '../utils/topicVisibility';

const LOOKBACK_MS = 60 * 60_000;
const COMPLETION_WINDOW_MS = 60_000;
const QUERY_CHUNK_SIZE = 500;

export interface DesktopPetInterventionRow {
  batchId: string;
  createdAt: Date;
  deadline: Date;
  itemCount: number;
  itemIndex: number;
  sealed: boolean;
  status: string;
}

export interface DesktopPetOperationRow {
  agentId: string;
  agentName: string | null;
  completedAt: Date | null;
  createdAt: Date;
  id: string;
  interventions: DesktopPetInterventionRow[];
  isLatestRoot: boolean;
  provider: string | null;
  startedAt: Date | null;
  status: AgentOperationStatus;
  topicId: string;
  topicTitle: string | null;
  updatedAt: Date;
}

export interface DesktopPetPersonalSnapshot {
  channelAgents?: { name: string | null }[];
  channelJobs?: {
    agentId: string;
    id: string;
    channelId: string;
    name: string | null;
    title: string | null;
    operationId: string | null;
    projectId: string | null;
    threadId: string | null;
  }[];
  children?: (DesktopPetOperationRow & { parentId: string })[];
  operations: DesktopPetOperationRow[];
}

type QueryExecutor = LobeChatDatabase | Transaction;

const chunks = <T>(values: T[]): T[][] => {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += QUERY_CHUNK_SIZE) {
    result.push(values.slice(index, index + QUERY_CHUNK_SIZE));
  }
  return result;
};

/**
 * Personal desktop-pet reads independent of RunBoard. Candidate windows bound
 * the common path, while active leases and approvals are retained regardless
 * of operation age. The complete classification still happens before output
 * truncation.
 */
export class DesktopPetModel {
  private readonly db: LobeChatDatabase;
  private readonly userId: string;

  constructor(db: LobeChatDatabase, userId: string) {
    this.db = db;
    this.userId = userId;
  }

  listPersonalSnapshot = async ({
    generatedAt,
    includeChannels = false,
    includeAgentName,
    includeTopicTitle,
    managedOperationIds,
  }: {
    generatedAt: Date;
    includeChannels?: boolean;
    includeAgentName: boolean;
    includeTopicTitle: boolean;
    managedOperationIds?: string[];
  }): Promise<DesktopPetPersonalSnapshot> =>
    this.db.transaction(async (tx) => {
      await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`);

      const candidates = await this.buildCandidateQuery(tx, {
        generatedAt,
        includeAgentName,
        includeTopicTitle,
        managedOperationIds,
      });

      // Read only live group jobs. Channel execution topics stay private, even when
      // the viewer has enabled topic titles in the pet.
      const viewer = alias(channelMembers, 'pet_viewer');
      const jobs = !includeChannels
        ? []
        : await tx
            .select({
              agentId: agents.id,
              id: channelJobs.id,
              channelId: channels.id,
              operationId: channelJobs.operationId,
              topicId: channelJobs.topicId,
              projectId: channels.projectId,
              threadId: channelJobs.threadId,
              title: includeTopicTitle ? channels.title : sql<string | null>`NULL`,
              name: includeAgentName ? agents.name : sql<string | null>`NULL`,
            })
            .from(channelJobs)
            .innerJoin(channels, eq(channels.id, channelJobs.channelId))
            .innerJoin(viewer, eq(viewer.channelId, channels.id))
            .innerJoin(channelMembers, eq(channelMembers.id, channelJobs.memberId))
            .innerJoin(agents, eq(agents.id, channelMembers.agentId))
            .where(
              and(
                eq(viewer.userId, this.userId),
                eq(viewer.actorType, 'user'),
                eq(viewer.status, 'active'),
                isNull(channels.workspaceId),
                isNull(channels.agentId),
                isNull(channels.agentPairKey),
                isNull(channels.peerUserId),
                eq(channels.status, 'active'),
                notTrashed(channels.isDeleted),
                eq(channelMembers.actorType, 'agent'),
                eq(channelMembers.status, 'active'),
                eq(agents.userId, this.userId),
                isNull(agents.workspaceId),
                notTrashed(agents.isDeleted),
                eq(channelJobs.status, 'running'),
                eq(channelJobs.writerHeld, true),
                gt(channelJobs.leaseExpiresAt, generatedAt),
                isNull(channelJobs.isolatedAt),
                eq(channelJobs.publicationRevoked, false),
                isNull(channelJobs.publishedMessageId),
              ),
            )
            .orderBy(channels.id, agents.id, channelJobs.id);
      const channelAgents = [
        ...new Map(jobs.map((job) => [job.agentId, { name: job.name }])).values(),
      ];

      // Only follow live descendants of visible roots. A thread may use a different
      // agent, but cannot change owner or jump to a different conversation.
      const children: NonNullable<DesktopPetPersonalSnapshot['children']> = [];
      let parents = new Map(
        candidates
          .filter((row) => !['done', 'error', 'abandoned'].includes(row.status))
          .map((row) => [row.id, row.topicId]),
      );
      for (const job of jobs)
        if (job.operationId && job.topicId) parents.set(job.operationId, job.topicId);
      const seen = new Set(parents.keys());
      while (parents.size) {
        const next = new Map<string, string>();
        for (const ids of chunks([...parents.keys()])) {
          const rows = await tx
            .select({
              id: agentOperations.id,
              parentId: agentOperations.parentOperationId,
              topicId: agentOperations.topicId,
              agentId: agents.id,
              agentName: includeAgentName ? agents.name : sql<string | null>`NULL`,
              status: agentOperations.status,
              provider: agentOperations.provider,
              startedAt: agentOperations.startedAt,
              createdAt: agentOperations.createdAt,
              updatedAt: agentOperations.updatedAt,
            })
            .from(agentOperations)
            .innerJoin(agents, eq(agents.id, agentOperations.agentId))
            .where(
              and(
                inArray(agentOperations.parentOperationId, ids),
                inArray(agentOperations.status, [
                  'running',
                  'waiting_for_client',
                  'waiting_for_async_tool',
                ]),
                gte(agentOperations.updatedAt, new Date(generatedAt.getTime() - LOOKBACK_MS)),
                this.ownedOperationCondition(),
              ),
            )
            .orderBy(agentOperations.id);
          for (const row of rows) {
            if (
              !row.parentId ||
              !row.topicId ||
              parents.get(row.parentId) !== row.topicId ||
              seen.has(row.id)
            )
              continue;
            seen.add(row.id);
            next.set(row.id, row.topicId);
            children.push({
              ...row,
              parentId: row.parentId,
              topicId: row.topicId,
              topicTitle: null,
              completedAt: null,
              isLatestRoot: false,
              interventions: [],
            });
          }
        }
        parents = next;
      }

      const latestRootByTopic = new Map<string, string>();
      for (const topicIds of chunks([...new Set(candidates.map((row) => row.topicId))])) {
        const latestRoots = await this.buildLatestRootQuery(tx, topicIds);

        for (const root of latestRoots) {
          if (root.topicId) latestRootByTopic.set(root.topicId, root.id);
        }
      }

      const waitingIds = candidates
        .filter((row) => row.status === 'waiting_for_human')
        .map((row) => row.id);
      const interventions: {
        batchId: string;
        createdAt: Date;
        deadline: Date;
        itemCount: number;
        itemIndex: number;
        operationId: string;
        sealed: boolean;
        status: string;
      }[] = [];

      for (const operationIds of chunks(waitingIds)) {
        interventions.push(
          ...(await tx
            .select({
              batchId: agentInterventions.batchId,
              createdAt: agentInterventions.createdAt,
              deadline: agentInterventions.deadline,
              itemCount: agentInterventions.itemCount,
              itemIndex: agentInterventions.itemIndex,
              operationId: agentInterventions.operationId,
              sealed: agentInterventions.sealed,
              status: agentInterventions.status,
            })
            .from(agentInterventions)
            .where(inArray(agentInterventions.operationId, operationIds))),
        );
      }

      const byOperation = Map.groupBy(interventions, (row) => row.operationId);

      return {
        channelAgents,
        channelJobs: jobs,
        children,
        operations: candidates.map((operation) => ({
          ...operation,
          interventions: (byOperation.get(operation.id) ?? []).map(
            ({ operationId: _operationId, ...intervention }) => intervention,
          ),
          isLatestRoot: latestRootByTopic.get(operation.topicId) === operation.id,
        })),
      };
    });

  /**
   * Query builders are public so diagnostics can EXPLAIN the exact SQL and
   * parameters used by the personal snapshot instead of a copied SQL string.
   */
  buildCandidateQuery = (
    db: QueryExecutor,
    {
      generatedAt,
      includeAgentName,
      includeTopicTitle,
      managedOperationIds,
    }: {
      generatedAt: Date;
      includeAgentName: boolean;
      includeTopicTitle: boolean;
      managedOperationIds?: string[];
    },
  ) => {
    const queryDb = db as LobeChatDatabase;

    return queryDb
      .select({
        agentId: agents.id,
        agentName: includeAgentName ? agents.name : sql<string | null>`NULL`,
        completedAt: agentOperations.completedAt,
        createdAt: agentOperations.createdAt,
        id: agentOperations.id,
        provider: agentOperations.provider,
        startedAt: agentOperations.startedAt,
        status: agentOperations.status,
        topicId: topics.id,
        topicTitle: includeTopicTitle ? topics.title : sql<string | null>`NULL`,
        updatedAt: agentOperations.updatedAt,
      })
      .from(agentOperations)
      .innerJoin(topics, eq(agentOperations.topicId, topics.id))
      .innerJoin(agents, eq(agentOperations.agentId, agents.id))
      .where(
        and(
          this.personalOperationCondition(),
          eq(topics.agentId, agentOperations.agentId),
          // A supervised execution can still be reviewing or waiting long after
          // its underlying operation ended. Keep all personal visibility checks.
          (includeTopicTitle || includeAgentName) && managedOperationIds?.length
            ? or(
                this.candidateWindowCondition(generatedAt),
                inArray(agentOperations.id, managedOperationIds),
              )
            : this.candidateWindowCondition(generatedAt),
        ),
      )
      .orderBy(agentOperations.createdAt, agentOperations.id);
  };

  buildLatestRootQuery = (db: QueryExecutor, topicIds: string[]) => {
    const queryDb = db as LobeChatDatabase;

    return queryDb
      .selectDistinctOn([agentOperations.topicId], {
        id: agentOperations.id,
        topicId: agentOperations.topicId,
      })
      .from(agentOperations)
      .innerJoin(topics, eq(agentOperations.topicId, topics.id))
      .innerJoin(agents, eq(agentOperations.agentId, agents.id))
      .where(
        and(
          this.personalOperationCondition(),
          eq(topics.agentId, agentOperations.agentId),
          inArray(agentOperations.topicId, topicIds),
        ),
      )
      .orderBy(agentOperations.topicId, desc(agentOperations.createdAt), desc(agentOperations.id));
  };

  /**
   * A later retry or completion can arrive while an older approval remains
   * live, so terminal candidates use their newest personal root. Live candidates
   * are classified independently by the service.
   */
  private candidateWindowCondition = (generatedAt: Date) => {
    const now = generatedAt.getTime();
    const oldestLease = new Date(now - LOOKBACK_MS);
    const oldestCompletion = new Date(now - COMPLETION_WINDOW_MS);
    const oldestFailure = new Date(now - LOOKBACK_MS);

    return or(
      and(eq(agentOperations.status, 'running'), gte(agentOperations.updatedAt, oldestLease)),
      and(
        inArray(agentOperations.status, ['waiting_for_async_tool', 'waiting_for_client']),
        gte(agentOperations.updatedAt, oldestLease),
      ),
      and(
        eq(agentOperations.status, 'waiting_for_human'),
        sql`EXISTS (
          SELECT 1 FROM ${agentInterventions} AS waiting_intervention
          WHERE waiting_intervention.operation_id = ${agentOperations.id}
            AND waiting_intervention.status = 'pending'
            AND waiting_intervention.deadline > ${generatedAt}
        )`,
      ),
      and(
        eq(agentOperations.status, 'done'),
        isNotNull(agentOperations.completedAt),
        gte(agentOperations.completedAt, oldestCompletion),
      ),
      and(
        inArray(agentOperations.status, ['error', 'abandoned']),
        sql`COALESCE(${agentOperations.completedAt}, ${agentOperations.updatedAt}) > ${oldestFailure}`,
      ),
    );
  };

  private personalOperationCondition = () =>
    and(
      this.ownedOperationCondition(),
      isNull(agentOperations.parentOperationId),
      isNull(agentOperations.threadId),
      isNull(agentOperations.chatGroupId),
      isNull(topics.groupId),
      eq(topics.userId, this.userId),
      isNull(topics.workspaceId),
      isNull(topics.senderId),
      notTrashed(topics.isDeleted),
      notChannelTopic(),
    );

  private ownedOperationCondition = () =>
    and(
      eq(agentOperations.userId, this.userId),
      isNull(agentOperations.workspaceId),
      eq(agents.userId, this.userId),
      isNull(agents.workspaceId),
      notTrashed(agents.isDeleted),
      sql`(${agentOperations.taskId} IS NULL OR EXISTS (
        SELECT 1 FROM ${tasks}
        WHERE ${tasks.id} = ${agentOperations.taskId}
          AND ${tasks.createdByUserId} = ${this.userId}
          AND ${tasks.workspaceId} IS NULL
          AND ${notTrashed(tasks.isDeleted)}
      ))`,
      // One malformed intervention invalidates the operation. Merely omitting
      // that row would leave a forged approval and a trustworthy row in one
      // apparently complete batch.
      sql`NOT EXISTS (
        SELECT 1 FROM ${agentInterventions} AS invalid_intervention
        WHERE invalid_intervention.operation_id = ${agentOperations.id}
          AND (
            invalid_intervention.user_id <> ${this.userId}
            OR invalid_intervention.workspace_id IS NOT NULL
          )
      )`,
    );
}
