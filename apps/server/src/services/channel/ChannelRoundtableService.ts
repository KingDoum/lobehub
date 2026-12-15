import type {
  ChannelRoundtableMode,
  ChannelRoundtableState,
  ChannelStartRoundtableParams,
  ChannelStartedRoundtable,
} from '@lobechat/types';
import { CHANNEL_LIMITS, channelRoundtableState } from '@lobechat/types';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { ChannelError, ChannelRepository } from '@/database/repositories/channel';
import { withChannelLock } from '@/database/repositories/channel/transaction';
import {
  agentOperations,
  channelJobs,
  channelMembers,
  channelMessages,
  channelThreads,
} from '@/database/schemas';
import type { ChannelMessageItem } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { channelContacts } from './contacts';
import { notifyChannelMentions } from './mention';
import { notifyChannelDirectMessages } from './directMessage';
import { notifyChannel } from './notify';
import { wakeChannel } from './queue';

const DEFAULT_MAX_ROUNDS = 3;
const DEFAULT_MAX_DURATION_MINUTES = 15;
const MAX_ROUNDS = 6;
const MAX_DURATION_MINUTES = 120;
const OPEN_JOB_STATUSES = ['queued', 'running'] as const;
const ANSWERED_JOB_STATUSES = ['completed', 'merged'] as const;

const boundedText = (value: string, field: string, max: number) => {
  const text = value.trim();
  if (!text || text.length > max)
    throw new ChannelError('BAD_REQUEST', `${field} must be between 1 and ${max} characters`);
  return text;
};

const integerWithin = (value: number | undefined, fallback: number, min: number, max: number) => {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < min || result > max)
    throw new ChannelError('BAD_REQUEST', `Expected an integer between ${min} and ${max}`);
  return result;
};

const optionalCost = (value: number | undefined) => {
  if (value === undefined) return null;
  if (!Number.isFinite(value) || value < 0)
    throw new ChannelError('BAD_REQUEST', 'Cost limit must be a non-negative number');
  return value;
};

const modeInstruction = (mode: ChannelRoundtableMode) => {
  switch (mode) {
    case 'debate': {
      return 'Take a clear position, challenge assumptions, and respond to the strongest disagreement.';
    }
    case 'review': {
      return 'Review the proposal for correctness, risks, missing constraints, and concrete improvements.';
    }
    default: {
      return 'Give your independent position, then refine it using the other participants’ replies.';
    }
  }
};

const evidenceProtocol = [
  'Research before taking a position. The knowledge base is background and a lead list, not proof of the current project state.',
  'Use live primary tools when available. For the current repository, configuration, Git state, migrations or runtime, use lobe-local-system (globFiles, grepContent, readFile, runCommand) or lobe-skills.execScript. For current upstream documentation, releases or public APIs, use lobe-web-browsing.',
  'Verify facts that can change the decision. Do not present remembered or knowledge-base details about the current revision, tool support, patch count, migration level or official behavior as current facts.',
  'Start with a section named "Evidence checked". List the actual tools, files, commands or sources you used and the concrete fact each established. Explore at least one alternative interpretation or disconfirming check before settling.',
  'If live evidence is unavailable or a check fails, write "LIVE EVIDENCE UNAVAILABLE" and label the affected claims as unverified. Never silently substitute knowledge-base text for live evidence.',
];

const roundPrompt = (state: ChannelRoundtableState) => {
  const action =
    state.currentRound === 1
      ? 'Research first, then give your initial position. Do not merely restate the agenda.'
      : 'Read the earlier replies and their Evidence checked sections. Do not repeat them. Inspect a new live source when it could change the decision, then focus on corrections, disagreements, and missing evidence.';
  return [
    `Round ${state.currentRound}/${state.maxRounds}: ${state.agenda}`,
    ...evidenceProtocol,
    modeInstruction(state.mode),
    action,
    'Reply in the language of the agenda unless quoted source material requires another language.',
    'Keep the reply under 800 Chinese characters or 500 English words and do not @mention other participants.',
  ].join('\n\n');
};

const synthesisPrompt = (state: ChannelRoundtableState) =>
  [
    `You are the host. Conclude this roundtable after ${state.currentRound}/${state.maxRounds} rounds.`,
    `Topic: ${state.agenda}`,
    'Use the public discussion in this Thread. Do not invent agreement or evidence.',
    'Treat only facts backed by an Evidence checked entry as live evidence. Mark conclusions that depend on knowledge-base recollection or reasoning alone as unverified, and put unresolved evidence gaps under open questions.',
    'Reply in the language of the agenda unless quoted source material requires another language.',
    'Return these sections:',
    '1. Consensus',
    '2. Remaining disagreements',
    '3. Open questions',
    '4. Recommendation',
    'Keep it under 500 words. Do not @mention participants.',
  ].join('\n\n');

