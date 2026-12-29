import { CHANNEL_LIMITS, channelProposalSchema, codexModel } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { ChannelError } from '@/database/repositories/channel';
import { proposeChannel } from '@/database/repositories/channel/proposal';
import { heteroAuthedProcedure } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import type { HeteroOperationCapability } from '@/libs/trpc/utils/internalJwt';
import { ChannelCardService } from '@/server/services/channel/ChannelCardService';
import { ChannelCliPostService } from '@/server/services/channel/ChannelCliPostService';
import { ChannelHistoryService } from '@/server/services/channel/ChannelHistoryService';
import { ChannelMessagingService } from '@/server/services/channel/ChannelMessagingService';
import { ChannelPostService } from '@/server/services/channel/ChannelPostService';
import { ChannelService } from '@/server/services/channel/ChannelService';
import { ChannelThreadService } from '@/server/services/channel/ChannelThreadService';
import { decisionInput } from '@/server/services/channel/decisionInput';
import { delegatedChannel } from '@/server/services/channel/delegated';
import { isChannelEnabled } from '@/server/services/channel/featureGate';
import {
  HeteroOperationPrincipalError,
  resolveActiveHeteroOperationPrincipal,
} from '@/server/services/heterogeneousAgent/operationPrincipal';

/**
 * Procedures an external Channel run calls with its operation token: the principal is the
 * run's requester, resolved from the token, never the device owner or a supplied identity.
 */
const operationProcedure = (required: HeteroOperationCapability | 'cliPost') =>
  heteroAuthedProcedure.use(serverDatabase).use(async ({ ctx, next }) => {
    if (ctx.heteroAuthKind !== 'operation' || !ctx.heteroOperation)
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'Channel tools require the current operation token',
      });
    try {
      const grants = ctx.heteroOperation.capabilities;
      const capability =
        required !== 'cliPost'
          ? required
          : grants?.includes('channel:owner')
            ? 'channel:owner'
            : grants?.includes('channel:post')
              ? 'channel:post'
              : 'channel:message';
      const principal = await resolveActiveHeteroOperationPrincipal({
        capability,
        claims: ctx.heteroOperation,
        db: ctx.serverDB,
        operationId: ctx.heteroOperation.operation_id,
      });
      const args = [
        ctx.serverDB,
        principal.userId,
        principal.operationId,
        principal.workspaceId,
      ] as const;
      const result = await next({
        ctx: {
          channelPrincipal: principal,
          channelCapability: capability,
          channelCliPost: new ChannelCliPostService(
            ctx.serverDB,
            principal.userId,
            principal.workspaceId,
          ),
          channelPost: new ChannelPostService(...args),
          channelCards: new ChannelCardService(...args),
          channelHistory: new ChannelHistoryService(...args),
          channelMessaging: new ChannelMessagingService(...args),
          channelThreads: new ChannelThreadService(...args),
        },
      });
      if (!result.ok && result.error.cause instanceof ChannelError)
        throw new TRPCError({
          cause: result.error.cause,
          code: result.error.cause.code,
          message: result.error.cause.message,
        });
      return result;
    } catch (error) {
      if (!(error instanceof HeteroOperationPrincipalError)) throw error;
      throw new TRPCError({
        cause: error,
        code:
          error.status === 401 ? 'UNAUTHORIZED' : error.status === 409 ? 'CONFLICT' : 'FORBIDDEN',
        message: error.message,
      });
    }
  });

const historyProcedure = operationProcedure('channel:read');
const messagingProcedure = operationProcedure('channel:message');

export const cliPostInput = z
  .object({
    channelId: z
      .string()
      .regex(/^chn_[\dA-Za-z]{12}$/)
      .optional(),
    content: z.string().trim().min(1).max(CHANNEL_LIMITS.contentLength),
    requestKey: z.string().trim().min(1).max(100),
    threadId: z
      .string()
      .regex(/^cht_[\dA-Za-z]{12}$/)
      .optional(),
    userId: z.string().trim().min(1).max(255).optional(),
  })
  .strict();

