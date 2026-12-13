// @vitest-environment node
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ChannelExecutionRepository, ChannelRepository } from '@/database/repositories/channel';
import {
  createChannelFixture,
  jobsOf,
  lease,
} from '@/database/repositories/channel/__tests__/testUtils';
import { agentOperations, channelMessages } from '@/database/schemas';

import { channelRuntime } from './channel';

vi.mock('@/server/services/channel/featureGate', () => ({ assertChannelEnabled: vi.fn() }));
vi.mock('@/server/services/channel/ChannelService', () => ({ ChannelService: class {} }));
vi.mock('@/server/services/channel/queue', () => ({ wakeChannel: vi.fn() }));
vi.mock('@/server/services/channel/notify', () => ({ notifyChannel: vi.fn() }));

const db = await getTestDB();
const fixture = createChannelFixture(db, 'discussion-tools');
beforeEach(fixture.setup);
afterEach(fixture.cleanup);

it('selects the summary before dispatch and blocks further work during the live operation', async () => {
  const repo = new ChannelRepository(db, fixture.ownerId);
  const { channel } = await repo.create({ title: 'Planning' });
  const host = await fixture.addAgent(channel.id, 'Host');
  const request = await repo.send(channel.id, {
    content: 'Summarize',
    mentions: [host.id],
    requestKey: 'summary',
    routing: 'decision',
    metadata: { discussionWrapUp: true },
  });
  const [job] = await jobsOf(db, request.id);
  const executions = new ChannelExecutionRepository(db);
  const claim = await executions.claim(channel.id, job.id, lease);
  const operationId = claim!.job.operationId!;
  const [operation] = await db
    .select()
    .from(agentOperations)
    .where(eq(agentOperations.id, operationId));
  expect(operation.status).toBe('idle');
  expect(await executions.recentContext(channel.id, job.id)).toMatchObject({
    discussion: 'wrapup',
  });
  await db
    .update(agentOperations)
    .set({ status: 'running' })
    .where(eq(agentOperations.id, operationId));
  const runtime = channelRuntime.factory({
    operationId,
    serverDB: db,
    userId: fixture.ownerId,
    toolCallId: 'call',
  } as never);
  for (const api of [
    'sendMessage',
    'inviteAgent',
    'postMessage',
    'createThread',
    'steerThread',
    'watchThreads',
  ]) {
    expect(await runtime[api]({})).toMatchObject({
      success: false,
      content: expect.stringContaining('closes a discussion'),
    });
  }
  expect(
    await db.select().from(channelMessages).where(eq(channelMessages.channelId, channel.id)),
  ).toHaveLength(1);
});
