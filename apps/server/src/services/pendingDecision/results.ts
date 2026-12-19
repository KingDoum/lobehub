import {
  DecisionError,
  decisionKeyFor,
  type DecisionRecord,
  type ExecutionStatus,
  type PendingDecisionState,
  type ResultEvent,
  sha256Text,
} from './contract';

export interface ResultEventInput {
  decisionOwnerId: string;
  executionStatus: ExecutionStatus;
  failureReason?: string | null;
  receipt?: Record<string, unknown> | null;
  requestId: string;
  resultSummary?: Record<string, unknown> | null;
  workspaceId: string;
}

export function recordExecutionResult(
  state: PendingDecisionState,
  input: ResultEventInput,
  now: Date,
): { event: ResultEvent; duplicate: boolean; record: DecisionRecord } {
  const key = decisionKeyFor(
    { userId: input.decisionOwnerId, workspaceId: input.workspaceId },
    input.requestId,
  );
  const record = state.decisions[key];
  if (!record) throw new DecisionError('NOT_FOUND', '请求号不存在');
  const baseId = `evt:${sha256Text(`${input.workspaceId}|${input.decisionOwnerId}|${input.requestId}`).slice(0, 24)}`;
  const terminal = ['succeeded', 'failed', 'not_required'];
  const previous = state.resultEvents[baseId];
  const eventId =
    previous?.executionStatus === 'unresolved' && terminal.includes(input.executionStatus)
      ? `${baseId}:final`
      : baseId;
  if (terminal.includes(record.executionStatus)) {
    const final = Object.values(state.resultEvents).find(
      (e) => e.auditRef === record.auditRef && e.executionStatus === record.executionStatus,
    );
    if (final) return { event: final, duplicate: true, record };
    if (record.executionStatus !== input.executionStatus)
      throw new DecisionError('CONFLICT', '终态不可覆盖');
  }
  if (state.resultEvents[eventId]) {
    return { event: state.resultEvents[eventId], duplicate: true, record };
  }
  const nowIso = now.toISOString();
  record.executionStatus = input.executionStatus;
  record.failureReason = input.failureReason ?? null;
  if (input.receipt !== undefined) record.receipt = input.receipt;
  if (input.resultSummary !== undefined) record.resultSummary = input.resultSummary;
  record.updatedAt = nowIso;
  const item = state.items[record.itemKey];
  if (item) {
    item.executionStatus = input.executionStatus;
    item.updatedAt = nowIso;
  }
  const event: ResultEvent = {
    workspaceId: record.workspaceId,
    decisionOwnerId: record.decisionOwnerId,
    requestId: record.requestId,
    domain: item?.item.domain,
    eventId,
    proposalId: record.proposalId,
    sourceType: item?.item.sourceType || '',
    sourceId: item?.item.sourceId || '',
    sourceRevision: item?.item.sourceRevision ?? 0,
    proposalVersion: item?.item.proposalVersion ?? 1,
    selectedOptionId: record.optionId,
    handledBy: record.decisionOwnerId,
    handledAt: record.createdAt,
    decisionStatus: record.decisionStatus,
    executionStatus: record.executionStatus,
    auditRef: record.auditRef,
    receivedAt: nowIso,
  };
  state.resultEvents[eventId] = event;
  return { event, duplicate: false, record };
}

export function applyResultEvent(
  state: PendingDecisionState,
  event: ResultEvent,
  now: Date,
): { duplicate: boolean; event: ResultEvent } {
  if (state.resultEvents[event.eventId]) {
    return { duplicate: true, event: state.resultEvents[event.eventId] };
  }
  const item = Object.values(state.items).find((entry) => entry.proposalId === event.proposalId);
  const match = item
    ? Object.values(state.decisions).find(
        (record) => record.itemKey === item.itemKey && record.decisionOwnerId === event.handledBy,
      )
    : null;
  if (
    !match ||
    !item ||
    (event.workspaceId !== undefined && match.workspaceId !== event.workspaceId) ||
    (event.domain !== undefined && item.item.domain !== event.domain) ||
    (event.requestId !== undefined && match.requestId !== event.requestId) ||
    (event.decisionOwnerId !== undefined && match.decisionOwnerId !== event.decisionOwnerId) ||
    match.auditRef !== event.auditRef ||
    event.decisionStatus !== match.decisionStatus ||
    event.sourceType !== item.item.sourceType ||
    event.sourceId !== item.item.sourceId ||
    event.sourceRevision !== item.item.sourceRevision ||
    event.proposalVersion !== item.item.proposalVersion ||
    event.selectedOptionId !== match.optionId ||
    !['succeeded', 'failed'].includes(event.executionStatus)
  )
    throw new DecisionError('VALIDATION_FAILED', '回执与原裁定不符');
  if (!['queued', 'running', 'unresolved'].includes(match.executionStatus))
    return {
      duplicate: true,
      event:
        Object.values(state.resultEvents).find(
          (e) => e.auditRef === match.auditRef && e.executionStatus === match.executionStatus,
        ) ?? event,
    };
  match.executionStatus = item.executionStatus = event.executionStatus;
  match.failureReason = null;
  match.resultSummary = { eventId: event.eventId, status: event.executionStatus };
  match.updatedAt = item.updatedAt = now.toISOString();
  state.resultEvents[event.eventId] = {
    ...event,
    domain: item.item.domain,
    workspaceId: match.workspaceId,
    decisionOwnerId: match.decisionOwnerId,
    requestId: match.requestId,
    receivedAt: now.toISOString(),
  };
  return { duplicate: false, event: state.resultEvents[event.eventId] };
}
