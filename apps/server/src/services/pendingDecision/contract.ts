/**
 * P2 首页统一审批中心：纯领域逻辑（批次导入、鉴权查询、预览令牌、决策/执行、结果事件）。
 * 不依赖数据库/框架；持久化由 PendingDecisionRepository 注入。
 * 契约见 `ai-work-space/p2p3-batch2/contract/p2p3-contract-v1.md` + `calibration-v1.0.md`。
 */
import { createHash } from 'node:crypto';

export const P2_BATCH_SCHEMA_VERSION = 'p2-batch/v1';
export const P2_ADMIN_HARD_CONDITIONS = [
  'business_caliber',
  'permission_cost_promise',
  'cross_domain_tradeoff',
  'admin_only_resource',
  'irreversible_high_rollback',
] as const;
export type AdminHardCondition = (typeof P2_ADMIN_HARD_CONDITIONS)[number];

export const P2_SOURCE_TYPES = ['kb_gap', 'governance_finding'] as const;
export type PendingSourceType = (typeof P2_SOURCE_TYPES)[number];

export const P2_EFFECTS = ['record_only', 'sandbox_apply'] as const;
export type PendingEffect = (typeof P2_EFFECTS)[number];
export const P2_SANDBOX_ALLOWED_ACTIONS = ['reindex_domain_index'] as const;
export const P2_PREVIEW_TTL_MS = 120_000;
export const P2_EVIDENCE_MAX = 10;
export const P2_OPTION_MIN = 2;
export const P2_OPTION_MAX = 3;
const PLACEHOLDER_TEXT = /^(?:待补充|待定|待确认|待填|placeholder|tbd|todo|n\/a|无|—|-)$/i;
const PLACEHOLDER_SNIPPET = /^(?:待补充|待定|待确认|待填|placeholder|tbd|todo)$/i;

export type DecisionAction = 'approve' | 'reject' | 'return';
export type DecisionStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'returned'
  | 'expired'
  | 'withdrawn'
  | 'superseded'
  | 'stale_version';
export type ExecutionStatus =
  'not_required' | 'queued' | 'running' | 'succeeded' | 'failed' | 'unresolved';

export interface PendingTargetNone {
  kind: 'none';
}
export interface PendingTargetIndexFiles {
  domain: string;
  kind: 'index_files';
  paths: string[];
  scope: 'isolated_sandbox';
}
export type PendingTarget = PendingTargetNone | PendingTargetIndexFiles;

export interface PendingOption {
  affectedObjects: string[];
  allowedActions: string[];
  effect: PendingEffect;
  executor: string | null;
  id: string;
  impact: string;
  label: string;
  preconditionVersion: string | null;
  recovery: string;
  target: PendingTarget;
}

export interface PendingEvidenceRef {
  docHash: string | null;
  docPath: string | null;
  domain: string | null;
  excerpt: string | null;
  id: string;
  kind: 'doc' | 'ledger' | 'audit' | 'review';
  reviewedAt: string;
  section: string | null;
  sourceLocator: string;
}

export interface PendingReviewRef {
  boundaryVersion: string;
  decision: 'boundary_confirmed';
  reviewedAt: string;
  reviewerId: string;
  reviewerRole: 'ceo';
  reviewId: string;
  sourceId: string;
  sourceRevision: number;
  sourceType: string;
}

export interface PendingOwner {
  id: string | null;
  label: string;
  role: string;
}

export interface PendingItemPayload {
  adminHardCondition: AdminHardCondition;
  decisionOwnerId: string;
  defaultAction: string;
  domain: string;
  evidenceRefs: PendingEvidenceRef[];
  expiresAt: string;
  impact: string;
  options: PendingOption[];
  owner: PendingOwner;
  payloadHash: string;
  proposalVersion: number;
  question: string;
  recommendationReason: string;
  recommendedOptionId: string;
  reviewRef: PendingReviewRef;
  sourceId: string;
  sourceRevision: number;
  sourceType: PendingSourceType;
  workspaceId: string;
}

