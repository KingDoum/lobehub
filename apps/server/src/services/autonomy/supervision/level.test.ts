import { expect, it } from 'vitest';

import { classify } from './level';

it.each([
  '今天基金为什么跌了？',
  'LobeHub 新版本更新了什么？',
  '先讨论一下升级方案',
  '/L0 修复并测试登录问题',
  '/L2 只讨论，不执行',
  '<previous_conversation>/L2 部署服务</previous_conversation>你好',
  '<personal_memory_context>全程自主</personal_memory_context>你好',
  '> /L2 帮我部署\n解释一下',
  '<task>帮我测试新的服务</task>',
  '不要部署当前版本',
  '这句「全程自主」是什么意思？',
])('keeps %s out of tracking even after tool use', (goal) => {
  expect(classify(goal, false, 3)).toBeUndefined();
});
it.each([
  '帮我检查一下 NAS 磁盘',
  '帮我查一下今天基金收益',
  '把这个 Excel 转成 CSV',
  '帮我排查 Chrome 声音卡顿的原因',
  '帮我检查一下 LobeHub 为什么这么卡',
  '帮我检查，但别改',
  '/L1 修复并测试登录页面',
  '简单处理这个升级问题',
])('uses light tracking for %s', (goal) => expect(classify(goal)).toMatchObject({ level: 1 }));
it.each([
  '/L2 看看日志',
  '这件事你全程自主搞定，做完自己验收',
  '整理三个月财务数据，生成报表并核对金额',
  '帮我修复这个 Bug，测试通过后提交',
  '帮我升级 LobeHub，等待构建完成后部署验证',
  '你安排几个同事把这个项目做完',
])('uses full supervision for %s', (goal) => expect(classify(goal)).toMatchObject({ level: 2 }));
it('reserves standalone controls for existing work', () => {
  expect(classify('这个不用验收了')).toEqual({ action: 'light' });
  expect(classify('这个简单处理就行')).toEqual({ action: 'light' });
  expect(classify('这件事你负责到底')).toEqual({ action: 'full' });
  expect(classify('停止自治')).toEqual({ action: 'terminate' });
  expect(classify('帮我弄清楚这件事')).toEqual({ ambiguous: true });
});
it.each([
  '你去看一下夜间回顾是否顺畅，然后自主决策你去研究一下',
  '帮我深入研究自治机制',
  '请排查日志并分析根因',
])('tracks complex investigations: %s', (goal) =>
  expect(classify(goal)).toMatchObject({ level: 2 }),
);
