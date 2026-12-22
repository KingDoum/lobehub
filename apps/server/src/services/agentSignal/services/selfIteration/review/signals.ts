import type { EvidenceRef } from '../types';
import type {
  DocumentActivityDigest,
  FeedbackActivityDigest,
  NightlyReviewTopicDigest,
  ReceiptActivityDigest,
  SelfReviewSignal,
  SkillDocumentEventDigest,
  ToolActivityDigest,
} from './collect';

interface DeriveSelfReviewSignalsInput {
  documentActivity: DocumentActivityDigest;
  feedbackActivity: FeedbackActivityDigest;
  receiptActivity: ReceiptActivityDigest;
  toolActivity: ToolActivityDigest[];
  topics?: NightlyReviewTopicDigest[];
}

const pushUniqueRef = (refs: EvidenceRef[], ref: EvidenceRef) => {
  if (refs.some((item) => item.type === ref.type && item.id === ref.id)) return;

  refs.push(ref);
};

const createFeedbackFeatures = (feedbackActivity: FeedbackActivityDigest, topicIds: string[]) =>
  [...feedbackActivity.satisfied, ...feedbackActivity.notSatisfied]
    .filter((item) => item.topicId && topicIds.includes(item.topicId))
    .map((item) => ({
      confidence: item.confidence,
      reason: item.reason,
      result: item.result,
      type: 'feedback_satisfaction' as const,
    }));

const isPrimarySkillDocument = (item: SkillDocumentEventDigest) => {
  // Managed skills can surface both the bundle document and the SKILL.md index document in one
  // review window. Only primary skill documents should count as separate skills for overlap
  // detection; otherwise one managed skill looks like a consolidation candidate.
  if (item.skillFileType === 'skills/index') return false;
  if (item.title === 'SKILL.md') return false;

  return true;
};

/**
 * Derives conservative nightly self-review signals from bounded context buckets.
 *
 * Use when:
 * - The nightly reviewer needs a small entry-point list before inspecting buckets
 * - Tests need deterministic shared signal behavior without DB or LLM calls
 *
 * Expects:
 * - Input buckets are already bounded, redacted, and review-window scoped
 *
 * Returns:
 * - Ordered self-review signals where weak single-source evidence never authorizes mutation
 */
