import { describe, expect, it } from 'vitest';

import {
  clampDesktopPetWindowPoint,
  desktopPetTopicPath,
  getExpandedDesktopPetBounds,
} from '../desktopPetWindow';

describe('desktop pet window bounds', () => {
  it('opens above and left of a pet in the bottom-right corner', () => {
    const result = getExpandedDesktopPetBounds(
      { x: 1776, y: 936 },
      { height: 1080, width: 1920, x: 0, y: 0 },
    );

    expect(result).toEqual({
      bounds: { height: 520, width: 380, x: 1524, y: 544 },
      pet: { x: 1776, y: 936 },
      placement: { horizontal: 'left', vertical: 'above' },
    });
  });

  it('flips and constrains the panel in the top-left corner and on a narrow display', () => {
    const result = getExpandedDesktopPetBounds(
      { x: -704, y: 8 },
      { height: 360, width: 640, x: -800, y: 0 },
    );

    expect(result.placement).toEqual({ horizontal: 'right', vertical: 'below' });
    expect(result.bounds.x).toBeGreaterThanOrEqual(-800);
    expect(result.bounds.y).toBeGreaterThanOrEqual(0);
    expect(result.bounds.x + result.bounds.width).toBeLessThanOrEqual(-160);
    expect(result.bounds.y + result.bounds.height).toBeLessThanOrEqual(360);
  });

  it('clamps dragging to the display work area and only builds topic routes from locators', () => {
    expect(
      clampDesktopPetWindowPoint({ x: -1000, y: 2000 }, { height: 1080, width: 1920, x: 0, y: 0 }),
    ).toEqual({ x: 0, y: 952 });
    expect(desktopPetTopicPath('agent/a', 'topic a')).toBe('/agent/agent%2Fa/topic%20a');
  });
});
