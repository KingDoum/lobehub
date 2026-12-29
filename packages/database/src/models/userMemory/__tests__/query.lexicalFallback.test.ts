// @vitest-environment node
import { LayersEnum, type SearchMemoryParams } from '@lobechat/types';
import { type SQL, sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';

import { userMemories, userMemoriesPreferences } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { UserMemoryQueryModel } from '../query';

interface QueryCapture {
  limit?: number;
  table?: unknown;
  where?: SQL;
}

interface FakeQuery extends Promise<
  Array<(typeof preferences)[number] | (typeof baseMemories)[number]>
> {
  from: (table: unknown) => FakeQuery;
  getSQL: () => SQL;
  innerJoin: () => FakeQuery;
  limit: (limit: number) => FakeQuery;
  orderBy: () => FakeQuery;
  where: (condition: SQL) => FakeQuery;
}

const longQuery = 'remember the project constraints and decisions '.repeat(10).trim();
const now = new Date('2026-12-17T08:00:00.000Z');

const preferences = Array.from({ length: 3 }, (_, index) => ({
  accessedAt: now,
  capturedAt: now,
  conclusionDirectives: `Preference ${index + 1} for the project`,
  createdAt: now,
  id: `pref-${index + 1}`,
  metadata: {},
  scorePriority: 0.5,
  suggestions: [],
  tags: [],
  type: 'workflow',
  updatedAt: now,
  userId: 'user-a',
  userMemoryId: `memory-${index + 1}`,
}));

const baseMemories = Array.from({ length: 3 }, (_, index) => ({
  capturedAt: now,
  createdAt: now,
  id: `memory-${index + 1}`,
  memoryCategory: 'work',
  tags: [],
  updatedAt: now,
  userId: 'user-a',
}));

const createFakeDb = (userId: string) => {
  const captures: QueryCapture[] = [];

  const db = {
    select: vi.fn(() => {
      const capture: QueryCapture = {};
      captures.push(capture);
      let selectedRows: typeof preferences | typeof baseMemories = [];
      let resolveRows!: (
        rows: Array<(typeof preferences)[number] | (typeof baseMemories)[number]>,
      ) => void;
      const promise = new Promise<
        Array<(typeof preferences)[number] | (typeof baseMemories)[number]>
      >((resolve) => {
        resolveRows = resolve;
      });
      const query = Object.assign(promise, {
        from: vi.fn((table: unknown) => {
          capture.table = table;
          selectedRows =
            table === userMemoriesPreferences
              ? preferences
              : table === userMemories
                ? baseMemories
                : [];
          return query;
        }),
        getSQL: vi.fn(() => sql`(select 1)`),
        innerJoin: vi.fn(() => query),
        limit: vi.fn((limit: number) => {
          capture.limit = limit;
          return query;
        }),
        orderBy: vi.fn(() => query),
        where: vi.fn((condition: SQL) => {
          capture.where = condition;
          resolveRows(selectedRows.filter((row) => row.userId === userId));
          return query;
        }),
      }) as FakeQuery;
      return query;
    }),
  };

  return { captures, db: db as unknown as LobeChatDatabase };
};

const runSearch = async (userId: string) => {
  const { captures, db } = createFakeDb(userId);
  const model = new UserMemoryQueryModel(db, userId);
  const params: SearchMemoryParams = {
    layers: [LayersEnum.Preference],
    queries: [longQuery],
    topK: { preferences: 2 },
  };

  const result = await model.searchMemory(params, []);

  return { captures, result };
};

describe('user-memory lexical fallback query path', () => {
  it('runs the real lexical candidate query for long text, applies user scope, and keeps topK', async () => {
    const userA = await runSearch('user-a');
    expect(userA.result.preferences.map(({ id }) => id)).toHaveLength(2);
    expect(userA.result.meta.layers.preferences).toMatchObject({
      returned: 2,
      total: 3,
    });
    const lexicalQuery = userA.captures.find(
      (capture) => capture.table === userMemoriesPreferences,
    );
    const rendered = lexicalQuery?.where
      ? new PgDialect().sqlToQuery(lexicalQuery.where)
      : undefined;

    expect(lexicalQuery?.limit).toBe(6);
    expect(rendered?.sql).toContain('"user_memories_preferences"."user_id" =');
    expect(rendered?.sql).toContain('"user_memories"."user_id" =');
    expect(rendered?.params.filter((value) => value === 'user-a')).toHaveLength(2);
    expect(rendered?.params).not.toContain('user-b');

    const userB = await runSearch('user-b');

    expect(userB.result.preferences).toEqual([]);
    const userBLexicalQuery = userB.captures.find(
      (capture) => capture.table === userMemoriesPreferences,
    );
    const userBRendered = userBLexicalQuery?.where
      ? new PgDialect().sqlToQuery(userBLexicalQuery.where)
      : undefined;
    expect(userBRendered?.params).toContain('user-b');
    expect(userBRendered?.params).not.toContain('user-a');
  });
});
