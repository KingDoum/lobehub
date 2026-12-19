import { lambdaClient } from '@/libs/trpc/client';

export const autonomyService = {
  list: (topicId?: string) => lambdaClient.autonomy.list.query({ topicId }),
  control: (input: Parameters<typeof lambdaClient.autonomy.control.mutate>[0]) =>
    lambdaClient.autonomy.control.mutate(input),
};
export type ExecutionList = Awaited<ReturnType<typeof autonomyService.list>>;