export const deriveSelfReviewSignals = (
  input: DeriveSelfReviewSignalsInput,
): SelfReviewSignal[] => {
  const signals: SelfReviewSignal[] = [];

  for (const tool of input.toolActivity) {
    const feedbackFeatures = createFeedbackFeatures(input.feedbackActivity, tool.topicIds);
    const topicCount = new Set(tool.topicIds).size;
    const toolFeature = {
      apiName: tool.apiName,
      failedCount: tool.failedCount,
      identifier: tool.identifier,
      topicCount,
      totalCount: tool.totalCount,
      type: 'tool_usage' as const,
    };

    if (tool.totalCount >= 3) {
      signals.push({
        evidenceRefs: tool.messageIds.slice(0, 5).map((id) => ({ id, type: 'message' })),
        features: [toolFeature, ...feedbackFeatures],
        kind: 'frequent_tool_workflow',
        strength: 'weak',
      });
    }

    if (tool.failedCount >= 2) {
      signals.push({
        evidenceRefs: (tool.failures ?? [])
          .slice(0, 5)
          .map(({ messageId }) => ({ id: messageId, type: 'message' })),
        features: [toolFeature, ...feedbackFeatures],
        kind: 'repeated_tool_failure',
        strength: 'weak',
      });
    }
  }

  const correctionTopics = (input.topics ?? []).filter(
    (topic) => (topic.correctionCount ?? 0) > 0 || topic.hasCorrection,
  );
  if (correctionTopics.length >= 2) {
    signals.push({
      evidenceRefs: correctionTopics.slice(0, 5).flatMap((topic) => topic.evidenceRefs.slice(0, 2)),
      features: correctionTopics.slice(0, 5).map((topic) => ({
        correctionCount: topic.correctionCount ?? 1,
        hasCorrection: true,
        messageCount: topic.messageCount ?? 0,
        topicId: topic.id,
        type: 'topic_signal' as const,
      })),
      kind: 'repeated_user_correction',
      strength: correctionTopics.length >= 3 ? 'strong' : 'medium',
    });
  }

  for (const group of input.receiptActivity.duplicateGroups.filter((item) => item.count >= 2)) {
    signals.push({
      evidenceRefs: group.receiptIds.slice(0, 5).map((id) => ({ id, type: 'receipt' })),
      features: [
        {
          appliedCount: input.receiptActivity.appliedCount,
          dedupedCount: group.count,
          failedCount: input.receiptActivity.failedCount,
          pendingProposalCount: input.receiptActivity.pendingProposalCount,
          type: 'receipt_history',
        },
      ],
      kind: 'recurring_review_idea',
      strength: 'weak',
    });
  }

  if (input.documentActivity.skillBucket.length > 0) {
    const evidenceRefs: EvidenceRef[] = [];
    for (const item of input.documentActivity.skillBucket) {
      pushUniqueRef(evidenceRefs, { id: item.agentDocumentId, type: 'agent_document' });
    }

    signals.push({
      evidenceRefs,
      features: [
        {
          documentCount: input.documentActivity.skillBucket.length,
          eventCount: input.documentActivity.skillBucket.length,
          hintIsSkill: input.documentActivity.skillBucket.some((item) => item.hintIsSkill),
          type: 'document_hint',
        },
      ],
      kind: 'hinted_skill_document_changed',
      strength: 'medium',
    });

    for (const doc of input.documentActivity.skillBucket) {
      const refs: EvidenceRef[] = [{ id: doc.agentDocumentId, type: 'agent_document' }];
      for (const tool of input.toolActivity) {
        if (!tool.failedCount) continue;
        for (const failure of tool.failures ?? []) {
          const target = failure.skillDocumentId;
          if (target && (target === doc.agentDocumentId || target === doc.documentId)) {
            pushUniqueRef(refs, { id: failure.messageId, type: 'message' });
          }
        }
      }
      if (refs.length === 1) continue;
      signals.push({
        evidenceRefs: refs.slice(0, 6),
        features: [
          { documentCount: 1, eventCount: 1, hintIsSkill: doc.hintIsSkill, type: 'document_hint' },
        ],
        kind: 'skill_document_with_tool_failure',
        strength: 'weak',
      });
    }
  }

  const primarySkillDocuments = input.documentActivity.skillBucket.filter(isPrimarySkillDocument);

  if (primarySkillDocuments.length >= 2) {
    signals.push({
      evidenceRefs: primarySkillDocuments
        .slice(0, 5)
        .map((item) => ({ id: item.agentDocumentId, type: 'agent_document' })),
      features: [
        {
          documentCount: primarySkillDocuments.length,
          eventCount: primarySkillDocuments.length,
          hintIsSkill: primarySkillDocuments.some((item) => item.hintIsSkill),
          type: 'document_hint',
        },
      ],
      kind: 'skill_documents_maybe_overlap',
      strength: 'medium',
    });
  }

  if (input.receiptActivity.pendingProposalCount > 0) {
    signals.push({
      evidenceRefs: input.receiptActivity.recentReceipts
        .slice(0, 5)
        .map((item) => ({ id: item.id, type: 'receipt' })),
      features: [
        {
          appliedCount: input.receiptActivity.appliedCount,
          dedupedCount: input.receiptActivity.duplicateGroups.length,
          failedCount: input.receiptActivity.failedCount,
          pendingProposalCount: input.receiptActivity.pendingProposalCount,
          type: 'receipt_history',
        },
      ],
      kind: 'pending_related_proposal_exists',
      strength: 'weak',
    });
  }

  return signals;
};
