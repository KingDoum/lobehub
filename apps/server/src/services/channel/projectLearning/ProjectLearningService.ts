import type { LobeChatDatabase } from '@lobechat/database';
import { and, eq } from 'drizzle-orm';

import {
  processProjectLearningClosures,
  recordProjectLearningSearch,
} from '@/database/repositories/channel';
import { channelMembers, channels, channelThreads } from '@/database/schemas';

import { recallChannel } from '../../autonomy/learning';
import { extractProjectLearningClose } from './closeSummary';
import {
  buildProjectLearningContext,
  canReadProjectLearning,
  PROJECT_LEARNING_SEARCH_TIMEOUT_MS,
  projectLearningCloseInstruction,
  projectLearningFlags,
  projectLearningScopeKey,
  redactProjectLearningQuery,
  searchProjectLearning,
} from './policy';
import type {
  ProjectLearningReader,
  ProjectLearningScope,
  ProjectLearningSearchAdapter,
  ProjectLearningSearchResult,
} from './types';

const autonomyLearningAdapter = (db: LobeChatDatabase): ProjectLearningSearchAdapter => ({
  search: async ({ principal, query, scope, signal }) => {
    if (signal.aborted)
      return {
        hits: [],
        readerAgentId: principal.agentId,
        scopeKey: projectLearningScopeKey(scope),
        status: 'timeout',
      };
    const experiences = await recallChannel(db, {
      agentId: principal.agentId,
      channelId: scope.channelId,
      executionId: scope.initialRequestId,
      goal: query.goal,
      topicId: scope.threadId,
      userId: principal.userId,
      ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}),
    });
    const hits = experiences.map((experience) => {
      const match = /^Experience (\S+) v(\S+):\s*([\s\S]*)$/u.exec(experience);
      return {
        applicability: 'same Agent and reviewed channel',
        checks: [],
        exclusions: '',
        id: match?.[1] ?? `autonomy:${scope.threadId}`,
        source: 'autonomy learning',
        summary: (match?.[3] ?? experience).slice(0, 1200),
        version: match?.[2] ?? '1',
      };
    });
    return {
      hits,
      readerAgentId: principal.agentId,
      scopeKey: projectLearningScopeKey(scope),
      status: experiences.length ? 'hit' : 'no-hit',
    };
  },
});

