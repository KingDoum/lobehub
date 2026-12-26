export const CHANNEL_MOBILE_TOUCH_TARGET = 44;

export const composerSendButtonSize = (mobile: boolean) =>
  mobile ? CHANNEL_MOBILE_TOUCH_TARGET : 28;

export const composerActionButtonSize = (mobile: boolean) => ({
  blockSize: mobile ? CHANNEL_MOBILE_TOUCH_TARGET : 28,
  size: 20,
});

export const mobileReplyActivityTarget = () => ({
  height: CHANNEL_MOBILE_TOUCH_TARGET,
  minHeight: CHANNEL_MOBILE_TOUCH_TARGET,
  minWidth: CHANNEL_MOBILE_TOUCH_TARGET,
});

export const mobileThreadCardBodyTarget = () => ({
  minHeight: CHANNEL_MOBILE_TOUCH_TARGET,
});
