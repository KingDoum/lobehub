import type { ChannelReplyErrorFacts } from '@/database/repositories/channel';

import { isRecoverableChannelFailure } from './recovery';
import { channelRecoveryPolicy, channelReplyDeliveryRecoveryPolicy } from './recoveryPolicy';

const facts = (error: Record<string, unknown>, status = 'error') =>
  ({
    job: { blockedCode: null },
    operation: { error, status },
  }) as ChannelReplyErrorFacts;

describe('Channel automatic recovery policy', () => {
  it('uses the bounded defaults and supports environment configuration', () => {
    expect(channelRecoveryPolicy({})).toEqual({
      delaysMs: [15_000, 60_000, 180_000],
      maxAttempts: 3,
    });
    expect(
      channelRecoveryPolicy({
        CHANNEL_RECOVERY_DELAYS_SECONDS: '5, 30,120',
        CHANNEL_RECOVERY_MAX_ATTEMPTS: '5',
      }),
    ).toEqual({ delaysMs: [5_000, 30_000, 120_000], maxAttempts: 5 });
  });

  it('rejects incomplete or unsafe configuration as a whole', () => {
    expect(
      channelRecoveryPolicy({
        CHANNEL_RECOVERY_DELAYS_SECONDS: '15,not-a-number,60',
        CHANNEL_RECOVERY_MAX_ATTEMPTS: '-1',
      }),
    ).toEqual({
      delaysMs: [15_000, 60_000, 180_000],
      maxAttempts: 3,
    });
  });

  it('can disable automatic recovery', () => {
    expect(channelRecoveryPolicy({ CHANNEL_RECOVERY_MAX_ATTEMPTS: '0' }).maxAttempts).toBe(0);
  });

  it('keeps reply mention recovery off unless explicitly enabled', () => {
    expect(channelReplyDeliveryRecoveryPolicy({})).toEqual({ enabled: false });
    expect(channelReplyDeliveryRecoveryPolicy({ CHANNEL_REPLY_DELIVERY_RECOVERY: '0' })).toEqual({
      enabled: false,
    });
    expect(channelReplyDeliveryRecoveryPolicy({ CHANNEL_REPLY_DELIVERY_RECOVERY: '1' })).toEqual({
      enabled: true,
    });
  });
});

describe('Whether a failed Channel reply may recover automatically', () => {
  it('recovers a disconnected model stream or a runtime-declared transient failure', () => {
    expect(
      isRecoverableChannelFailure(
        facts({ message: 'stream disconnected before completion: response.failed event received' }),
        { kind: 'network' },
      ),
    ).toBe(true);
    expect(
      isRecoverableChannelFailure(facts({ message: 'unknown upstream error', type: 'Unknown' }), {
        kind: 'generic',
        retryable: true,
      }),
    ).toBe(true);
  });

  it('does not override an explicit non-retryable runtime verdict', () => {
    expect(
      isRecoverableChannelFailure(
        facts({
          message: 'stream disconnected before completion',
          retryable: false,
        }),
        { kind: 'network', retryable: false },
      ),
    ).toBe(false);
  });

  it.each([
    [
      'user stop',
      facts({ message: 'stopped by the user', retryable: true }, 'interrupted'),
      'network',
    ],
    ['credit balance', facts({ message: 'insufficient balance', retryable: true }), 'quota_credit'],
    ['permission', facts({ message: 'permission denied', type: 'PermissionDenied' }), 'generic'],
  ] as const)('never retries %s', (_name, evidence, kind) => {
    expect(isRecoverableChannelFailure(evidence, { kind, retryable: true })).toBe(false);
  });

  it.each([
    'stream disconnected before completion; cancelled by user',
    'stream disconnected before completion; 403 权限不足',
    'stream disconnected before completion; insufficient_quota',
  ])('does not let a transient prefix mask a terminal condition: %s', (message) => {
    expect(
      isRecoverableChannelFailure(facts({ message, retryable: true }), {
        kind: 'network',
        retryable: true,
      }),
    ).toBe(false);
  });
});
