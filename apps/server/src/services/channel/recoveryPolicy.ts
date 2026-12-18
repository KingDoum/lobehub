export const DEFAULT_CHANNEL_RECOVERY_ATTEMPTS = 3;
export const DEFAULT_CHANNEL_RECOVERY_DELAYS_SECONDS = [15, 60, 180] as const;

const MAX_CONFIGURED_ATTEMPTS = 10;
const MAX_CONFIGURED_DELAY_SECONDS = 24 * 60 * 60;

export interface ChannelRecoveryPolicy {
  delaysMs: number[];
  maxAttempts: number;
}

export interface ChannelReplyDeliveryRecoveryPolicy {
  enabled: boolean;
}

const integer = (value: string | undefined) => {
  if (!value?.trim()) return undefined;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
};

/**
 * Deployment-wide automatic recovery policy.
 *
 * - `CHANNEL_RECOVERY_MAX_ATTEMPTS`: number of retries (default 3; 0 disables recovery).
 * - `CHANNEL_RECOVERY_DELAYS_SECONDS`: comma-separated delay per attempt
 *   (default `15,60,180`). The last delay repeats when attempts exceed the list.
 *
 * Invalid or out-of-range values fall back to the defaults instead of partially applying.
 */
export const channelRecoveryPolicy = (
  source: Record<string, string | undefined> = process.env,
): ChannelRecoveryPolicy => {
  const parsedAttempts = integer(source.CHANNEL_RECOVERY_MAX_ATTEMPTS);
  const maxAttempts =
    parsedAttempts !== undefined && parsedAttempts <= MAX_CONFIGURED_ATTEMPTS
      ? parsedAttempts
      : DEFAULT_CHANNEL_RECOVERY_ATTEMPTS;

  const rawDelays = source.CHANNEL_RECOVERY_DELAYS_SECONDS?.trim();
  const parsedDelays = rawDelays ? rawDelays.split(',').map((value) => integer(value)) : undefined;
  const delaysValid =
    !!parsedDelays?.length &&
    parsedDelays.every(
      (delay): delay is number =>
        delay !== undefined && delay > 0 && delay <= MAX_CONFIGURED_DELAY_SECONDS,
    );
  const delaysSeconds = delaysValid ? parsedDelays : [...DEFAULT_CHANNEL_RECOVERY_DELAYS_SECONDS];

  return {
    delaysMs: delaysSeconds.map((seconds) => seconds * 1000),
    maxAttempts,
  };
};

const enabledFlag = (value: string | undefined) => {
  if (!value?.trim()) return false;
  return ['1', 'on', 'true', 'yes'].includes(value.trim().toLowerCase());
};

/**
 * Automatic recovery of a published reply whose mention delivery failed.
 *
 * Defaults off so existing deployments keep their delivery semantics. Enable with
 * `CHANNEL_REPLY_DELIVERY_RECOVERY=1`; pending markers are then retried by
 * `ChannelCoordinator.advance`.
 */
export const channelReplyDeliveryRecoveryPolicy = (
  source: Record<string, string | undefined> = process.env,
): ChannelReplyDeliveryRecoveryPolicy => ({
  enabled: enabledFlag(source.CHANNEL_REPLY_DELIVERY_RECOVERY),
});
