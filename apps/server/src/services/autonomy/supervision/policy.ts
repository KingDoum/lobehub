import { textDelivery } from '../review/delivery';
// Headless Goal runs may omit trigger. Only explicit composer sources can opt in.
// TaskRunner already owns scheduling, review and completion for native task IDs.
export const eligibleTrigger = (
  trigger: string | undefined,
  orchestrated: boolean,
  taskId?: string | null,
) =>
  trigger === 'channel' ||
  (!orchestrated && (trigger === 'chat' || (trigger === 'task' && !taskId)));

export interface ExecutionSignal {
  assigned?: boolean;
  goal: string;
  toolCalls: number;
}

/**
 * An explicit assignment is sufficient evidence. In ordinary chat, require an
 * action request with a concrete object or deliverable. Tool use alone is not
 * enough because read-only questions can also call tools.
 */
export const isExecution = ({ goal, toolCalls, assigned }: ExecutionSignal): boolean => {
  if (assigned) return true;

  const text = goal.trim();
  if (!text) return false;

  const action =
    /(?:\b(?:build|create|implement|fix|modify|update|upgrade|deploy|run|execute|check|verify|test|generate|install|remove|delete|send|export|write|review|investigate|analy[sz]e|look into|find)\b|完成|执行|实现|修复|修改|更新|升级|部署|运行|检查|验证|测试|生成|安装|删除|发送|导出|整理|创建|调查|分析|审查|查找)/iu;
  const refusal =
    /\b(?:don't|do not|doesn't|shouldn't|wouldn't|didn't|did not|not yet|stop|avoid|without)\b|不要|别(?:去|再)?|不用|先不|不要去/iu;
  if (refusal.test(text)) return false;

  if (
    /(?:仅讨论|只讨论|先讨论|方案对比|是否可行|可行吗|just discuss|only discuss|pros and cons)/iu.test(
      text,
    )
  )
    return false;
  if (textDelivery(text)) return true;
  // A question or dated changelog can mention an action without requesting it.
  const directRequest = /(?:请|帮我|麻烦|你去|你来|给我|需要你|你把|你做|你执行)/u.test(text);
  if (
    !directRequest &&
    /(?:怎么回事|咋回事|有啥变化|有什么变化|有何变化|什么原因|^(?:\d{4}[-/])?\d{1,2}[-/]\d{1,2}\s+更新)/u.test(
      text,
    )
  )
    return false;
  const asksForAction = action.test(text);
  const asksOnlyForDiscussion =
    /(?:how\s+(?:do|would|can|should)\s+i|what\s+(?:if|about)|should\s+we|would\s+it\s+make\s+sense|explain|方案讨论|请问|介绍一下|是什么|为什么|如何|怎么(?:做|实现|开发)|如何(?:做|实现|开发)|建议|解释一下)/iu.test(
      text,
    );
  const hasObject =
    text.length >= 8 && (/\p{Script=Han}/u.test(text) || text.trim().split(/\s+/).length >= 2);
  const implicitWorkGoal =
    /(?:bug|issue|regression|crash|broken|needs? to be fixed|needs? fixing|must be fixed|报错|故障|问题|异常|需要修复|需要处理)/iu.test(
      text,
    );

  // Tool activity can support an implied work objective, but never creates one
  // from an unrelated question or an arbitrary reply.
  const hasExecutionEvidence = toolCalls > 0 && implicitWorkGoal;
  return hasObject && !asksOnlyForDiscussion && (asksForAction || hasExecutionEvidence);
};

export interface SupervisionDecisionInput {
  checkpoint?: string;
  continuations: number;
  error?: string;
  level?: 1 | 2;
  maxContinuations: number;
  maxRetries: number;
  reply: string;
  retries: number;
  textOnly?: boolean;
  toolCalls: number;
  uncertain: boolean;
}

export interface SupervisionDecision {
  action: 'completed' | 'review' | 'continue' | 'wait' | 'decision' | 'failed';
  delayMs?: number;
  reason: string;
}

const transientFailure =
  /timeout|timed?\s*out|temporar|rate.?limit|quota|context length exceeded|上下文过长|too many requests|\b429\b|unavailable|offline|network|connection reset|额度|超时|稍后重试|暂时不可用|离线/iu;
const needsHumanDecision =
  /permission|forbidden|unauthori[sz]ed|approval|required|confirm|需要授权|需要确认|权限不足|等待审批/iu;
const externalWait =
  /waiting for|wait for|pending|until .* completes|等(?:待|一下)|构建完成后|审批完成后|上线后|完成后自动/iu;
const completionClaim =
  /\b(done|completed|finished|successfully|delivered)\b|已完成|已经完成|已交付|完成了/iu;
const incompleteClaim =
  /\b(next|remaining|still need|not finished|in progress|will continue)\b|还需要|尚未完成|未完成|接下来|继续处理/iu;
const executionCommitment =
  /\b(?:i(?:'ll| will| am going to)|let me)\s+(?:immediately\s+|now\s+)?(?:build|create|implement|fix|modify|update|upgrade|deploy|run|execute|check|verify|test|generate|install|remove|delete|send|export|write|investigate|review)\b|(?:我会|我来|马上|立即)(?:帮你)?(?:处理|执行|完成|修复|修改|更新|部署|检查|验证|实现|生成)/iu;

const canContinue = (input: SupervisionDecisionInput) =>
  input.continuations < Math.max(0, input.maxContinuations);

const retryDelay = (retries: number) => Math.min(15 * 60_000, 15_000 * 2 ** Math.max(0, retries));

export const decide = (input: SupervisionDecisionInput): SupervisionDecision => {
  const reply = input.reply.trim();
  const error = input.error?.trim();

  if (
    input.uncertain ||
    /(?:outcome (?:is )?(?:unknown|uncertain)|may or may not have|cannot confirm (?:whether|if)|结果(?:尚不明确|未知|不确定)|无法确认是否|不确定是否)/iu.test(
      reply,
    )
  )
    return { action: 'decision', reason: 'The outcome is uncertain and needs a human decision.' };

  if (error) {
    if (needsHumanDecision.test(error))
      return { action: 'decision', reason: 'The failure requires authorization or human input.' };

    if (transientFailure.test(error)) {
      if (input.retries >= Math.max(0, input.maxRetries))
        return { action: 'failed', reason: 'The transient failure retry limit was reached.' };
      return {
        action: 'wait',
        delayMs: retryDelay(input.retries),
        reason: 'A temporary failure can be retried after a delay.',
      };
    }

    return { action: 'failed', reason: 'The operation failed with a non-retryable error.' };
  }

  if (/(?:等待审批|需要授权|等待用户确认|awaiting approval)/iu.test(reply))
    return { action: 'decision', reason: 'approval required' };
  if (externalWait.test(reply))
    return { action: 'wait', delayMs: 60_000, reason: 'The reply describes an external wait.' };

  if (incompleteClaim.test(reply) || executionCommitment.test(reply) || !reply) {
    const normalize = (value: string) => value.toLowerCase().replaceAll(/[\s\p{P}]/gu, '');
    if (
      !input.toolCalls &&
      input.continuations > 0 &&
      input.checkpoint !== undefined &&
      normalize(input.checkpoint) === normalize(reply)
    )
      return {
        action: 'decision',
        reason: 'No progress: repeated response without new tool activity.',
      };
  }
  if (incompleteClaim.test(reply) || executionCommitment.test(reply)) {
    if (canContinue(input))
      return { action: 'continue', reason: 'The task appears incomplete and can be continued.' };
    return {
      action: input.level === 1 ? 'failed' : 'review',
      reason: 'The automatic continuation limit was reached.',
    };
  }

  if (input.level === 1) {
    if (reply) return { action: 'completed', reason: 'light completion' };
    return canContinue(input)
      ? { action: 'continue', reason: 'The run ended without a useful response.' }
      : { action: 'failed', reason: 'No response after the continuation limit.' };
  }
  if (input.textOnly && reply)
    return { action: 'review', reason: 'Verify the submitted text answer.' };

  if (completionClaim.test(reply))
    return { action: 'review', reason: 'The Agent claims completion and the result needs review.' };

  if (input.toolCalls > 0)
    return { action: 'review', reason: 'Tool activity occurred and the outcome needs review.' };

  if (!reply) {
    if (canContinue(input))
      return { action: 'continue', reason: 'The run ended without a useful response.' };
    return {
      action: 'review',
      reason: 'The run ended without a response after the continuation limit.',
    };
  }

  return {
    action: 'decision',
    reason: 'The reply does not establish a clear next action or outcome.',
  };
};
