import { expect, it } from 'vitest';

import { dropAction } from './usePetDragFeedback';

it('chooses a landing reaction without interrupting busy work', () => {
  expect(dropAction(8, 2, true)).toBe('pat');
  expect(dropAction(-100, 0, true)).toBe('dance');
  expect(dropAction(0, -120, true)).toBe('stretch');
  expect(dropAction(0, 120, true)).toBe('play-cube');
  expect(dropAction(0, 120, false)).toBe('pat');
});
