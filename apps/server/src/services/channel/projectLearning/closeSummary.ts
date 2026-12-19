import type { ProjectLearningCloseResult } from '@/database/repositories/channel';

const BLOCK = /<project_experience_summary>([\s\S]*?)<\/project_experience_summary>/g;
const MAX_SUMMARY_BYTES = 64 * 1024;
const CANDIDATE_FIELDS = [
  'acceptanceItems',
  'applicability',
  'checks',
  'counterexample',
  'management',
  'rule',
  'source',
  'version',
] as const;

const isCandidate = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const evidence = (value as Record<string, unknown>).evidence;
  return (
    Array.isArray(evidence) &&
    evidence.length > 0 &&
    evidence.every((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
      const ref = entry as Record<string, unknown>;
      return (
        (ref.kind === 'engineering' || ref.kind === 'audit') &&
        typeof ref.messageId === 'string' &&
        !!ref.messageId.trim() &&
        ref.verified === true
      );
    }) &&
    new Set(evidence.map((entry) => (entry as { kind: string }).kind)).size === 2 &&
    CANDIDATE_FIELDS.every((field) => {
      const item = (value as Record<string, unknown>)[field];
      if (field === 'acceptanceItems' || field === 'checks')
        return (
          Array.isArray(item) &&
          item.length > 0 &&
          item.every((entry) => typeof entry === 'string' && !!entry.trim())
        );
      return typeof item === 'string' && !!item.trim();
    })
  );
};

export const extractProjectLearningClose = (content: string): ProjectLearningCloseResult => {
  const matches = [...content.matchAll(BLOCK)];
  if (matches.length !== 1) return { candidateCount: 0, outcome: 'extraction-failed' };
  const match = matches[0];
  if (content.slice((match.index ?? 0) + match[0].length).trim())
    return { candidateCount: 0, outcome: 'extraction-failed' };
  const raw = match[1]?.trim();
  if (!raw) return { candidateCount: 0, outcome: 'extraction-failed' };
  if (Buffer.byteLength(raw, 'utf8') > MAX_SUMMARY_BYTES)
    return { candidateCount: 0, outcome: 'extraction-failed' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { candidateCount: 0, outcome: 'extraction-failed' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    return { candidateCount: 0, outcome: 'extraction-failed' };

  const summary = parsed as Record<string, unknown>;
  if (summary.outcome === 'checked-no-new')
    return {
      candidateCount: 0,
      outcome: 'checked-no-new',
      summaryJson: JSON.stringify({ outcome: 'checked-no-new' }),
    };
  if (summary.outcome === 'extraction-failed')
    return {
      candidateCount: 0,
      outcome: 'extraction-failed',
      summaryJson: JSON.stringify({
        outcome: 'extraction-failed',
        reason: typeof summary.reason === 'string' ? summary.reason.slice(0, 300) : undefined,
      }),
    };
  if (
    summary.outcome !== 'candidate' ||
    !Array.isArray(summary.candidates) ||
    !summary.candidates.length ||
    summary.candidates.length > 10 ||
    !summary.candidates.every(isCandidate)
  )
    return { candidateCount: 0, outcome: 'extraction-failed' };

  const candidates = summary.candidates as Array<
    Record<string, unknown> & {
      evidence: Array<{ kind: 'audit' | 'engineering'; messageId: string }>;
    }
  >;
  return {
    candidateCount: summary.candidates.length,
    evidence: candidates
      .flatMap(({ evidence }) => evidence)
      .map(({ kind, messageId }) => ({ kind, messageId: messageId.trim() })),
    outcome: 'candidate',
    summaryJson: JSON.stringify(summary),
  };
};
