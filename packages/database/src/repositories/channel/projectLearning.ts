import { and, eq, inArray, sql } from 'drizzle-orm';

import {
  channelAudit,
  channelMembers,
  channelMessages,
  channels,
  channelThreads,
} from '../../schemas';
import type { LobeChatDatabase, Transaction } from '../../type';
import {
  canEnqueueProjectLearningClose,
  nextProjectLearningCloseState,
} from './projectLearningState';
import { withChannelLock } from './transaction';

export const PROJECT_LEARNING_SEARCH_EVENT = 'project_learning_search';
export const PROJECT_LEARNING_CLOSE_EVENT = 'project_learning_close';

export interface ProjectLearningCloseScope {
  acceptanceReplyId: string;
  channelId: string;
  initialRequestId: string;
  ownerUserId: string | null;
  readerAgentId: string;
  readerMemberId: string;
  threadId: string;
  workspaceId: string | null;
}

export interface ProjectLearningCloseResult {
  candidateCount: number;
  evidence?: Array<{
    kind: 'audit' | 'engineering';
    messageId: string;
  }>;
  outcome: 'candidate' | 'checked-no-new' | 'extraction-failed';
  summaryJson?: string;
}

/**
 * Persist a pending close outside `thread.metadata.projectTask`. The caller is already under
 * the channel lock and commits this marker with the stage transition to `done`.
 */
export const enqueueProjectLearningClose = async (
  tx: Transaction,
  input: {
    channelId: string;
    initialRequestId: string | undefined;
    readerMemberId: string;
    replyId: string;
    stage: string;
    threadId: string;
  },
) => {
  if (process.env.CHANNEL_PROJECT_LEARNING_EXTRACTION_ENABLED !== '1') return false;
  if (
    !canEnqueueProjectLearningClose({
      initialRequestId: input.initialRequestId,
      stage: input.stage,
    })
  )
    return false;
  const [existing] = await tx
    .select({ id: channelAudit.id })
    .from(channelAudit)
    .where(
      and(
        eq(channelAudit.channelId, input.channelId),
        eq(channelAudit.event, PROJECT_LEARNING_CLOSE_EVENT),
        eq(channelAudit.targetId, input.replyId),
      ),
    )
    .limit(1);
  if (existing) return false;
  const [reader] = await tx
    .select({
      agentId: channelMembers.agentId,
      ownerUserId: channels.userId,
      workspaceId: channels.workspaceId,
    })
    .from(channels)
    .innerJoin(
      channelMembers,
      and(
        eq(channelMembers.channelId, channels.id),
        eq(channelMembers.id, input.readerMemberId),
        eq(channelMembers.status, 'active'),
      ),
    )
    .where(eq(channels.id, input.channelId))
    .limit(1);
  if (!reader?.agentId) return false;
  const closeKey = JSON.stringify([
    reader.workspaceId,
    input.channelId,
    input.threadId,
    input.initialRequestId,
    reader.workspaceId ? null : reader.ownerUserId,
    input.replyId,
  ]);

  await tx.insert(channelAudit).values({
    channelId: input.channelId,
    details: {
      acceptanceReplyId: input.replyId,
      closeKey,
      initialRequestId: input.initialRequestId ?? null,
      ownerUserId: reader.workspaceId ? null : reader.ownerUserId,
      readerAgentId: reader.agentId,
      readerMemberId: input.readerMemberId,
      state: 'pending',
      threadId: input.threadId,
      workspaceId: reader.workspaceId,
    },
    event: PROJECT_LEARNING_CLOSE_EVENT,
    targetId: input.replyId,
  });
  return true;
};

export const recordProjectLearningSearch = async (
  db: LobeChatDatabase,
  input: {
    adopted: boolean | null;
    elapsedMs: number;
    ruleIds: string[];
    ruleVersions: string[];
    status: string;
    targetId: string;
    channelId: string;
  },
) => {
  await db.insert(channelAudit).values({
    channelId: input.channelId,
    details: {
      adopted: input.adopted,
      elapsedMs: input.elapsedMs,
      ruleIds: input.ruleIds,
      ruleVersions: input.ruleVersions,
      status: input.status,
    },
    event: PROJECT_LEARNING_SEARCH_EVENT,
    targetId: input.targetId,
  });
};

/**
 * Process durable pending markers under the channel lock. A processed row is never selected
 * again, while a crash before this update leaves the original row pending for a later sweep.
 */
