import { lambdaClient } from '@/libs/trpc/client';

import { notifyAutonomyChange } from './autonomyEvents';

export const autonomyService = {
  // 每条记录单独校验版本，整批仅广播一次，避免桌宠连续中止轮询。
  rejectContinuations: async (items: { id: string; revision: number }[]) => {
    let failures = 0;
    for (const { id, revision } of items) {
      try {
        if (!(await lambdaClient.autonomy.control.mutate({ action: 'reject', id, revision })))
          failures++;
      } catch {
        failures++;
      }
    }
    if (failures < items.length) notifyAutonomyChange();
    return failures;
  },
  list: (topicId?: string) => lambdaClient.autonomy.list.query({ topicId }),
  control: async (input: Parameters<typeof lambdaClient.autonomy.control.mutate>[0]) => {
    const applied = await lambdaClient.autonomy.control.mutate(input);
    if (applied) notifyAutonomyChange();
    return applied;
  },
};
export type ExecutionList = Awaited<ReturnType<typeof autonomyService.list>>;
