import { needsAuthorization } from '@lobechat/utils/autonomy';

import type { ExecutionList } from '@/services/autonomy';

type State = ExecutionList['items'][number]['state'];

export { needsAuthorization };

// Older TaskRunner records contain the complete prompt, sometimes preceded by feedback.
export function executionTitle(goal: string) {
  const text = goal.trim();
  if (!/^<(?:task|user_feedback|high_priority_instruction)>/u.test(text)) return text;
  const task = text.slice(text.lastIndexOf('<task>'));
  const title = /^([^\s<>]+) \(id: [^)\n]+\) ([^\r\n]+)$/mu.exec(task);
  return title ? `${title[1]} ${title[2]}` : '';
}

export function executionSection(
  state: Pick<State, 'status' | 'decisionMode' | 'reason' | 'lesson'>,
  showHistory = false,
) {
  if (state.status === 'terminated' || (state.status === 'completed' && state.lesson !== 'pending'))
    return showHistory ? 'autonomy' : undefined;
  return needsAuthorization(state) ? 'pendingDecisions' : 'autonomy';
}

export function conversationIndicator(states: Pick<State, 'status'>[]) {
  return (
    states.find((s) => s.status === 'decision')?.status ??
    states.find((s) => s.status !== 'terminated' && s.status !== 'completed')?.status ??
    states.find((s) => s.status === 'completed')?.status
  );
}

// 旧服务没有返回上限，避免显示猜测值。
export function executionCounters(
  state: Pick<State, 'continuations' | 'reworks' | 'level'>,
  limits?: ExecutionList['items'][number]['limits'],
) {
  if (!limits) return;
  return {
    used: state.continuations,
    limit: limits.maxContinuations,
    reworks: state.reworks,
    max: state.level === 1 ? 0 : limits.maxReworks,
  };
}

// 仅允许批量拒绝明确的续接请求，未知原因、工具、验收一律保留。
export const canRejectContinuation = (
  state: Pick<State, 'status' | 'decisionMode' | 'reason' | 'source'>,
) => needsAuthorization(state) && !state.decisionMode && state.source !== 'channel';

export function distinctApprovals(items: ExecutionList['items']) {
  const seen = new Set<string>();
  return items.filter(({ state, operationId, topicId, id }) => {
    if (!needsAuthorization(state)) return false;
    const key = JSON.stringify([topicId, state.decisionMode === 'tool' ? (operationId ?? id) : id]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