export interface BatchWithdrawal {
  decisionOwnerId: string;
  domain: string;
  proposalVersion: number;
  sourceId: string;
  sourceRevision: number;
  sourceType: string;
  workspaceId: string;
}

export interface PendingBatchEnvelope {
  batchId: string;
  coverage: { domains: string[]; complete: boolean; note?: string };
  errors: { code?: string; message: string }[];
  generatedAt: string;
  items: unknown[];
  mode: 'full' | 'incremental';
  producer: { name: string; version?: string };
  schemaVersion: string;
  withdrawals: BatchWithdrawal[];
}

export interface ImportCounts {
  conflict: number;
  duplicate: number;
  inserted: number;
  received: number;
  rejected: number;
  staleVersion: number;
  superseded: number;
  withdrawalsApplied: number;
  withdrawalsNotMatched: number;
  withdrawalsReceived: number;
}

export interface ImportItemResult {
  code?: string;
  index: number;
  itemKey: string | null;
  message?: string;
  proposalId?: string;
  replayed?: boolean;
  status: 'inserted' | 'duplicate' | 'conflict' | 'rejected' | 'stale_version';
}

export interface PendingItemRecord {
  createdAt: string;
  decisionKey: string | null;
  decisionStatus: DecisionStatus;
  executionStatus: ExecutionStatus | null;
  expiresAt: string;
  item: PendingItemPayload;
  itemKey: string;
  proposalId: string;
  returnReason: string | null;
  returnTo: string | null;
  rowVersion: number;
  updatedAt: string;
}

export interface ReviewRecord extends PendingReviewRef {
  adminHardCondition?: AdminHardCondition;
  expiresAt?: string | null;
  revokedAt?: string | null;
}

export interface DecisionRecord {
  action: DecisionAction;
  auditRef: string;
  createdAt: string;
  decisionOwnerId: string;
  decisionStatus: DecisionStatus;
  effect: PendingEffect | null;
  executionStatus: ExecutionStatus;
  failureReason: string | null;
  itemKey: string;
  key: string;
  optionId: string | null;
  optionLabel: string | null;
  paramsHash: string;
  previewId: string | null;
  proposalId: string;
  receipt: Record<string, unknown> | null;
  replayCount: number;
  requestId: string;
  resultSummary: Record<string, unknown> | null;
  returnReason: string | null;
  returnTo: string | null;
  updatedAt: string;
  workspaceId: string;
}

export interface BatchRecord {
  batchId: string;
  coverage: PendingBatchEnvelope['coverage'];
  createdAt: string;
  generatedAt: string;
  itemKeys: string[];
  itemResults: Record<string, { status: string; code?: string }>;
  lastCounts: ImportCounts | null;
  mode: 'full' | 'incremental';
  producerName: string;
  producerVersion: string | null;
  updatedAt: string;
  withdrawalDigest?: string;
}

export interface ResultEvent {
  auditRef: string;
  decisionOwnerId?: string;
  decisionStatus: DecisionStatus;
  domain?: string;
  eventId: string;
  executionStatus: ExecutionStatus;
  handledAt: string;
  handledBy: string;
  proposalId: string;
  proposalVersion: number;
  receivedAt: string;
  requestId?: string;
  selectedOptionId: string | null;
  sourceId: string;
  sourceRevision: number;
  sourceType: string;
  workspaceId?: string;
}

export interface ConflictRecord {
  at: string;
  existingHash: string;
  incomingHash: string;
  itemKey: string;
}

export interface PendingDecisionState {
  batches: Record<string, BatchRecord>;
  conflicts: ConflictRecord[];
  decisions: Record<string, DecisionRecord>;
  items: Record<string, PendingItemRecord>;
  lastSyncedAt: string | null;
  resultEvents: Record<string, ResultEvent>;
  reviews: Record<string, ReviewRecord>;
  schemaVersion: 1;
}

export function createEmptyState(): PendingDecisionState {
  return {
    schemaVersion: 1,
    batches: {},
    items: {},
    decisions: {},
    reviews: {},
    conflicts: [],
    resultEvents: {},
    lastSyncedAt: null,
  };
}

export class DecisionError extends Error {
  code: string;
  details?: unknown;

