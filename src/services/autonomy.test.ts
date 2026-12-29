import { expect, it, vi } from 'vitest';

import { autonomyService } from './autonomy';

const mocks = vi.hoisted(() => ({ mutate: vi.fn(), notify: vi.fn() }));
vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { autonomy: { control: { mutate: mocks.mutate } } },
}));
vi.mock('./autonomyEvents', () => ({ notifyAutonomyChange: mocks.notify }));

it('keeps revision checks, continues after a conflict and broadcasts once', async () => {
  mocks.mutate
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new Error('conflict'))
    .mockResolvedValueOnce(true);
  const items = [
    { id: 'a', revision: 2 },
    { id: 'b', revision: 8 },
    { id: 'c', revision: 4 },
  ];
  expect(await autonomyService.rejectContinuations(items)).toBe(1);
  expect(mocks.mutate.mock.calls).toEqual(items.map((item) => [{ ...item, action: 'reject' }]));
  expect(mocks.notify).toHaveBeenCalledTimes(1);
});
