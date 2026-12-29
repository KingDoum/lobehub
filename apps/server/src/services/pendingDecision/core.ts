import { createHmac, timingSafeEqual } from 'node:crypto';

import {
  byId,
  canonicalJson,
  type ConflictRecord,
  type DecisionAction,
  DecisionError,
  decisionKeyFor,
  type DecisionRecord,
  type DecisionStatus,
  type ExecutionStatus,
  type ImportCounts,
  type ImportItemResult,
  P2_PREVIEW_TTL_MS,
  type PendingDecisionState,
  type PendingEffect,
  type PendingItemPayload,
  type PendingItemRecord,
  type PendingOption,
  type PendingOwner,
  type PendingTarget,
  type PendingTargetIndexFiles,
  proposalIdForKey,
  randomId,
  type RequestContext,
  type ReviewRecord,
  sha256Text,
  validateBatchEnvelope,
  validateItem,
} from './contract';
import { recordExecutionResult } from './results';

export * from './contract';
export * from './results';
export function effectiveStatus(item: PendingItemRecord, now: Date): DecisionStatus {
  if (item.decisionStatus === 'pending' && new Date(item.expiresAt).getTime() <= now.getTime()) {
    return 'expired';
  }
  return item.decisionStatus;
}

function ownsItem(item: PendingItemRecord, ctx: RequestContext): boolean {
  return item.item.decisionOwnerId === ctx.userId && item.item.workspaceId === ctx.workspaceId;
}

// ---------------------------------------------------------------------------
// 导入
// ---------------------------------------------------------------------------

export interface ImportBatchResult {
  batchId: string;
  batchTotals: { itemKeys: number; statuses: Record<string, number> };
  conflicts: ConflictRecord[];
  counts: ImportCounts;
  itemResults: ImportItemResult[];
}

export interface ImportOptions {
  allowTrustedImport?: boolean;
  invalidSources?: Set<number>;
  now: Date;
}

