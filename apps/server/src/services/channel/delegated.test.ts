// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';

import { allowsDelegation, delegatedChannel } from './delegated';

const scope = { userId: 'user', agentId: 'agent', workspaceId: 'ws', channelId: 'channel' };
const grant = JSON.stringify([{ ...scope, access: 'post' }]);
afterEach(() => vi.unstubAllEnvs());
it('denies missing, invalid, wrong-scope and read-only grants', () => {
  for (const raw of [undefined, 'bad', '[]'])
    expect(allowsDelegation(raw, scope, false)).toBe(false);
  for (const key of Object.keys(scope))
    expect(allowsDelegation(grant, { ...scope, [key]: 'other' }, false)).toBe(false);
  expect(allowsDelegation(grant.replace('post', 'read'), scope, true)).toBe(false);
  expect(allowsDelegation(grant.replace('post', 'read'), scope, false)).toBe(true);
});
it('checks live membership and thread and keeps a public post attributed with a stable key', async () => {
  vi.stubEnv('CHANNEL_DELEGATED_GRANTS', grant);
  const db = { select: () => ({ from: () => ({ where: async () => [scope] }) }) };
  const detail = {
    members: [
      { actorType: 'user', userId: 'user', status: 'active' },
      { id: 'worker', actorType: 'agent', status: 'active' },
    ],
    rootMessage: {
      id: 'root',
      author: { name: 'Owner' },
      content: 'build',
      attachments: ['private'],
    },
    threads: [{ id: 't', status: 'active' }],
    messages: [
      { id: '1', threadId: 't', author: { name: 'A' }, content: 'result' },
      { id: '2', threadId: null },
    ],
  };
  const send = vi.fn().mockResolvedValue({ id: 'id', threadId: 't' });
  const service = { detail: async () => detail, send };
  const post = { content: '【项目：订单】 check', memberId: 'worker', requestKey: 'key' };
  const run = (threadId: string, p?: typeof post) =>
    delegatedChannel(db as never, { ...scope, operationId: 'op' }, service as never, {
      channelId: 'channel',
      threadId,
      post: p,
    });
  expect(await run('t')).toMatchObject({ messages: [{ id: '1', content: 'result' }] });
  expect(((await run('t')) as { rootMessage: unknown }).rootMessage).toEqual({
    id: 'root',
    author: 'Owner',
    content: 'build',
  });
  await expect(run('wrong', post)).rejects.toThrow();
  await run('t', post);
  expect(send).toHaveBeenCalledWith('channel', {
    content: '【项目：订单】 check\n\n[由智能体 agent 代发]',
    mentions: ['worker'],
    requestKey: 'delegated:agent:user:key',
    threadId: 't',
  });
  detail.threads[0].status = 'archived';
  await expect(run('t', post)).rejects.toThrow();
  detail.members.shift();
  await expect(run('t')).rejects.toThrow();
  expect(send).toHaveBeenCalledTimes(1);
});
