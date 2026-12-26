import { agentInterventions, agentOperations, asyncTasks, files } from '@lobechat/database/schemas';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';
import { deviceGateway } from '@/server/services/deviceGateway';

export interface ResourceCheckInput {
  agentId: string;
  checkpoint?: string;
  operationId: string;
  topicId: string;
  userId: string;
  workspaceId?: string;
}

type ResourceStatus = 'ready' | 'waiting' | 'failed' | undefined;
type TaskId = `${string}-${string}-${string}-${string}-${string}`;

const taskStatus = (status: string | null): ResourceStatus => {
  if (!status || ['pending', 'running', 'processing'].includes(status)) return 'waiting';
  if (['success', 'succeeded', 'completed', 'done'].includes(status)) return 'ready';
  if (['error', 'failed', 'cancelled', 'canceled'].includes(status)) return 'failed';
  return undefined;
};

const matches = (checkpoint: string, kind: 'device' | 'file' | 'task') =>
  [...checkpoint.matchAll(new RegExp(`\\b${kind}(?:Id)?\\s*[:=]\\s*["']?([\\w.-]+)`, 'giu'))].map(
    (match) => match[1],
  );

/**
 * Check resources explicitly referenced by the checkpoint. The caller can
 * apply its ordinary policy when this returns undefined.
 */
export async function checkResource(
  db: LobeChatDatabase,
  input: ResourceCheckInput,
): Promise<ResourceStatus> {
  const checkpoint = input.checkpoint ?? '';
  const deviceIds = matches(checkpoint, 'device');
  if (deviceIds.length) {
    try {
      const devices = await deviceGateway.queryDeviceList(input.userId, input.workspaceId);
      if (
        deviceIds.some((id) => !devices.some((device) => device.deviceId === id && device.online))
      )
        return 'waiting';
    } catch {
      return 'waiting';
    }
  }

  const approvals = await db
    .select({ status: agentInterventions.status })
    .from(agentInterventions)
    .innerJoin(agentOperations, eq(agentOperations.id, agentInterventions.operationId))
    .where(
      and(
        eq(agentInterventions.operationId, input.operationId),
        eq(agentInterventions.userId, input.userId),
        input.workspaceId
          ? eq(agentInterventions.workspaceId, input.workspaceId)
          : isNull(agentInterventions.workspaceId),
        eq(agentOperations.topicId, input.topicId),
        eq(agentOperations.agentId, input.agentId),
        eq(agentInterventions.interactionKind, 'tool_approval'),
      ),
    );
  if (approvals.some(({ status }) => status === 'pending' || status === 'resolving'))
    return 'waiting';
  if (approvals.some(({ status }) => ['cancelled', 'timed_out', 'session_ended'].includes(status)))
    return 'failed';

  const fileIds = matches(checkpoint, 'file');
  const taskIds = matches(checkpoint, 'task') as TaskId[];
  if (!fileIds.length && !taskIds.length) return deviceIds.length ? 'ready' : undefined;
  if (
    taskIds.some(
      (id) => !/^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/iu.test(id),
    )
  )
    return 'failed';

  const fileRows = await db
    .select({
      chunkTaskId: files.chunkTaskId,
      embeddingTaskId: files.embeddingTaskId,
      id: files.id,
    })
    .from(files)
    .where(
      and(
        eq(files.userId, input.userId),
        input.workspaceId ? eq(files.workspaceId, input.workspaceId) : isNull(files.workspaceId),
        or(
          fileIds.length ? inArray(files.id, fileIds) : undefined,
          taskIds.length
            ? or(inArray(files.chunkTaskId, taskIds), inArray(files.embeddingTaskId, taskIds))
            : undefined,
        ),
      ),
    );
  if (
    !fileRows.length ||
    fileIds.some((id) => !fileRows.some((file) => file.id === id)) ||
    taskIds.some(
      (id) => !fileRows.some((file) => file.chunkTaskId === id || file.embeddingTaskId === id),
    )
  )
    return 'failed';

  const taskIdsToCheck = [
    ...new Set([
      ...taskIds,
      ...fileRows.flatMap(
        (file) => [file.chunkTaskId, file.embeddingTaskId].filter(Boolean) as TaskId[],
      ),
    ]),
  ];
  if (!taskIdsToCheck.length) return 'ready';

  const tasks = await db
    .select({ id: asyncTasks.id, status: asyncTasks.status })
    .from(asyncTasks)
    .where(
      and(
        inArray(asyncTasks.id, taskIdsToCheck),
        eq(asyncTasks.userId, input.userId),
        input.workspaceId
          ? eq(asyncTasks.workspaceId, input.workspaceId)
          : isNull(asyncTasks.workspaceId),
      ),
    );
  if (tasks.length !== taskIdsToCheck.length) return 'failed';
  const statuses = tasks.map((task) => taskStatus(task.status));
  if (statuses.includes(undefined) || statuses.includes('failed')) return 'failed';
  if (statuses.includes('waiting')) return 'waiting';
  return 'ready';
}
