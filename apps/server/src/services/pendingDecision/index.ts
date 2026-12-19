/**
 * P2 首页统一审批中心：服务门面。
 * 组合纯领域逻辑 + 持久化仓库 + 可注入执行器（sandbox_apply 默认未配置执行器时记 unresolved，绝不冒充成功）。
 */
import {
  applyResultEvent,
  type DecideInput,
  decidePending,
  type DecideResult,
  DecisionError,
  decisionKeyFor,
  detailPending,
  type DetailResult,
  generateBatchId,
  getDecisionResult,
  type ImportBatchResult,
  importPendingBatch,
  listPending,
  type ListQuery,
  type ListResult,
  type PendingDecisionState,
  type PendingExecutionRequest,
  type PendingItemPayload,
  previewDecision,
  type PreviewResult,
  recordExecutionResult,
  type RequestContext,
  type ResultEvent,
  type ReviewRecord,
  seedReviewRecord,
  validateBatchEnvelope,
  validateItem,
} from './core';
import type { PendingDecisionRepository } from './repository';

export interface SandboxExecutionOutcome {
  failureReason?: string | null;
  receipt?: Record<string, unknown> | null;
  status: 'succeeded' | 'failed' | 'unresolved';
  summary?: Record<string, unknown> | null;
}

export interface PendingDecisionExecutor {
  execute: (request: PendingExecutionRequest) => Promise<SandboxExecutionOutcome>;
  lookup?: (
    ctx: RequestContext,
    requestId: string,
    domain: string,
    plan: string,
  ) => Promise<Record<string, unknown> | null>;
}

export interface PendingDecisionServiceOptions {
  authority?: (now: Date) => Promise<{
    reviews: Record<string, ReviewRecord>;
    verify: (item: PendingItemPayload) => Promise<boolean>;
  }>;
  clock?: () => Date;
  executor?: PendingDecisionExecutor;
  scope?: string;
  secret: string;
}

export type DecideResponse = DecideResult & {
  receipt?: Record<string, unknown> | null;
  previewId?: string | null;
};

export class PendingDecisionService {
  private readonly secret: string;
  private readonly executor?: PendingDecisionExecutor;
  private readonly clock: () => Date;

  constructor(
    private readonly repository: PendingDecisionRepository,
    private readonly options: PendingDecisionServiceOptions,
  ) {
    if (!options?.secret) throw new Error('PendingDecisionService 需要显式 secret');
    this.secret = options.secret;
    this.executor = options.executor;
    this.clock = options.clock || (() => new Date());
  }

  /** 仅服务端受信导入路径可调用；trusted=false 直接拒绝。 */
  importBatch(rawBatch: unknown, options: { trusted: boolean }): Promise<ImportBatchResult> {
    const now = this.clock();
    return this.repository.runExclusive(async (state) => {
      if (!options?.trusted) {
        throw new DecisionError('FORBIDDEN', '普通前端不可调用批次导入');
      }
      const invalidSources = new Set<number>();
      if (this.options.authority) {
        const batch = validateBatchEnvelope(rawBatch);
        if (batch.withdrawals.some((w) => w.workspaceId !== this.options.scope))
          throw new DecisionError('FORBIDDEN');
        const source = await this.options.authority(now);
        state.reviews = source.reviews;
        for (const [index, raw] of batch.items.entries()) {
          const { item } = validateItem(raw, { reviews: source.reviews, now });
          if (item && !(await source.verify(item).catch(() => false))) invalidSources.add(index);
        }
      }
      return importPendingBatch(state, rawBatch, { now, invalidSources });
    });
  }

  list(context: RequestContext, query: ListQuery = {}): Promise<ListResult> {
    const now = this.clock();
    return this.repository.runExclusive((state) => listPending(state, context, query, now));
  }

  detail(context: RequestContext, id: string): Promise<DetailResult> {
    const now = this.clock();
    return this.repository.runExclusive((state) => detailPending(state, context, id, now));
  }

  private async verify(
    state: PendingDecisionState,
    context: RequestContext,
    id: string,
    optionId?: string,
  ) {
    if (!this.options.authority) return;
    const now = this.clock();
    const { item, status } = detailPending(state, context, id, now);
    if (status === 'expired') throw new DecisionError('EXPIRED', '待决已过期');
    const source = await this.options.authority(now).catch(() => null);
    if (!source || !(await source.verify(item).catch(() => false)))
      throw new DecisionError('SOURCE_CHANGED', '来源、文档或复核已变化，请重新复核');
    if (
      item.options.some((o) => o.id === optionId && o.effect === 'sandbox_apply') &&
      !this.executor
    )
      throw new DecisionError('FORBIDDEN', '隔离执行器未配置');
    state.reviews = source.reviews;
  }

