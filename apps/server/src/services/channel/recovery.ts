import type { LobeChatDatabase } from '@lobechat/database';
import type { ChannelReplyFailureKind, ChatMessageError } from '@lobechat/types';

import type { ChannelReplyErrorFacts } from '@/database/repositories/channel';
import { ChannelRecoveryExecutionRepository } from '@/database/repositories/channel/recoveryRepository';

import { wakeChannel } from './queue';
import { channelRecoveryPolicy, type ChannelRecoveryPolicy } from './recoveryPolicy';

const MANUAL_STOP =
  /\b(?:aborted|ancelled|canceled|stopped)\s+by\s+(?:the\s+)?user\b|\buser\s+(?:abort|stop|cancel)/i;

const NON_RECOVERABLE =
  /insufficient\s+(?:balance|budget|credits?|funds?|quota)|out of (?:balance|budget|credits?|funds?)|payment required|余额不足|额度不足|欠费|permission denied|permission required|unauthorized|forbidden|access denied|invalid (?:api key|token|credential)|account (?:deactivated|suspended)|content (?:filter|policy|moderation)/i;

const NON_RECOVERABLE_TYPES =
  /^(?:AccountDeactivated|ContentModeration|Forbidden|InvalidProviderAPIKey|Insufficient|PermissionDenied|Quota|Unauthorized|WorkspaceFrozen|WorkspaceModelRestricted|WorkspaceSubscriptionInactive)/i;

/**
 * Types that the runtime explicitly marks as transient. Short-window rate limits are included;
 * account quota and budget failures are filtered before this match.
 */
const TRANSIENT_TYPES =
  /^(?:AgentConcurrencyLimitExceeded|BadGateway|ClientLlmExecutorLost|ClientLlmTimeout|DeviceResponseTimeout|GatewayTimeout|InternalServerError|OperationInactivityTimeout|ProviderNetworkError|ProviderServiceUnavailable|ProviderStreamInterrupted|RateLimitExceeded|RemoteServer(?:ConnectionRefused|DNSFailed|Offline|Timeout|Unreachable)|ServiceUnavailable|TooManyRequests|UpstreamGatewayError)$/i;

const TRANSIENT_MESSAGE =
  /stream disconnected|response\.failed|response\.incomplete|unexpected end of stream|stream (?:closed|interrupted|failed)|connection (?:dropped|reset|closed|lost)|socket hang up|fetch failed|network error|econn(?:reset|refused|aborted)|etimedout|eai_again|enotfound|und_err_(?:socket|connect_timeout)|timed? ?out|temporar(?:y|ily) (?:unavailable|failed)|service unavailable|gateway timeout|bad gateway|upstream (?:connection|gateway|service)|overloaded|high demand/i;

export interface RecoverableFailureInput {
  kind: ChannelReplyFailureKind;
  retryable?: boolean;
}

/**
 * Whether a failed Channel reply is safe to replay automatically. The raw error decides
 * recoverability; visitor-facing fields are only used for the persisted public summary.
 */
export const isRecoverableChannelFailure = (
  facts: ChannelReplyErrorFacts,
  draft: RecoverableFailureInput,
): boolean => {
  if (facts.operation?.status === 'interrupted') return false;
  if (facts.job.blockedCode === 'access_denied') return false;

  const error = facts.operation?.error as
    | (ChatMessageError & { retryable?: boolean; body?: { details?: { kind?: string } } })
    | null
    | undefined;
  const message = error?.message ?? '';
  const type = String(error?.type ?? '');
  if (MANUAL_STOP.test(message) || NON_RECOVERABLE.test(message)) return false;
  if (NON_RECOVERABLE_TYPES.test(type)) return false;
  // A runtime can explicitly decide that replaying this error cannot help. That overrides a
  // broad message/type match, including one which usually describes a transient failure.
  if (draft.retryable === false) return false;

  if (
    [
      'access_denied',
      'access_required',
      'content_moderation',
      'quota_credit',
      'quota_usage',
      'share_attachment_too_large',
      'share_file_storage',
      'share_funding',
      'share_message_limit',
      'share_prompt_too_long',
      'share_spend_limit',
    ].includes(draft.kind)
  )
    return false;

  if (draft.retryable === true) return true;
  if (TRANSIENT_TYPES.test(type)) return true;
  if (draft.kind === 'network') return true;
  if (draft.kind === 'watchdog')
    return /inactiv|watchdog|timeout|timed out|stalled|no progress|lost (?:connection|state)/i.test(
      message,
    );
  if (draft.kind === 'dispatch' || draft.kind === 'generic' || draft.kind === 'silence')
    return TRANSIENT_MESSAGE.test(message);
  return false;
};

const notifyCommanderIfNeeded = async (
  db: LobeChatDatabase,
  channelId: string,
  jobId: string,
  automatic: boolean,
) => {
  const result = await new ChannelRecoveryExecutionRepository(db).notifyRecoveryCommander(
    channelId,
    jobId,
    { automatic },
  );
  if (result.notified) await wakeChannel(channelId);
  return result;
};

export interface ScheduleAutomaticRecoveryDeps {
  policy?: ChannelRecoveryPolicy;
}

/**
 * Persists bounded recovery after a failed reply has been reported. Scheduling and commander
 * escalation both run under the Channel lock in the repository, so replaying this function
 * after a crash cannot duplicate a retry or wake the commander twice.
 */
export const scheduleAutomaticRecovery = async (
  db: LobeChatDatabase,
  facts: ChannelReplyErrorFacts,
  draft: RecoverableFailureInput & {
    errorMessage?: string | null;
    errorType?: string | null;
  },
  deps: ScheduleAutomaticRecoveryDeps = {},
) => {
  const policy = deps.policy ?? channelRecoveryPolicy();
  if (policy.maxAttempts <= 0) return;
  const executions = new ChannelRecoveryExecutionRepository(db);
  const failure = {
    errorMessage: draft.errorMessage ?? null,
    errorType: draft.errorType ?? null,
    kind: draft.kind,
  };

  if (!isRecoverableChannelFailure(facts, draft)) {
    const exhausted = await executions.exhaustRecovery(facts.job.channelId, facts.job.id, {
      failure,
      maxAttempts: policy.maxAttempts,
    });
    // A retry that fails for a now-permanent reason can become exhausted before its writer is
    // released. Report the release as well; the repository only wakes for an exhausted,
    // writer-free job, so an initial non-retryable failure still sends no notice.
    if (!exhausted.nested)
      await notifyCommanderIfNeeded(db, facts.job.channelId, facts.job.id, true);
    return;
  }

  const scheduled = await executions.scheduleRecovery(facts.job.channelId, facts.job.id, {
    delaysMs: policy.delaysMs,
    failure,
    maxAttempts: policy.maxAttempts,
  });
  if (scheduled.state === 'scheduled') {
    await wakeChannel(facts.job.channelId, scheduled.delayMs);
    return scheduled;
  }
  if (scheduled.state === 'exhausted' && !scheduled.nested)
    await notifyCommanderIfNeeded(db, facts.job.channelId, facts.job.id, true);
  if (scheduled.state === 'skipped' && scheduled.reason === 'already_terminal') {
    // Exhaustion may have been persisted while the failed run still held its writer. The release
    // path reports once more; this retries the wake then, while the repository still requires an
    // exhausted, writer-free job so an unrelated terminal state cannot notify anyone.
    await notifyCommanderIfNeeded(db, facts.job.channelId, facts.job.id, true);
  }
  return scheduled;
};
