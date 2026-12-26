import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { govern } from '@/server/services/autonomy/governance';
import {
  canSwitch,
  control,
  enabled,
  hasReviewEvidence,
  limits,
  list,
} from '@/server/services/autonomy/records';

const procedure = wsCompatProcedure.use(serverDatabase);
const owner = (ctx: { userId?: string | null; workspaceId?: string | null }) => {
  if (!ctx.userId) throw new TRPCError({ code: 'UNAUTHORIZED' });
  return { userId: ctx.userId, workspaceId: ctx.workspaceId ?? undefined };
};
export const autonomyRouter = router({
  list: procedure
    .input(z.object({ topicId: z.string().min(1).optional() }))
    .query(async ({ ctx, input }) => {
      const rows = await list(ctx.serverDB, owner(ctx), input.topicId, !input.topicId);
      return {
        enabled: enabled(),
        items: rows.map((row) => {
          const { id, topicId, agentId, revision, dueAt, updatedAt, state } = row;
          return {
            canSwitch: canSwitch(state),
            limits: limits(),
            canAccept: state.decisionMode === 'review' && hasReviewEvidence(row),
            id,
            operationId: row.operationId,
            topicId,
            agentId,
            revision,
            dueAt,
            updatedAt,
            state: { ...state, waitKey: undefined },
          };
        }),
      };
    }),
  control: procedure
    .input(
      z.object({
        action: z.enum([
          'light',
          'full',
          'pause',
          'resume',
          'terminate',
          'accept',
          'approve',
          'reject',
          'retry',
          'share',
          'revoke',
          'adopt',
        ]),
        id: z.string().min(1),
        revision: z.number().int().positive(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { action, id, revision } = input;
      const applied =
        action === 'share' || action === 'revoke' || action === 'adopt'
          ? await govern(ctx.serverDB, owner(ctx), id, revision, action)
          : await control(ctx.serverDB, owner(ctx), id, revision, action);
      if (!applied) throw new TRPCError({ code: 'CONFLICT' });
      return true;
    }),
});
