import { lambdaClient } from '@/libs/trpc/client';

export type PendingDecisionView = 'actionable' | 'results' | 'unresolved';

export interface PendingDecisionCard {
  domain: string;
  expiresAt: string;
  impact: string;
  itemKey: string;
  proposalId: string;
  question: string;
  recommendedOptionId: string;
  recommendedOptionLabel: string;
  rowVersion: number;
  status: string;
}

export interface PendingHistoryCard {
  decisionStatus: 'approved' | 'returned' | 'rejected';
  domain: string;
  executionStatus: 'queued' | 'running' | 'unresolved' | 'succeeded' | 'failed' | 'not_required';
  proposalId: string;
  question: string;
  requestId: string;
}
export interface PendingDecisionListResult {
  actionableCount: number;
  disabled?: boolean;
  items: (PendingDecisionCard | PendingHistoryCard)[];
  nextCursor: string | null;
  resultCount: number;
  unresolvedCount: number;
  view: PendingDecisionView;
}

export interface PendingDecisionOption {
  id: string;
  impact: string;
  label: string;
}

export interface PendingDecisionDetail {
  decisions: Array<{
    action: string;
    decisionStatus: string;
    executionStatus: string | null;
    failureReason: string | null;
    requestId: string;
  }>;
  item: {
    evidenceRefs: Array<{ id: string; sourceLocator: string; excerpt: string | null }>;
    defaultAction: string;
    recommendationReason: string;
    owner: { label: string };
    domain: string;
    expiresAt: string;
    impact: string;
    options: PendingDecisionOption[];
    question: string;
    recommendedOptionId: string;
  };
  proposalId: string;
  rowVersion: number;
  status: string;
}

export interface PendingDecisionPreview {
  confirmationToken: string;
  expiresAt: string;
  optionId: string;
  previewId: string;
  rowVersion: number;
  summary: {
    effect: string;
    executor: string | null;
    optionLabel: string;
    recovery: string;
    willChange: string[];
    willNotChange: string[];
  };
}

export interface PendingDecisionDecideResult {
  decisionStatus: string;
  executionStatus: string | null;
  failureReason: string | null;
  receipt?: Record<string, unknown> | null;
  requestId: string;
  resultSummary: Record<string, unknown> | null;
  rowVersion?: number;
}

export interface PendingDecisionDecideInput {
  action: 'approve' | 'reject' | 'return';
  confirmationToken?: string;
  expectedRowVersion: number;
  id: string;
  optionId?: string;
  requestId: string;
  returnReason?: string;
  returnTo?: string;
}

export const pendingDecisionService = {
  result: (requestId: string) =>
    lambdaClient.pendingDecision.result.query({
      requestId,
    }) as unknown as Promise<PendingDecisionDecideResult>,
  decide: (input: PendingDecisionDecideInput) =>
    lambdaClient.pendingDecision.decide.mutate(
      input,
    ) as unknown as Promise<PendingDecisionDecideResult>,
  detail: (id: string) =>
    lambdaClient.pendingDecision.detail.query({ id }) as unknown as Promise<PendingDecisionDetail>,
  list: (
    input: { cursor?: string; limit?: number; status?: string; view?: PendingDecisionView } = {},
  ) =>
    lambdaClient.pendingDecision.list.query(input) as unknown as Promise<PendingDecisionListResult>,
  preview: (input: { expectedRowVersion: number; id: string; optionId: string }) =>
    lambdaClient.pendingDecision.preview.mutate(
      input,
    ) as unknown as Promise<PendingDecisionPreview>,
};
