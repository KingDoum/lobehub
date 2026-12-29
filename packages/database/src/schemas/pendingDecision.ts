import { jsonb, pgTable, text } from 'drizzle-orm/pg-core';

import { createdAt, updatedAt } from './_helpers';
import { users } from './user';
import { workspaces } from './workspace';

/**
 * 首页统一审批中心的持久化状态，一行一个作用域（`personal:<userId>` 或 `workspace:<workspaceId>`）。
 * `state` 的结构与状态机由 apps/server/src/services/pendingDecision/core.ts 拥有；
 * 这里只保存整份 JSON 快照，读写通过事务内 `SELECT ... FOR UPDATE` 串行化。
 */
export const pendingDecisionStates = pgTable('pending_decision_states', {
  scopeKey: text('scope_key').primaryKey().notNull(),
  userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
  workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
  state: jsonb('state').$type<Record<string, unknown>>().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
