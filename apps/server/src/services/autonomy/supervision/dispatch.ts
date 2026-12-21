import { agentOperations, autonomyExecutions } from '@lobechat/database/schemas';
import { and, eq } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';
import { AiAgentService } from '@/server/services/aiAgent';

import { visible } from '../records';

export interface SupervisionDispatchInput {
  agentId: string;
  operationId: string;
  prompt: string;
  topicId: string;
  userId: string;
  workspaceId?: string;
}

/**
 * Continue through the regular Agent runtime. The reserved operation is
 * validated by AiAgentService against its user, Agent, and topic, and the
 * runtime keeps the Agent's existing tool and device permissions.
 */
export const dispatch = async (
  db: LobeChatDatabase,
  input: SupervisionDispatchInput,
): Promise<void> => {
  const [execution] = await db
    .select({
      agentId: autonomyExecutions.agentId,
      id: autonomyExecutions.id,
      operationId: autonomyExecutions.operationId,
      state: autonomyExecutions.state,
      topicId: autonomyExecutions.topicId,
      userId: autonomyExecutions.userId,
      workspaceId: autonomyExecutions.workspaceId,
    })
    .from(autonomyExecutions)
    .where(and(visible, eq(autonomyExecutions.operationId, input.operationId)));
  const state = execution?.state as { status?: string; pending?: string } | undefined;
  if (
    !execution ||
    execution.operationId !== input.operationId ||
    execution.agentId !== input.agentId ||
    execution.topicId !== input.topicId ||
    execution.userId !== input.userId ||
    (execution.workspaceId ?? undefined) !== input.workspaceId ||
    !['running', 'reworking'].includes(state?.status ?? '') ||
    state?.pending !== 'watch'
  )
    throw new Error('The supervision execution claim is no longer current');

  // Make the runtime's reserved-operation guard authoritative. Reusing an
  // existing idle row is idempotent, while a running or terminal ID is refused.
  await db
    .insert(agentOperations)
    .values({
      agentId: input.agentId,
      id: input.operationId,
      status: 'idle',
      topicId: input.topicId,
      trigger: 'chat',
      userId: input.userId,
      workspaceId: input.workspaceId ?? null,
    })
    .onConflictDoNothing({ target: agentOperations.id });
  const [reservation] = await db
    .select({
      agentId: agentOperations.agentId,
      status: agentOperations.status,
      topicId: agentOperations.topicId,
      userId: agentOperations.userId,
      workspaceId: agentOperations.workspaceId,
    })
    .from(agentOperations)
    .where(eq(agentOperations.id, input.operationId));

  if (
    !reservation ||
    reservation.status !== 'idle' ||
    reservation.agentId !== input.agentId ||
    reservation.topicId !== input.topicId ||
    reservation.userId !== input.userId ||
    (reservation.workspaceId ?? undefined) !== input.workspaceId
  )
    throw new Error('The supervision operation reservation is no longer available');

  const result = await new AiAgentService(db, input.userId, {
    workspaceId: input.workspaceId,
  }).execAgent({
    agentId: input.agentId,
    additionalContexts: [
      {
        content: { text: input.prompt, type: 'text' },
        placement: 'virtual_tail',
        presentation: 'tool_result',
        wrapper: { tag: 'autonomy_checkpoint' },
      },
    ],
    appContext: { topicId: input.topicId },
    maxSteps: 20,
    prompt: 'Continue the original task within the approved scope.',
    reservedOperationId: input.operationId,
    trigger: 'chat',
    userInterventionConfig: { approvalMode: 'manual' },
  });

  if (!result.success) throw new Error(result.error || 'Autonomy dispatch did not start');
  if (result.operationId !== input.operationId)
    throw new Error('Autonomy dispatch started a different operation');
};
