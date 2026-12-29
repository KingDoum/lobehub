import type { z } from 'zod';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { AgentSignalReviewContextModel } from '@/database/models/agentSignal/reviewContext';
import type { LobeChatDatabase } from '@/database/type';
import type { ClaimNightlyReviewTopics } from '@/server/services/agentSignal/services/selfIteration/review/topicQuota';

import { isProviderAccountError } from './providerAccountError';

/** Only generation and validation can be retried. Persistence stays outside this boundary. */
export const generateTopicAnalysis = async <T>(
  schema: z.ZodType<T>,
  generate: (missingCall: boolean, issues?: string[]) => Promise<unknown>,
  options: { claimGenerationRetry?: () => boolean; onValidationError?: (issues: string[]) => void },
): Promise<T> => {
  let retry = false;
  let issues: string[] | undefined;
  while (true) {
    let raw: unknown;
    try {
      raw = await generate(retry && !issues, issues);
    } catch (error) {
      if (
        retry ||
        !(error instanceof Error) ||
        error.name !== 'StructuredOutputError' ||
        error.message !== 'Invalid structured output: no tool calls returned' ||
        isProviderAccountError(error) ||
        !options.claimGenerationRetry?.()
      )
        throw error;
      retry = true;
      continue;
    }
    const result = schema.safeParse(raw);
    if (result.success) return result.data;
    // The topic schema has fixed keys and array indices. Never copy messages or rejected values.
    issues = result.error.issues
      .slice(0, 5)
      .map(({ path, code }) => `${path.join('.') || 'root'} (${code})`);
    options.onValidationError?.(issues);
    if (retry || !options.claimGenerationRetry?.()) throw result.error;
    retry = true;
  }
};

interface NightlyInput {
  agentId: string;
  claim?: ClaimNightlyReviewTopics;
  db: LobeChatDatabase;
  ingest: (input: {
    agentId: string;
    claimGenerationRetry: () => boolean;
    onValidationError: (issues: string[]) => void;
    operationId: string;
    topicId: string;
  }) => Promise<{ ingested: number; reason: string }>;
  localDate?: string;
  operationId: string;
  userId: string;
  windowEnd: Date;
  windowStart: Date;
  workspaceId?: string;
}

// 每轮限制额外调用，避免持续缺失工具调用或校验失败时整批费用翻倍。
const MAX_RETRIES = 3;

export const ingestNightlyTopics = async (input: NightlyInput) => {
  const {
    agentId,
    claim,
    db,
    ingest,
    localDate,
    operationId,
    userId,
    windowEnd,
    windowStart,
    workspaceId,
  } = input;
  const operations = new AgentOperationModel(db, userId, workspaceId);
  // 主任务已结算，独立记录后处理结果，不修改主任务状态或触发重放。
  const record = async (nightlyExpertise: Record<string, unknown>) => {
    try {
      if (await operations.mergeMetadata(operationId, { nightlyExpertise })) return;
    } catch {
      // 诊断写入失败也不能丢失原始结果。
    }
    console.warn('[nightly-expertise] unable to record outcome', { operationId, nightlyExpertise });
  };

  let topicIds: string[];
  let refused = 0;
  let quotaReason: 'exhausted' | 'unavailable' | undefined;
  try {
    const rows = await new AgentSignalReviewContextModel(db, userId, workspaceId).listTopicActivity(
      {
        agentId,
        expertiseOnly: true,
        limit: 100,
        windowEnd,
        windowStart,
      },
    );
    topicIds = rows.flatMap(({ topicId }) => (topicId ? [topicId] : []));
    if (claim && localDate && topicIds.length) {
      const result = await claim({ localDate, topicIds, userId });
      const admitted = new Set(result.admitted);
      const total = topicIds.length;
      topicIds = topicIds.filter((id) => admitted.has(id));
      refused = total - topicIds.length;
      quotaReason = result.reason;
    }
  } catch (error) {
    await record({ stage: 'selection', status: 'failed' });
    throw error;
  }

  let noDomains = false;
  let ingested = 0;
  let succeeded = 0;
  let retries = 0;
  const validationErrors: { topicId: string; issues: string[] }[] = [];
  const failures: { topicId: string; kind: string }[] = [];
  const claimGenerationRetry = () => {
    if (retries >= MAX_RETRIES) return false;
    retries += 1;
    return true;
  };
  for (const topicId of topicIds) {
    try {
      const result = await ingest({
        agentId,
        claimGenerationRetry,
        onValidationError: (issues) => {
          validationErrors.push({ issues, topicId });
        },
        operationId,
        topicId,
      });
      if (result.reason === 'no-domains') {
        noDomains = true;
        break;
      }
      ingested += result.ingested;
      succeeded += 1;
    } catch (error) {
      // 只保留固定错误分类，模型和校验异常可能包含用户原文。
      const account = isProviderAccountError(error);
      const kind = account
        ? 'account'
        : error instanceof Error && ['StructuredOutputError', 'ZodError'].includes(error.name)
          ? error.name
          : 'other';
      failures.push({ kind, topicId });
      if (account) break;
    }
  }
  const failed = failures.length;
  const skipped = refused + topicIds.length - succeeded - failed;
  let status = 'done';
  if (failed || skipped) status = succeeded ? 'partial' : failed ? 'failed' : 'skipped';
  const summary = {
    failed,
    failures,
    ingested,
    noDomains,
    quotaReason,
    refused,
    retries,
    skipped,
    status,
    succeeded,
    validationErrors,
  };
  await record(summary);
  if (failed || quotaReason === 'unavailable')
    console.warn('[nightly-expertise] incomplete', { agentId, operationId, ...summary });
  return { ...summary, reason: 'nightly-review' } as const;
};