  constructor(code: string, message?: string, details?: unknown) {
    super(message || code);
    this.name = 'DecisionError';
    this.code = code;
    this.details = details;
  }
}

export interface RequestContext {
  userId: string;
  /** `personal:<userId>` 或 `workspace:<workspaceId>` */
  workspaceId: string;
}

// ---------------------------------------------------------------------------
// canonical payloadHash（与共享 contract/payload-canonical.mjs 逐字节一致）
// ---------------------------------------------------------------------------

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

export function sha256Text(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function normTimeOrThrow(value: unknown, label: string): string {
  const text = String(value ?? '');
  if (!text || !/(?:Z|[+-]\d{2}:\d{2})$/.test(text)) {
    throw new DecisionError('VALIDATION_FAILED', `${label} 必须带时区`);
  }
  const date = new Date(text);
  if (Number.isNaN(date.getTime()))
    throw new DecisionError('VALIDATION_FAILED', `${label} 不是合法时间`);
  return date.toISOString();
}

function normOption(option: PendingOption) {
  return {
    id: String(option.id ?? ''),
    label: String(option.label ?? ''),
    impact: String(option.impact ?? ''),
    effect: String(option.effect ?? ''),
    target: option.target ?? null,
    allowedActions: [...(option.allowedActions ?? [])].map(String),
    affectedObjects: [...(option.affectedObjects ?? [])].map(String),
    preconditionVersion: option.preconditionVersion ?? null,
    executor: option.executor ?? null,
    recovery: String(option.recovery ?? ''),
  };
}

function normEvidence(ref: PendingEvidenceRef) {
  return {
    id: String(ref.id ?? ''),
    kind: String(ref.kind ?? ''),
    domain: ref.domain ?? null,
    docPath: ref.docPath ?? null,
    section: ref.section ?? null,
    docHash: ref.docHash ?? null,
    reviewedAt: normTimeOrThrow(ref.reviewedAt, `evidence ${ref.id}.reviewedAt`),
    excerpt: ref.excerpt ?? null,
    sourceLocator: String(ref.sourceLocator ?? ''),
  };
}

export const byId = (a: { id: string }, b: { id: string }) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

export function normalizePayload(item: PendingItemPayload) {
  return {
    question: String(item.question ?? ''),
    adminHardCondition: String(item.adminHardCondition ?? ''),
    options: [...(item.options ?? [])].map(normOption).sort(byId),
    recommendedOptionId: String(item.recommendedOptionId ?? ''),
    impact: String(item.impact ?? ''),
    defaultAction: String(item.defaultAction ?? ''),
    expiresAt: normTimeOrThrow(item.expiresAt, 'expiresAt'),
    evidenceRefs: [...(item.evidenceRefs ?? [])].map(normEvidence).sort(byId),
  };
}

export function computePayloadHash(item: PendingItemPayload): string {
  return sha256Text(canonicalJson(normalizePayload(item)));
}

export function itemKeyFor(
  item: Pick<
    PendingItemPayload,
    | 'workspaceId'
    | 'decisionOwnerId'
    | 'sourceType'
    | 'domain'
    | 'sourceId'
    | 'sourceRevision'
    | 'proposalVersion'
  >,
): string {
  return sha256Text(
    [
      item.workspaceId,
      item.decisionOwnerId,
      item.sourceType,
      item.domain,
      item.sourceId,
      item.sourceRevision,
      item.proposalVersion,
    ].join('|'),
  );
}

export function proposalIdForKey(itemKey: string): string {
  return `pdp:${itemKey.slice(0, 24)}`;
}

export function randomId(prefix: string): string {
  return `${prefix}:${sha256Text(`${Date.now()}-${Math.random()}-${process.hrtime.bigint()}`).slice(0, 16)}`;
}

// ---------------------------------------------------------------------------
// 校验
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new DecisionError('VALIDATION_FAILED', `${label} 不能为空`);
  }
  return value;
}

function isPlaceholder(value: string): boolean {
  const trimmed = value.trim();
  return PLACEHOLDER_TEXT.test(trimmed) || PLACEHOLDER_SNIPPET.test(trimmed);
}

