/**
 * 生产仓库：按作用域（personal/workspace）一行 JSONB 状态，事务内行锁串行化。
 * 锁由 PostgreSQL 行锁承担，可跨实例；与 FilePendingDecisionRepository 的整状态快照语义一致。
 */
import { pendingDecisionStates } from '@lobechat/database/schemas';
import { eq } from 'drizzle-orm';

import type { LobeChatDatabase } from '@/database/type';

import { createEmptyState, type PendingDecisionState, type RequestContext } from './core';
import type { PendingDecisionRepository } from './repository';

const asStored = (state: PendingDecisionState): Record<string, unknown> =>
  state as unknown as Record<string, unknown>;

export class DrizzlePendingDecisionRepository implements PendingDecisionRepository {
  private readonly scopeKey: string;
  private readonly userId: string;
  private readonly dbWorkspaceId: string | null;

  constructor(
    private readonly db: LobeChatDatabase,
    context: RequestContext,
  ) {
    this.scopeKey = context.workspaceId;
    this.userId = context.userId;
    this.dbWorkspaceId = context.workspaceId.startsWith('workspace:')
      ? context.workspaceId.slice('workspace:'.length)
      : null;
  }

  async runExclusive<T>(fn: (state: PendingDecisionState) => T | Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      // 确保作用域行存在；并发首次创建时靠主键冲突收敛。
      await tx
        .insert(pendingDecisionStates)
        .values({
          scopeKey: this.scopeKey,
          userId: this.dbWorkspaceId ? null : this.userId,
          workspaceId: this.dbWorkspaceId,
          state: asStored(createEmptyState()),
        })
        .onConflictDoNothing({ target: pendingDecisionStates.scopeKey });

      const [row] = await tx
        .select()
        .from(pendingDecisionStates)
        .where(eq(pendingDecisionStates.scopeKey, this.scopeKey))
        .for('update');

      const state: PendingDecisionState = {
        ...createEmptyState(),
        ...((row?.state ?? {}) as Partial<PendingDecisionState>),
      };

      const result = await fn(state);

      await tx
        .update(pendingDecisionStates)
        .set({ state: asStored(state), updatedAt: new Date() })
        .where(eq(pendingDecisionStates.scopeKey, this.scopeKey));

      return result;
    });
  }
}
