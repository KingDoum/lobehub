import type { DesktopPetWindowConfig } from '@lobechat/electron-client-ipc';
import { resolveDesktopPetSize } from '@lobechat/electron-client-ipc/types';

export const createDesktopPetWindowConfig = (
  values: Pick<DesktopPetWindowConfig, 'allowCelebration' | 'enabled'> &
    Partial<
      Pick<DesktopPetWindowConfig, 'alerts' | 'includeAgentName' | 'includeTopicTitle' | 'size'>
    >,
): DesktopPetWindowConfig => ({
  alerts: values.alerts,
  allowCelebration: values.allowCelebration,
  enabled: values.enabled,
  size: resolveDesktopPetSize(values.size),
  includeAgentName: values.includeAgentName ?? false,
  includeTopicTitle: values.includeTopicTitle ?? false,
});

export const readDesktopPetWindowConfig = (search: string): DesktopPetWindowConfig => {
  const params = new URLSearchParams(search);
  return {
    alerts: params.get('alerts') ?? undefined,
    allowCelebration: params.get('allowCelebration') === '1',
    size: resolveDesktopPetSize(Number(params.get('size'))),
    enabled: params.get('enabled') === '1',
    includeAgentName: params.get('includeAgentName') === '1',
    includeTopicTitle: params.get('includeTopicTitle') === '1',
  };
};