function validateOption(raw: unknown, itemDomain: string): PendingOption {
  if (!isRecord(raw)) throw new DecisionError('VALIDATION_FAILED', '选项必须是对象');
  const option = raw as unknown as PendingOption;
  const id = requireString(option.id, 'options[].id');
  const label = requireString(option.label, 'options[].label');
  const impact = requireString(option.impact, 'options[].impact');
  const effect = String(option.effect ?? '');
  if (effect !== 'record_only' && effect !== 'sandbox_apply') {
    throw new DecisionError('UNKNOWN_OPTION_EFFECT', `未知 effect：${effect}`);
  }
  const allowedActions = Array.isArray(option.allowedActions)
    ? option.allowedActions.map(String)
    : [];
  const affectedObjects = Array.isArray(option.affectedObjects)
    ? option.affectedObjects.map(String)
    : [];
  const recovery = String(option.recovery ?? '');
  if (!recovery.trim()) throw new DecisionError('VALIDATION_FAILED', 'options[].recovery 不能为空');
  const target = option.target;
  if (effect === 'record_only') {
    if (!isRecord(target) || target.kind !== 'none') {
      throw new DecisionError('VALIDATION_FAILED', 'record_only 的 target 必须为 {kind:"none"}');
    }
    if (allowedActions.length) {
      throw new DecisionError('VALIDATION_FAILED', 'record_only 不允许 allowedActions');
    }
    if (option.executor !== null && option.executor !== undefined) {
      throw new DecisionError('VALIDATION_FAILED', 'record_only 的 executor 必须为 null');
    }
    return {
      id,
      label,
      impact,
      effect,
      target: { kind: 'none' },
      allowedActions: [],
      affectedObjects,
      preconditionVersion: option.preconditionVersion ?? null,
      executor: null,
      recovery,
    };
  }
  if (!isRecord(target)) throw new DecisionError('VALIDATION_FAILED', 'sandbox_apply 缺少 target');
  if (target.kind !== 'index_files' || target.scope !== 'isolated_sandbox') {
    throw new DecisionError(
      'SANDBOX_TARGET_NOT_ALLOWED',
      'sandbox_apply 仅允许 isolated_sandbox 索引文件',
    );
  }
  if (target.domain !== itemDomain) {
    throw new DecisionError('SANDBOX_TARGET_NOT_ALLOWED', 'sandbox_apply 目标域必须等于条目域');
  }
  const paths = Array.isArray(target.paths) ? target.paths.map(String) : [];
  const expected = [`${itemDomain}/_index.md`, `${itemDomain}/_hit-index.tsv`];
  if (
    paths.length !== expected.length ||
    [...paths].sort().join('|') !== [...expected].sort().join('|')
  ) {
    throw new DecisionError(
      'SANDBOX_TARGET_NOT_ALLOWED',
      `sandbox_apply 路径仅允许：${expected.join('、')}`,
    );
  }
  if (allowedActions.length !== 1 || allowedActions[0] !== P2_SANDBOX_ALLOWED_ACTIONS[0]) {
    throw new DecisionError(
      'SANDBOX_TARGET_NOT_ALLOWED',
      'sandbox_apply 仅允许 reindex_domain_index',
    );
  }
  if (option.executor !== 'p3.reindex.plan') {
    throw new DecisionError('VALIDATION_FAILED', 'sandbox_apply 必须指定 executor');
  }
  if (!option.preconditionVersion || !/^rp:[a-f0-9]{16}$/.test(option.preconditionVersion)) {
    throw new DecisionError('VALIDATION_FAILED', 'sandbox_apply 必须指定 preconditionVersion');
  }
  return {
    id,
    label,
    impact,
    effect,
    target: {
      kind: 'index_files',
      domain: itemDomain,
      paths: expected,
      scope: 'isolated_sandbox',
    },
    allowedActions: [P2_SANDBOX_ALLOWED_ACTIONS[0]],
    affectedObjects,
    preconditionVersion: String(option.preconditionVersion),
    executor: String(option.executor),
    recovery,
  };
}