const nextRoundKey = (threadId: string, round: number) => `roundtable:${threadId}:round:${round}`;
const synthesisKey = (threadId: string) => `roundtable:${threadId}:synthesis`;

export class ChannelRoundtableService {
  constructor(private readonly db: LobeChatDatabase) {}

  private repository(userId: string, workspaceId?: string | null) {
    return new ChannelRepository(this.db, userId, workspaceId ?? undefined, channelContacts);
  }

  private async initializeState(
    channelId: string,
    threadId: string,
    state: ChannelRoundtableState,
  ) {
    return withChannelLock(this.db, channelId, async (tx) => {
      const [thread] = await tx
        .select()
        .from(channelThreads)
        .where(and(eq(channelThreads.channelId, channelId), eq(channelThreads.id, threadId)))
        .limit(1);
      if (!thread) throw new ChannelError('NOT_FOUND', 'Roundtable thread not found');
      await tx
        .update(channelThreads)
        .set({ metadata: { ...thread.metadata, roundtable: state } })
        .where(eq(channelThreads.id, threadId));
      return state;
    });
  }

  private async updateState(
    channelId: string,
    threadId: string,
    update: (state: ChannelRoundtableState) => ChannelRoundtableState,
  ) {
    return withChannelLock(this.db, channelId, async (tx) => {
      const [thread] = await tx
        .select()
        .from(channelThreads)
        .where(and(eq(channelThreads.channelId, channelId), eq(channelThreads.id, threadId)))
        .limit(1);
      const state = channelRoundtableState(thread?.metadata);
      if (!thread || !state) throw new ChannelError('NOT_FOUND', 'Roundtable not found');
      const next = update(state);
      await tx
        .update(channelThreads)
        .set({ metadata: { ...thread.metadata, roundtable: next } })
        .where(eq(channelThreads.id, threadId));
      return next;
    });
  }

  private async sendRequest(params: {
    channelId: string;
    content: string;
    hostUserId: string;
    mentions: string[];
    metadata: NonNullable<Parameters<ChannelRepository['send']>[1]['metadata']>;
    requestKey: string;
    threadId: string;
    workspaceId?: string | null;
  }) {
    const message = await this.repository(params.hostUserId, params.workspaceId).send(
      params.channelId,
      {
        content: params.content,
        mentions: params.mentions,
        metadata: params.metadata,
        requestKey: params.requestKey,
        routing: 'fallback',
        threadId: params.threadId,
      },
    );
    const notifyContext = {
      userId: params.hostUserId,
      workspaceId: params.workspaceId ?? undefined,
    };
    notifyChannelMentions(this.db, notifyContext, message);
    notifyChannelDirectMessages(this.db, notifyContext, message);
    await Promise.all([wakeChannel(params.channelId), notifyChannel(this.db, params.channelId)]);
    return message;
  }

