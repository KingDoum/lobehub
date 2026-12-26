import { describe, expect, it } from 'vitest';

import { clampDesktopPetPosition, defaultDesktopPetPosition, getDesktopPetMood } from './position';

describe('desktop pet position', () => {
  it('keeps the pet within the viewport after resize or drag overshoot', () => {
    expect(clampDesktopPetPosition({ x: -100, y: -100 }, { height: 600, width: 800 })).toEqual({
      x: 16,
      y: 16,
    });
    expect(clampDesktopPetPosition({ x: 2_000, y: 2_000 }, { height: 600, width: 800 })).toEqual({
      x: 656,
      y: 456,
    });
  });

  it('moves the default or dragged pet away from the chat composer', () => {
    const avoid = { bottom: 584, left: 120, right: 760, top: 500 };
    const position = defaultDesktopPetPosition({ height: 600, width: 800 }, [avoid]);

    const separatedHorizontally = position.x + 128 < avoid.left || position.x > avoid.right;
    const separatedVertically = position.y + 128 < avoid.top || position.y > avoid.bottom;
    expect(separatedHorizontally || separatedVertically).toBe(true);
    expect(
      clampDesktopPetPosition({ x: 300, y: 520 }, { height: 600, width: 800 }, [avoid]),
    ).not.toEqual({ x: 300, y: 520 });
  });
});

describe('desktop pet mood', () => {
  it('places attention and failure ahead of ordinary running work', () => {
    const summary = { failed: 1, running: 1, waitingForHuman: 1 };
    expect(getDesktopPetMood({ connection: 'ready', hasCelebration: true, summary })).toBe(
      'waiting',
    );
    expect(
      getDesktopPetMood({
        connection: 'ready',
        hasCelebration: false,
        summary: { ...summary, waitingForHuman: 0 },
      }),
    ).toBe('failed');
    expect(
      getDesktopPetMood({
        connection: 'ready',
        hasCelebration: false,
        summary: { failed: 0, running: 1, waitingForHuman: 0 },
      }),
    ).toBe('running');
  });

  it('shows sleep, connecting and disconnected states without reading task details', () => {
    expect(getDesktopPetMood({ connection: 'disabled', hasCelebration: false })).toBe('sleeping');
    expect(getDesktopPetMood({ connection: 'loading', hasCelebration: false })).toBe('connecting');
    expect(getDesktopPetMood({ connection: 'expired', hasCelebration: true })).toBe('disconnected');
  });
});
