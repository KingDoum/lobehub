import { index, integer, jsonb, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';

import { timestamps, timestamptz } from './_helpers';
import { agents } from './agent';
import { topics } from './topic';
import { users } from './user';
import { workspaces } from './workspace';

const identity = () => ({
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
  agentId: text('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  state: jsonb('state').$type<Record<string, unknown>>().notNull(),
  ...timestamps,
});

export const autonomyExecutions = pgTable(
  'autonomy_executions',
  {
    ...identity(),
    topicId: text('topic_id')
      .notNull()
      .references(() => topics.id, { onDelete: 'cascade' }),
    operationId: text('operation_id').notNull(),
    revision: integer('revision').notNull().default(1),
    dueAt: timestamptz('due_at'),
  },
  (t) => [
    uniqueIndex('autonomy_operation_idx').on(t.operationId),
    index('autonomy_due_idx').on(t.dueAt),
    index('autonomy_owner_idx').on(t.userId, t.workspaceId, t.topicId),
  ],
);

export const autonomyExperiences = pgTable('autonomy_experiences', identity(), (t) => [
  index('autonomy_experience_owner_idx').on(t.userId, t.workspaceId, t.agentId),
]);
