import type { LobeChatDatabase } from '@lobechat/database';
import { and, desc, eq, isNull } from 'drizzle-orm';

import { autonomyExperiences } from '@/database/schemas';

export interface AutonomyLearningInput {
  agentId: string;
  executionId: string;
  goal: string;
  scope?: { channelId?: string; reviewed?: boolean; type: 'channel' | 'private' };
  topicId: string;
  userId: string;
  workspaceId?: string;
}

export interface AutonomyLearnInput extends AutonomyLearningInput {
  checkpoint?: string;
  evidence: unknown[];
  failures?: string[];
  hits: string[];
  reason: string;
  reworks: number;
  version: number;
}

const enabled = () => process.env.AUTONOMY_ENABLED === '1' && process.env.AUTONOMY_LEARNING === '1';
const MAX_RESULTS = 3;
const MAX_TEXT_LENGTH = 1200;
const SENSITIVE = [
  /```[\s\S]*?```/gu,
  /https?:\/\/\S+/giu,
  /\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/gu,
  /(?:^|\s)\/[\w./-]+/gu,
  /\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[\w-]{8,}\b/gu,
  /\b(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/giu,
];

const sanitize = (value: string) => {
  let result = value;
  for (const pattern of SENSITIVE) result = result.replace(pattern, ' ');
  return result.replaceAll(/\s+/gu, ' ').trim().slice(0, MAX_TEXT_LENGTH);
};
const workspaceCondition = (workspaceId?: string) =>
  workspaceId
    ? eq(autonomyExperiences.workspaceId, workspaceId)
    : isNull(autonomyExperiences.workspaceId);

const matchScore = (state: Record<string, unknown>, goal: string) => {
  if (state.status !== 'active') return 0;
  const stopWords = new Set([
    'the',
    'and',
    'for',
    'with',
    'from',
    'into',
    'this',
    'that',
    'fix',
    'make',
    'please',
    'help',
    'task',
  ]);
  const words = goal.toLocaleLowerCase().match(/[\p{Script=Han}]+|[a-z0-9_-]{3,}/gu) ?? [];
  const terms = [
    ...new Set(
      words.flatMap((word) =>
        /\p{Script=Han}/u.test(word)
          ? Array.from({ length: Math.max(0, word.length - 2) }, (_, i) => word.slice(i, i + 3))
          : [word],
      ),
    ),
  ].filter((term) => !stopWords.has(term));
  if (terms.length === 0) return 0;
  const text = [
    state.problem,
    state.reason,
    state.checkpoint,
    ...(Array.isArray(state.failures) ? state.failures : []),
    ...(Array.isArray(state.resolution) ? state.resolution : []),
    ...(Array.isArray(state.hits) ? state.hits : []),
  ]
    .filter((value): value is string => typeof value === 'string')
    .join(' ')
    .toLocaleLowerCase();
  const matches = terms.filter((term) => text.includes(term)).length;
  if (matches < Math.min(2, terms.length) || matches / terms.length < 0.25) return 0;

  const feedback = state.feedback as Record<string, unknown> | undefined;
  const adopted = typeof feedback?.adopted === 'number' ? Math.min(3, feedback.adopted) : 0;
  const successful =
    typeof feedback?.successful === 'number' ? Math.min(3, feedback.successful) : 0;
  const corrections = typeof feedback?.corrected === 'number' ? Math.max(0, feedback.corrected) : 0;
  return ((matches / terms.length) * (1 + adopted * 0.05 + successful * 0.1)) / (1 + corrections);
};

const isInScope = (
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
 * Reads active experience owned by the caller in the exact workspace and Agent scope. Experiences
 * can transfer across topics when their redacted guidance matches the current goal.
 */
const recallScoped = async (
  db: LobeChatDatabase,
  input: AutonomyLearningInput,
  scope: NonNullable<AutonomyLearningInput['scope']>,
): Promise<string[]> => {
  if (!enabled()) return [];

  const rows = await db
    .select({
      id: autonomyExperiences.id,
      state: autonomyExperiences.state,
      updatedAt: autonomyExperiences.updatedAt,
    })
    .from(autonomyExperiences)
    .where(
      and(
        eq(autonomyExperiences.userId, input.userId),
        workspaceCondition(input.workspaceId),
        eq(autonomyExperiences.agentId, input.agentId),
      ),
    )
    .orderBy(desc(autonomyExperiences.updatedAt))
    .limit(100);

  return rows
    .map(({ id, state: rawState, updatedAt }) => {
      const state = (rawState ?? {}) as Record<string, unknown>;
      return { id, score: matchScore(state, input.goal), state, updatedAt };
    })
    .filter(({ score, state }) => isInScope(state, scope) && score > 0)
    .map((item) => {
      const ageDays = Math.max(0, (Date.now() - item.updatedAt.getTime()) / 86_400_000);
      return { ...item, score: item.score * Math.exp(-ageDays / 365) };
    })
    .sort((left, right) => right.score - left.score)
    .slice(0, MAX_RESULTS)
    .map(({ id, state }) => {
      const version = typeof state.version === 'number' ? state.version : 1;
      const reason = typeof state.reason === 'string' ? state.reason : '';
      const checkpoint = typeof state.checkpoint === 'string' ? state.checkpoint : '';
      const failures = Array.isArray(state.failures)
        ? state.failures.filter((item): item is string => typeof item === 'string')
        : [];
      const resolution = Array.isArray(state.resolution)
        ? state.resolution.filter((item): item is string => typeof item === 'string')
        : Array.isArray(state.hits)
          ? state.hits.filter((item): item is string => typeof item === 'string')
          : [];
      return `Experience ${id} v${version}: ${[reason, checkpoint, ...failures, ...resolution]
        .filter(Boolean)
        .join(' — ')}`.slice(0, MAX_TEXT_LENGTH);
    });
};

export const recall = (db: LobeChatDatabase, input: AutonomyLearningInput) =>
  recallScoped(db, input, { type: 'private' });

export const recallChannel = (
  db: LobeChatDatabase,
  input: AutonomyLearningInput & { channelId: string },
) => recallScoped(db, input, { channelId: input.channelId, reviewed: true, type: 'channel' });

/**
 * Stores a compact, reviewable experience record. Callers invoke this only after the associated
 * execution has reached its learning checkpoint. The execution ID makes retries idempotent.
 */
export const learn = async (db: LobeChatDatabase, input: AutonomyLearnInput): Promise<void> => {
  if (!enabled()) return;

  const learningScope =
    input.scope?.type === 'channel' && input.scope.channelId
      ? {
          channelId: input.scope.channelId,
          reviewed: false,
          type: 'channel',
        }
      : { type: 'private' };
  // Keep procedure, never copy tool arguments or raw output into recalled instructions.
  const steps = input.evidence.flatMap((item) => {
    if (!item || typeof item !== 'object' || !('criterionId' in item)) return [];
    if (item.criterionId === 'text-answer')
      return ['Independently check the answer and match the requested response format.'];
    if (
      !('toolName' in item) ||
      typeof item.toolName !== 'string' ||
      !/^[a-z][a-z0-9_.-]{0,63}$/iu.test(item.toolName)
    )
      return [];
    const actions: Record<string, string> = {
      'goal-delivered': 'Produce the requested result',
      'result-verified': 'Compare the observed result with the requested value',
      'tests-passed': 'Check the requested tests',
      'deployment-verified': 'Verify deployment health',
      'build-passed': 'Verify build success',
    };
    if (typeof item.criterionId !== 'string' || !Object.hasOwn(actions, item.criterionId))
      return [];
    return [`${actions[item.criterionId]} using ${item.toolName}.`];
  });
  const resolution = [
    ...new Set(
      [...steps, ...input.hits]
        .filter((hit) => !hit.startsWith('Experience '))
        .map(sanitize)
        .filter(Boolean),
    ),
  ].slice(0, 12);
  const state: Record<string, unknown> = {
    evidence: input.evidence.slice(0, 20).flatMap((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
      const evidence = item as Record<string, unknown>;
      return [
        {
          ...(typeof evidence.kind === 'string' ? { kind: sanitize(evidence.kind) } : {}),
          ...(typeof evidence.id === 'string' ? { id: sanitize(evidence.id) } : {}),
          ...(typeof evidence.messageId === 'string'
            ? { messageId: sanitize(evidence.messageId) }
            : {}),
          ...(typeof evidence.reference === 'string'
            ? { reference: sanitize(evidence.reference) }
            : {}),
          ...(typeof evidence.criterionId === 'string'
            ? { criterionId: sanitize(evidence.criterionId) }
            : {}),
          ...(typeof evidence.observedAt === 'number' && Number.isFinite(evidence.observedAt)
            ? { observedAt: evidence.observedAt }
            : {}),
          ...(typeof evidence.observedAt === 'string'
            ? { observedAt: sanitize(evidence.observedAt) }
            : {}),
          ...(typeof evidence.source === 'string' ? { source: sanitize(evidence.source) } : {}),
          ...(typeof evidence.verified === 'boolean' ? { verified: evidence.verified } : {}),
        },
      ];
    }),
    ...(learningScope.type === 'private'
      ? {
          checkpoint: input.checkpoint ? sanitize(input.checkpoint) : '',
          failures: [...new Set((input.failures ?? []).map(sanitize).filter(Boolean))].slice(0, 12),
          problem: sanitize(input.goal),
        }
      : {}),
    learningScope,
    resolution,
    reason: sanitize(input.reason),
    reworks: Math.max(0, Math.floor(input.reworks)),
    status: 'active',
    topicId: input.topicId,
    version: input.version,
    feedback: { adopted: 0, corrected: 0, successful: 0, total: 0 },
    verifiedAt: new Date().toISOString(),
  };
  // A lease retry may arrive after a reviewer or consumer updated this row.
  // Execution IDs are immutable. Never overwrite feedback or a revocation.
  await db
    .insert(autonomyExperiences)
    .values({
      agentId: input.agentId,
      id: input.executionId,
      state,
      userId: input.userId,
      workspaceId: input.workspaceId ?? null,
    })
    .onConflictDoNothing({ target: autonomyExperiences.id });
};
