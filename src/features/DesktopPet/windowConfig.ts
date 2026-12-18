import type { DesktopPetWindowConfig } from '@lobechat/electron-client-ipc';

export const createDesktopPetWindowConfig = (
  values: Pick<DesktopPetWindowConfig, 'allowCelebration' | 'enabled'> &
    Partial<Pick<DesktopPetWindowConfig, 'includeAgentName' | 'includeTopicTitle'>>,
): DesktopPetWindowConfig => ({
  allowCelebration: values.allowCelebration,
  enabled: values.enabled,
  includeAgentName: values.includeAgentName ?? false,
  includeTopicTitle: values.includeTopicTitle ?? false,
});

export const readDesktopPetWindowConfig = (search: string): DesktopPetWindowConfig => {
  const params = new URLSearchParams(search);
  return {
    allowCelebration: params.get('allowCelebration') === '1',
    enabled: params.get('enabled') === '1',
    includeAgentName: params.get('includeAgentName') === '1',
    includeTopicTitle: params.get('includeTopicTitle') === '1',
  };
};
