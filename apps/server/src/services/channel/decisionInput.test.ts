import { expect, it } from 'vitest';

import { decisionInput } from './decisionInput';

const question = { kind: 'decide', title: 'Proceed?' };
it('bounds the round and requires work instructions', () => {
  for (const items of [
    [],
    Array.from({ length: 11 }, () => question),
    [{ kind: 'execute', title: 'Work' }],
    [
      {
        ...question,
        actions: [
          { key: 'a', label: 'Yes' },
          { key: 'a', label: 'No' },
        ],
      },
    ],
  ])
    expect(decisionInput.safeParse({ items }).success).toBe(false);
  expect(
    decisionInput.parse({
      items: [question, { kind: 'execute', title: 'Work', instruction: 'Read report' }],
    }).items,
  ).toHaveLength(2);
});