export function importPendingBatch(
  state: PendingDecisionState,
  rawBatch: unknown,
  { now, invalidSources }: ImportOptions,
): ImportBatchResult {
  const batch = validateBatchEnvelope(rawBatch);
  const nowIso = now.toISOString();
  const withdrawalDigest = sha256Text(
    canonicalJson(batch.withdrawals.map((w) => canonicalJson(w)).sort()),
  );
  const existingBatch = state.batches[batch.batchId];
  if (existingBatch) {
    if (
      (existingBatch.withdrawalDigest ?? sha256Text('[]')) !== withdrawalDigest ||
      existingBatch.producerName !== batch.producer.name ||
      new Date(existingBatch.generatedAt).getTime() !== new Date(batch.generatedAt).getTime()
    ) {
      throw new DecisionError('BATCH_ID_CONFLICT', '同 batchId 的 producer 或 generatedAt 不一致');
    }
  } else {
    state.batches[batch.batchId] = {
      withdrawalDigest,
      batchId: batch.batchId,
      producerName: batch.producer.name,
      producerVersion: batch.producer.version ?? null,
      generatedAt: batch.generatedAt,
      mode: batch.mode,
      coverage: batch.coverage,
      itemKeys: [],
      itemResults: {},
      lastCounts: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
  }
  const batchRecord = state.batches[batch.batchId];
  const knownKeys = new Set(batchRecord.itemKeys);
  const counts: ImportCounts = {
    received: batch.items.length,
    inserted: 0,
    duplicate: 0,
    conflict: 0,
    rejected: 0,
    staleVersion: 0,
    superseded: 0,
    withdrawalsReceived: batch.withdrawals.length,
    withdrawalsApplied: 0,
    withdrawalsNotMatched: 0,
  };
  const itemResults: ImportItemResult[] = [];
  const newConflicts: ConflictRecord[] = [];

  batch.items.forEach((raw, index) => {
    const validation = validateItem(raw, { reviews: state.reviews, now });
    if (invalidSources?.has(index)) {
      validation.ok = false;
      validation.code = 'SOURCE_CHANGED';
      validation.message = '来源或证据已变化';
    }
    if (!validation.ok || !validation.item) {
      counts.rejected += 1;
      itemResults.push({
        index,
        itemKey: validation.itemKey ?? null,
        status: 'rejected',
        code: validation.code,
        message: validation.message,
      });
      if (validation.itemKey && existingBatch && !knownKeys.has(validation.itemKey)) {
        const last = itemResults.at(-1)!;
        last.code = 'BATCH_ITEM_UNKNOWN';
        last.message = '同一 batchId 不允许出现此前未出现的新条目';
      }
      return;
    }
    const item = validation.item;
    const itemKey = validation.itemKey as string;
    if (existingBatch && !knownKeys.has(itemKey)) {
      counts.rejected += 1;
      itemResults.push({
        index,
        itemKey,
        status: 'rejected',
        code: 'BATCH_ITEM_UNKNOWN',
        message: '同一 batchId 不允许出现此前未出现的新条目',
      });
      return;
    }
    const existing = state.items[itemKey];
    if (existing) {
      if (existing.item.payloadHash === item.payloadHash) {
        counts.duplicate += 1;
        itemResults.push({
          index,
          itemKey,
          status: 'duplicate',
          proposalId: existing.proposalId,
          replayed: true,
        });
        return;
      }
      counts.conflict += 1;
      const conflict: ConflictRecord = {
        itemKey,
        existingHash: existing.item.payloadHash,
        incomingHash: item.payloadHash,
        at: nowIso,
      };
      state.conflicts.push(conflict);
      newConflicts.push(conflict);
      itemResults.push({
        index,
        itemKey,
        status: 'conflict',
        code: 'PAYLOAD_HASH_CONFLICT',
        message: '同键不同 payloadHash，已隔离不覆盖',
        proposalId: existing.proposalId,
      });
      return;
    }
    // 同来源标识的现有版本比较
    const siblings = Object.values(state.items).filter(
      (record) =>
        record.item.workspaceId === item.workspaceId &&
        record.item.decisionOwnerId === item.decisionOwnerId &&
        record.item.sourceType === item.sourceType &&
        record.item.domain === item.domain &&
        record.item.sourceId === item.sourceId &&
        record.decisionStatus !== 'stale_version',
    );
    const highest = siblings.reduce<{ rev: number; pv: number }>(
      (acc, record) => {
        const rev = record.item.sourceRevision;
        const pv = record.item.proposalVersion;
        if (rev > acc.rev || (rev === acc.rev && pv > acc.pv)) return { rev, pv };
        return acc;
      },
      { rev: -1, pv: -1 },
    );
    const isStale =
      highest.rev > item.sourceRevision ||
      (highest.rev === item.sourceRevision && highest.pv > item.proposalVersion);
    const proposalId = proposalIdForKey(itemKey);
    if (isStale) {
      state.items[itemKey] = {
        itemKey,
        proposalId,
        item,
        rowVersion: 1,
        decisionStatus: 'stale_version',
        executionStatus: null,
        decisionKey: null,
        returnReason: null,
        returnTo: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        expiresAt: item.expiresAt,
      };
      counts.staleVersion += 1;
      itemResults.push({ index, itemKey, status: 'stale_version', proposalId });
    } else {
      for (const record of siblings) {
        if (record.decisionStatus === 'pending') {
          record.decisionStatus = 'superseded';
          record.updatedAt = nowIso;
          counts.superseded += 1;
        }
      }
      state.items[itemKey] = {
        itemKey,
        proposalId,
        item,
        rowVersion: 1,
        decisionStatus: 'pending',
        executionStatus: null,
        decisionKey: null,
        returnReason: null,
        returnTo: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        expiresAt: item.expiresAt,
      };
      counts.inserted += 1;
      itemResults.push({ index, itemKey, status: 'inserted', proposalId });
    }
  });

  for (const withdrawal of batch.withdrawals) {
    let matched = false;
    for (const record of Object.values(state.items)) {
      if (
        record.item.workspaceId === withdrawal.workspaceId &&
        record.item.decisionOwnerId === withdrawal.decisionOwnerId &&
        record.item.domain === withdrawal.domain &&
        record.item.proposalVersion === withdrawal.proposalVersion &&
        record.item.sourceType === withdrawal.sourceType &&
        record.item.sourceId === withdrawal.sourceId &&
        record.item.sourceRevision === withdrawal.sourceRevision &&
        record.decisionStatus === 'pending'
      ) {
        record.rowVersion += 1;
        record.decisionStatus = 'withdrawn';
        record.updatedAt = nowIso;
        matched = true;
      }
    }
    if (matched) counts.withdrawalsApplied += 1;
    else counts.withdrawalsNotMatched += 1;
  }

  for (const result of itemResults) {
    if (!result.itemKey) continue;
    if (!batchRecord.itemKeys.includes(result.itemKey)) {
      batchRecord.itemKeys.push(result.itemKey);
    }
    const previous = batchRecord.itemResults[result.itemKey];
    if (!previous) {
      batchRecord.itemResults[result.itemKey] = {
        status: result.status,
        ...(result.code ? { code: result.code } : {}),
      };
    } else if (result.status !== 'duplicate' && result.status !== 'rejected') {
      batchRecord.itemResults[result.itemKey] = {
        status: result.status,
        ...(result.code ? { code: result.code } : {}),
      };
    }
  }
  batchRecord.lastCounts = counts;
  batchRecord.updatedAt = nowIso;
  state.lastSyncedAt = nowIso;

  const statuses: Record<string, number> = {};
  for (const result of Object.values(batchRecord.itemResults)) {
    statuses[result.status] = (statuses[result.status] || 0) + 1;
  }
  return {
    batchId: batch.batchId,
    counts,
    itemResults,
    batchTotals: { itemKeys: batchRecord.itemKeys.length, statuses },
    conflicts: newConflicts,
  };
}

// ---------------------------------------------------------------------------
// 查询
// ---------------------------------------------------------------------------

export interface PendingCard {
  adminHardCondition: string;
  createdAt: string;
  decisionOwnerId: string;
  defaultAction: string;
  domain: string;
  evidenceCount: number;
  expiresAt: string;
  impact: string;
  itemKey: string;
  owner: PendingOwner;
  proposalId: string;
  proposalVersion: number;
  question: string;
  recommendationReason: string;
  recommendedOptionEffect: PendingEffect;
  recommendedOptionId: string;
  recommendedOptionLabel: string;
  rowVersion: number;
  sourceId: string;
  sourceRevision: number;
  sourceType: string;
  status: DecisionStatus;
  workspaceId: string;
}

function recommendedOption(item: PendingItemPayload): PendingOption | undefined {
  return item.options.find((option) => option.id === item.recommendedOptionId);
}

function toCard(record: PendingItemRecord, now: Date): PendingCard {
  const recommended = recommendedOption(record.item);
  return {
    proposalId: record.proposalId,
    itemKey: record.itemKey,
    workspaceId: record.item.workspaceId,
    decisionOwnerId: record.item.decisionOwnerId,
    domain: record.item.domain,
    sourceType: record.item.sourceType,
    sourceId: record.item.sourceId,
    sourceRevision: record.item.sourceRevision,
    proposalVersion: record.item.proposalVersion,
    question: record.item.question,
    adminHardCondition: record.item.adminHardCondition,
    recommendedOptionId: record.item.recommendedOptionId,
    recommendationReason: record.item.recommendationReason,
    impact: record.item.impact,
    defaultAction: record.item.defaultAction,
    recommendedOptionLabel: recommended?.label || '',
    recommendedOptionEffect: recommended?.effect || 'record_only',
    owner: record.item.owner,
    expiresAt: record.item.expiresAt,
    createdAt: record.createdAt,
    rowVersion: record.rowVersion,
    status: effectiveStatus(record, now),
    evidenceCount: record.item.evidenceRefs.length,
  };
}

export interface ListQuery {
  cursor?: string | null;
  limit?: number;
  status?: string | null;
  view?: 'actionable' | 'results' | 'unresolved';
}

export interface ResultCard {
  action: DecisionAction;
  allowedActions: string[];
  createdAt: string;
  decisionStatus: DecisionStatus;
  domain: string;
  effect: PendingEffect | null;
  executionStatus: ExecutionStatus;
  failureReason: string | null;
  itemKey: string;
  optionId: string | null;
  optionLabel: string | null;
  proposalId: string;
  question: string;
  replayCount: number;
  requestId: string;
  resultSummary: Record<string, unknown> | null;
  updatedAt: string;
}

function allowedActionsFor(record: DecisionRecord): string[] {
  if (
    record.executionStatus === 'unresolved' ||
    record.executionStatus === 'queued' ||
    record.executionStatus === 'running'
  ) {
    return ['retry_lookup'];
  }
  if (record.executionStatus === 'failed') return ['retry_lookup'];
  return [];
}

export function toResultCard(record: DecisionRecord): ResultCard {
  return {
    requestId: record.requestId,
    proposalId: record.proposalId,
    itemKey: record.itemKey,
    question: '',
    domain: '',
    action: record.action,
    optionId: record.optionId,
    optionLabel: record.optionLabel,
    effect: record.effect,
    decisionStatus: record.decisionStatus,
    executionStatus: record.executionStatus,
    failureReason: record.failureReason,
    resultSummary: record.resultSummary,
    allowedActions: allowedActionsFor(record),
    replayCount: record.replayCount,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function compareTuple(a: [number, string, string], b: [number, string, string]): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
  if (a[2] === b[2]) return 0;
  return a[2] < b[2] ? -1 : 1;
}

function encodeCursor(tuple: [number, string, string]): string {
  return Buffer.from(JSON.stringify(tuple), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): [number, string, string] {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      Array.isArray(parsed) &&
      parsed.length === 3 &&
      typeof parsed[0] === 'number' &&
      typeof parsed[1] === 'string' &&
      typeof parsed[2] === 'string'
    ) {
      return parsed as [number, string, string];
    }
  } catch {
    // fallthrough
  }
  throw new DecisionError('VALIDATION_FAILED', 'cursor 非法');
}

export interface ListResult {
  actionableCount: number;
  duplicateCount: number;
  items: (PendingCard | ResultCard)[];
  lastSyncedAt: string | null;
  nextCursor: string | null;
  resultCount: number;
  unresolvedCount: number;
  view: 'actionable' | 'results' | 'unresolved';
}

export function listPending(
  state: PendingDecisionState,
  ctx: RequestContext,
  query: ListQuery,
  now: Date,
): ListResult {
  if (!ctx?.userId || !ctx?.workspaceId) throw new DecisionError('UNAUTHENTICATED');
  const view = query.view || 'actionable';
  const limit = Math.min(Math.max(Number(query.limit) || 10, 1), 50);
  const owned = Object.values(state.items).filter((record) => ownsItem(record, ctx));
  const ownedDecisions = Object.values(state.decisions).filter(
    (record) => record.decisionOwnerId === ctx.userId && record.workspaceId === ctx.workspaceId,
  );
  const actionable = owned
    .filter((record) => effectiveStatus(record, now) === 'pending')
    .sort((a, b) =>
      compareTuple(
        [new Date(a.expiresAt).getTime(), a.createdAt, a.proposalId],
        [new Date(b.expiresAt).getTime(), b.createdAt, b.proposalId],
      ),
    );
  const unresolvedDecisions = ownedDecisions.filter((record) =>
    ['queued', 'running', 'unresolved'].includes(record.executionStatus),
  );
  const duplicateCount = ownedDecisions.reduce((sum, record) => sum + record.replayCount, 0);

  if (view === 'results' || view === 'unresolved') {
    let records = ownedDecisions;
    if (view === 'unresolved') {
      records = unresolvedDecisions;
    }
    if (query.status) records = records.filter((record) => record.decisionStatus === query.status);
    records = [...records].sort((a, b) => {
      const ka = [new Date(a.updatedAt).getTime(), a.requestId, a.requestId];
      const kb = [new Date(b.updatedAt).getTime(), b.requestId, b.requestId];
      return compareTuple(kb as [number, string, string], ka as [number, string, string]);
    });
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    const filtered = records.filter((record) => {
      if (!cursor) return true;
      const tuple: [number, string, string] = [
        new Date(record.updatedAt).getTime(),
        record.requestId,
        record.requestId,
      ];
      return compareTuple(tuple, cursor) < 0;
    });
    const page = filtered.slice(0, limit);
    const last = page.at(-1);
    return {
      view,
      items: page.map((record) => {
        const card = toResultCard(record);
        const item = Object.values(state.items).find((entry) => entry.itemKey === record.itemKey);
        card.question = item?.item.question || '';
        card.domain = item?.item.domain || '';
        return card;
      }),
      actionableCount: actionable.length,
      resultCount: ownedDecisions.length,
      unresolvedCount: unresolvedDecisions.length,
      duplicateCount,
      nextCursor:
        filtered.length > limit && last
          ? encodeCursor([new Date(last.updatedAt).getTime(), last.requestId, last.requestId])
          : null,
      lastSyncedAt: state.lastSyncedAt,
    };
  }

  let cards = actionable.map((record) => toCard(record, now));
  if (query.status) cards = cards.filter((card) => card.status === query.status);
  const cursor = query.cursor ? decodeCursor(query.cursor) : null;
  const filtered = cards.filter((card) => {
    if (!cursor) return true;
    const tuple: [number, string, string] = [
      new Date(card.expiresAt).getTime(),
      card.createdAt,
      card.proposalId,
    ];
    return compareTuple(tuple, cursor) > 0;
  });
  const page = filtered.slice(0, limit);
  const last = page.at(-1);
  return {
    view: 'actionable',
    items: page,
    actionableCount: actionable.length,
    resultCount: ownedDecisions.length,
    unresolvedCount: unresolvedDecisions.length,
    duplicateCount,
    nextCursor:
      filtered.length > limit && last
        ? encodeCursor([new Date(last.expiresAt).getTime(), last.createdAt, last.proposalId])
        : null,
    lastSyncedAt: state.lastSyncedAt,
  };
}

export interface DetailResult {
  decisions: ResultCard[];
  executionStatus: ExecutionStatus | null;
  isCurrent: boolean;
  item: PendingItemPayload;
  itemKey: string;
  payloadHash: string;
  proposalId: string;
  returnReason: string | null;
  returnTo: string | null;
  rowVersion: number;
  status: DecisionStatus;
}

export function detailPending(
  state: PendingDecisionState,
  ctx: RequestContext,
  id: string,
  now: Date,
): DetailResult {
  if (!ctx?.userId || !ctx?.workspaceId) throw new DecisionError('UNAUTHENTICATED');
  const record = Object.values(state.items).find(
    (entry) => entry.proposalId === id && ownsItem(entry, ctx),
  );
  if (!record) throw new DecisionError('NOT_FOUND', '待决不存在');
  const status = effectiveStatus(record, now);
  const decisions = Object.values(state.decisions)
    .filter((entry) => entry.itemKey === record.itemKey && entry.decisionOwnerId === ctx.userId)
    .map((entry) => {
      const card = toResultCard(entry);
      card.question = record.item.question;
      card.domain = record.item.domain;
      return card;
    });
  return {
    proposalId: record.proposalId,
    itemKey: record.itemKey,
    status,
    rowVersion: record.rowVersion,
    payloadHash: record.item.payloadHash,
    item: record.item,
    returnReason: record.returnReason,
    returnTo: record.returnTo,
    executionStatus: record.executionStatus,
    decisions,
    isCurrent: status === 'pending',
  };
}

// ---------------------------------------------------------------------------
// 预览令牌
// ---------------------------------------------------------------------------

interface PreviewTokenPayload {
  evidenceDigest: string;
  expiresAt: string;
  optionId: string;
  payloadHash: string;
  previewId: string;
  proposalId: string;
  rowVersion: number;
  userId: string;
  workspaceId: string;
}

function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export function createPreviewToken(secret: string, payload: PreviewTokenPayload): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${sign(secret, body)}`;
}

export function verifyPreviewToken(secret: string, token: string): PreviewTokenPayload {
  const [body, signature] = String(token || '').split('.');
  if (!body || !signature) throw new DecisionError('PREVIEW_INVALID', '确认凭据格式错误');
  const expected = sign(secret, body);
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    throw new DecisionError('PREVIEW_INVALID', '确认凭据签名不匹配');
  }
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as PreviewTokenPayload;
  } catch {
    throw new DecisionError('PREVIEW_INVALID', '确认凭据无法解析');
  }
}

function evidenceDigestOf(item: PendingItemPayload): string {
  return sha256Text(
    canonicalJson(
      [...item.evidenceRefs].sort(byId).map((ref) => ({
        id: ref.id,
        kind: ref.kind,
        docPath: ref.docPath,
        section: ref.section,
        docHash: ref.docHash,
        reviewedAt: new Date(ref.reviewedAt).toISOString(),
        sourceLocator: ref.sourceLocator,
      })),
    ),
  );
}

export interface PreviewResult {
  confirmationToken: string;
  expiresAt: string;
  optionId: string;
  payloadHash: string;
  previewId: string;
  rowVersion: number;
  summary: {
    effect: PendingEffect;
    optionId: string;
    optionLabel: string;
    willChange: string[];
    willNotChange: string[];
    executor: string | null;
    recovery: string;
    target: PendingTarget;
    beforePayloadHash: string;
  };
}

export function previewDecision(
  state: PendingDecisionState,
  ctx: RequestContext,
  input: { id: string; expectedRowVersion: number; optionId: string },
  now: Date,
  secret: string,
): PreviewResult {
  if (!ctx?.userId || !ctx?.workspaceId) throw new DecisionError('UNAUTHENTICATED');
  const record = Object.values(state.items).find(
    (entry) => entry.proposalId === input.id && ownsItem(entry, ctx),
  );
  if (!record) throw new DecisionError('NOT_FOUND', '待决不存在');
  const status = effectiveStatus(record, now);
  if (status === 'expired') throw new DecisionError('EXPIRED', '待决已过期');
  if (status !== 'pending') throw new DecisionError('ROW_VERSION_CONFLICT', `当前状态为 ${status}`);
  if (record.rowVersion !== Number(input.expectedRowVersion)) {
    throw new DecisionError('ROW_VERSION_CONFLICT', `行版本已变化：当前 ${record.rowVersion}`, {
      currentRowVersion: record.rowVersion,
      status,
    });
  }
  if (!validateItem(record.item, { reviews: state.reviews, now }).ok)
    throw new DecisionError('SOURCE_CHANGED', '需重新复核');
  const option = record.item.options.find((entry) => entry.id === input.optionId);
  if (!option) throw new DecisionError('VALIDATION_FAILED', '选项不存在');
  const expiresAt = new Date(now.getTime() + P2_PREVIEW_TTL_MS).toISOString();
  const previewId = `pv:${sha256Text(
    `${ctx.userId}|${ctx.workspaceId}|${record.proposalId}|${record.rowVersion}|${option.id}|${now.toISOString()}`,
  ).slice(0, 16)}`;
  const token = createPreviewToken(secret, {
    previewId,
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
    proposalId: record.proposalId,
    rowVersion: record.rowVersion,
    optionId: option.id,
    payloadHash: record.item.payloadHash,
    evidenceDigest: evidenceDigestOf(record.item),
    expiresAt,
  });
  const willChange =
    option.effect === 'record_only'
      ? ['仅记录裁定；不修改知识正文、生产环境、权限、成本或缺口状态']
      : [
          `仅在隔离测试副本重建单域索引：${(option.target as PendingTargetIndexFiles).paths.join('、')}`,
          `执行动作：${option.allowedActions.join('、')}`,
        ];
  return {
    previewId,
    confirmationToken: token,
    expiresAt,
    optionId: option.id,
    rowVersion: record.rowVersion,
    payloadHash: record.item.payloadHash,
    summary: {
      effect: option.effect,
      optionId: option.id,
      optionLabel: option.label,
      willChange,
      willNotChange: ['知识正文', '生产环境', '权限与成本', '缺口状态'],
      executor: option.executor,
      recovery: option.recovery,
      target: option.target,
      beforePayloadHash: record.item.payloadHash,
    },
  };
}

// ---------------------------------------------------------------------------
// 决策
// ---------------------------------------------------------------------------

export interface DecideInput {
  action: DecisionAction;
  confirmationToken?: string;
  expectedRowVersion: number;
  id: string;
  optionId?: string;
  requestId: string;
  returnReason?: string;
  returnTo?: string;
}

export interface PendingExecutionRequest {
  allowedActions: string[];
  decisionOwnerId: string;
  domain: string;
  effect: PendingEffect;
  executor: string;
  itemKey: string;
  optionId: string;
  preconditionVersion: string | null;
  proposalId: string;
  requestId: string;
  target: PendingTarget;
  workspaceId: string;
}

export interface DecideResult {
  allowedActions: string[];
  auditRef: string;
  decisionStatus: DecisionStatus;
  executionStatus: ExecutionStatus | null;
  existing: boolean;
  failureReason: string | null;
  itemKey: string;
  paramsHash: string;
  pendingExecution?: PendingExecutionRequest;
  proposalId: string;
  receipt?: Record<string, unknown> | null;
  requestId: string;
  resultSummary: Record<string, unknown> | null;
  rowVersion: number;
}

function paramsHashOf(input: DecideInput): string {
  return sha256Text(
    canonicalJson({
      id: input.id,
      action: input.action,
      expectedRowVersion: input.expectedRowVersion,
      requestId: input.requestId,
      optionId: input.optionId ?? null,
      confirmationToken: input.confirmationToken ?? null,
      returnReason: input.returnReason ?? null,
      returnTo: input.returnTo ?? null,
    }),
  );
}

function decideResultFromRecord(record: DecisionRecord, existing: boolean): DecideResult {
  return {
    requestId: record.requestId,
    proposalId: record.proposalId,
    itemKey: record.itemKey,
    decisionStatus: record.decisionStatus,
    executionStatus: record.executionStatus,
    failureReason: record.failureReason,
    resultSummary: record.resultSummary,
    rowVersion: 0,
    existing,
    paramsHash: record.paramsHash,
    auditRef: record.auditRef,
    allowedActions: allowedActionsFor(record),
  };
}

export function decidePending(
  state: PendingDecisionState,
  ctx: RequestContext,
  input: DecideInput,
  now: Date,
  secret: string,
): DecideResult {
  if (!ctx?.userId || !ctx?.workspaceId) throw new DecisionError('UNAUTHENTICATED');
  if (!input?.requestId || !input.requestId.trim()) {
    throw new DecisionError('VALIDATION_FAILED', 'requestId 不能为空');
  }
  if (!['approve', 'reject', 'return'].includes(input.action)) {
    throw new DecisionError('VALIDATION_FAILED', 'action 必须为 approve、reject 或 return');
  }
  const paramsHash = paramsHashOf(input);
  const key = decisionKeyFor(ctx, input.requestId);
  const existing = state.decisions[key];
  if (existing) {
    if (existing.paramsHash !== paramsHash) {
      throw new DecisionError('REQUEST_ID_CONFLICT', '同 requestId 参数不一致');
    }
    existing.replayCount += 1;
    existing.updatedAt = now.toISOString();
    const card = decideResultFromRecord(existing, true);
    const item = state.items[existing.itemKey];
    card.rowVersion = item?.rowVersion ?? 0;
    return card;
  }
  const record = Object.values(state.items).find(
    (entry) => entry.proposalId === input.id && ownsItem(entry, ctx),
  );
  if (!record) throw new DecisionError('NOT_FOUND', '待决不存在');
  const status = effectiveStatus(record, now);
  if (status === 'expired') throw new DecisionError('EXPIRED', '待决已过期，拒绝提交');
  if (status !== 'pending') {
    throw new DecisionError('ROW_VERSION_CONFLICT', `当前状态为 ${status}，不可再决定`, {
      currentRowVersion: record.rowVersion,
      status,
    });
  }
  if (record.rowVersion !== Number(input.expectedRowVersion)) {
    throw new DecisionError('ROW_VERSION_CONFLICT', `行版本已变化：当前 ${record.rowVersion}`, {
      currentRowVersion: record.rowVersion,
      status,
    });
  }

  if (!validateItem(record.item, { reviews: state.reviews, now }).ok)
    throw new DecisionError('SOURCE_CHANGED', '需重新复核');

  let option: PendingOption | null = null;
  let decisionStatus: DecisionStatus;
  let executionStatus: ExecutionStatus;
  let resultSummary: Record<string, unknown>;
  let pendingExecution: PendingExecutionRequest | undefined;
  let previewId: string | null = null;
  const failureReason: string | null = null;

  if (input.action === 'approve') {
    if (!input.optionId || !input.confirmationToken) {
      throw new DecisionError('PREVIEW_INVALID', '批准必须带选项与确认凭据');
    }
    const tokenPayload = verifyPreviewToken(secret, input.confirmationToken);
    if (new Date(tokenPayload.expiresAt).getTime() <= now.getTime()) {
      throw new DecisionError('PREVIEW_EXPIRED', '确认凭据已过期，请重新预览');
    }
    if (
      tokenPayload.userId !== ctx.userId ||
      tokenPayload.workspaceId !== ctx.workspaceId ||
      tokenPayload.proposalId !== record.proposalId ||
      tokenPayload.rowVersion !== record.rowVersion ||
      tokenPayload.optionId !== input.optionId ||
      tokenPayload.payloadHash !== record.item.payloadHash ||
      tokenPayload.evidenceDigest !== evidenceDigestOf(record.item)
    ) {
      throw new DecisionError('PREVIEW_INVALID', '确认凭据与当前条目/版本/证据不一致，请重新预览');
    }
    option = record.item.options.find((entry) => entry.id === input.optionId) || null;
    if (!option) throw new DecisionError('VALIDATION_FAILED', '选项不存在');
    previewId = tokenPayload.previewId;
    decisionStatus = 'approved';
    if (option.effect === 'record_only') {
      executionStatus = 'not_required';
      resultSummary = { message: '裁定已记录，待域主处理', effect: 'record_only' };
    } else {
      executionStatus = 'queued';
      resultSummary = { message: '已进入隔离测试副本执行队列', effect: 'sandbox_apply' };
      pendingExecution = {
        requestId: input.requestId,
        proposalId: record.proposalId,
        itemKey: record.itemKey,
        decisionOwnerId: ctx.userId,
        workspaceId: ctx.workspaceId,
        domain: record.item.domain,
        optionId: option.id,
        effect: option.effect,
        executor: option.executor || '',
        preconditionVersion: option.preconditionVersion,
        allowedActions: [...option.allowedActions],
        target: option.target,
      };
    }
  } else if (input.action === 'reject') {
    decisionStatus = 'rejected';
    executionStatus = 'not_required';
    resultSummary = { message: '已拒绝，本版终止，不关闭缺口、不执行' };
  } else {
    if (!input.returnReason || !input.returnReason.trim()) {
      throw new DecisionError('VALIDATION_FAILED', '退回必须填写缺项');
    }
    decisionStatus = 'returned';
    executionStatus = 'not_required';
    record.returnReason = input.returnReason.trim();
    record.returnTo = input.returnTo?.trim() || record.item.owner.id || record.item.owner.role;
    resultSummary = {
      message: '已退回补证，补齐后出新 proposalVersion',
      returnReason: record.returnReason,
      returnTo: record.returnTo,
    };
  }

  const nowIso = now.toISOString();
  const auditRef = `audit:p2:${sha256Text(`${ctx.workspaceId}|${ctx.userId}|${input.requestId}`).slice(0, 16)}`;
  const decision: DecisionRecord = {
    key,
    requestId: input.requestId,
    decisionOwnerId: ctx.userId,
    workspaceId: ctx.workspaceId,
    proposalId: record.proposalId,
    itemKey: record.itemKey,
    action: input.action,
    optionId: option?.id ?? null,
    optionLabel: option?.label ?? null,
    effect: option?.effect ?? null,
    paramsHash,
    decisionStatus,
    executionStatus,
    failureReason,
    resultSummary,
    receipt: null,
    auditRef,
    returnReason: record.returnReason,
    returnTo: record.returnTo,
    previewId,
    replayCount: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  state.decisions[key] = decision;
  record.decisionStatus = decisionStatus;
  record.executionStatus = executionStatus;
  record.rowVersion += 1;
  record.decisionKey = key;
  record.updatedAt = nowIso;

  if (!pendingExecution) recordExecutionResult(state, decision, now);
  const result: DecideResult = {
    requestId: input.requestId,
    proposalId: record.proposalId,
    itemKey: record.itemKey,
    decisionStatus,
    executionStatus,
    failureReason,
    resultSummary,
    rowVersion: record.rowVersion,
    existing: false,
    paramsHash,
    auditRef,
    allowedActions: allowedActionsFor(decision),
    ...(pendingExecution ? { pendingExecution } : {}),
  };
  return result;
}

// ---------------------------------------------------------------------------
// 执行结果 / 回填事件
// ---------------------------------------------------------------------------

export function getDecisionResult(
  state: PendingDecisionState,
  ctx: RequestContext,
  requestId: string,
): ResultCard & {
  receipt: Record<string, unknown> | null;
  auditRef: string;
  previewId: string | null;
  existing: boolean;
} {
  if (!ctx?.userId || !ctx?.workspaceId) throw new DecisionError('UNAUTHENTICATED');
  const key = decisionKeyFor(ctx, requestId);
  const record = state.decisions[key];
  if (!record) throw new DecisionError('NOT_FOUND', '结果不存在');
  const card = toResultCard(record);
  const item = state.items[record.itemKey];
  card.question = item?.item.question || '';
  card.domain = item?.item.domain || '';
  return {
    ...card,
    receipt: record.receipt,
    auditRef: record.auditRef,
    previewId: record.previewId,
    existing: false,
  };
}

export function seedReviewRecord(state: PendingDecisionState, record: ReviewRecord): void {
  state.reviews[record.reviewId] = { ...record };
}

export function generateBatchId(producer: string): string {
  return `${producer}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
}

export function makeEmptyResultAllowedActions(): string[] {
  return [];
}

export function createRequestId(prefix = 'req'): string {
  return randomId(prefix);
}
