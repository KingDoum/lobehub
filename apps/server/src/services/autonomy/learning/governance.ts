import type { LobeChatDatabase } from '@lobechat/database';
import { and, eq, isNull } from 'drizzle-orm';

import { autonomyExperiences } from '@/database/schemas';

import type { AutonomyLearningInput } from './index';

type LearningDB = Pick<LobeChatDatabase, 'select' | 'update'>;

export interface AutonomyLearningFeedbackInput extends AutonomyLearningInput {
  adopted: boolean;
  corrected?: boolean;
  successful?: boolean;
}

const enabled = () => process.env.AUTONOMY_ENABLED === '1' && process.env.AUTONOMY_LEARNING === '1';
const workspaceCondition = (workspaceId?: string) =>
  workspaceId
    ? eq(autonomyExperiences.workspaceId, workspaceId)
    : isNull(autonomyExperiences.workspaceId);
const sanitize = (value: string) =>
  value
    .replaceAll(/```[\s\S]*?```/gu, ' ')
    .replaceAll(/https?:\/\/\S+/giu, ' ')
    .replaceAll(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/gu, ' ')
    .replaceAll(/(?:^|\s)\/[\w./-]+/gu, ' ')
    .replaceAll(/\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[\w-]{8,}\b/gu, ' ')
    .replaceAll(/\b(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/giu, ' ')
    .replaceAll(/\s+/gu, ' ')
    .trim()
    .slice(0, 1200);

const matchesOwnedScope = (
  state: Record<string, unknown>,
  scope: NonNullable<AutonomyLearningInput['scope']>,
) => {
  const stored = state.learningScope as Record<string, unknown> | undefined;
  if (scope.type === 'private')
    return (!stored || stored.type === 'private') && stored?.channelId === undefined;
  return stored?.type === 'channel' && stored.channelId === scope.channelId;
};

const matchesRecallScope = (
  state: Record<string, unknown>,
  scope: NonNullable<AutonomyLearningInput['scope']>,
) => {
  const stored = state.learningScope as Record<string, unknown> | undefined;
  if (scope.type === 'private')
    return (!stored || stored.type === 'private') && stored?.channelId === undefined;
  return (
    stored?.type === 'channel' && stored.channelId === scope.channelId && stored.reviewed === true
  );
};

/**
 * Records bounded usage signals without storing task text. Repeated calls for one execution are
 * counted as separate retrieval outcomes and remain constrained to the same owner scope.
 */
export const recordFeedback = async (
  db: LearningDB,
  input: AutonomyLearningFeedbackInput,
): Promise<boolean> => {
  if (!enabled()) return false;

  const [row] = await db
    .select({ id: autonomyExperiences.id, state: autonomyExperiences.state })
    .from(autonomyExperiences)
    .where(
      and(
        eq(autonomyExperiences.id, input.executionId),
        eq(autonomyExperiences.userId, input.userId),
        workspaceCondition(input.workspaceId),
        eq(autonomyExperiences.agentId, input.agentId),
      ),
    )
    .limit(1);
  if (!row) return false;

  const state = (row.state ?? {}) as Record<string, unknown>;
  if (!matchesRecallScope(state, input.scope ?? { type: 'private' })) return false;
  const feedback =
    state.feedback && typeof state.feedback === 'object'
      ? (state.feedback as Record<string, unknown>)
      : {};
  const count = (key: string) =>
    typeof feedback[key] === 'number' && Number.isFinite(feedback[key])
      ? Math.max(0, feedback[key] as number)
      : 0;
  await db
    .update(autonomyExperiences)
    .set({
      state: {
        ...state,
        feedback: {
          adopted: count('adopted') + Number(input.adopted),
          corrected: count('corrected') + Number(input.corrected ?? false),
          successful: count('successful') + Number(input.successful ?? false),
          total: count('total') + 1,
        },
      },
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(autonomyExperiences.id, row.id),
        eq(autonomyExperiences.userId, input.userId),
        workspaceCondition(input.workspaceId),
        eq(autonomyExperiences.agentId, input.agentId),
      ),
    );
  return true;
};

/**
 * Applies a review or lifecycle decision to one experience in its existing privacy scope.
 * Channel experiences are only publishable through approve, which marks them reviewed.
 */
export const govern = async (
  db: LearningDB,
  input: AutonomyLearningInput & {
    action: 'approve' | 'expire' | 'reopen' | 'revoke';
    reason: string;
  },
): Promise<boolean> => {
  if (!enabled()) return false;

  const [row] = await db
    .select({ id: autonomyExperiences.id, state: autonomyExperiences.state })
    .from(autonomyExperiences)
    .where(
      and(
        eq(autonomyExperiences.id, input.executionId),
        eq(autonomyExperiences.userId, input.userId),
        workspaceCondition(input.workspaceId),
        eq(autonomyExperiences.agentId, input.agentId),
      ),
    )
    .limit(1);
  if (!row) return false;

  const state = (row.state ?? {}) as Record<string, unknown>;
  const scope = input.scope ?? { type: 'private' as const };
  if (!matchesOwnedScope(state, scope)) return false;
  const learningScope = (state.learningScope ?? { type: 'private' }) as Record<string, unknown>;
  const isApproved = input.action === 'approve' || input.action === 'reopen';
  const nextState = {
    ...state,
    governance: {
      action: input.action,
      reason: sanitize(input.reason),
      updatedAt: new Date().toISOString(),
    },
    learningScope:
      learningScope.type === 'channel' ? { ...learningScope, reviewed: isApproved } : learningScope,
    status: isApproved ? 'active' : input.action === 'expire' ? 'expired' : 'revoked',
  };
  await db
    .update(autonomyExperiences)
    .set({ state: nextState, updatedAt: new Date() })
    .where(
      and(
        eq(autonomyExperiences.id, row.id),
        eq(autonomyExperiences.userId, input.userId),
        workspaceCondition(input.workspaceId),
        eq(autonomyExperiences.agentId, input.agentId),
      ),
    );
  return true;
};
