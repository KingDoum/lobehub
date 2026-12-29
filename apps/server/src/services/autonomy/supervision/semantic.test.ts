import { afterEach, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';

import { inferLevel } from './semantic';

const generate = vi.hoisted(() => vi.fn());
vi.mock('@/server/modules/AgentRuntime/llmRelay/oneShot', () => ({
  initModelRuntimeForRequest: async () => ({ generateObject: generate }),
}));
const classify = () => inferLevel({} as LobeChatDatabase, { userId: 'test' }, '帮我弄清楚这件事');
afterEach(() => {
  vi.unstubAllEnvs();
  generate.mockReset();
});
it('uses the configured small model and accepts only a structured level', async () => {
  vi.stubEnv('AUTONOMY_CLASSIFIER', '1');
  vi.stubEnv('AUTONOMY_CLASSIFIER_MODEL', 'deepseek-v4-flash');
  generate
    .mockResolvedValueOnce({ level: 2 })
    .mockResolvedValueOnce({ level: 3 })
    .mockResolvedValueOnce({ level: 0 });
  expect(await classify()).toEqual({ level: 2, levelReason: 'semantic' });
  expect(generate.mock.calls[0][0].model).toBe('deepseek-v4-flash');
  expect(await classify()).toBeUndefined();
  expect(await classify()).toBeUndefined();
});
it('supports disabling model calls', async () => {
  vi.stubEnv('AUTONOMY_CLASSIFIER', '0');
  expect(await classify()).toBeUndefined();
  expect(generate).not.toHaveBeenCalled();
});