export const processProjectLearningClosures = async (
  db: LobeChatDatabase,
  channelId: string,
  extract: (input: {
    content: string;
    scope: ProjectLearningCloseScope;
  }) => ProjectLearningCloseResult,
) =>
  withChannelLock(db, channelId, async (tx) => {
    const pending = await tx
      .select()
      .from(channelAudit)
      .where(
        and(
          eq(channelAudit.channelId, channelId),
          eq(channelAudit.event, PROJECT_LEARNING_CLOSE_EVENT),
          sql`${channelAudit.details}->>'state' = 'pending'`,
        ),
      )
      .limit(100);
    let processed = 0;

    for (const row of pending) {
      const details = row.details;
      const initialRequestId =
        typeof details.initialRequestId === 'string' ? details.initialRequestId : undefined;
      const readerAgentId =
        typeof details.readerAgentId === 'string' ? details.readerAgentId : undefined;
      const readerMemberId =
        typeof details.readerMemberId === 'string' ? details.readerMemberId : undefined;
      const threadId = typeof details.threadId === 'string' ? details.threadId : undefined;
      const workspaceId = typeof details.workspaceId === 'string' ? details.workspaceId : null;
      const ownerUserId = typeof details.ownerUserId === 'string' ? details.ownerUserId : null;
      const [reply] = await tx
        .select({ content: channelMessages.content })
        .from(channelMessages)
        .where(and(eq(channelMessages.channelId, channelId), eq(channelMessages.id, row.targetId)))
        .limit(1);
      const [thread] = threadId
        ? await tx
            .select()
            .from(channelThreads)
            .where(and(eq(channelThreads.channelId, channelId), eq(channelThreads.id, threadId)))
            .limit(1)
        : [];

      let result =
        reply &&
        thread &&
        initialRequestId &&
        readerAgentId &&
        readerMemberId &&
        /^【验收通过】(?=\s*\S)/u.test(reply.content.trim())
          ? extract({
              content: reply.content,
              scope: {
                acceptanceReplyId: row.targetId,
                channelId,
                initialRequestId,
                ownerUserId,
                readerAgentId,
                readerMemberId,
                threadId: thread.id,
                workspaceId,
              },
            })
          : { candidateCount: 0, outcome: 'extraction-failed' as const };

      if (result.outcome === 'candidate' && thread) {
        const task = thread.metadata?.projectTask;
        const evidence = result.evidence ?? [];
        const roleIds = task ? [task.engineer, task.auditor] : [];
        const roles = roleIds.length
          ? await tx
              .select({ agentId: channelMembers.agentId, id: channelMembers.id })
              .from(channelMembers)
              .where(
                and(eq(channelMembers.channelId, channelId), inArray(channelMembers.id, roleIds)),
              )
          : [];
        const roleAgentId = (memberId?: string) =>
          roles.find(({ id }) => id === memberId)?.agentId ?? undefined;
        const isUuid = (id: string | null | undefined): id is string =>
          typeof id === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id);
        const messageIds: string[] =
          isUuid(initialRequestId) &&
          isUuid(row.targetId) &&
          evidence.every(({ messageId }) => isUuid(messageId))
            ? [
                ...new Set([
                  initialRequestId,
                  row.targetId,
                  ...evidence.map(({ messageId }) => messageId),
                ]),
              ]
            : [];
        const messages =
          messageIds.length > 0
            ? await tx
                .select({
                  agentId: channelMessages.agentId,
                  id: channelMessages.id,
                  sequence: channelMessages.sequence,
                  threadId: channelMessages.threadId,
                })
                .from(channelMessages)
                .where(
                  and(
                    eq(channelMessages.channelId, channelId),
                    inArray(channelMessages.id, messageIds),
                  ),
                )
            : [];
        const initialMessage = messages.find(({ id }) => id === initialRequestId);
        const acceptanceMessage = messages.find(({ id }) => id === row.targetId);
        const withinRun = (message: (typeof messages)[number]) =>
          !!initialMessage &&
          !!acceptanceMessage &&
          message.threadId === threadId &&
          message.sequence >= initialMessage.sequence &&
          message.sequence < acceptanceMessage.sequence;
        const matchesRole =
          messageIds.length > 0 &&
          !!initialMessage &&
          !!acceptanceMessage &&
          (initialMessage.id === thread.rootMessageId || initialMessage.threadId === threadId) &&
          acceptanceMessage.threadId === threadId &&
          initialMessage.sequence < acceptanceMessage.sequence &&
          evidence.every(({ kind, messageId }) => {
            const message = messages.find(({ id }) => id === messageId);
            const expected =
              kind === 'engineering' ? roleAgentId(task?.engineer) : roleAgentId(task?.auditor);
            return !!message && !!expected && message.agentId === expected && withinRun(message);
          });
        if (!matchesRole) result = { candidateCount: 0, outcome: 'extraction-failed' };
      }

      await tx
        .update(channelAudit)
        .set({
          details: {
            ...details,
            candidateCount: result.candidateCount,
            outcome: result.outcome,
            state: nextProjectLearningCloseState('pending', result.outcome),
            ...(result.summaryJson ? { summaryJson: result.summaryJson } : {}),
          },
        })
        .where(
          and(
            eq(channelAudit.channelId, channelId),
            eq(channelAudit.id, row.id),
            sql`${channelAudit.details}->>'state' = 'pending'`,
          ),
        );
      processed += 1;
    }
    return processed;
  });
