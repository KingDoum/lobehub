import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { authedProcedure, router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { DesktopPetService } from '@/server/services/desktopPet';

const desktopPetProcedure = authedProcedure
  .use(({ ctx, next }) => {
    if (ctx.workspaceId) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Desktop pet status is only available in the personal space',
      });
    }
    return next();
  })
  .use(serverDatabase);

export const desktopPetRouter = router({
  /**
   * The authenticated personal principal is the complete scope. The only
   * caller preferences are explicit opt-ins to the viewer's private labels.
   */
  getStatus: desktopPetProcedure
    .input(
      z
        .object({
          alerts: z
            .array(z.enum(['running', 'approval', 'failure', 'review', 'budget']))
            .max(5)
            .optional(),
          includeAgentName: z.boolean().default(false),
          includeTopicTitle: z.boolean().default(false),
        })
        .optional()
        .default({ includeAgentName: false, includeTopicTitle: false }),
    )
    .query(async ({ ctx, input }) => {
      try {
        return {
          data: await new DesktopPetService(ctx.serverDB, ctx.userId).getStatus({
            alerts: input.alerts,
            includeAgentName: input.includeAgentName,
            includeTopicTitle: input.includeTopicTitle,
          }),
          success: true,
        };
      } catch (error) {
        if (error instanceof TRPCError) throw error;
        console.error('[desktopPet:getStatus]', error);
        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Failed to load desktop pet status',
        });
      }
    }),
});
