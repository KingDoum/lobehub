/**
 * P2 首页统一审批中心 tRPC 路由。
 * 认证：未登录由 procedure 拒绝；空间归属由服务端按 ctx 推导，不接受客户端传入。
 * 导入：仅受信导入者（PENDING_DECISION_IMPORTERS 名单内）可调用。
 * 存储：生产走 Drizzle（pending_decision_states，按作用域行锁）；隔离接入需 PENDING_DECISION_SECRET 与 PENDING_DECISION_SANDBOX。
 */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import type { LobeChatDatabase } from '@/database/type';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { PendingDecisionService } from '@/server/services/pendingDecision';
import { DecisionError, type RequestContext } from '@/server/services/pendingDecision/core';
import { DrizzlePendingDecisionRepository } from '@/server/services/pendingDecision/drizzleRepository';
import { sandboxOptions } from '@/server/services/pendingDecision/sandbox';

const procedure = wsCompatProcedure.use(serverDatabase);

const ERROR_CODES: Record<string, TRPCError['code']> = {
  CONFLICT: 'CONFLICT',
  EXPIRED: 'CONFLICT',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  PAYLOAD_HASH_MISMATCH: 'BAD_REQUEST',
  PREVIEW_EXPIRED: 'BAD_REQUEST',
  PREVIEW_INVALID: 'BAD_REQUEST',
  REQUEST_ID_CONFLICT: 'CONFLICT',
  ROW_VERSION_CONFLICT: 'CONFLICT',
  SOURCE_CHANGED: 'CONFLICT',
  UNAUTHENTICATED: 'UNAUTHORIZED',
  VALIDATION_FAILED: 'BAD_REQUEST',
};

const getService = (serverDB: LobeChatDatabase, context: RequestContext) => {
  const secret = process.env.PENDING_DECISION_SECRET;
  const directory = process.env.PENDING_DECISION_SANDBOX;
  if (!secret || !directory) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: '审批隔离环境未配置',
    });
  }
  return new PendingDecisionService(new DrizzlePendingDecisionRepository(serverDB, context), {
    secret,
    ...sandboxOptions(context, directory, process.env.PENDING_DECISION_RUNNER),
  });
};

const toContext = (ctx: {
  userId?: string | null;
  workspaceId?: string | null;
}): RequestContext => {
  if (!ctx.userId) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'UNAUTHENTICATED' });
  return {
    userId: ctx.userId,
    workspaceId: ctx.workspaceId ? `workspace:${ctx.workspaceId}` : `personal:${ctx.userId}`,
  };
};

const isTrustedImporter = (userId: string) =>
  (process.env.PENDING_DECISION_IMPORTERS || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .includes(userId);

const rethrow = (error: unknown): never => {
  if (error instanceof TRPCError) throw error;
  if (error instanceof DecisionError) {
    throw new TRPCError({
      code: ERROR_CODES[error.code] || 'BAD_REQUEST',
      message: error.message,
    });
  }
  throw error;
};

const run = async <T>(fn: () => Promise<T> | T): Promise<T> => {
  try {
    return await fn();
  } catch (error) {
    return rethrow(error);
  }
};

export const pendingDecisionRouter = router({
  decide: procedure
    .input(
      z.object({
        action: z.enum(['approve', 'reject', 'return']),
        confirmationToken: z.string().optional(),
        expectedRowVersion: z.number().int().positive(),
        id: z.string().min(1),
        optionId: z.string().optional(),
        requestId: z.string().min(1),
        returnReason: z.string().optional(),
        returnTo: z.string().optional(),
      }),
    )
    .mutation(({ ctx, input }) => {
      const context = toContext(ctx);
      return run(() => getService(ctx.serverDB, context).decide(context, input));
    }),
  detail: procedure.input(z.object({ id: z.string().min(1) })).query(({ ctx, input }) => {
    const context = toContext(ctx);
    return run(() => getService(ctx.serverDB, context).detail(context, input.id));
  }),
  importBatch: procedure.input(z.object({ batch: z.unknown() })).mutation(({ ctx, input }) => {
    const context = toContext(ctx);
    return run(() =>
      getService(ctx.serverDB, context).importBatch(input.batch, {
        trusted: isTrustedImporter(context.userId),
      }),
    );
  }),
  list: procedure
    .input(
      z
        .object({
          cursor: z.string().nullish(),
          limit: z.number().int().min(1).max(50).optional(),
          status: z.string().nullish(),
          view: z.enum(['actionable', 'results', 'unresolved']).optional(),
        })
        .optional(),
    )
    .query(({ ctx, input }) => {
      const context = toContext(ctx);
      if (!process.env.PENDING_DECISION_SECRET || !process.env.PENDING_DECISION_SANDBOX)
        return {
          items: [],
          actionableCount: 0,
          duplicateCount: 0,
          lastSyncedAt: null,
          resultCount: 0,
          unresolvedCount: 0,
          nextCursor: null,
          view: input?.view ?? 'actionable',
          disabled: true,
        };
      return run(() => getService(ctx.serverDB, context).list(context, input || {}));
    }),
  preview: procedure
    .input(
      z.object({
        expectedRowVersion: z.number().int().positive(),
        id: z.string().min(1),
        optionId: z.string().min(1),
      }),
    )
    .mutation(({ ctx, input }) => {
      const context = toContext(ctx);
      return run(() => getService(ctx.serverDB, context).preview(context, input));
    }),
  events: procedure.query(({ ctx }) => {
    const context = toContext(ctx);
    if (!isTrustedImporter(context.userId)) throw new TRPCError({ code: 'FORBIDDEN' });
    return run(() => getService(ctx.serverDB, context).inspectResultEvents());
  }),
  result: procedure.input(z.object({ requestId: z.string().min(1) })).query(({ ctx, input }) => {
    const context = toContext(ctx);
    return run(() => getService(ctx.serverDB, context).result(context, input.requestId));
  }),
});
