import type {
  ChannelProjectTask,
  ChannelProjectTaskRole,
  ChannelProjectTaskRouteSnapshot,
} from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import type {
  ChannelItem,
  ChannelMemberItem,
  ChannelMessageItem,
  ChannelThreadItem,
} from '../../schemas';
import {
  channelJobs,
  channelMembers,
  channelMessages,
  channels,
  channelThreads,
} from '../../schemas';
import type { Transaction } from '../../type';
import { appendMessage, memberNotMuted } from './delivery';
import { channelCollaborationPolicy } from './policy';
import { projectKey } from './projectKey';
import { enqueueProjectLearningClose } from './projectLearning';
import { audit } from './transaction';

type Task = ChannelProjectTask;
const save = async (tx: Transaction, thread: ChannelThreadItem, task: Task) => {
  await tx
    .update(channelThreads)
    .set({
      metadata: sql`coalesce(${channelThreads.metadata}, '{}'::jsonb) || ${JSON.stringify({ projectTask: task })}::jsonb`,
    })
    .where(eq(channelThreads.id, thread.id));
  await audit(tx, thread.channelId, 'project_task', thread.id, {
    stage: task.stage,
    owner: task.owner,
    hops: task.hops,
    requestId: task.requestId,
  });
};
const team = (tx: Transaction, channelId: string) =>
  tx
    .select({ id: channelMembers.id, name: channelMembers.name, agentId: channelMembers.agentId })
    .from(channelMembers)
    .where(
      and(
        eq(channelMembers.channelId, channelId),
        eq(channelMembers.actorType, 'agent'),
        eq(channelMembers.status, 'active'),
        memberNotMuted(),
      ),
    );