function validateEvidenceRef(raw: unknown): PendingEvidenceRef {
  if (!isRecord(raw)) throw new DecisionError('VALIDATION_FAILED', 'evidenceRef 必须是对象');
  const ref = raw as unknown as PendingEvidenceRef;
  const id = requireString(ref.id, 'evidenceRefs[].id');
  const kind = String(ref.kind ?? '');
  if (!['doc', 'ledger', 'audit', 'review'].includes(kind)) {
    throw new DecisionError('VALIDATION_FAILED', `未知 evidence kind：${kind}`);
  }
  const sourceLocator = requireString(ref.sourceLocator, 'evidenceRefs[].sourceLocator');
  const reviewedAt = normTimeOrThrow(ref.reviewedAt, `evidenceRefs[${id}].reviewedAt`);
  if (kind === 'doc') {
    const docPath = requireString(ref.docPath, '文档证据缺 docPath');
    const section = requireString(ref.section, '文档证据缺 section');
    const docHash = requireString(ref.docHash, '文档证据缺 docHash');
    if (!/^[0-9a-f]{64}$/i.test(docHash)) {
      throw new DecisionError('VALIDATION_FAILED', '文档证据 docHash 必须是 sha256');
    }
    return {
      id,
      kind: 'doc',
      domain: ref.domain ? String(ref.domain) : null,
      docPath,
      section,
      docHash: docHash.toLowerCase(),
      reviewedAt,
      excerpt: ref.excerpt ? String(ref.excerpt) : null,
      sourceLocator,
    };
  }
  return {
    id,
    kind: kind as PendingEvidenceRef['kind'],
    domain: ref.domain ? String(ref.domain) : null,
    docPath: ref.docPath ? String(ref.docPath) : null,
    section: ref.section ? String(ref.section) : null,
    docHash: ref.docHash ? String(ref.docHash) : null,
    reviewedAt,
    excerpt: ref.excerpt ? String(ref.excerpt) : null,
    sourceLocator,
  };
}

function validateReviewRefShape(value: unknown): PendingReviewRef {
  if (!isRecord(value)) throw new DecisionError('VALIDATION_FAILED', '缺少 reviewRef');
  const ref = value as unknown as PendingReviewRef;
  if (ref.reviewerRole !== 'ceo' || ref.decision !== 'boundary_confirmed') {
    throw new DecisionError('REVIEW_UNVERIFIED', '复核记录必须是 CEO 的 boundary_confirmed');
  }
  const reviewId = requireString(ref.reviewId, 'reviewRef.reviewId');
  const reviewerId = requireString(ref.reviewerId, 'reviewRef.reviewerId');
  const boundaryVersion = requireString(ref.boundaryVersion, 'reviewRef.boundaryVersion');
  const reviewedAt = normTimeOrThrow(ref.reviewedAt, 'reviewRef.reviewedAt');
  const sourceRevision = Number(ref.sourceRevision);
  if (!Number.isInteger(sourceRevision) || sourceRevision < 0) {
    throw new DecisionError('VALIDATION_FAILED', 'reviewRef.sourceRevision 必须是非负整数');
  }
  return {
    reviewId,
    reviewerId,
    reviewerRole: 'ceo',
    decision: 'boundary_confirmed',
    reviewedAt,
    boundaryVersion,
    sourceType: requireString(ref.sourceType, 'reviewRef.sourceType'),
    sourceId: requireString(ref.sourceId, 'reviewRef.sourceId'),
    sourceRevision,
  };
}

