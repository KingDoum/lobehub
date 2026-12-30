import { expect, it } from 'vitest';

import { metrics } from './metrics';

it('counts current stops separately from recovered dispatches', () => {
  const items = [
    'budget',
    'dispatch outcome unknown',
    'superseded',
    'interrupted',
    'dispatch device offline',
  ].map((reason) => ({
    state: {
      reason,
      status: reason === 'dispatch device offline' ? 'waiting' : 'decision',
      hits: [],
      history: [],
      extraTokens: 0,
      continuations: 0,
    },
  }));
  expect(metrics(items as Parameters<typeof metrics>[0])).toMatchObject({
    budget: 1,
    dispatchUnknown: 1,
    superseded: 1,
    interrupted: 1,
  });
});
