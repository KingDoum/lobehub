import { describe, expect, it } from 'vitest';

import {
  CHANNEL_MOBILE_TOUCH_TARGET,
  composerActionButtonSize,
  composerSendButtonSize,
  mobileReplyActivityTarget,
  mobileThreadCardBodyTarget,
} from './channelMobileTargets';

describe('Channel mobile touch targets', () => {
  it('uses 44px for the mobile composer while preserving the desktop control', () => {
    expect(CHANNEL_MOBILE_TOUCH_TARGET).toBe(44);
    expect(composerSendButtonSize(true)).toBe(44);
    expect(composerSendButtonSize(false)).toBe(28);
    expect(composerActionButtonSize(true)).toEqual({ blockSize: 44, size: 20 });
    expect(composerActionButtonSize(false)).toEqual({ blockSize: 28, size: 20 });
    expect(mobileReplyActivityTarget()).toEqual({ height: 44, minHeight: 44, minWidth: 44 });
    expect(mobileThreadCardBodyTarget()).toEqual({ minHeight: 44 });
  });
});