export function validateBatchEnvelope(raw: unknown): PendingBatchEnvelope {
  if (!isRecord(raw)) throw new DecisionError('SCHEMA_MISMATCH', '批次必须是对象');
  if (raw.schemaVersion !== P2_BATCH_SCHEMA_VERSION) {
    throw new DecisionError('SCHEMA_MISMATCH', `schemaVersion 必须为 ${P2_BATCH_SCHEMA_VERSION}`);
  }
  const batchId = requireString(raw.batchId, 'batchId');
  if (!isRecord(raw.producer) || !raw.producer.name) {
    throw new DecisionError('VALIDATION_FAILED', 'producer.name 不能为空');
  }
  if (raw.mode !== 'full' && raw.mode !== 'incremental') {
    throw new DecisionError('VALIDATION_FAILED', 'mode 必须为 full 或 incremental');
  }
  if (
    !isRecord(raw.coverage) ||
    !Array.isArray(raw.coverage.domains) ||
    typeof raw.coverage.complete !== 'boolean'
  ) {
    throw new DecisionError('VALIDATION_FAILED', 'coverage 不完整');
  }
  if (!Array.isArray(raw.items)) throw new DecisionError('VALIDATION_FAILED', 'items 必须是数组');
  const errors = Array.isArray(raw.errors) ? raw.errors : [];
  const withdrawals = Array.isArray(raw.withdrawals) ? raw.withdrawals : [];
  return {
    schemaVersion: P2_BATCH_SCHEMA_VERSION,
    batchId,
    producer: {
      name: String(raw.producer.name),
      version: raw.producer.version ? String(raw.producer.version) : undefined,
    },
    generatedAt: normTimeOrThrow(raw.generatedAt, 'generatedAt'),
    mode: raw.mode,
    coverage: {
      domains: (raw.coverage.domains as unknown[]).map(String),
      complete: raw.coverage.complete,
      note: raw.coverage.note ? String(raw.coverage.note) : undefined,
    },
    errors: errors.map((item) => ({
      code: isRecord(item) && item.code ? String(item.code) : undefined,
      message: isRecord(item) ? String(item.message ?? '') : String(item),
    })),
    withdrawals: withdrawals.map((item) => {
      if (!isRecord(item)) throw new DecisionError('VALIDATION_FAILED', 'withdrawals 格式错误');
      const sourceRevision = item.sourceRevision;
      if (
        typeof sourceRevision !== 'number' ||
        !Number.isSafeInteger(sourceRevision) ||
        sourceRevision < 0
      ) {
        throw new DecisionError('VALIDATION_FAILED', 'withdrawals.sourceRevision 必须是非负整数');
      }
      const proposalVersion = item.proposalVersion;
      if (
        typeof proposalVersion !== 'number' ||
        !Number.isSafeInteger(proposalVersion) ||
        proposalVersion < 1
      )
        throw new DecisionError('VALIDATION_FAILED', '撤回需指定提案版本');
      return {
        proposalVersion,
        workspaceId: requireString(item.workspaceId, 'withdrawals.workspaceId'),
        decisionOwnerId: requireString(item.decisionOwnerId, 'withdrawals.decisionOwnerId'),
        domain: requireString(item.domain, 'withdrawals.domain'),
        sourceType: requireString(item.sourceType, 'withdrawals.sourceType'),
        sourceId: requireString(item.sourceId, 'withdrawals.sourceId'),
        sourceRevision,
      };
    }),
    items: raw.items,
  };
}

export interface ItemValidationResult {
  code?: string;
  item?: PendingItemPayload;
  itemKey?: string | null;
  message?: string;
  ok: boolean;
}

