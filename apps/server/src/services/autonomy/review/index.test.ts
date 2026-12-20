import { describe, expect, it } from 'vitest';

import { criteriaFor } from './index';

describe('autonomy review criteria', () => {
  it('creates task-specific, versionable criteria', () => {
    const criteria = criteriaFor('Build and deploy the app, then run tests');

    expect(criteria.map(({ id }) => id)).toEqual([
      'goal-delivered',
      'result-verified',
      'tests-passed',
      'build-passed',
      'deployment-verified',
    ]);
    expect(criteria.every(({ required }) => required)).toBe(true);
  });
});

it.each([
  '请检查 3 台服务器的状态',
  '请检查等式 7+5=12 并将结果写入文件',
  '请检查数据，本轮只回复我会检查数据',
  'Check the equation and deploy the app',
])('retains tool evidence requirements for %s', (goal) => {
  expect(criteriaFor(goal).map((c) => c.id)).toContain('result-verified');
});
it.each(['请总结这段话：今天有大雨。', '检查 7+5=12', 'Translate to English: 你好'])(
  'recognizes self-contained text work for %s',
  (goal) => {
    expect(criteriaFor(goal).map((c) => c.id)).toEqual(['text-answer']);
  },
);
