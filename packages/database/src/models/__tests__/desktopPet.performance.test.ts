// @vitest-environment node
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { agentOperations, agents, topics, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { DesktopPetModel } from '../desktopPet';

const benchmark = process.env.DESKTOP_PET_BENCHMARK === '1' ? describe : describe.skip;
const viewer = 'benchmark-viewer';
const isolatedUser = 'benchmark-isolated-owner';
const viewerAgent = 'benchmark-viewer-agent';
const viewerTopic = 'benchmark-viewer-topic';
const isolatedAgent = 'benchmark-isolated-agent';
const isolatedTopic = 'benchmark-isolated-topic';
const generatedAt = new Date('2026-12-18T12:00:00.000Z');

/**
 * Rehydrates the SQL and parameters emitted by Drizzle with those same bound
 * values so EXPLAIN executes the model query itself. No predicate is rewritten.
 */
const bindGeneratedQuery = (query: { params: unknown[]; sql: string }) =>
  sql.join(
    query.sql.split(/(\$\d+)/g).map((part) => {
      const parameter = /^\$(\d+)$/.exec(part);
      return parameter ? sql.param(query.params[Number(parameter[1]) - 1]) : sql.raw(part);
    }),
    sql.raw(''),
  );

const explainGeneratedQuery = async (
  serverDB: LobeChatDatabase,
  query: { params: unknown[]; sql: string },
) => serverDB.execute(sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${bindGeneratedQuery(query)}`);

benchmark('DesktopPetModel personal query performance evidence', () => {
  let serverDB: LobeChatDatabase;

  beforeAll(async () => {
    serverDB = await (await import('../../core/getTestDB')).getTestDB();
    await serverDB.delete(users);
    await serverDB.insert(users).values([{ id: viewer }, { id: isolatedUser }]);
    await serverDB.insert(agents).values([
      { id: viewerAgent, userId: viewer },
      { id: isolatedAgent, userId: isolatedUser },
    ]);
    await serverDB.insert(topics).values([
      { agentId: viewerAgent, id: viewerTopic, userId: viewer },
      { agentId: isolatedAgent, id: isolatedTopic, userId: isolatedUser },
    ]);
    await serverDB.insert(agentOperations).values({
      agentId: viewerAgent,
      createdAt: generatedAt,
      id: 'benchmark-visible',
      status: 'running',
      topicId: viewerTopic,
      updatedAt: generatedAt,
      userId: viewer,
    });
  });

  afterAll(async () => {
    await serverDB.delete(users);
  });

  afterEach(async () => {
    await serverDB.execute(sql`DELETE FROM agent_operations WHERE id LIKE 'benchmark-fill-%'`);
  }, 120_000);

  const measure = async () => {
    const durations: number[] = [];
    let returnedIds: string[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const startedAt = performance.now();
      const result = await new DesktopPetModel(serverDB, viewer).listPersonalSnapshot({
        generatedAt,
        includeAgentName: false,
        includeTopicTitle: false,
      });
      durations.push(performance.now() - startedAt);
      returnedIds = result.operations.map((row) => row.id);
    }
    return {
      durationsMs: durations.map((duration) => Number(duration.toFixed(2))),
      returnedIds,
    };
  };

  it.each([10_000, 100_000])(
    'measures %i old operations isolated to another user',
    async (count) => {
      await serverDB.execute(sql`
        INSERT INTO agent_operations (
          id, user_id, agent_id, topic_id, status, created_at, updated_at
        )
        SELECT
          'benchmark-fill-isolated-' || generate_series::text,
          ${isolatedUser},
          ${isolatedAgent},
          ${isolatedTopic},
          'done',
          TIMESTAMPTZ '2020-01-01 00:00:00+00',
          TIMESTAMPTZ '2020-01-01 00:00:00+00'
        FROM generate_series(1, ${count})
      `);
      await serverDB.execute(sql`ANALYZE agent_operations`);

      const measured = await measure();
      const model = new DesktopPetModel(serverDB, viewer);
      const candidateSql = model
        .buildCandidateQuery(serverDB, {
          generatedAt,
          includeAgentName: false,
          includeTopicTitle: false,
        })
        .toSQL();
      const plan = await explainGeneratedQuery(serverDB, candidateSql);

      expect(measured.returnedIds).toEqual(['benchmark-visible']);
      console.info(
        JSON.stringify({
          scenario: 'other-user-history',
          sourceRows: count + 1,
          database: 'PGlite',
          ...measured,
          candidateQuery: {
            parameterCount: candidateSql.params.length,
            plan: plan.rows,
            sql: candidateSql.sql,
          },
        }),
      );
    },
    120_000,
  );

  it.each([10_000, 100_000])(
    'measures %i same-user terminal and expired-approval rows on a related topic',
    async (count) => {
      const terminalCount = Math.floor(count / 2);
      const approvalCount = count - terminalCount;
      await serverDB.execute(sql`
        INSERT INTO agent_operations (
          id, user_id, agent_id, topic_id, status, completed_at, created_at, updated_at
        )
        SELECT
          'benchmark-fill-terminal-' || generate_series::text,
          ${viewer},
          ${viewerAgent},
          ${viewerTopic},
          CASE WHEN generate_series % 2 = 0 THEN 'done' ELSE 'error' END,
          TIMESTAMPTZ '2020-01-01 00:00:00+00',
          TIMESTAMPTZ '2020-01-01 00:00:00+00',
          TIMESTAMPTZ '2020-01-01 00:00:00+00'
        FROM generate_series(1, ${terminalCount})
      `);
      await serverDB.execute(sql`
        INSERT INTO agent_operations (
          id, user_id, agent_id, topic_id, status, created_at, updated_at
        )
        SELECT
          'benchmark-fill-approval-' || generate_series::text,
          ${viewer},
          ${viewerAgent},
          ${viewerTopic},
          'waiting_for_human',
          TIMESTAMPTZ '2020-01-01 00:00:00+00',
          TIMESTAMPTZ '2020-01-01 00:00:00+00'
        FROM generate_series(1, ${approvalCount})
      `);
      await serverDB.execute(sql`
        INSERT INTO agent_interventions (
          operation_id, tool_call_id, user_id, source, interaction_kind, surface,
          system_action_eligibility, batch_id, activity_key, step_index, item_index,
          item_count, sealed, request_revision_hash, allowed_actions, review_token_hash,
          review_context, sanitized_request, deadline, status
        )
        SELECT
          'benchmark-fill-approval-' || generate_series::text,
          'call-' || generate_series::text,
          ${viewer},
          'server',
          'approval',
          'chat',
          'none',
          'batch-' || generate_series::text,
          'activity-' || generate_series::text,
          0,
          0,
          1,
          true,
          lpad(to_hex(generate_series), 64, '0'),
          '[]'::jsonb,
          lpad(to_hex(generate_series), 64, '0'),
          '{}'::jsonb,
          '{}'::jsonb,
          TIMESTAMPTZ '2020-01-01 00:00:00+00',
          'pending'
        FROM generate_series(1, ${approvalCount})
      `);
      await serverDB.execute(sql`ANALYZE agent_operations`);
      await serverDB.execute(sql`ANALYZE agent_interventions`);

      const measured = await measure();
      const model = new DesktopPetModel(serverDB, viewer);
      const candidateSql = model
        .buildCandidateQuery(serverDB, {
          generatedAt,
          includeAgentName: false,
          includeTopicTitle: false,
        })
        .toSQL();
      const latestSql = model.buildLatestRootQuery(serverDB, [viewerTopic]).toSQL();
      const candidatePlan = await explainGeneratedQuery(serverDB, candidateSql);
      const latestPlan = await explainGeneratedQuery(serverDB, latestSql);

      expect(measured.returnedIds).toEqual(['benchmark-visible']);
      console.info(
        JSON.stringify({
          scenario: 'same-user-backlog',
          sourceRows: count + 1,
          terminalRows: terminalCount,
          expiredApprovalRows: approvalCount,
          database: 'PGlite',
          ...measured,
          candidateQuery: {
            parameterCount: candidateSql.params.length,
            plan: candidatePlan.rows,
            sql: candidateSql.sql,
          },
          latestRootQuery: {
            parameterCount: latestSql.params.length,
            plan: latestPlan.rows,
            sql: latestSql.sql,
          },
        }),
      );
    },
    120_000,
  );
});
