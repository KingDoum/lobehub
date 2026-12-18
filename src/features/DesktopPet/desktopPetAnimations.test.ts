import { describe, expect, it } from 'vitest';

import {
  DESKTOP_PET_ANIMATIONS,
  DESKTOP_PET_DAILY_ANIMATIONS,
  getDesktopPetDailyAnimation,
  getPrimaryDesktopPetAnimation,
} from './desktopPetAnimations';

describe('desktop pet animations', () => {
  it('maps every runtime mood to a primary local animation', () => {
    expect(getPrimaryDesktopPetAnimation('running')).toBe('working');
    expect(getPrimaryDesktopPetAnimation('waiting')).toBe('waiting');
    expect(getPrimaryDesktopPetAnimation('failed')).toBe('failed');
    expect(getPrimaryDesktopPetAnimation('disconnected')).toBe('failed');
    expect(getPrimaryDesktopPetAnimation('celebrating')).toBe('celebrating');
    expect(getPrimaryDesktopPetAnimation('sleeping')).toBe('sleeping');

    for (const asset of Object.values(DESKTOP_PET_ANIMATIONS)) {
      expect(asset.video).toMatch(/^\/desktop-pet\/whale-girl\/webm\/.+\.webm$/);
      expect(asset.poster).toMatch(/^\/desktop-pet\/whale-girl\/posters\/.+\.webp$/);
    }
  });

  it('spreads sample values across the daily animations and handles invalid input', () => {
    expect(getDesktopPetDailyAnimation(0)).toBe(DESKTOP_PET_DAILY_ANIMATIONS[0]);
    expect(getDesktopPetDailyAnimation(0.25)).toBe(DESKTOP_PET_DAILY_ANIMATIONS[1]);
    expect(getDesktopPetDailyAnimation(0.5)).toBe(DESKTOP_PET_DAILY_ANIMATIONS[2]);
    expect(getDesktopPetDailyAnimation(1)).toBe(DESKTOP_PET_DAILY_ANIMATIONS.at(-1));
    expect(getDesktopPetDailyAnimation(Number.NaN)).toBe(DESKTOP_PET_DAILY_ANIMATIONS[0]);
    expect(getDesktopPetDailyAnimation(0, ['stretch'])).toBe(DESKTOP_PET_DAILY_ANIMATIONS[1]);
    expect(getDesktopPetDailyAnimation(0, [...DESKTOP_PET_DAILY_ANIMATIONS])).toBeNull();
  });
});