export { codexModel };
export const channelHistoryProcedures = {
  postMessage: operationProcedure('cliPost')
    .input(
      cliPostInput
        .extend({ progress: z.enum(['action', 'update']).optional() })
        .refine(
          (p) =>
            !(p.userId && (p.channelId || p.threadId)) &&
            !(p.progress && (p.channelId || p.threadId || p.userId)),
        ),
    )
    .mutation(({ ctx, input }) => {
      const { operationId } = ctx.channelPrincipal;
      if (ctx.channelCapability === 'channel:owner')
        return ctx.channelCliPost.visitor(operationId, input);
      if (ctx.channelCapability === 'channel:post')
        return ctx.channelCliPost.topic(operationId, input);
      const { progress, requestKey, ...params } = input;
      if (progress) return ctx.channelCliPost.progress(operationId, { ...input, progress });
      return ctx.channelPost.postMessage({ ...params, includeCards: false }, `cli:${requestKey}`);
    }),
  delegated: operationProcedure('channel:delegated')
    .input(
      z
        .object({
          channelId: z.string().regex(/^chn_[\dA-Za-z]{12}$/),
          threadId: z
            .string()
            .regex(/^cht_[\dA-Za-z]{12}$/)
            .optional(),
          limit: z.number().int().min(1).max(20).optional(),
          before: z.number().int().positive().optional(),
          post: z
            .object({
              content: z
                .string()
                .trim()
                .min(1)
                .max(CHANNEL_LIMITS.contentLength - 100),
              memberId: z.uuid().optional(),
              requestKey: z.uuid(),
            })
            .strict()
            .optional(),
        })
        .strict(),
    )
    .mutation(async ({ ctx, input }) => {
      const p = ctx.channelPrincipal;
      if (!(await isChannelEnabled(p.userId))) throw new TRPCError({ code: 'FORBIDDEN' });
      return delegatedChannel(
        ctx.serverDB,
        p,
        new ChannelService(ctx.serverDB, p.userId, p.workspaceId),
        input,
      );
    }),
  propose: operationProcedure('caller:act')
    .input(channelProposalSchema)
    .mutation(async ({ ctx, input }) => {
      const { userId, workspaceId, operationId } = ctx.channelPrincipal;
      if (!(await isChannelEnabled(userId))) throw new TRPCError({ code: 'FORBIDDEN' });
      return proposeChannel(ctx.serverDB, userId, workspaceId, operationId, input);
    }),
  /**
   * The card-drawing guide (`lh card guide`): the component index, or with `components` their full
   * schemas and examples, so an external runtime learns the catalog on demand.
   */
  cardGuide: historyProcedure
    .input(z.object({ components: z.array(z.string().min(1)).max(8).optional() }).optional())
    .query(({ ctx, input }) => ctx.channelCards.guide(input?.components)),
  /**
   * Validates a card like the builtin `renderUI` and records it under the run, so its reply posts
   * it. An invalid card returns its errors; the same `surfaceId` again replaces the card.
   */
  renderCard: historyProcedure
    .input(z.object({ operations: z.unknown() }).strict())
    .mutation(({ ctx, input }) => ctx.channelCards.render(input.operations)),
  readMessages: historyProcedure
    .input(
      z
        .object({
          beforeSequence: z.number().int().positive().optional(),
          limit: z.number().int().min(1).max(20).optional(),
          /** Another Thread of the run's Channel, from `listThreads`. */
          threadId: z.string().min(1).optional(),
        })
        .strict(),
    )
    .query(({ ctx, input }) => ctx.channelHistory.readMessages(input)),
  readMessage: historyProcedure
    .input(
      z
        .object({
          messageId: z.string().min(1),
          offset: z.number().int().nonnegative().optional(),
          threadId: z.string().min(1).optional(),
        })
        .strict(),
    )
    .query(({ ctx, input }) => ctx.channelHistory.readMessage(input)),
  listThreads: historyProcedure
    .input(
      z
        .object({
          activeOnly: z.boolean().optional(),
          before: z.string().min(1).optional(),
          limit: z.number().int().min(1).max(20).optional(),
        })
        .strict(),
    )
    .query(({ ctx, input }) => ctx.channelHistory.listThreads(input)),
  /** The operation determines the Channel. The first request wakes the selected member. */
  startThread: messagingProcedure
    .input(
      z
        .object({
          agentId: z.string().trim().min(1).optional(),
          content: z.string().trim().min(1).max(CHANNEL_LIMITS.contentLength),
          requestKey: z.string().min(1).max(100).regex(/\S/),
          title: z.string().trim().min(1).max(200),
        })
        .strict(),
    )
    .mutation(({ ctx, input: { requestKey, ...params } }) =>
      ctx.channelThreads.createThread(params, `cli:${requestKey}`),
    ),
  listChannels: messagingProcedure
    .input(
      z
        .object({
          agentId: z.string().min(1).optional(),
          limit: z.number().int().min(1).max(20).optional(),
          query: z.string().max(200).optional(),
        })
        .strict(),
    )
    .query(({ ctx, input }) => ctx.channelMessaging.listChannels(input)),
  /** Posts a card in the run's own conversation asking its requester to connect a connector. */
  requestDecisions: messagingProcedure
    .input(decisionInput.extend({ requestKey: z.string().min(1).max(100) }))
    .mutation(({ ctx, input: { requestKey, ...params } }) =>
      ctx.channelHistory.requestDecisions(params, `cli:${requestKey}`),
    ),
  requestConnector: historyProcedure
    .input(
      z
        .object({
          auth: z.enum(['none', 'oauth']).optional(),
          identifier: z.string().min(1).max(64),
          name: z.string().max(64).optional(),
          reason: z.string().max(280).optional(),
          /** Repeat it to retry without posting twice. */
          requestKey: z.string().min(1).max(100),
          url: z.string().url().max(2048).optional(),
        })
        .strict(),
    )
    .mutation(({ ctx, input: { requestKey, ...params } }) =>
      ctx.channelHistory.requestConnector(params, `cli:${requestKey}`),
    ),
  /** The run's Agent adds (or with `remove`, removes) its own reaction on a message it can read. */
  react: historyProcedure
    .input(
      z
        .object({
          emoji: z.string().min(1).max(32),
          messageId: z.string().min(1),
          remove: z.boolean().optional(),
          threadId: z.string().min(1).optional(),
        })
        .strict(),
    )
    .mutation(({ ctx, input: { remove, ...params } }) => ctx.channelHistory.react(params, !remove)),
  sendMessage: messagingProcedure
    .input(
      z
        .object({
          agentIds: z.array(z.string().min(1)).length(1),
          channelId: z.string().min(1).optional(),
          content: z.string().min(1),
          /** Repeat it to retry without posting twice. */
          requestKey: z.string().min(1).max(100),
        })
        .strict(),
    )
    .mutation(({ ctx, input: { requestKey, ...params } }) =>
      ctx.channelMessaging.sendMessage(params, `cli:${requestKey}`),
    ),
};