  start = async (
    userId: string,
    workspaceId: string | undefined,
    input: ChannelStartRoundtableParams,
  ) => {
    const title = boundedText(input.title, 'title', CHANNEL_LIMITS.titleLength);
    const agenda = boundedText(input.agenda, 'agenda', 12_000);
    const participantMemberIds = [
      ...new Set(input.participantMemberIds.map((id) => id.toLowerCase())),
    ];
    if (participantMemberIds.length < 2)
      throw new ChannelError('BAD_REQUEST', 'Choose at least two Agent participants');
    const hostMemberId = input.hostMemberId.toLowerCase();
    if (!participantMemberIds.includes(hostMemberId))
      throw new ChannelError('BAD_REQUEST', 'The host must be one of the participants');
    const maxRounds = integerWithin(input.maxRounds, DEFAULT_MAX_ROUNDS, 1, MAX_ROUNDS);
    const maxDurationMinutes = integerWithin(
      input.maxDurationMinutes,
      DEFAULT_MAX_DURATION_MINUTES,
      1,
      MAX_DURATION_MINUTES,
    );
    const maxCostUsd = optionalCost(input.maxCostUsd);
    const mode = input.mode ?? 'discussion';
    if (!['debate', 'discussion', 'review'].includes(mode))
      throw new ChannelError('BAD_REQUEST', 'Unsupported roundtable mode');

    const repository = this.repository(userId, workspaceId);
    const access = await repository.findAccess(input.channelId);
    if (!access) throw new ChannelError('NOT_FOUND', 'Channel not found');
    const activeAgents = await this.db
      .select({ id: channelMembers.id })
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.channelId, input.channelId),
          eq(channelMembers.actorType, 'agent'),
          eq(channelMembers.status, 'active'),
          inArray(channelMembers.id, participantMemberIds),
        ),
      );
    if (activeAgents.length !== participantMemberIds.length)
      throw new ChannelError('BAD_REQUEST', 'Every roundtable participant must be an active Agent');

    const root = await repository.send(input.channelId, {
      content: title,
      requestKey: `${input.requestKey}:root`,
      routing: 'fallback',
      silent: true,
    });
    const thread = await repository.createThread(input.channelId, {
      followerMemberIds: [...participantMemberIds, access.member.id],
      rootMessageId: root.id,
    });
    const now = new Date();
    const state: ChannelRoundtableState = {
      agenda,
      conclusionMessageId: null,
      currentRequestMessageId: null,
      currentRound: 1,
      deadlineAt: new Date(now.getTime() + maxDurationMinutes * 60_000).toISOString(),
      hostMemberId,
      maxCostUsd,
      maxRounds,
      mode,
      participantMemberIds,
      requesterMemberId: access.member.id,
      spentCostUsd: 0,
      startedAt: now.toISOString(),
      status: 'discussing',
      workspaceId: workspaceId ?? null,
    };
    await this.initializeState(input.channelId, thread.id, state);

    let first: ChannelMessageItem;
    try {
      first = await this.sendRequest({
        channelId: input.channelId,
        content: roundPrompt(state),
        hostUserId: userId,
        mentions: participantMemberIds,
        metadata: { roundtable: { maxRounds, role: 'round', round: 1 } },
        requestKey: nextRoundKey(thread.id, 1),
        threadId: thread.id,
        workspaceId,
      });
    } catch (error) {
      await this.updateState(input.channelId, thread.id, (current) => ({
        ...current,
        status: 'failed',
      }));
      throw error;
    }
    await this.updateState(input.channelId, thread.id, (current) => ({
      ...current,
      currentRequestMessageId: first.id,
    }));

    return {
      messageId: first.id,
      rootMessageId: root.id,
      threadId: thread.id,
      title,
    } satisfies ChannelStartedRoundtable;
  };

  stop = async (
    userId: string,
    workspaceId: string | undefined,
    channelId: string,
    threadId: string,
  ) => {
    const access = await this.repository(userId, workspaceId).findAccess(channelId);
    if (!access) throw new ChannelError('NOT_FOUND', 'Channel not found');
    return this.updateState(channelId, threadId, (state) => {
      const admin = access.member.role === 'owner' || access.member.role === 'admin';
      if (state.requesterMemberId !== access.member.id && !admin)
        throw new ChannelError(
          'FORBIDDEN',
          'Only the roundtable requester or an admin can stop it',
        );
      return ['completed', 'failed', 'stopped'].includes(state.status)
        ? state
        : { ...state, status: 'stopped' };
    });
  };

  /**
   * Called after every Channel reply. The Thread itself is the only source of truth; no client-side
   * orchestration is needed. Deterministic request keys make recovery and concurrent callbacks
   * idempotent.
   */
  advanceAfterReply = async (params: {
    channelId: string;
    jobId: string;
    replyMessageId?: string;
    threadId: string;
  }) => {
    const snapshot = await withChannelLock(this.db, params.channelId, async (tx) => {
      const [thread] = await tx
        .select()
        .from(channelThreads)
        .where(
          and(
            eq(channelThreads.channelId, params.channelId),
            eq(channelThreads.id, params.threadId),
          ),
        )
        .limit(1);
      const state = channelRoundtableState(thread?.metadata);
      if (!thread || !state || !['discussing', 'synthesizing'].includes(state.status)) return;

      const [job] = await tx
        .select()
        .from(channelJobs)
        .where(and(eq(channelJobs.channelId, params.channelId), eq(channelJobs.id, params.jobId)))
        .limit(1);
      if (!job) return;

      const [requester] = await tx
        .select({ userId: channelMembers.userId })
        .from(channelMembers)
        .where(
          and(
            eq(channelMembers.channelId, params.channelId),
            eq(channelMembers.id, state.requesterMemberId),
          ),
        )
        .limit(1);
      if (!requester?.userId) return;

      const [costRow] = await tx
        .select({
          total: sql<string | null>`coalesce(sum(${agentOperations.totalCost}), 0)`,
        })
        .from(channelJobs)
        .leftJoin(agentOperations, eq(channelJobs.operationId, agentOperations.id))
        .where(
          and(
            eq(channelJobs.channelId, params.channelId),
            eq(channelJobs.threadId, params.threadId),
          ),
        );
      const spentCostUsd = Number(costRow?.total ?? 0) || 0;

      if (state.status === 'synthesizing') {
        if (job.memberId !== state.hostMemberId || job.messageId !== state.currentRequestMessageId)
          return;
        if (!params.replyMessageId || job.status !== 'completed')
          return {
            action: 'fail' as const,
            spentCostUsd,
            state,
          };
        return {
          action: 'complete' as const,
          requesterUserId: requester.userId,
          spentCostUsd,
          state,
          workspaceId: state.workspaceId,
        };
      }

      if (!state.currentRequestMessageId || job.messageId !== state.currentRequestMessageId) return;
      const roundJobs = await tx
        .select({ memberId: channelJobs.memberId, status: channelJobs.status })
        .from(channelJobs)
        .where(
          and(
            eq(channelJobs.channelId, params.channelId),
            eq(channelJobs.messageId, state.currentRequestMessageId),
          ),
        );
      if (
        roundJobs.some((entry) => OPEN_JOB_STATUSES.includes(entry.status as 'queued' | 'running'))
      )
        return;
      const answeredMemberIds = roundJobs
        .filter((entry) => ANSWERED_JOB_STATUSES.includes(entry.status as 'completed' | 'merged'))
        .map((entry) => entry.memberId);
      if (!answeredMemberIds.length)
        return {
          action: 'fail' as const,
          spentCostUsd,
          state,
        };

      const now = Date.now();
      if (new Date(state.deadlineAt).getTime() <= now)
        return { action: 'timeout' as const, spentCostUsd, state };
      if (state.maxCostUsd !== null && spentCostUsd >= state.maxCostUsd)
        return { action: 'budget' as const, spentCostUsd, state };

      return {
        action:
          state.currentRound < state.maxRounds && answeredMemberIds.length >= 2
            ? ('next_round' as const)
            : ('synthesize' as const),
        answeredMemberIds,
        requesterUserId: requester.userId,
        spentCostUsd,
        state,
        workspaceId: state.workspaceId,
      };
    });
    if (!snapshot) return;

    switch (snapshot.action) {
      case 'fail': {
        await this.updateState(params.channelId, params.threadId, (state) => ({
          ...state,
          spentCostUsd: snapshot.spentCostUsd,
          status: 'failed',
        }));
        return;
      }
      case 'timeout': {
        await this.updateState(params.channelId, params.threadId, (state) => ({
          ...state,
          spentCostUsd: snapshot.spentCostUsd,
          status: 'timed_out',
        }));
        return;
      }
      case 'budget': {
        await this.updateState(params.channelId, params.threadId, (state) => ({
          ...state,
          spentCostUsd: snapshot.spentCostUsd,
          status: 'budget_exhausted',
        }));
        return;
      }
      case 'complete': {
        if (!params.replyMessageId) return;
        const conclusionMessageId = params.replyMessageId;
        await this.updateState(params.channelId, params.threadId, (state) => ({
          ...state,
          conclusionMessageId,
          currentRequestMessageId: null,
          spentCostUsd: snapshot.spentCostUsd,
          status: 'completed',
        }));
        await notifyChannel(this.db, params.channelId);
        return;
      }
      case 'next_round': {
        const nextRound = snapshot.state.currentRound + 1;
        const nextState = {
          ...snapshot.state,
          currentRequestMessageId: null,
          currentRound: nextRound,
          spentCostUsd: snapshot.spentCostUsd,
          status: 'discussing' as const,
        };
        await this.updateState(params.channelId, params.threadId, () => nextState);
        let message: ChannelMessageItem;
        try {
          message = await this.sendRequest({
            channelId: params.channelId,
            content: roundPrompt(nextState),
            hostUserId: snapshot.requesterUserId,
            mentions: snapshot.answeredMemberIds,
            metadata: {
              roundtable: { maxRounds: nextState.maxRounds, role: 'round', round: nextRound },
            },
            requestKey: nextRoundKey(params.threadId, nextRound),
            threadId: params.threadId,
            workspaceId: snapshot.workspaceId,
          });
        } catch (error) {
          await this.updateState(params.channelId, params.threadId, (state) => ({
            ...state,
            status: 'failed',
          }));
          throw error;
        }
        await this.updateState(params.channelId, params.threadId, (state) => ({
          ...state,
          currentRequestMessageId: message.id,
        }));
        return;
      }
      case 'synthesize': {
        const synthState = {
          ...snapshot.state,
          currentRequestMessageId: null,
          spentCostUsd: snapshot.spentCostUsd,
          status: 'synthesizing' as const,
        };
        await this.updateState(params.channelId, params.threadId, () => synthState);
        let message: ChannelMessageItem;
        try {
          message = await this.sendRequest({
            channelId: params.channelId,
            content: synthesisPrompt(synthState),
            hostUserId: snapshot.requesterUserId,
            mentions: [synthState.hostMemberId],
            metadata: { roundtable: { role: 'synthesize' } },
            requestKey: synthesisKey(params.threadId),
            threadId: params.threadId,
            workspaceId: snapshot.workspaceId,
          });
        } catch (error) {
          await this.updateState(params.channelId, params.threadId, (state) => ({
            ...state,
            status: 'failed',
          }));
          throw error;
        }
        await this.updateState(params.channelId, params.threadId, (state) => ({
          ...state,
          currentRequestMessageId: message.id,
        }));
      }
    }
  };
}
