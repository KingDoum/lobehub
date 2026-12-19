import { useClientDataSWR } from '@/libs/swr';
import { useCacheScope } from '@/libs/swr/useCacheScope';
import { autonomyService, type ExecutionList } from '@/services/autonomy';

export function useExecutions(enabled: boolean, topicId?: string) {
  const scope = useCacheScope();
  return useClientDataSWR<ExecutionList>(
    enabled ? ['autonomy/list', scope, topicId ?? null] : null,
    () => autonomyService.list(topicId),
    { keepPreviousData: false, refreshInterval: (data) => (data?.enabled ? 15000 : 0) },
  );
}