export class ProjectLearningService {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly adapter?: ProjectLearningSearchAdapter,
    private readonly flags: () => { extraction: boolean; retrieval: boolean } = () =>
      projectLearningFlags(),
  ) {}

  closeInstruction(stage?: string) {
    return projectLearningCloseInstruction(this.flags().extraction, stage);
  }

  /**
   * One bounded query per dispatch. Any failure returns no experience context; the original
   * assignment continues. There is deliberately no cross-run cache, so every handoff resolves
   * the reader again and checks membership before calling the adapter.
   */
  async retrieve(input: {
    channelId: string;
    executionUserId: string;
    memberId: string;
    projectStage?: string;
    requestContent: string;
    targetId: string;
    threadId: string | null;
  }): Promise<{ prompt?: string; status: 'disabled' | ProjectLearningSearchResult['status'] }> {
    if (!this.flags().retrieval) return { status: 'disabled' };
    if (!input.threadId || !input.projectStage) return { status: 'no-hit' };
    const started = Date.now();
    const deadline = started + PROJECT_LEARNING_SEARCH_TIMEOUT_MS;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<{
      prompt?: string;
      status: 'timeout';
    }>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        void this.logSearch(input, 'timeout', [], [], Date.now() - started);
        resolve({
          prompt: buildProjectLearningContext({
            hits: [],
            readerAgentId: 'timed-out-before-reader',
            scopeKey: projectLearningScopeKey({
              channelId: input.channelId,
              initialRequestId: 'timed-out-before-scope',
              threadId: input.threadId!,
            }),
            status: 'timeout',
          }),
          status: 'timeout',
        });
      }, PROJECT_LEARNING_SEARCH_TIMEOUT_MS);
    });

    try {
      return await Promise.race([
        this.retrieveWithinDeadline(input, controller.signal, deadline, started),
        timeout,
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async retrieveWithinDeadline(
    input: {
      channelId: string;
      executionUserId: string;
      memberId: string;
      projectStage?: string;
      requestContent: string;
      targetId: string;
      threadId: string | null;
    },
    signal: AbortSignal,
    deadline: number,
    started: number,
  ): Promise<{ prompt?: string; status: ProjectLearningSearchResult['status'] }> {
    const threadId = input.threadId;
    if (!threadId) return { status: 'no-hit' };
    const [row] = await this.db
      .select({
        channel: channels,
        member: channelMembers,
        thread: channelThreads,
      })
      .from(channelThreads)
      .innerJoin(channels, eq(channels.id, channelThreads.channelId))
      .innerJoin(
        channelMembers,
        and(
          eq(channelMembers.channelId, channels.id),
          eq(channelMembers.id, input.memberId),
          eq(channelMembers.status, 'active'),
        ),
      )
      .where(and(eq(channelThreads.channelId, input.channelId), eq(channelThreads.id, threadId)))
      .limit(1);
    if (signal.aborted) return { status: 'timeout' };
    const task = row?.thread.metadata?.projectTask;
    if (
      !row ||
      !row.member.agentId ||
      !task?.initialRequestId ||
      !canReadProjectLearning({
        member: row.member,
        projectStage: input.projectStage,
        task,
      })
    )
      return { status: 'denied' };

    const scope: ProjectLearningScope = {
      channelId: input.channelId,
      initialRequestId: task.initialRequestId,
      ...(row.channel.workspaceId
        ? { workspaceId: row.channel.workspaceId }
        : { ownerUserId: row.channel.userId }),
      threadId,
    };
    const reader: ProjectLearningReader = {
      agentId: row.member.agentId,
      memberId: row.member.id,
      userId: input.executionUserId,
    };
    const goal = redactProjectLearningQuery(input.requestContent);
    if (!goal)
      return {
        prompt: buildProjectLearningContext({
          hits: [],
          readerAgentId: reader.agentId,
          scopeKey: projectLearningScopeKey(scope),
          status: 'invalid',
        }),
        status: 'invalid',
      };
    const result = await searchProjectLearning(
      this.adapter ?? autonomyLearningAdapter(this.db),
      {
        principal: reader,
        query: {
          failures: [],
          goal,
          modules: [],
        },
        scope,
        signal,
      },
      Math.max(1, deadline - Date.now()),
    );
    if (signal.aborted) return { status: 'timeout' };
    const [current] = await this.db
      .select({
        channel: channels,
        member: channelMembers,
        thread: channelThreads,
      })
      .from(channelThreads)
      .innerJoin(channels, eq(channels.id, channelThreads.channelId))
      .innerJoin(
        channelMembers,
        and(
          eq(channelMembers.channelId, channelThreads.channelId),
          eq(channelMembers.id, input.memberId),
          eq(channelMembers.status, 'active'),
        ),
      )
      .where(and(eq(channelThreads.channelId, input.channelId), eq(channelThreads.id, threadId)))
      .limit(1);
    if (signal.aborted) return { status: 'timeout' };
    if (
      !current ||
      current.channel.id !== input.channelId ||
      current.channel.workspaceId !== (scope.workspaceId ?? null) ||
      (!scope.workspaceId && current.channel.userId !== scope.ownerUserId) ||
      current.member.agentId !== reader.agentId ||
      current.thread.metadata?.projectTask?.initialRequestId !== scope.initialRequestId ||
      !canReadProjectLearning({
        member: current.member,
        projectStage: input.projectStage,
        task: current.thread.metadata?.projectTask,
      })
    ) {
      void this.logSearch(input, 'denied', [], [], Date.now() - started);
      return {
        prompt: buildProjectLearningContext({
          hits: [],
          readerAgentId: reader.agentId,
          scopeKey: projectLearningScopeKey(scope),
          status: 'denied',
        }),
        status: 'denied',
      };
    }
    void this.logSearch(
      input,
      result.status,
      result.hits.map(({ id }) => id),
      result.hits.map(({ version }) => version),
      Date.now() - started,
    );

    return {
      prompt: buildProjectLearningContext({
        ...result,
        scopeKey: projectLearningScopeKey(scope),
      }),
      status: result.status,
    };
  }

  private async logSearch(
    input: { channelId: string; targetId: string },
    status: string,
    ruleIds: string[],
    ruleVersions: string[],
    elapsedMs: number,
  ) {
    try {
      await recordProjectLearningSearch(this.db, {
        adopted: null,
        channelId: input.channelId,
        elapsedMs,
        ruleIds,
        ruleVersions,
        status,
        targetId: input.targetId,
      });
    } catch (error) {
      // Logging failure must not turn a successful read into a task failure.
      console.error('[channel:project-learning:search-audit]', error);
    }
  }

  async processPendingCloseExtractions(channelId: string) {
    if (!this.flags().extraction) return 0;
    try {
      return await processProjectLearningClosures(this.db, channelId, ({ content }) =>
        extractProjectLearningClose(content),
      );
    } catch (error) {
      // A database or parser fault leaves pending markers for a later sweep.
      console.error('[channel:project-learning:close]', channelId, error);
      return 0;
    }
  }
}
