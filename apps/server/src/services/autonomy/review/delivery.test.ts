import { expect, it } from 'vitest';

import { answerConflict, readbackConflict } from './delivery';

it('distinguishes a wrong file from an incorrect report', () => {
  const goal = '创建文件 sample.txt 内容 42 并验证';
  expect(readbackConflict(goal, '读回结果为 43。', ['Actual content: 42'])).toContain('read-only');
  expect(readbackConflict(goal, '读回结果为 43。', ['Actual content: 43'])).toContain(
    'Repair the deliverable',
  );
  expect(readbackConflict(goal, '读回结果为 42。', ['Actual content: 42'])).toBeUndefined();
});
it('does not apply a partial arithmetic calculation to compound expressions', () => {
  expect(answerConflict('请检查以下等式 2 + 7 + 5 = 14', '正确')).toBe(false);
  expect(answerConflict('请检查以下等式 7+5=12', '错误')).toBe(true);
});