export function validateItem(
  raw: unknown,
  { reviews, now }: { reviews: Record<string, ReviewRecord>; now: Date },
): ItemValidationResult {
  let draft: Record<string, unknown>;
  try {
    if (!isRecord(raw)) throw new DecisionError('VALIDATION_FAILED', '条目必须是对象');
    draft = raw;
    const workspaceId = requireString(draft.workspaceId, 'workspaceId');
    if (!/^(?:personal|workspace):.+/.test(workspaceId)) {
      throw new DecisionError(
        'VALIDATION_FAILED',
        'workspaceId 必须为 personal:<userId> 或 workspace:<id>',
      );
    }
    const decisionOwnerId = requireString(draft.decisionOwnerId, 'decisionOwnerId');
    if (workspaceId.startsWith('personal:') && workspaceId !== `personal:${decisionOwnerId}`) {
      throw new DecisionError(
        'VALIDATION_FAILED',
        '个人空间 workspaceId 与 decisionOwnerId 不一致',
      );
    }
    const domain = requireString(draft.domain, 'domain');
    const sourceType = String(draft.sourceType ?? '');
    if (!P2_SOURCE_TYPES.includes(sourceType as PendingSourceType)) {
      throw new DecisionError('VALIDATION_FAILED', `未知 sourceType：${sourceType}`);
    }
    const sourceId = requireString(draft.sourceId, 'sourceId');
    const sourceRevision = Number(draft.sourceRevision);
    if (!Number.isInteger(sourceRevision) || sourceRevision < 0) {
      throw new DecisionError('VALIDATION_FAILED', 'sourceRevision 必须是非负整数');
    }
    const proposalVersion = Number(draft.proposalVersion);
    if (!Number.isInteger(proposalVersion) || proposalVersion < 1) {
      throw new DecisionError('VALIDATION_FAILED', 'proposalVersion 必须是 ≥1 的整数');
    }
    const question = requireString(draft.question, 'question');
    if (isPlaceholder(question))
      throw new DecisionError('VALIDATION_FAILED', 'question 不得为占位文本');
    const adminHardCondition = String(draft.adminHardCondition ?? '');
    if (!P2_ADMIN_HARD_CONDITIONS.includes(adminHardCondition as AdminHardCondition)) {
      throw new DecisionError('UNKNOWN_ADMIN_CONDITION', `未知硬条件：${adminHardCondition}`);
    }
    const optionsRaw = draft.options;
    if (
      !Array.isArray(optionsRaw) ||
      optionsRaw.length < P2_OPTION_MIN ||
      optionsRaw.length > P2_OPTION_MAX
    ) {
      throw new DecisionError(
        'OPTION_COUNT_INVALID',
        `options 必须为 ${P2_OPTION_MIN}–${P2_OPTION_MAX} 个`,
      );
    }
    const options = optionsRaw.map((option) => validateOption(option, domain));
    const ids = new Set<string>();
    for (const option of options) {
      if (ids.has(option.id))
        throw new DecisionError('OPTION_ID_DUPLICATE', `选项 ID 重复：${option.id}`);
      ids.add(option.id);
    }
    const recommendedOptionId = requireString(draft.recommendedOptionId, 'recommendedOptionId');
    if (!ids.has(recommendedOptionId)) {
      throw new DecisionError('RECOMMENDED_OPTION_INVALID', 'recommendedOptionId 未命中 options');
    }
    const recommendationReason = requireString(draft.recommendationReason, 'recommendationReason');
    const impact = requireString(draft.impact, 'impact');
    const defaultAction = requireString(draft.defaultAction, 'defaultAction');
    if (isPlaceholder(defaultAction)) {
      throw new DecisionError('VALIDATION_FAILED', 'defaultAction 不得为占位文本');
    }
    if (!draft.expiresAt) throw new DecisionError('VALIDATION_FAILED', 'expiresAt 不能为空');
    const expiresAt = normTimeOrThrow(draft.expiresAt, 'expiresAt');
    if (new Date(expiresAt).getTime() <= now.getTime()) {
      throw new DecisionError('EXPIRES_AT_PAST', 'expiresAt 必须晚于导入时间');
    }
    if (!Array.isArray(draft.evidenceRefs) || !draft.evidenceRefs.length) {
      throw new DecisionError('EMPTY_EVIDENCE', 'evidenceRefs 不能为空');
    }
    if (draft.evidenceRefs.length > P2_EVIDENCE_MAX) {
      throw new DecisionError('VALIDATION_FAILED', `evidenceRefs 最多 ${P2_EVIDENCE_MAX} 条`);
    }
    const evidenceRefs = draft.evidenceRefs.map((ref) => validateEvidenceRef(ref));
    const evidenceIds = new Set<string>();
    for (const ref of evidenceRefs) {
      if (evidenceIds.has(ref.id))
        throw new DecisionError('VALIDATION_FAILED', `evidence id 重复：${ref.id}`);
      evidenceIds.add(ref.id);
    }
    const ownerRaw = draft.owner;
    if (!isRecord(ownerRaw) || !ownerRaw.role) {
      throw new DecisionError('VALIDATION_FAILED', 'owner.role 不能为空');
    }
    const owner: PendingOwner = {
      role: String(ownerRaw.role),
      id: ownerRaw.id ? String(ownerRaw.id) : null,
      label: ownerRaw.label ? String(ownerRaw.label) : String(ownerRaw.id || ownerRaw.role),
    };
    const reviewRef = validateReviewRefShape(draft.reviewRef);
    // 受信复核记录校验（不能只看布尔值/角色）
    const review = reviews[reviewRef.reviewId];
    if (
      !review ||
      review.revokedAt != null ||
      (review.expiresAt != null && !(Date.parse(review.expiresAt) > now.getTime())) ||
      review.reviewId !== reviewRef.reviewId ||
      review.reviewerRole !== 'ceo' ||
      review.decision !== 'boundary_confirmed' ||
      review.reviewerId !== reviewRef.reviewerId ||
      review.boundaryVersion !== reviewRef.boundaryVersion ||
      review.sourceType !== reviewRef.sourceType ||
      review.sourceId !== reviewRef.sourceId ||
      review.sourceRevision !== reviewRef.sourceRevision ||
      new Date(review.reviewedAt).getTime() !== new Date(reviewRef.reviewedAt).getTime() ||
      review.sourceType !== sourceType ||
      review.sourceId !== sourceId ||
      review.sourceRevision !== sourceRevision
    ) {
      throw new DecisionError('REVIEW_UNVERIFIED', '未找到匹配的受信 CEO 边界复核记录或绑定不一致');
    }
    if (review.adminHardCondition && review.adminHardCondition !== adminHardCondition) {
      throw new DecisionError('REVIEW_UNVERIFIED', '复核记录的硬条件与条目不一致');
    }
    const payload = {
      workspaceId,
      decisionOwnerId,
      domain,
      sourceType: sourceType as PendingSourceType,
      sourceId,
      sourceRevision,
      proposalVersion,
      payloadHash: String(draft.payloadHash ?? '').toLowerCase(),
      question,
      adminHardCondition: adminHardCondition as AdminHardCondition,
      reviewRef,
      owner,
      options,
      recommendedOptionId,
      recommendationReason,
      impact,
      defaultAction,
      expiresAt: draft.expiresAt as string,
      evidenceRefs,
    } satisfies PendingItemPayload;
    const computed = computePayloadHash(payload);
    if (payload.payloadHash !== computed) {
      throw new DecisionError('PAYLOAD_HASH_MISMATCH', `payloadHash 不一致：应为 ${computed}`);
    }
    const itemKey = itemKeyFor(payload);
    return { ok: true, item: payload, itemKey };
  } catch (error) {
    const known =
      error instanceof DecisionError
        ? error
        : new DecisionError('VALIDATION_FAILED', String((error as Error)?.message || error));
    let fallbackKey: string | null = null;
    try {
      if (
        isRecord(raw) &&
        typeof raw.workspaceId === 'string' &&
        typeof raw.decisionOwnerId === 'string' &&
        typeof raw.sourceType === 'string' &&
        typeof raw.domain === 'string' &&
        typeof raw.sourceId === 'string' &&
        Number.isInteger(Number(raw.sourceRevision)) &&
        Number.isInteger(Number(raw.proposalVersion))
      ) {
        fallbackKey = itemKeyFor({
          workspaceId: raw.workspaceId,
          decisionOwnerId: raw.decisionOwnerId,
          sourceType: raw.sourceType as PendingSourceType,
          domain: raw.domain,
          sourceId: raw.sourceId,
          sourceRevision: Number(raw.sourceRevision),
          proposalVersion: Number(raw.proposalVersion),
        });
      }
    } catch {
      fallbackKey = null;
    }
    return { ok: false, code: known.code, message: known.message, itemKey: fallbackKey };
  }
}

// ---------------------------------------------------------------------------
// 查询与有效状态
// ---------------------------------------------------------------------------

export function decisionKeyFor(ctx: RequestContext, requestId: string): string {
  return `${ctx.workspaceId}|${ctx.userId}|${requestId}`;
}