  preview(
    context: RequestContext,
    input: { id: string; expectedRowVersion: number; optionId: string },
  ): Promise<PreviewResult> {
    return this.repository.runExclusive(async (state) => {
      await this.verify(state, context, input.id, input.optionId);
      return previewDecision(state, context, input, this.clock(), this.secret);
    });
  }

  async decide(context: RequestContext, input: DecideInput): Promise<DecideResponse> {
    const outcome = await this.repository.runExclusive(async (state) => {
      if (!state.decisions[decisionKeyFor(context, input.requestId)])
        await this.verify(state, context, input.id, input.optionId);
      return decidePending(state, context, input, this.clock(), this.secret);
    });
    if (!outcome.pendingExecution) {
      const card = await this.repository.runExclusive((state) =>
        getDecisionResult(state, context, input.requestId),
      );
      return {
        ...outcome,
        receipt: card.receipt,
        previewId: card.previewId,
      };
    }

    const executionRequest = outcome.pendingExecution;
    let execution: SandboxExecutionOutcome;
    if (!this.executor) {
      execution = {
        status: 'unresolved',
        failureReason: 'EXECUTOR_NOT_CONFIGURED',
        summary: { message: '隔离副本执行器未配置，结果待确认；不会自动重试执行' },
      };
    } else {
      try {
        if (this.options.authority)
          await this.repository.runExclusive((state) =>
            this.verify(state, context, input.id, input.optionId),
          );
        execution = await this.executor.execute(executionRequest);
      } catch (error) {
        execution = {
          status: error instanceof DecisionError ? 'failed' : 'unresolved',
          failureReason: error instanceof DecisionError ? error.code : 'EXECUTION_UNKNOWN',
        };
      }
    }
    const finishedAt = this.clock();
    await this.repository.runExclusive((state) => {
      recordExecutionResult(
        state,
        {
          requestId: executionRequest.requestId,
          decisionOwnerId: context.userId,
          workspaceId: context.workspaceId,
          executionStatus:
            execution.status === 'succeeded'
              ? 'succeeded'
              : execution.status === 'failed'
                ? 'failed'
                : 'unresolved',
          receipt: execution.receipt ?? null,
          failureReason: execution.failureReason ?? null,
          resultSummary: execution.summary ?? null,
        },
        finishedAt,
      );
    });
    const finalCard = await this.repository.runExclusive((state) =>
      getDecisionResult(state, context, input.requestId),
    );
    return {
      requestId: outcome.requestId,
      proposalId: outcome.proposalId,
      itemKey: outcome.itemKey,
      decisionStatus: finalCard.decisionStatus,
      executionStatus: finalCard.executionStatus,
      failureReason: finalCard.failureReason,
      resultSummary: finalCard.resultSummary,
      rowVersion: outcome.rowVersion,
      existing: false,
      paramsHash: outcome.paramsHash,
      auditRef: outcome.auditRef,
      allowedActions: finalCard.allowedActions,
      receipt: finalCard.receipt,
      previewId: finalCard.previewId,
    };
  }

  async result(context: RequestContext, requestId: string) {
    const lookup = this.executor?.lookup;
    if (lookup) {
      const target = await this.repository.runExclusive((state) => {
        const card = getDecisionResult(state, context, requestId);
        if (!['queued', 'running', 'unresolved'].includes(card.executionStatus)) return;
        const plan = state.items[card.itemKey]?.item.options.find(
          (o) => o.id === card.optionId,
        )?.preconditionVersion;
        if (plan) return { domain: card.domain, plan };
      });
      if (target) {
        const receipt = await lookup(context, requestId, target.domain, target.plan).catch(
          () => null,
        );
        if (receipt)
          await this.repository.runExclusive((state) =>
            recordExecutionResult(
              state,
              {
                requestId,
                workspaceId: context.workspaceId,
                decisionOwnerId: context.userId,
                executionStatus: 'succeeded',
                receipt,
                resultSummary: { status: 'succeeded' },
              },
              this.clock(),
            ),
          );
      }
    }
    return this.repository.runExclusive((state) => getDecisionResult(state, context, requestId));
  }

  /** 回填事件：按 eventId 去重，不重新执行。 */
  applyResultEvent(event: ResultEvent) {
    const now = this.clock();
    return this.repository.runExclusive((state) => applyResultEvent(state, event, now));
  }

  /** 服务端受信种子：登记 CEO 边界复核记录（生产由受信通道写入，不由普通前端调用）。 */
  seedReviewRecords(records: ReviewRecord[]): Promise<void> {
    return this.repository.runExclusive((state) => {
      for (const record of records) seedReviewRecord(state, record);
    });
  }

  /** 仅测试/隔离运维：读取当前结果事件。 */
  inspectResultEvents(): Promise<Record<string, ResultEvent>> {
    return this.repository.runExclusive((state) => ({ ...state.resultEvents }));
  }
}

export { generateBatchId };