// Only explicit project assignments to a coordinator opt into the three-role protocol.
export async function claimProjectTask(
  tx: Transaction,
  channel: ChannelItem,
  thread: ChannelThreadItem,
  member: ChannelMemberItem,
  request: ChannelMessageItem,
  requestId: string,
  recoveryStage?: ChannelProjectTask['stage'],
) {
  const prior = thread.metadata?.projectTask;
  if (prior?.requestId === requestId && prior.owner === member.id) {
    if (
      prior.stage === 'failed' &&
      recoveryStage &&
      !['blocked', 'done', 'failed', 'limit'].includes(recoveryStage)
    ) {
      await save(tx, thread, {
        ...prior,
        stage: recoveryStage,
        updatedAt: new Date().toISOString(),
      });
      return recoveryStage;
    }
    return prior.stage;
  }
  if (
    !request.userId ||
    !projectKey(request.content) ||
    request.mentions.length !== 1 ||
    request.mentions[0] !== member.id
  )
    return;
  const policy = channelCollaborationPolicy(channel);
  if (
    policy.coordinatorAgentId
      ? member.agentId !== policy.coordinatorAgentId
      : member.name !== 'Codex指挥官'
  )
    return;
  const roster = await team(tx, channel.id);
  const unique = (name: string) => {
    const matches = roster.filter((m) => m.name === name);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const engineer = unique('Codex工程师');
  const auditor = unique('Codex审计官');
  if (
    !engineer ||
    !auditor ||
    new Set([member.agentId, engineer.agentId, auditor.agentId]).size !== 3
  )
    return;
  if (prior && !['done', 'failed', 'limit', 'blocked'].includes(prior.stage)) return;
  const task: Task = {
    initialRequestId: requestId,
    lead: member.id,
    engineer: engineer.id,
    auditor: auditor.id,
    owner: member.id,
    requestId,
    stage: 'planning',
    hops: 0,
    limit: policy.maxMentionHops,
    updatedAt: new Date().toISOString(),
  };
  await save(tx, thread, task);
  return task.stage;
}

function next(
  task: Task,
  content: string,
): { role?: ChannelProjectTaskRole; stage: Task['stage'] } {
  const tag = /^【([^】]+)】(?=\s*\S)/u.exec(content.trim())?.[1];
  if (task.stage === 'planning' && tag === '派单')
    return { role: 'engineer', stage: 'development' };
  if ((task.stage === 'development' || task.stage === 'rework') && tag === '开发完成')
    return { role: 'auditor', stage: 'audit' };
  if (task.stage === 'audit' && tag === '审计通过') return { role: 'lead', stage: 'acceptance' };
  if (
    (task.stage === 'audit' && tag === '审计退回') ||
    (task.stage === 'acceptance' && tag === '验收退回')
  )
    return { role: 'engineer', stage: 'rework' };
  if (task.stage === 'acceptance' && tag === '验收通过') return { stage: 'done' };
  return { stage: 'blocked' };
}

/**
 * Freeze the protocol decision made by a project reply. This runs when the reply is published;
 * delivery later may only apply this exact decision to the exact task and role identities.
 */
export async function snapshotProjectTaskRoute(
  tx: Transaction,
  thread: ChannelThreadItem,
  reply: ChannelMessageItem,
  requestId: string,
  speaker: string,
  replyHops: number,
  limit: number,
): Promise<ChannelProjectTaskRouteSnapshot> {
  const task = thread.metadata?.projectTask;
  if (!task || task.requestId !== requestId || task.owner !== speaker)
    return { state: 'inapplicable' };

  const roster = await team(tx, thread.channelId);
  const owner = roster.find((item) => item.id === speaker);
  if (!owner?.agentId || owner.agentId !== reply.agentId) return { state: 'inapplicable' };

  const transition = next(task, reply.content);
  let { role, stage } = transition;
  if (reply.kind === 'ask' || reply.metadata?.ask) {
    role = undefined;
    stage = 'blocked';
  }
  if (role && replyHops > limit) {
    role = undefined;
    stage = 'limit';
  }

  const target = role ? task[role] : undefined;
  const member = target ? roster.find((item) => item.id === target) : undefined;
  if (role && !member?.agentId) {
    role = undefined;
    stage = 'blocked';
  }
  const routed =
    role && member?.agentId ? { agentId: member.agentId, memberId: member.id, role } : null;

  return {
    expected: {
      hops: task.hops,
      limit,
      owner: task.owner,
      ownerAgentId: owner.agentId,
      replyHops,
      requestId: task.requestId,
      stage: task.stage,
      taskLimit: task.limit,
    },
    result: {
      hops: routed ? replyHops : task.hops,
      limit,
      owner: routed?.memberId ?? speaker,
      requestId: reply.id,
      stage,
    },
    state: 'ready',
    target: routed,
  };
}

/**
 * Apply a publication-time project decision only while its original request, owner, stage and
 * budget still describe the same task. A role member is also checked by its captured Agent
 * identity, so a replacement with the same name cannot receive the delayed handoff.
 */
export async function applyProjectTaskRoute(
  tx: Transaction,
  thread: ChannelThreadItem,
  reply: ChannelMessageItem,
  input: {
    hops: number;
    limit: number;
    snapshot: Extract<ChannelProjectTaskRouteSnapshot, { state: 'ready' }>;
    speaker: string;
  },
): Promise<
  | { ok: true; stage: Task['stage']; targets: string[] }
  | {
      ok: false;
      reason:
        | 'project_budget_changed'
        | 'project_owner_changed'
        | 'project_request_changed'
        | 'project_role_unavailable'
        | 'project_route_invalid'
        | 'project_stage_changed';
    }
> {
  const { snapshot } = input;
  const task = thread.metadata?.projectTask;
  if (
    !task ||
    reply.replyToId !== snapshot.expected.requestId ||
    task.requestId !== snapshot.expected.requestId
  )
    return { ok: false, reason: 'project_request_changed' };
  if (task.owner !== snapshot.expected.owner || input.speaker !== snapshot.expected.owner)
    return { ok: false, reason: 'project_owner_changed' };
  if (task.stage !== snapshot.expected.stage) return { ok: false, reason: 'project_stage_changed' };
  if (
    task.hops !== snapshot.expected.hops ||
    task.limit !== snapshot.expected.taskLimit ||
    input.hops !== snapshot.expected.replyHops ||
    input.limit !== snapshot.expected.limit
  )
    return { ok: false, reason: 'project_budget_changed' };
  const roster = await team(tx, thread.channelId);
  if (roster.find((item) => item.id === task.owner)?.agentId !== snapshot.expected.ownerAgentId)
    return { ok: false, reason: 'project_owner_changed' };

  const transition = next(task, reply.content);
  let { role, stage } = transition;
  if (reply.kind === 'ask' || reply.metadata?.ask) {
    role = undefined;
    stage = 'blocked';
  }
  if (role && input.hops > input.limit) {
    role = undefined;
    stage = 'limit';
  }

  const captured = snapshot.target;
  if (
    (role && (!captured || captured.role !== role || captured.memberId !== task[role])) ||
    (!role && captured) ||
    snapshot.result.requestId !== reply.id ||
    snapshot.result.limit !== snapshot.expected.limit ||
    snapshot.result.owner !== (captured?.memberId ?? input.speaker) ||
    snapshot.result.hops !== (captured ? input.hops : task.hops) ||
    !(snapshot.result.stage === stage || (role && !captured && snapshot.result.stage === 'blocked'))
  )
    return { ok: false, reason: 'project_route_invalid' };

  if (captured) {
    const current = roster.find((item) => item.id === captured.memberId);
    if (
      !current ||
      current.agentId !== captured.agentId ||
      task[captured.role] !== captured.memberId
    )
      return { ok: false, reason: 'project_role_unavailable' };
  }

  await save(tx, thread, {
    ...task,
    ...snapshot.result,
    updatedAt: new Date().toISOString(),
  });
  if (snapshot.result.stage === 'done')
    await enqueueProjectLearningClose(tx, {
      channelId: thread.channelId,
      initialRequestId: task.initialRequestId,
      readerMemberId: input.speaker,
      replyId: reply.id,
      stage: snapshot.result.stage,
      threadId: thread.id,
    });
  return { ok: true, stage: snapshot.result.stage, targets: captured ? [captured.memberId] : [] };
}

// Run under the channel lock, in the same transaction that writes the next job.
export async function advanceProjectTask(
  tx: Transaction,
  thread: ChannelThreadItem,
  reply: ChannelMessageItem,
  requestId: string,
  speaker: string,
  hops: number,
  limit: number,
) {
  const task = thread.metadata?.projectTask;
  if (!task || task.requestId !== requestId || task.owner !== speaker) return;
  const transition = next(task, reply.content);
  let { role, stage } = transition;
  if (reply.kind === 'ask' || reply.metadata?.ask) {
    role = undefined;
    stage = 'blocked';
  }
  if (role && hops > limit) {
    role = undefined;
    stage = 'limit';
  }
  const target = role ? task[role] : undefined;
  if (target && !(await team(tx, thread.channelId)).some((m) => m.id === target)) {
    role = undefined;
    stage = 'blocked';
  }
  await save(tx, thread, {
    ...task,
    stage,
    owner: role && target ? target : speaker,
    hops: role && target ? hops : task.hops,
    limit,
    requestId: reply.id,
    updatedAt: new Date().toISOString(),
  });
  if (stage === 'done')
    await enqueueProjectLearningClose(tx, {
      channelId: thread.channelId,
      initialRequestId: task.initialRequestId,
      readerMemberId: speaker,
      replyId: reply.id,
      stage,
      threadId: thread.id,
    });
  return { targets: role && target ? [target] : [], stage };
}

export async function failProjectTask(
  tx: Transaction,
  channel: ChannelItem,
  job: { threadId: string | null; messageId: string; memberId: string },
) {
  if (!job.threadId || channel.isDeleted || channel.status !== 'active') return;
  const [thread] = await tx
    .select()
    .from(channelThreads)
    .where(and(eq(channelThreads.channelId, channel.id), eq(channelThreads.id, job.threadId)));
  const task = thread?.metadata?.projectTask;
  if (
    !task ||
    thread.isDeleted ||
    thread.status !== 'active' ||
    task.requestId !== job.messageId ||
    task.owner !== job.memberId ||
    task.stage === 'failed'
  )
    return;
  await save(tx, thread, { ...task, stage: 'failed', updatedAt: new Date().toISOString() });
}

/**
 * Posts the project handoff warning once recovery is conclusively exhausted. Intermediate
 * automatic attempts keep the task at `failed`, but do not tell a person to take over work that
 * the next attempt will continue.
 */
export async function announceProjectTaskFailure(
  tx: Transaction,
  channelId: string,
  jobId: string,
) {
  const [row] = await tx
    .select({ channel: channels, job: channelJobs })
    .from(channelJobs)
    .innerJoin(channels, eq(channels.id, channelJobs.channelId))
    .where(and(eq(channelJobs.channelId, channelId), eq(channelJobs.id, jobId)));
  if (!row || row.channel.isDeleted || row.channel.status !== 'active' || !row.job.threadId)
    return false;
  const [thread] = await tx
    .select()
    .from(channelThreads)
    .where(and(eq(channelThreads.channelId, channelId), eq(channelThreads.id, row.job.threadId)));
  const task = thread?.metadata?.projectTask;
  if (
    !task ||
    thread.isDeleted ||
    thread.status !== 'active' ||
    task.stage !== 'failed' ||
    task.requestId !== row.job.messageId ||
    task.owner !== row.job.memberId
  )
    return false;

  const requestKey = `project-failure:${row.job.messageId}:${task.owner}`;
  const [existing] = await tx
    .select({ id: channelMessages.id })
    .from(channelMessages)
    .where(
      and(eq(channelMessages.channelId, channelId), eq(channelMessages.requestKey, requestKey)),
    )
    .limit(1);
  if (existing) return false;
  const actor = (await team(tx, channelId)).find((m) => m.id === task.owner);
  if (actor?.agentId)
    await appendMessage(tx, {
      channelId,
      agentId: actor.agentId,
      requestKey,
      threadId: null,
      routingStatus: 'reply',
      content: `<#${thread.id}> 任务异常中断，请查看线程并重新派单。`,
    });
  return !!actor?.agentId;
}
