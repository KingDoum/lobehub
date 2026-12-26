// @vitest-environment node
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';

import { sweep } from '..';
import { change, list, register } from '../records';

const send = vi.hoisted(() => vi.fn());
vi.mock('../supervision/dispatch', () => ({ dispatch: send }));
const socket = process.env.AUTONOMY_TEST_SOCKET;
// Only run against the private Unix socket created by scripts/testAutonomyRestart.sh.
it.runIf(socket && /^\/tmp\/lh-autonomy-[a-zA-Z0-9]+$/u.test(socket))(
  'T05 T23 persisted wait survives process restart and independent PostgreSQL clients compete',
  async () => {
    vi.stubEnv('AUTONOMY_ENABLED', '1');
    vi.stubEnv('AUTONOMY_SUPERVISION', '1');
    vi.stubEnv('AUTONOMY_LEARNING', '0');
    const pools = [0, 1].map(
      () =>
        new Pool({
          host: socket,
          port: 57546,
          database: 'postgres',
          user: 'autonomy_fixture',
          max: 1,
        }),
    );
    const [db, other] = pools.map((pool) => drizzle(pool) as unknown as LobeChatDatabase);
    const input = {
      userId: 'u',
      agentId: 'a',
      topicId: 't',
      source: 'chat' as const,
      operationId: 'op',
      goal: '检查构建结果并验证',
    };
    try {
      if (process.env.AUTONOMY_TEST_PHASE === 'seed') {
        await register(db, input, [], []);
        await change(
          db,
          (await list(db, input))[0],
          {
            status: 'waiting',
            reason: 'build',
            pending: 'dispatch',
            waitKey: 'test',
            checkpoint: 'https://github.com/team/app/actions/runs/12',
          },
          0,
        );
        expect((await list(other, input))[0].state.status).toBe('waiting');
      } else {
        vi.stubEnv('AUTONOMY_GITHUB_REPOS', 'team/app');
        vi.stubGlobal(
          'fetch',
          vi.fn(async (url: string) => {
            expect(url).toBe('https://api.github.com/repos/team/app/actions/runs/12');
            return Response.json({ id: 12, status: 'completed', conclusion: 'success' });
          }),
        );
        expect((await list(db, input))[0].state.status).toBe('waiting');
        await Promise.all([sweep(db), sweep(other)]);
        expect(fetch).toHaveBeenCalled();
        expect(send).toHaveBeenCalledTimes(1);
        expect((await list(other, input))[0].state.pending).toBe('watch');
      }
    } finally {
      await Promise.all(pools.map((pool) => pool.end()));
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  },
  30000,
);
